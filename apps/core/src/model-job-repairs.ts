import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parsePluginExecutionIdentity } from '@thermal-agent/contracts'
import type { ModelPreparationManager } from './model-preparations.js'
import type { PluginHost } from './plugin-host.js'
import { PluginRepairJobs, type RepairJobTransport } from './plugin-repair-jobs.js'

type Diagnosis = Awaited<ReturnType<ModelPreparationManager['diagnosis']>>
type State = 'generating' | 'applying' | 'replaying' | 'succeeded' | 'failed' | 'interrupted'
export interface ModelJobRepair {
  taskId: string; jobId: string; state: State; diagnosis: Diagnosis
  verification?: Diagnosis;
  candidateId?: string; retryJobId?: string; error?: string; rolledBack?: boolean
  excludedCandidates?: string[];
  createdAt: string; updatedAt: string; candidateDigest?: string
}
const live = (r: ModelJobRepair) => ['generating', 'applying', 'replaying'].includes(r.state)
/** One user-admitted repair and one replay per failed job. Evidence survives restart. */
export class ModelJobRepairs {
  private records: ModelJobRepair[] = []
  private readonly file: string
  private ledger?: PluginRepairJobs
  private recovery: PluginRepairJobs[] = []
  private pending?: Promise<void>
  private closed = false
  constructor(private home: string, private manager: ModelPreparationManager, private plugins: PluginHost) {
    mkdirSync(home, { recursive: true }); this.file = join(home, 'jobs.json')
    if (existsSync(this.file)) {
      this.records = JSON.parse(readFileSync(this.file, 'utf8')) as ModelJobRepair[]
      if (!Array.isArray(this.records) || this.records.length > 128) throw new Error('Invalid model repair ledger')
      for (const r of this.records) if (live(r)) { this.recovery.push(new PluginRepairJobs(join(home, `${r.jobId}.json`))); r.state = 'interrupted'; r.error = 'App restarted; no automatic replay. Inspect current plugin and job before continuing.' }
      this.save()
    }
    plugins.attachJobRepairEvidence(digest => this.records.filter(r => this.identity(r).packageDigest === digest).slice(-3).map(r => ({ ...r.diagnosis, repairState: r.state, candidateId: r.candidateId, retryJobId: r.retryJobId, verification: r.verification })))
  }
  get busy() { return this.recovery.length > 0 || this.records.some(live) }
  list(taskId: string) { this.manager.context(taskId); return structuredClone(this.records.filter(r => r.taskId === taskId)) }
  private identity(r: ModelJobRepair) { const value = parsePluginExecutionIdentity(r.diagnosis.evidence.PLUGIN_RUNTIME); if (!value?.packageDigest || !value.environmentDigest) throw new Error('Managed runtime evidence is required'); return value }
  private save() { const tmp = `${this.file}.${randomUUID()}.tmp`; writeFileSync(tmp, JSON.stringify(this.records), { mode: 0o600 }); renameSync(tmp, this.file) }
  private update(r: ModelJobRepair, patch: Partial<ModelJobRepair>) { Object.assign(r, patch, { updatedAt: new Date().toISOString() }); this.save() }
  async start(taskId: string, jobId: string) {
    const prior = this.records.find(r => r.taskId === taskId && r.jobId === jobId)
    if (prior) return structuredClone(prior)
    if (this.closed || this.busy || this.records.length >= 128) throw new Error('A repair is active or repair history is full')
    const diagnosis = await this.manager.diagnosis(taskId, jobId)
    if (diagnosis.taskStatus !== 'DRAFT') throw new Error('作业修复仅允许在任务草稿阶段进行')
    if (diagnosis.job.status !== 'FAILED') throw new Error('Only failed jobs can be repaired')
    const identity = parsePluginExecutionIdentity(diagnosis.evidence.PLUGIN_RUNTIME)
    if (!identity?.packageDigest || !identity.environmentDigest) throw new Error('旧作业缺少受管插件证据，请重新执行以收集证据')
    if (!this.plugins.isCurrentIcepakRuntime(identity)) throw new Error('失败作业的插件或环境已变化，请先使用当前版本重新执行')
    const status = this.plugins.status(), context = this.plugins.repairContext(identity.packageDigest!)
    if (!status.automaticUpdates || !context.application.engineeringConfigured) throw new Error('请先在插件设置开启更新并配置 Windows 工程验证样例；当前未启动修复')
    if (status.repairJobs.jobs.some(j => ['running', 'dispatching', 'stopping'].includes(j.state))) throw new Error('请等待当前插件修复会话结束')
    // Recheck after IO to prevent two concurrent admissions.
    if (this.closed || this.busy) throw new Error('A repair is already active or service is closed')
    const now = new Date().toISOString()
    const record: ModelJobRepair = { taskId, jobId, diagnosis, excludedCandidates: status.repairCandidates.candidates.map(c => c.id), state: 'generating', createdAt: now, updatedAt: now }
    this.ledger = new PluginRepairJobs(join(this.home, `${jobId}.json`))
    this.records.push(record); this.save(); return structuredClone(record)
  }
  tick(transport: RepairJobTransport): Promise<void> {
    if (this.pending) return this.pending
    const work = this.advance(transport)
    this.pending = work; void work.finally(() => { if (this.pending === work) this.pending = undefined }).catch(() => {})
    return work
  }
  private async advance(transport: RepairJobTransport) {
    while (this.recovery.length) { await this.recovery[0].stopActive(transport); if (this.recovery[0].status().jobs.some(j => ['running', 'dispatching', 'stopping'].includes(j.state))) return; this.recovery.shift() }
    const record = this.records.find(live)
    if (!record || this.closed) return
    try {
      const base = this.identity(record)
      if (record.state === 'generating') {
        await this.ledger!.reconcile(() => ({ enabled: true, targets: [{ basePackageDigest: base.packageDigest!, environmentDigest: base.environmentDigest! }], candidates: this.plugins.status().repairCandidates.candidates.filter(c => !record.excludedCandidates?.includes(c.id)) }), transport)
        const job = this.ledger!.status().jobs[0]
        if (!job) throw new Error(this.ledger!.status().error ?? 'Repair was not dispatched')
        if (['failed', 'timed-out', 'cancelled', 'interrupted'].includes(job.state)) throw new Error(job.error ?? `Repair ${job.state}`)
        if (job.state !== 'candidate-ready') return
        this.update(record, { state: 'applying', candidateId: job.candidateId })
      }
      if (record.state === 'applying') {
        await this.plugins.applyRepairCandidate(record.candidateId!)
        const candidate = this.plugins.status().repairCandidates.candidates.find(c => c.id === record.candidateId)!
        this.update(record, { candidateDigest: candidate.packageDigest })
        const runtime = { ...base, packageDigest: candidate.packageDigest, pluginVersion: candidate.version }
        if (!this.plugins.isCurrentIcepakRuntime(runtime)) throw new Error('Validated repair is not the current runtime')
        // Persist before replay: an uncertain crash is never automatically retried.
        this.update(record, { state: 'replaying' })
        const retry = this.manager.retryRepair(record.taskId, record.jobId, runtime)
        this.update(record, { retryJobId: retry.id })
      }
      if (record.state === 'replaying') {
        const verification = await this.manager.diagnosis(record.taskId, record.retryJobId!)
        const retry = verification.job
        if (['QUEUED', 'RUNNING'].includes(retry.status)) return
        if (retry.status !== 'SUCCEEDED') throw new Error(`修复后重试失败：${retry.error?.message ?? retry.status}`)
        const replayRuntime = parsePluginExecutionIdentity(verification.evidence.PLUGIN_RUNTIME)
        if (!replayRuntime || replayRuntime.packageDigest !== record.candidateDigest || replayRuntime.environmentDigest !== base.environmentDigest) throw new Error('重试作业执行身份与修复候选不一致')
        this.update(record, { state: 'succeeded', verification })
      }
    } catch (error) {
      let detail = error instanceof Error ? error.message : String(error)
      const active = this.plugins.status().active['icepak-pyaedt']
      if (record.candidateDigest && active?.current === record.candidateDigest && active.previous === this.identity(record).packageDigest) {
        try { await this.plugins.rollback('icepak-pyaedt'); record.rolledBack = true }
        catch (rollbackError) { detail += `; rollback pending: ${String(rollbackError)}` }
      }
      this.update(record, { state: 'failed', error: detail.slice(0, 2000) })
    }
  }
  async suspend(transport: RepairJobTransport) {
    await this.pending
    for (const ledger of this.recovery) await ledger.stopActive(transport)
    await this.ledger?.stopActive(transport)
    for (const r of this.records.filter(live)) this.update(r, { state: 'interrupted', error: 'DSH stopped; inspect the retry job and current plugin. No automatic replay.' })
  }
  async close(transport: RepairJobTransport) { this.closed = true; await this.suspend(transport) }
}
