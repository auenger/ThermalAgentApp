import { basename, join } from 'node:path'
import { readFile, readdir, lstat } from 'node:fs/promises'
import type { ArtifactStore } from '@thermal-agent/artifact-store'
import type { IcepakCandidateInput, IcepakProjectOperationInput, IcepakProjectOperationResult, AttemptRecord, RunRecord, ThermalVerdict, PluginExecutionIdentity } from '@thermal-agent/contracts'
import type { LocalDatabase, ModelPreparationStore } from '@thermal-agent/sqlite-store'
import { pinIcepakPlugin, type PinnedIcepakPlugin, type IcepakPluginPort } from './icepak-plugin-client.js'
import { parsePluginExecutionIdentity } from '@thermal-agent/contracts'
import { provesIcepakSolve } from './icepak-readiness.js'
import { TaskWorkspace } from './task-workspace.js'
import { IcepakOperationBusyError } from './icepak-operation-lock.js'

export interface StartedExecution {
  run: RunRecord
  attempt: AttemptRecord
}

export class IcepakExecutionManager {
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void> }>()
  private readonly workspace: TaskWorkspace

  constructor(
    private readonly home: string,
    private readonly database: LocalDatabase,
    private readonly artifacts: ArtifactStore,
    private readonly plugin: IcepakPluginPort,
    private readonly modelStore?: ModelPreparationStore,
  ) {
    this.workspace = new TaskWorkspace(home)
    this.recoverInterruptedAttempts()
  }

  async startBaseline(taskId: string, input: IcepakProjectOperationInput, expectedRuntime?: PluginExecutionIdentity): Promise<StartedExecution> {
    const snapshot = this.database.getTask(taskId)?.requirementSnapshot
    const simulation = snapshot?.simulationInput as { preparationId?: string; validationSha256?: string } | undefined
    if (simulation) {
      const validated = this.modelStore?.jobs(taskId).find(job => job.kind === 'VALIDATE' && job.status === 'SUCCEEDED' &&
        job.preparationId === simulation.preparationId && job.artifacts.some(artifact => artifact.role === 'VALIDATION_EVIDENCE' && artifact.sha256 === simulation.validationSha256))
      const identity = validated?.artifacts.find(artifact => artifact.role === 'PLUGIN_RUNTIME')
      if (identity) expectedRuntime = parsePluginExecutionIdentity(JSON.parse(await readFile(this.artifacts.resolveArtifact(identity.sha256), 'utf8')))
    }
    const pinned = await pinIcepakPlugin(this.plugin, expectedRuntime)
    try { return await this.startBaselinePinned(taskId, input, pinned) }
    catch (error) { pinned.release(); throw error }
  }

  private async startBaselinePinned(taskId: string, input: IcepakProjectOperationInput, pinned: PinnedIcepakPlugin): Promise<StartedExecution> {
    if (this.modelStore?.reconcileRecoveredOperation()) throw new IcepakOperationBusyError()
    const task = this.database.getTask(taskId)
    if (!task) throw new Error(`task ${taskId} was not found`)
    if (task.executionStatus !== 'READY') throw new Error('task must be READY before starting a baseline run')
    if (this.database.getAutoDispatch(taskId)?.status === 'WAITING') {
      throw new Error('cancel the waiting automatic remote dispatch before starting a local baseline')
    }

    const uploadedSha = task.requirementSnapshot.intakeVersion === 2 ? task.requirementSnapshot.modelSha256 : null
    const simulation = task.requirementSnapshot.simulationInput as { preparationId: string; sha256: string; specSha256: string; validationSha256: string; design: string; setup: string } | undefined
    if (simulation) {
      const preparation = this.modelStore?.preparation(simulation.preparationId)
      if (!preparation || preparation.taskId !== taskId || preparation.status !== 'VERIFIED' || preparation.projectSha256 !== simulation.sha256 ||
        preparation.specSha256 !== simulation.specSha256 || preparation.validationSha256 !== simulation.validationSha256 || uploadedSha !== preparation.projectSha256 ||
        task.requirementSnapshot.aedtVersion !== preparation.spec.aedtVersion || task.requirementSnapshot.targetTmaxC !== preparation.spec.targetTmaxC ||
        simulation.design !== preparation.validatedDesign || simulation.setup !== preparation.validatedSetup) throw new Error('CAD Baseline requires the immutable verified model preparation')
      if (input.version && input.version !== preparation.spec.aedtVersion || input.design && input.design !== simulation.design || input.setup && input.setup !== simulation.setup ||
        input.flowConvergenceCriterion !== undefined && input.flowConvergenceCriterion !== preparation.spec.flowConvergence.value) throw new Error('CAD Baseline must be configured with the verified version, design, setup and convergence settings')
      input = { ...input, version: preparation.spec.aedtVersion, design: simulation.design, setup: simulation.setup,
        expectedProfile: { artifact: { sha256: simulation.sha256 }, design: simulation.design, setup: simulation.setup, aedtVersion: preparation.spec.aedtVersion } }
    }
    if (uploadedSha && input.projectPath !== task.requirementSnapshot.projectPath) {
      throw new Error('baseline must use the uploaded model bound to this task')
    }
    const inputArtifact = typeof uploadedSha === 'string'
      ? this.database.getArtifact(uploadedSha)
      : await this.artifacts.importFile(input.projectPath)
    if (!inputArtifact) throw new Error('uploaded model artifact is missing')
    this.database.upsertArtifact(inputArtifact)
    const created = this.database.createRunWithAttempt({
      taskId,
      kind: 'BASELINE',
      executorNodeId: task.ownerNodeId,
      pluginId: pinned.identity.pluginId,
      pluginVersion: pinned.identity.pluginVersion,
      parameters: { ...input, projectPath: undefined, pluginRuntime: pinned.identity, ...(simulation ? { modelPreparationId: simulation.preparationId, modelSpecSha256: simulation.specSha256, modelValidationSha256: simulation.validationSha256 } : {}) },
      inputArtifactSha256: inputArtifact.sha256,
    })
    this.database.linkAttemptArtifact({
      attemptId: created.attempt.id,
      sha256: inputArtifact.sha256,
      role: 'INPUT_PROJECT',
      createdAt: new Date().toISOString(),
    })
    const attemptRoot = join(this.workspace.ensure(taskId), 'runs', created.attempt.id)
    const stagedProject = await this.artifacts.materialize(
      inputArtifact.sha256,
      join(attemptRoot, 'input', basename(input.projectPath)),
    )
    const pluginInput = { ...input, projectPath: stagedProject, outputDir: join(attemptRoot, 'plugin') }
    this.database.transitionTask(taskId, 'QUEUED', task.version, 'Baseline 已进入本机队列')
    this.database.transitionAttempt(created.attempt.id, 'STARTING', { progressStage: 'plugin_starting' })
    this.database.transitionTask(taskId, 'RUNNING', task.version + 1, 'Icepak 插件已启动')

    const controller = new AbortController()
    const promise = this.executeBaseline(taskId, created.attempt.id, pluginInput, controller, pinned.port)
    this.active.set(created.attempt.id, { controller, promise })
    void promise.finally(() => { this.active.delete(created.attempt.id); pinned.release() })
    return {
      run: this.database.getRun(created.run.id) as RunRecord,
      attempt: this.database.getAttempt(created.attempt.id) as AttemptRecord,
    }
  }

  async startCandidate(taskId: string, input: IcepakCandidateInput): Promise<StartedExecution> {
    const baseline = this.database.listTaskRuns(taskId).filter(run => run.kind === 'BASELINE' && run.status === 'COMPLETED').at(-1)
    const selected = baseline?.selectedAttemptId ? this.database.getAttempt(baseline.selectedAttemptId) : null
    const pinned = await pinIcepakPlugin(this.plugin, parsePluginExecutionIdentity(selected?.parameters.pluginRuntime))
    try { return await this.startCandidatePinned(taskId, input, pinned) }
    catch (error) { pinned.release(); throw error }
  }

  private async startCandidatePinned(taskId: string, input: IcepakCandidateInput, pinned: PinnedIcepakPlugin): Promise<StartedExecution> {
    if (this.modelStore?.reconcileRecoveredOperation()) throw new IcepakOperationBusyError()
    const task = this.database.getTask(taskId)
    if (!task) throw new Error(`task ${taskId} was not found`)
    if (task.executionStatus !== 'WAITING_FOR_APPROVAL' || task.approvalStatus !== 'PENDING' || task.thermalVerdict !== 'FAIL') {
      throw new Error('task must be waiting on a converged FAIL baseline before starting a candidate')
    }
    if (this.database.listTaskRuns(taskId).some(run => run.kind === 'CANDIDATE')) {
      throw new Error('task must not run more than one candidate in the two-round workflow')
    }
    const baselineRun = this.database.listTaskRuns(taskId).filter(run => run.kind === 'BASELINE' && run.status === 'COMPLETED').at(-1)
    const baselineAttempt = baselineRun?.selectedAttemptId ? this.database.getAttempt(baselineRun.selectedAttemptId) : null
    if (!baselineRun || !baselineAttempt) throw new Error('task must have a selected Baseline attempt')
    const baselineArtifacts = this.database.listAttemptArtifacts(baselineAttempt.id)
    const solved = baselineArtifacts.find(item => item.role === 'SOLVED_PROJECT')
    const resultArtifact = baselineArtifacts.find(item => item.role === 'SOLVER_RESULT')
    if (!solved || !resultArtifact) throw new Error('task must have Baseline solved-project and result artifacts')
    const baselineResult = JSON.parse(await readFile(this.artifacts.resolveArtifact(resultArtifact.sha256), 'utf8')) as IcepakProjectOperationResult
    if (!baselineResult.metrics || typeof baselineResult.metrics !== 'object') throw new Error('task must have Baseline temperature metrics')

    const plan = input.parameterPlanId ? this.database.getParameterPlan(input.parameterPlanId) : null
    if (input.preparedProjectSha256 && (!plan || plan.taskId !== taskId || plan.sourceAttemptId !== baselineAttempt.id ||
      plan.status !== 'STARTING' || plan.verifiedProjectSha256 !== input.preparedProjectSha256)) throw new Error('verified parameter plan is required')
    if (!input.preparedProjectSha256 && input.fanSpeedRatio === undefined) throw new Error('candidate action is required')
    const candidateSourceSha = input.preparedProjectSha256 ?? solved.sha256
    const expectedProfile = plan ? { design: plan.design, setup: plan.setup, aedtVersion: plan.aedtVersion, artifact: { sha256: candidateSourceSha } } : undefined
    const candidateRoot = join(this.workspace.ensure(taskId), 'runs', `candidate-${Date.now()}`)
    const stagedProject = await this.artifacts.materialize(
      candidateSourceSha,
      join(candidateRoot, 'input', basename(baselineResult.workingProject || 'Baseline.aedt')),
    )
    const approved = this.database.approveCandidateAction(
      taskId, input.expectedVersion ?? task.version, plan ? `参数方案 v${plan.revision} · ${plan.author}：${plan.reason}` : `用户批准风扇转速比例 ${input.fanSpeedRatio}`,
    )
    const created = this.database.createRunWithAttempt({
      taskId, kind: 'CANDIDATE', executorNodeId: task.ownerNodeId,
      pluginId: pinned.identity.pluginId, pluginVersion: pinned.identity.pluginVersion,
      parameters: { ...input, pluginRuntime: pinned.identity, expectedProfile, design: baselineResult.project.activeDesign, expectedVersion: undefined, baselineAttemptId: baselineAttempt.id }, inputArtifactSha256: candidateSourceSha,
    })
    this.database.linkAttemptArtifact({
      attemptId: created.attempt.id, sha256: candidateSourceSha, role: 'INPUT_PROJECT', createdAt: new Date().toISOString(),
    })
    this.database.transitionAttempt(created.attempt.id, 'STARTING', { progressStage: 'plugin_starting' })
    this.database.transitionTask(taskId, 'RUNNING', approved.version, '已批准的参数候选开始求解')
    const pluginInput = {
      ...input,
      expectedVersion: undefined,
      projectPath: stagedProject,
      baselineMetrics: baselineResult.metrics,
      expectedProfile,
      design: baselineResult.project.activeDesign,
      outputDir: join(this.workspace.ensure(taskId), 'runs', created.attempt.id, 'plugin'),
      nonGraphical: true,
    }
    const controller = new AbortController()
    const promise = this.executeCandidate(taskId, created.attempt.id, pluginInput, controller, pinned.port)
    this.active.set(created.attempt.id, { controller, promise })
    void promise.finally(() => { this.active.delete(created.attempt.id); pinned.release() })
    return {
      run: this.database.getRun(created.run.id) as RunRecord,
      attempt: this.database.getAttempt(created.attempt.id) as AttemptRecord,
    }
  }

  async retryLatestRun(taskId: string, expectedVersion: number): Promise<StartedExecution> {
    const latest = this.database.listTaskRuns(taskId).at(-1)
    const previous = latest ? this.database.listRunAttempts(latest.id).at(-1) : undefined
    const expected = parsePluginExecutionIdentity(previous?.parameters.pluginRuntime) ??
      (previous ? { pluginId: previous.pluginId, pluginVersion: previous.pluginVersion } : undefined)
    const pinned = await pinIcepakPlugin(this.plugin, expected)
    try { return await this.retryLatestRunPinned(taskId, expectedVersion, pinned) }
    catch (error) { pinned.release(); throw error }
  }

  private async retryLatestRunPinned(taskId: string, expectedVersion: number, pinned: PinnedIcepakPlugin): Promise<StartedExecution> {
    if (this.modelStore?.reconcileRecoveredOperation()) throw new IcepakOperationBusyError()
    const task = this.database.getTask(taskId)
    if (!task) throw new Error(`task ${taskId} was not found`)
    if (!['FAILED', 'CANCELLED'].includes(task.executionStatus)) throw new Error('task must be failed or cancelled before retry')
    const run = this.database.listTaskRuns(taskId).at(-1)
    if (!run || !['FAILED', 'CANCELLED'].includes(run.status)) throw new Error('task must have a failed or cancelled latest Run')
    const previous = this.database.listRunAttempts(run.id).at(-1)
    if (!previous?.inputArtifactSha256) throw new Error('retry requires an immutable input artifact')
    const inputArtifact = this.database.getArtifact(previous.inputArtifactSha256)
    if (!inputArtifact) throw new Error('retry requires the stored input artifact metadata')
    const retryRoot = join(this.workspace.ensure(taskId), 'runs', `retry-${Date.now()}`)
    const stagedProject = await this.artifacts.materialize(
      previous.inputArtifactSha256, join(retryRoot, 'input', inputArtifact.originalName),
    )
    let baselineMetrics: Record<string, unknown> | undefined
    if (run.kind === 'CANDIDATE') {
      const baselineAttemptId = previous.parameters.baselineAttemptId
      if (typeof baselineAttemptId !== 'string') throw new Error('candidate retry requires its Baseline attempt identity')
      const resultArtifact = this.database.listAttemptArtifacts(baselineAttemptId).find(item => item.role === 'SOLVER_RESULT')
      if (!resultArtifact) throw new Error('candidate retry requires Baseline result evidence')
      const baseline = JSON.parse(await readFile(this.artifacts.resolveArtifact(resultArtifact.sha256), 'utf8')) as IcepakProjectOperationResult
      if (!baseline.metrics || typeof baseline.metrics !== 'object') throw new Error('candidate retry requires Baseline metrics')
      baselineMetrics = baseline.metrics
    }
    const retried = this.database.retryRun(run.id, expectedVersion)
    this.database.linkAttemptArtifact({
      attemptId: retried.attempt.id, sha256: previous.inputArtifactSha256,
      role: 'INPUT_PROJECT', createdAt: new Date().toISOString(),
    })
    this.database.transitionAttempt(retried.attempt.id, 'STARTING', { progressStage: 'plugin_starting' })
    this.database.transitionTask(taskId, 'RUNNING', retried.task.version, '失败 Run 已由用户显式重试')
    const pluginInput = {
      ...previous.parameters,
      expectedVersion: undefined,
      baselineAttemptId: undefined,
      projectPath: stagedProject,
      ...(baselineMetrics ? { baselineMetrics } : {}),
      outputDir: join(this.workspace.ensure(taskId), 'runs', retried.attempt.id, 'plugin'),
      nonGraphical: true,
    } as IcepakProjectOperationInput & { outputDir: string }
    const controller = new AbortController()
    const promise = run.kind === 'CANDIDATE'
      ? this.executeCandidate(taskId, retried.attempt.id, pluginInput, controller, pinned.port)
      : this.executeBaseline(taskId, retried.attempt.id, pluginInput, controller, pinned.port)
    this.active.set(retried.attempt.id, { controller, promise })
    void promise.finally(() => { this.active.delete(retried.attempt.id); pinned.release() })
    return { run: retried.run, attempt: this.database.getAttempt(retried.attempt.id) as AttemptRecord }
  }

  cancel(attemptId: string): void {
    const execution = this.active.get(attemptId)
    if (!execution) throw new Error(`attempt ${attemptId} is not active in this process`)
    execution.controller.abort()
  }
  cancelTask(taskId: string): void {
    for (const [id, execution] of this.active) {
      const attempt = this.database.getAttempt(id)
      if (attempt && this.database.getRun(attempt.runId)?.taskId === taskId) execution.controller.abort()
    }
  }

  async close(): Promise<void> {
    const executions = [...this.active.values()]
    for (const execution of executions) execution.controller.abort()
    await Promise.allSettled(executions.map(execution => execution.promise))
  }

  private async collectFailureEvidence(attemptId: string, outputDir: string, message: string): Promise<void> {
    const save = async (bytes: Buffer, name: string) => {
      const artifact = await this.artifacts.putBytes(bytes, name, 'application/octet-stream')
      this.database.upsertArtifact(artifact)
      this.database.linkAttemptArtifact({ attemptId, sha256: artifact.sha256, role: 'LOG', createdAt: new Date().toISOString() })
    }
    try {
      await save(Buffer.from(JSON.stringify({ attemptId, message, capturedAt: new Date().toISOString() }, null, 2)), 'execution-failure.json')
      let budget = 32 * 1024 * 1024
      let count = 0
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 5 || count >= 100) return
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (count >= 100) break
          const path = join(dir, entry.name)
          const info = await lstat(path)
          if (info.isSymbolicLink()) continue
          if (info.isDirectory()) { await walk(path, depth + 1); continue }
          if (!info.isFile() || !/\.(json|log|out|err|txt|acf)$/i.test(entry.name) || info.size > budget) continue
          try { await save(await readFile(path), entry.name); budget -= info.size; count++ }
          catch (error) { console.error('Could not archive solver diagnostic', error) }
        }
      }
      await walk(outputDir, 0)
    } catch (error) { console.error('Could not collect failure evidence', error) }
  }

  private async executeBaseline(
    taskId: string,
    attemptId: string,
    input: IcepakProjectOperationInput & { outputDir: string },
    controller: AbortController,
    plugin: IcepakPluginPort,
  ): Promise<void> {
    this.database.transitionAttempt(attemptId, 'RUNNING', { progressStage: 'plugin_running' })
    const heartbeat = setInterval(() => {
      try { this.database.heartbeatAttempt(attemptId) } catch { /* terminal transition won the race */ }
    }, 15_000)
    heartbeat.unref()
    try {
      const result = await plugin.solveProject(input, {
        signal: controller.signal,
        onProgress: stage => {
          try { this.database.heartbeatAttempt(attemptId, stage) } catch { /* ignore terminal races */ }
        },
      })
      const solvedPath = typeof result.artifacts?.projectPath === 'string' ? result.artifacts.projectPath : null
      if (!solvedPath) throw new Error('Icepak plugin result is missing the solved project artifact')
      const solvedArtifact = await this.artifacts.importFile(solvedPath)
      this.database.upsertArtifact(solvedArtifact)
      this.database.linkAttemptArtifact({
        attemptId, sha256: solvedArtifact.sha256, role: 'SOLVED_PROJECT', createdAt: new Date().toISOString(),
      })
      const resultArtifact = await this.artifacts.putBytes(
        Buffer.from(JSON.stringify(result, null, 2)),
        `${attemptId}-result.json`,
        'application/json',
      )
      this.database.upsertArtifact(resultArtifact)
      this.database.linkAttemptArtifact({
        attemptId, sha256: resultArtifact.sha256, role: 'SOLVER_RESULT', createdAt: new Date().toISOString(),
      })
      const convergencePath = typeof result.artifacts?.convergencePath === 'string'
        ? result.artifacts.convergencePath
        : null
      if (convergencePath) {
        const convergenceArtifact = await this.artifacts.importFile(convergencePath, 'convergence.json', 'application/json')
        this.database.upsertArtifact(convergenceArtifact)
        this.database.linkAttemptArtifact({
          attemptId, sha256: convergenceArtifact.sha256, role: 'CONVERGENCE_EVIDENCE', createdAt: new Date().toISOString(),
        })
      }
      this.database.transitionAttempt(attemptId, 'SUCCEEDED', {
        progressStage: 'result_collected', outputArtifactSha256: solvedArtifact.sha256,
      })
      const readinessVersion = input.version ?? result.project.aedtVersion
      if (provesIcepakSolve(result, readinessVersion)) {
        try { this.database.recordIcepakReadinessFromAttempt(attemptId, readinessVersion, resultArtifact.sha256) }
        catch (error) { console.error('Icepak readiness evidence was not recorded', error) }
      }
      this.database.updateSkillRunStep(taskId, 'solve', 'COMPLETED', { attemptId, outputArtifactSha256: solvedArtifact.sha256 })
      this.database.updateSkillRunStep(taskId, 'judge', 'RUNNING', { attemptId })
      const task = this.database.getTask(taskId)
      if (task?.executionStatus === 'RUNNING') {
        const verdict = determineThermalVerdict(result, task.requirementSnapshot)
        const pending = this.database.requestTaskApproval(taskId, verdict, task.version, 'Baseline 求解及证据收集完成，等待人工复核')
        const ratio = pending.requirementSnapshot.autoFanRatio
        if (verdict === 'FAIL' && pending.requirementSnapshot.intakeVersion === 2 && pending.requirementSnapshot.planConfirmed === true &&
          typeof ratio === 'number' && ratio > 1 && ratio <= 1.5) {
          try {
            await this.startCandidate(taskId, { expectedVersion: pending.version, fanSpeedRatio: ratio,
              version: input.version, cores: input.cores, minImprovementC: 0.5 })
          } catch (error) {
            console.error('pre-approved fan candidate could not start; task remains pending for review', error)
          }
        }
      }
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = error instanceof Error ? error.message : 'unknown Icepak execution error'
      await this.collectFailureEvidence(attemptId, input.outputDir, message)
      const attempt = this.database.getAttempt(attemptId)
      if (attempt && ['STARTING', 'RUNNING'].includes(attempt.status)) {
        this.database.transitionAttempt(attemptId, cancelled ? 'CANCELLED' : 'FAILED', {
          progressStage: cancelled ? 'cancelled' : 'failed',
          errorCode: cancelled ? 'USER_CANCELLED' : 'ICEPAK_EXECUTION_FAILED',
          errorMessage: message,
        })
      }
      this.database.updateSkillRunStep(taskId, 'solve', 'FAILED', { attemptId }, {
        code: cancelled ? 'USER_CANCELLED' : 'ICEPAK_EXECUTION_FAILED', message,
      })
      const task = this.database.getTask(taskId)
      if (task?.executionStatus === 'RUNNING') {
        this.database.transitionTask(taskId, cancelled ? 'CANCELLED' : 'FAILED', task.version, message)
      }
    } finally {
      clearInterval(heartbeat)
    }
  }

  private async executeCandidate(
    taskId: string,
    attemptId: string,
    input: IcepakProjectOperationInput & { outputDir: string },
    controller: AbortController,
    plugin: IcepakPluginPort,
  ): Promise<void> {
    this.database.transitionAttempt(attemptId, 'RUNNING', { progressStage: 'plugin_running' })
    const heartbeat = setInterval(() => {
      try { this.database.heartbeatAttempt(attemptId) } catch { /* terminal transition won the race */ }
    }, 15_000)
    heartbeat.unref()
    try {
      const solve = (input as IcepakProjectOperationInput & { parameterPlanId?: string }).parameterPlanId
        ? plugin.solveProject.bind(plugin) : plugin.fanSolve.bind(plugin)
      const result = await solve(input, {
        signal: controller.signal,
        onProgress: stage => {
          try { this.database.heartbeatAttempt(attemptId, stage) } catch { /* ignore terminal races */ }
        },
      })
      const solvedPath = typeof result.artifacts?.projectPath === 'string' ? result.artifacts.projectPath : null
      if (!solvedPath) throw new Error('Icepak plugin result is missing the solved project artifact')
      const solvedArtifact = await this.artifacts.importFile(solvedPath)
      this.database.upsertArtifact(solvedArtifact)
      this.database.linkAttemptArtifact({ attemptId, sha256: solvedArtifact.sha256, role: 'SOLVED_PROJECT', createdAt: new Date().toISOString() })
      const resultArtifact = await this.artifacts.putBytes(
        Buffer.from(JSON.stringify(result, null, 2)), `${attemptId}-result.json`, 'application/json',
      )
      this.database.upsertArtifact(resultArtifact)
      this.database.linkAttemptArtifact({ attemptId, sha256: resultArtifact.sha256, role: 'SOLVER_RESULT', createdAt: new Date().toISOString() })
      const convergencePath = typeof result.artifacts?.convergencePath === 'string' ? result.artifacts.convergencePath : null
      if (convergencePath) {
        const convergenceArtifact = await this.artifacts.importFile(convergencePath, 'convergence.json', 'application/json')
        this.database.upsertArtifact(convergenceArtifact)
        this.database.linkAttemptArtifact({ attemptId, sha256: convergenceArtifact.sha256, role: 'CONVERGENCE_EVIDENCE', createdAt: new Date().toISOString() })
      }
      this.database.transitionAttempt(attemptId, 'SUCCEEDED', { progressStage: 'result_collected', outputArtifactSha256: solvedArtifact.sha256 })
      this.database.updateSkillRunStep(taskId, 'solve', 'COMPLETED', { attemptId, outputArtifactSha256: solvedArtifact.sha256, kind: 'CANDIDATE' })
      this.database.updateSkillRunStep(taskId, 'judge', 'RUNNING', { attemptId, kind: 'CANDIDATE' })
      const task = this.database.getTask(taskId)
      if (task?.executionStatus === 'RUNNING') {
        const rollback = result.comparison?.rollbackRequired === true
        const verdict = rollback ? 'FAIL' : determineThermalVerdict(result, task.requirementSnapshot)
        this.database.requestTaskApproval(taskId, verdict, task.version, rollback
          ? '候选出现局部温度回退，等待人工复核'
          : '候选求解及对比证据收集完成，等待人工复核')
      }
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = error instanceof Error ? error.message : 'unknown Icepak candidate execution error'
      await this.collectFailureEvidence(attemptId, input.outputDir, message)
      const attempt = this.database.getAttempt(attemptId)
      if (attempt && ['STARTING', 'RUNNING'].includes(attempt.status)) {
        this.database.transitionAttempt(attemptId, cancelled ? 'CANCELLED' : 'FAILED', {
          progressStage: cancelled ? 'cancelled' : 'failed', errorCode: cancelled ? 'USER_CANCELLED' : 'ICEPAK_CANDIDATE_FAILED', errorMessage: message,
        })
      }
      this.database.updateSkillRunStep(taskId, 'solve', 'FAILED', { attemptId, kind: 'CANDIDATE' }, {
        code: cancelled ? 'USER_CANCELLED' : 'ICEPAK_CANDIDATE_FAILED', message,
      })
      const task = this.database.getTask(taskId)
      if (task?.executionStatus === 'RUNNING') this.database.transitionTask(taskId, cancelled ? 'CANCELLED' : 'FAILED', task.version, message)
    } finally {
      clearInterval(heartbeat)
    }
  }

  private recoverInterruptedAttempts(): void {
    const localNodeId = this.database.getLocalIdentity()?.nodeId
    for (const attempt of this.database.listActiveAttempts()) {
      if (attempt.executorNodeId !== localNodeId) continue
      this.database.transitionAttempt(attempt.id, 'INTERRUPTED', {
        progressStage: 'interrupted',
        errorCode: 'CORE_RESTARTED',
        errorMessage: 'Local Core restarted while the plugin attempt was active',
      })
      const run = this.database.getRun(attempt.runId)
      const task = run ? this.database.getTask(run.taskId) : null
      if (task?.executionStatus === 'RUNNING') {
        this.database.transitionTask(task.id, 'FAILED', task.version, 'Core 重启，中断的求解需要人工确认后重试')
      }
    }
  }
}

export function determineThermalVerdict(
  result: { validation: { verified: boolean }; metrics?: Record<string, unknown> },
  requirementSnapshot: Record<string, unknown>,
): ThermalVerdict {
  if (!result.validation.verified) return 'INVALID'
  const metrics = result.metrics
  const tmaxC = Number(metrics?.tmaxC)
  if (!metrics || !Number.isFinite(tmaxC)) return 'INVALID'
  if (metrics.converged !== true || metrics.solverNormalCompletion === false) return 'DIVERGED'
  const target = Number(requirementSnapshot.targetTmaxC)
  if (!Number.isFinite(target)) return 'PENDING'
  return tmaxC <= target ? 'PASS' : 'FAIL'
}
