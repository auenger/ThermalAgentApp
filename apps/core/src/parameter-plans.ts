import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createTask } from '@thermal-agent/domain'
import { parsePluginExecutionIdentity, parseParameterPlanRequest, resolveParameterChanges, parseEditableParameters, parameterValuesEqual } from '@thermal-agent/contracts'
import type { IcepakProjectOperationResult, ParameterPlan } from '@thermal-agent/contracts'
import type { LocalDatabase } from '@thermal-agent/sqlite-store'
import type { ArtifactStore } from '@thermal-agent/artifact-store'
import { pinIcepakPlugin, type PinnedIcepakPlugin, type IcepakPluginPort } from './icepak-plugin-client.js'
import { TaskWorkspace } from './task-workspace.js'
import type { IcepakExecutionManager } from './execution-manager.js'
import { resetTaskModelBinding } from './task-model-binding.js'

export class ParameterPlanManager {
  private starting = false
  private readonly cancellations = new Map<string, number>()
  private startingChild?: { taskId: string; childId: string }
  private readonly workspace: TaskWorkspace
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void> }>()
  constructor(private readonly home: string, private readonly database: LocalDatabase,
    private readonly artifacts: ArtifactStore, private readonly plugin: IcepakPluginPort,
    private readonly executions: IcepakExecutionManager) {
    this.workspace = new TaskWorkspace(home)
    database.recoverParameterPlans()
  }

  private async baseline(taskId: string, sourceAttemptId?: string) {
    const task = this.database.getTask(taskId)
    if (!task) throw new Error('任务不存在')
    const runs = this.database.listTaskRuns(taskId).filter(run => ['BASELINE', 'CANDIDATE'].includes(run.kind) && run.status === 'COMPLETED')
    const run = sourceAttemptId ? runs.find(run => run.selectedAttemptId === sourceAttemptId) : runs.at(-1)
    const attempt = run?.selectedAttemptId ? this.database.getAttempt(run.selectedAttemptId) : null
    if (!attempt) throw new Error('请先完成一次 Baseline 求解，再修改参数')
    const links = this.database.listAttemptArtifacts(attempt.id)
    const source = links.find(item => item.role === 'SOLVED_PROJECT')
    const result = links.find(item => item.role === 'SOLVER_RESULT')
    if (!source || !result) throw new Error('缺少基准工程或结果证据')
    const parsed = JSON.parse(await readFile(this.artifacts.resolveArtifact(result.sha256), 'utf8')) as IcepakProjectOperationResult
    if (parsed.metrics?.converged !== true || parsed.validation?.verified !== true || parsed.comparison?.rollbackRequired === true) throw new Error('来源工程未验证收敛或已要求回退，暂不能用于参数方案')
    return { task, run: run!, attempt, source, parsed }
  }

  async context(taskId: string, sourceAttemptId?: string) {
    const { attempt, source, parsed, task } = await this.baseline(taskId, sourceAttemptId)
    let catalog = parsed.parameterCatalog
    const refreshed = this.database.listAttemptArtifacts(attempt.id).filter(link => link.role === 'LOG' &&
      this.database.getArtifact(link.sha256)?.originalName === 'parameter-catalog.json').at(-1)
    if (refreshed) {
      try { catalog = JSON.parse(await readFile(this.artifacts.resolveArtifact(refreshed.sha256), 'utf8')) } catch { /* fall back to baseline inventory */ }
    }
    const plans = this.database.listParameterPlans(taskId)
    const executions: Record<string, { status: string; tmaxC: number | null; converged: boolean | null; deltaC: number | null; error: string | null }> = {}
    for (const plan of plans) {
      const run = plan.runId ? this.database.getRun(plan.runId) : null
      if (!run) continue
      const attempts = this.database.listRunAttempts(run.id)
      const latest = attempts.at(-1)
      const summary = { status: run.status, tmaxC: null as number | null, converged: null as boolean | null, deltaC: null as number | null, error: latest?.errorMessage ?? null }
      const link = latest && this.database.listAttemptArtifacts(latest.id).find(item => item.role === 'SOLVER_RESULT')
      if (link) {
        try {
          const result = JSON.parse(await readFile(this.artifacts.resolveArtifact(link.sha256), 'utf8')) as IcepakProjectOperationResult
          summary.tmaxC = typeof result.metrics?.tmaxC === 'number' ? result.metrics.tmaxC : null
          summary.converged = typeof result.metrics?.converged === 'boolean' ? result.metrics.converged : null
          summary.deltaC = typeof result.comparison?.deltaTmaxC === 'number' ? result.comparison.deltaTmaxC : null
        } catch { /* result unavailable, retain status and error */ }
      }
      executions[plan.id] = summary
    }
    return { sourceAttemptId: attempt.id, sourceSha256: source.sha256, design: parsed.project.activeDesign,
      setup: String(parsed.solve?.setup ?? parsed.project.setups[0] ?? ''), aedtVersion: parsed.project.aedtVersion,
      parameters: parseEditableParameters(catalog?.editableParameters ?? []),
      baselineTmaxC: typeof parsed.metrics?.tmaxC === 'number' ? parsed.metrics.tmaxC : null,
      canOptimize: !this.busy && ['WAITING_FOR_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED'].includes(task.executionStatus),
      executionRule: '首次 FAIL 结构候选可在原任务对比；后续结构修改、PASS/已完成任务及工况修改创建关联新基准，保留原任务证据。',
      plans, executions, events: this.database.listTaskEvents(taskId).filter(event => event.eventType.startsWith('parameters.')) }
  }

  get busy(): boolean { return this.starting || this.active.size > 0 }
  cancelTask(taskId: string): void {
    this.cancellations.set(taskId, (this.cancellations.get(taskId) ?? 0) + 1)
    if (this.startingChild?.taskId === taskId) {
      const child = this.database.getTask(this.startingChild.childId)
      this.executions.cancelTask(this.startingChild.childId)
      if (child && ['DRAFT', 'READY', 'QUEUED', 'RUNNING'].includes(child.executionStatus)) this.database.transitionTask(child.id, 'CANCELLED', child.version, '来源任务已取消')
    }
    for (const [id, entry] of this.active) if (id === `catalog:${taskId}` || this.database.getParameterPlan(id)?.taskId === taskId) entry.controller.abort()
  }

  async refreshCatalog(taskId: string) {
    const cancellation = this.cancellations.get(taskId) ?? 0
    const base = await this.baseline(taskId)
    if (cancellation !== (this.cancellations.get(taskId) ?? 0)) throw new Error('参数目录刷新已取消')
    if (this.busy || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行')
    const controller = new AbortController()
    const operation = (async () => {
      const pinned = await pinIcepakPlugin(this.plugin, parsePluginExecutionIdentity(base.attempt.parameters.pluginRuntime))
      try {
        const source = this.database.getArtifact(base.source.sha256)!
        const root = join(this.workspace.ensure(taskId), 'parameter-inspections', randomUUID())
        const projectPath = await this.artifacts.materialize(source.sha256, join(root, 'input', source.originalName))
        const inspected = await pinned.port.inspectProject({ projectPath, outputDir: join(root, 'inspect'),
          version: base.parsed.project.aedtVersion, design: base.parsed.project.activeDesign }, { signal: controller.signal })
        if (controller.signal.aborted) throw new Error('参数目录刷新已取消')
        if (!inspected.parameterCatalog || inspected.validation?.verified !== true) throw new Error('参数清单读取失败')
        parseEditableParameters(inspected.parameterCatalog.editableParameters ?? [])
        const artifact = await this.artifacts.putBytes(Buffer.from(JSON.stringify(inspected.parameterCatalog)), 'parameter-catalog.json', 'application/json')
        this.database.upsertArtifact(artifact)
        this.database.linkAttemptArtifact({ attemptId: base.attempt.id, sha256: artifact.sha256, role: 'LOG', createdAt: new Date().toISOString() })
      } finally { pinned.release() }
    })()
    this.active.set(`catalog:${taskId}`, { controller, promise: operation })
    try { await operation; return await this.context(taskId) }
    finally { this.active.delete(`catalog:${taskId}`) }
  }

  async submit(taskId: string, value: unknown) {
    const cancellation = this.cancellations.get(taskId) ?? 0
    if (!this.plugin.checkChanges) throw new Error('当前 Icepak 插件尚未支持参数验证')
    if (this.busy || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行，请完成后再验证参数')
    const request = parseParameterPlanRequest(value)
    const context = await this.context(taskId, request.sourceAttemptId)
    if (cancellation !== (this.cancellations.get(taskId) ?? 0)) throw new Error('参数验证已取消')
    if (request.sourceAttemptId !== context.sourceAttemptId) throw new Error('基准已变化，请刷新参数清单')
    const changes = resolveParameterChanges(context.parameters, request)
    if (this.busy || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行')
    const plan = this.database.createParameterPlan({ taskId, sourceAttemptId: context.sourceAttemptId, sourceSha256: context.sourceSha256,
      design: context.design, setup: context.setup, aedtVersion: context.aedtVersion, changes,
      purpose: changes.some(change => change.role === 'operating-condition') ? 'operating-condition' : 'design',
      author: request.author, reason: request.reason, status: 'CHECKING', error: null, actionResults: [],
      verifiedProjectSha256: null, evidenceSha256: null, executionTaskId: null, runId: null })
    const controller = new AbortController()
    const promise = this.check(plan, controller)
    this.active.set(plan.id, { controller, promise })
    void promise.finally(() => this.active.delete(plan.id))
    return plan
  }

  private async check(plan: ParameterPlan, controller: AbortController): Promise<void> {
    let pinned: PinnedIcepakPlugin | undefined
    try {
      const baseline = this.database.getAttempt(plan.sourceAttemptId)
      pinned = await pinIcepakPlugin(this.plugin, parsePluginExecutionIdentity(baseline?.parameters.pluginRuntime))
      const source = this.database.getArtifact(plan.sourceSha256)
      if (!source) throw new Error('基准工程已丢失')
      const root = join(this.workspace.ensure(plan.taskId), 'parameter-plans', plan.id)
      const projectPath = await this.artifacts.materialize(source.sha256, join(root, 'input', source.originalName))
      const rawResult = await pinned.port.checkChanges!({ projectPath, outputDir: join(root, 'check'),
        version: plan.aedtVersion, design: plan.design, setup: plan.setup, changes: plan.changes,
        expectedProfile: { design: plan.design, setup: plan.setup, aedtVersion: plan.aedtVersion, artifact: { sha256: plan.sourceSha256 } } }, { signal: controller.signal })
      const result = { ...rawResult, pluginRuntime: pinned.identity }
      if (controller.signal.aborted) throw new Error('参数验证已取消')
      if (result.inputSha256 !== plan.sourceSha256 || result.validation?.verified !== true || !result.validation.checks.includes('persistedParameters') || !result.verifiedProjectPath ||
        !result.actionResults || result.actionResults.length !== plan.changes.length ||
        plan.changes.some(change => !result.actionResults!.some(action => action.parameterId === change.parameter.id &&
          action.verified === true && action.target === change.parameter.target && action.before === change.parameter.currentValue && action.after === change.value &&
          parameterValuesEqual(change.parameter, action.verifiedAfter, change.value)))) throw new Error('保存后重新读取的验证证据不完整')
      const project = await this.artifacts.importFile(result.verifiedProjectPath, basename(source.originalName))
      const evidence = await this.artifacts.putBytes(Buffer.from(JSON.stringify(result, null, 2)), `parameters-v${plan.revision}.json`, 'application/json')
      this.database.upsertArtifact(project); this.database.upsertArtifact(evidence)
      if (controller.signal.aborted) throw new Error('参数验证已取消')
      this.database.updateParameterPlan(plan.id, 'CHECKING', { status: 'VERIFIED', verifiedProjectSha256: project.sha256,
        evidenceSha256: evidence.sha256, actionResults: result.actionResults })
    } catch (error) {
      this.database.updateParameterPlan(plan.id, 'CHECKING', { status: 'FAILED', error: error instanceof Error ? error.message : '参数验证失败' })
    } finally { pinned?.release() }
  }

  async execute(taskId: string, planId: string, expectedVersion: number) {
    if (this.busy || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行')
    this.starting = true
    try { return await this.executePlan(taskId, planId, expectedVersion) }
    finally { this.starting = false; this.startingChild = undefined }
  }

  private async executePlan(taskId: string, planId: string, expectedVersion: number) {
    const cancellation = this.cancellations.get(taskId) ?? 0
    const plan = this.database.getParameterPlan(planId)
    if (!plan || plan.taskId !== taskId || plan.status !== 'VERIFIED' || !plan.verifiedProjectSha256) throw new Error('请先完成此版本的参数验证')
    if (this.active.size || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行')
    const base = await this.baseline(taskId, plan.sourceAttemptId)
    if (base.task.version !== expectedVersion || this.database.getTask(taskId)?.version !== expectedVersion || cancellation !== (this.cancellations.get(taskId) ?? 0)) throw new Error('任务已变化或取消，请刷新后执行')
    if (base.attempt.id !== plan.sourceAttemptId || base.source.sha256 !== plan.sourceSha256) throw new Error('基准已变化，请生成新版本')
    const candidateEligible = plan.purpose === 'design' && base.task.executionStatus === 'WAITING_FOR_APPROVAL' && base.task.thermalVerdict === 'FAIL' &&
      !this.database.listTaskRuns(taskId).some(run => run.kind === 'CANDIDATE')
    if (this.active.size || this.database.listActiveAttempts().length) throw new Error('本机已有验证或求解运行')
    this.database.updateParameterPlan(plan.id, 'VERIFIED', { status: 'STARTING' })
    try {
      if (candidateEligible) {
        const started = await this.executions.startCandidate(taskId, { expectedVersion, parameterPlanId: plan.id,
          preparedProjectSha256: plan.verifiedProjectSha256, version: plan.aedtVersion, setup: plan.setup,
          cores: typeof base.attempt.parameters.cores === 'number' ? base.attempt.parameters.cores : undefined,
          flowConvergenceCriterion: typeof base.attempt.parameters.flowConvergenceCriterion === 'number' ? base.attempt.parameters.flowConvergenceCriterion : undefined,
          minImprovementC: 0.5 })
        return this.database.updateParameterPlan(plan.id, 'STARTING', { status: 'EXECUTED', executionTaskId: taskId, runId: started.run.id })
      }
      // Further designs and condition changes get their own immutable task and baseline.
      const childId = randomUUID()
      const source = this.database.getArtifact(plan.verifiedProjectSha256)!
      const path = await this.artifacts.materialize(source.sha256, join(this.workspace.ensure(childId), 'inputs', source.originalName))
      if (cancellation !== (this.cancellations.get(taskId) ?? 0)) throw new Error('参数求解已取消')
      const snapshot = { ...resetTaskModelBinding(base.task.requirementSnapshot), modelSha256: source.sha256, projectPath: path,
        modelOriginalName: source.originalName, modelKind: 'AEDT', taskWorkspacePath: this.workspace.ensure(childId),
        parentTaskId: taskId, parameterPlanId: plan.id, parentBaselineAttemptId: plan.sourceAttemptId,
        workCondition: plan.purpose === 'operating-condition' ? `参数方案 v${plan.revision}：${plan.reason}` : base.task.requirementSnapshot.workCondition,
        parameterChangePurpose: plan.purpose,
        capabilityAssessment: undefined, planConfirmed: true }
      const child = this.database.createTask(createTask({ title: `${base.task.title} · ${plan.purpose === 'design' ? '结构' : '工况'} v${plan.revision}`,
        description: plan.reason, ownerNodeId: base.task.ownerNodeId, requirementSnapshot: snapshot }, undefined, childId))
      this.database.updateParameterPlan(plan.id, 'STARTING', { executionTaskId: childId })
      this.startingChild = { taskId, childId }
      this.database.transitionTask(child.id, 'READY', child.version, `来自参数方案 ${plan.id} 的新工况基准`)
      const started = await this.executions.startBaseline(child.id, { projectPath: path, version: plan.aedtVersion,
        design: plan.design, setup: plan.setup, expectedProfile: { design: plan.design, setup: plan.setup, aedtVersion: plan.aedtVersion, artifact: { sha256: source.sha256 } }, cores: typeof base.attempt.parameters.cores === 'number' ? base.attempt.parameters.cores : undefined,
        flowConvergenceCriterion: typeof base.attempt.parameters.flowConvergenceCriterion === 'number' ? base.attempt.parameters.flowConvergenceCriterion : undefined }, parsePluginExecutionIdentity(base.attempt.parameters.pluginRuntime))
      return this.database.updateParameterPlan(plan.id, 'STARTING', { status: 'EXECUTED', executionTaskId: childId, runId: started.run.id })
    } catch (error) {
      this.database.updateParameterPlan(plan.id, 'STARTING', { status: 'FAILED', error: error instanceof Error ? error.message : '启动失败' })
      throw error
    }
  }

  async close() {
    for (const entry of this.active.values()) entry.controller.abort()
    await Promise.allSettled([...this.active.values()].map(entry => entry.promise))
  }
}
