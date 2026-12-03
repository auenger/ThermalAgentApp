import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_OPERATIONS, resolveAppOperation } from './app-operation-catalog.js'

export type AppResourceKind = 'operation' | 'task' | 'model-job' | 'repair' | 'attempt' | 'script-run' | 'iteration' | 'parameter-plan'
export interface AppResource { kind: AppResourceKind; taskId?: string; id: string }
export interface AppObservation { terminal: boolean; status: string; detail?: unknown }
export interface AppCommandInput {
  operation: string; requestId: string; params?: Record<string, unknown>; query?: Record<string, unknown>
  body?: unknown; filePath?: string; objective?: string
}
export interface AppCommand {
  id: string; sessionId: string; requestId: string; fingerprint: string; operation: string
  taskId?: string
  objective?: string
  continuationCancelled?: boolean
  state: 'running' | 'succeeded' | 'failed' | 'interrupted'; createdAt: string; updatedAt: string
  httpStatus?: number; result?: unknown; error?: string; resource?: AppResource
}
export interface AppWatch {
  id: string; sessionId: string; resource: AppResource; objective: string
  state: 'waiting' | 'delivering' | 'delivered' | 'cancelled'; createdAt: string; deadline: string
  observation?: AppObservation; error?: string; nextDeliveryAt?: number
}
export interface AppCommandResponse { status: number; body: unknown }
const KINDS: AppResourceKind[] = ['operation', 'task', 'model-job', 'repair', 'attempt', 'script-run', 'iteration', 'parameter-plan']
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object'
  ? `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}` : JSON.stringify(value) ?? 'null'

/** Durable command admission and host-side waiting. No model calls while jobs run. */
export class AgentAppOperations {
  private readonly file: string
  private commands: AppCommand[] = []
  private watches: AppWatch[] = []
  private readonly pending = new Map<string, Promise<void>>()
  private pumping?: Promise<void>
  private closed = false
  constructor(home: string, private readonly dispatch: (input: AppCommandInput, commandId: string) => Promise<AppCommandResponse>,
    private readonly observe: (resource: AppResource) => Promise<AppObservation> | AppObservation) {
    mkdirSync(home, { recursive: true })
    this.file = join(home, 'operations.json')
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'))
      if (saved.schemaVersion !== 1 || !Array.isArray(saved.commands) || !Array.isArray(saved.watches) || saved.commands.length > 4096 || saved.watches.length > 4096) throw new Error('Invalid Agent operation ledger')
      this.commands = saved.commands; this.watches = saved.watches
      for (const command of this.commands) if (command.state === 'running') {
        command.state = 'interrupted'; command.error = 'App restarted during dispatch; inspect current task/jobs before creating a new command. This request will not be replayed.'
      }
      // Delivery is retried with the same watch ID; DSH deduplicates its prompt request ID.
      for (const watch of this.watches) if (watch.state === 'delivering') watch.state = 'waiting'
      this.save()
    }
  }
  private save() {
    const tmp = `${this.file}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, commands: this.commands, watches: this.watches }), { mode: 0o600 })
    renameSync(tmp, this.file)
  }
  catalog(query = '') {
    return { mode: 'agent-driven', operations: APP_OPERATIONS.filter(item => !query || `${item.id} ${item.description}`.toLowerCase().includes(query.toLowerCase())),
      contract: { execute: 'operation + unique requestId + params + query + body; file operations use filePath. Retry the same requestId only for the same input.',
        completion: 'state=succeeded means the API accepted/completed its command; inspect resource and watch for the actual engineering job result.',
        continuation: 'Long commands and returned engineering jobs automatically register a watch for the calling DSH session. End the turn while waiting; Core wakes this session on completion. Do not poll with repeated model turns.',
        recovery: 'On interrupted/unknown outcomes inspect live jobs first. Never repeat a non-idempotent command merely because a response was lost.' } }
  }
  list(sessionId?: string) { return structuredClone({ commands: this.commands.filter(item => !sessionId || item.sessionId === sessionId).map(({ result: _result, ...summary }) => summary), watches: this.watches.filter(item => !sessionId || item.sessionId === sessionId) }) }
  getCommand(id: string, sessionId?: string) {
    const command = this.commands.find(item => item.id === id && (!sessionId || item.sessionId === sessionId))
    if (!command) throw new Error('Command not found')
    return structuredClone(command)
  }
  async execute(input: AppCommandInput, sessionId: string): Promise<{ command: AppCommand; watch?: AppWatch }> {
    if (this.closed) throw new Error('Agent operations are closed')
    this.validSession(sessionId)
    if (input.objective !== undefined && (typeof input.objective !== 'string' || !input.objective.trim() || input.objective.length > 2000)) throw new Error('Invalid command objective')
    if (!/^[a-zA-Z0-9_-]{8,100}$/u.test(input.requestId)) throw new Error('requestId must contain 8–100 letters, digits, underscores or hyphens')
    resolveAppOperation(input.operation, input.params, input.query)
    const fingerprint = createHash('sha256').update(canonical(input)).digest('hex')
    let command = this.commands.find(item => item.sessionId === sessionId && item.requestId === input.requestId)
    if (command) {
      if (command.fingerprint !== fingerprint) throw new Error('This requestId was already used with different input')
    } else {
      if (this.commands.length >= 4096) throw new Error('Agent command history is full')
      const now = new Date().toISOString()
      command = { id: randomUUID(), sessionId, requestId: input.requestId, fingerprint, operation: input.operation,
        ...(typeof input.params?.taskId === 'string' ? { taskId: input.params.taskId } : {}), ...(input.objective ? { objective: input.objective } : {}), state: 'running', createdAt: now, updatedAt: now }
      this.commands.push(command); this.save() // Commit intent before any side effect.
      const admitted = command
      const work = (async () => {
        try {
          const response = await this.dispatch(input, admitted.id)
          Object.assign(admitted, { httpStatus: response.status, result: response.body,
            state: response.status >= 200 && response.status < 300 ? 'succeeded' : 'failed',
            resource: this.resource(input, response.body) })
        } catch (error) {
          admitted.state = 'interrupted'
          admitted.error = `Dispatch outcome requires reconciliation: ${error instanceof Error ? error.message : String(error)}`
        }
        admitted.updatedAt = new Date().toISOString(); this.save()
      })()
      this.pending.set(command.id, work)
      void work.finally(() => this.pending.delete(admitted.id))
    }
    const work = this.pending.get(command.id)
    if (work) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, 250) })])
      if (timer) clearTimeout(timer)
    }
    const needsWatch = !command.continuationCancelled && (command.state === 'running' || command.state === 'succeeded' && !!command.resource)
    const watch = needsWatch ? this.watches.find(item => item.sessionId === sessionId && item.resource.kind === 'operation' && item.resource.id === command!.id)
      ?? this.watch({ kind: 'operation', id: command.id }, sessionId, command.objective ?? `继续完成 ${command.operation} 所属任务；先核对实际结果，再决定下一步。`) : undefined
    return structuredClone({ command, ...(watch ? { watch } : {}) })
  }
  private resource(input: AppCommandInput, result: unknown): AppResource | undefined {
    if (input.operation === 'iteration.plan') return
    const data = object(result), params = input.params ?? {}
    const taskId = params.taskId ?? object(data.task).id ?? object(data.job).taskId ?? object(data.run).taskId
    if (typeof taskId !== 'string') return
    if (input.operation === 'dispatch.start') return { kind: 'task', taskId, id: taskId }
    const executionTaskId = object(data.plan).executionTaskId
    if (input.operation === 'parameters.execute' && typeof executionTaskId === 'string') return { kind: 'task', taskId: executionTaskId, id: executionTaskId }
    for (const [key, kind] of [['job', 'model-job'], ['repair', 'repair'], ['attempt', 'attempt'], ['iteration', 'iteration'], ['plan', 'parameter-plan']] as const) {
      const item = object(data[key]), id = item.id ?? (kind === 'repair' ? item.jobId : undefined)
      if (typeof id === 'string') return { kind, taskId, id }
    }
    const run = object(data.run)
    if (input.operation === 'script.run' && typeof run.id === 'string') return { kind: 'script-run', taskId, id: run.id }
  }
  watch(resource: AppResource, sessionId: string, objective: string, timeoutMs = 24 * 60 * 60_000): AppWatch {
    if (this.closed) throw new Error('Agent operations are closed')
    this.validSession(sessionId)
    if (!KINDS.includes(resource.kind) || !/^[a-zA-Z0-9_-]{1,120}$/u.test(resource.id) || resource.kind !== 'operation' && !/^[a-f0-9-]{36}$/iu.test(resource.taskId ?? '')) throw new Error('Invalid watch resource')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 7 * 24 * 60 * 60_000 || typeof objective !== 'string' || !objective.trim() || objective.length > 2000) throw new Error('Invalid watch objective or timeout')
    if (resource.kind === 'operation' && !this.commands.some(item => item.id === resource.id && item.sessionId === sessionId)) throw new Error('Operation does not belong to this session')
    const prior = this.watches.find(item => item.sessionId === sessionId && canonical(item.resource) === canonical(resource) && ['waiting', 'delivering'].includes(item.state))
    if (prior) return structuredClone(prior)
    if (this.watches.length >= 4096) throw new Error('Agent watch history is full')
    const watch: AppWatch = { id: randomUUID(), sessionId, resource: structuredClone(resource), objective, state: 'waiting', createdAt: new Date().toISOString(), deadline: new Date(Date.now() + timeoutMs).toISOString() }
    this.watches.push(watch); this.save(); return structuredClone(watch)
  }
  cancelWatch(id: string, sessionId?: string) {
    const watch = this.watches.find(item => item.id === id && (!sessionId || item.sessionId === sessionId))
    if (!watch) throw new Error('Watch not found')
    if (watch.state !== 'delivered') { watch.state = 'cancelled'; this.save() }
    return structuredClone(watch)
  }
  cancelTaskWatches(taskId: string) {
    // Fence admissions already in flight, including commands whose HTTP response has not arrived yet.
    for (const command of this.commands) if (command.taskId === taskId || command.resource?.taskId === taskId) command.continuationCancelled = true
    for (const watch of this.watches) {
      const command = watch.resource.kind === 'operation' ? this.commands.find(item => item.id === watch.resource.id) : undefined
      if ((watch.resource.taskId === taskId || command?.taskId === taskId || command?.resource?.taskId === taskId) && ['waiting', 'delivering'].includes(watch.state)) watch.state = 'cancelled'
    }
    this.save()
  }
  private validSession(sessionId: string) { if (!/^session-[a-f0-9-]{36}$/iu.test(sessionId)) throw new Error('An App DSH session is required') }
  private async observation(resource: AppResource): Promise<AppObservation> {
    if (resource.kind !== 'operation') return this.observe(resource)
    const command = this.commands.find(item => item.id === resource.id)
    if (!command) throw new Error('Operation not found')
    if (command.state === 'running') return { terminal: false, status: 'dispatching' }
    if (command.state === 'succeeded' && command.resource) return this.observe(command.resource)
    return { terminal: true, status: command.state, detail: { commandId: command.id, httpStatus: command.httpStatus, error: command.error } }
  }
  /** One serialized host sweep. Only terminal events produce DSH turns. */
  tick(deliver: (watch: AppWatch) => Promise<void>): Promise<void> {
    if (this.pumping) return this.pumping
    const work = this.pump(deliver)
    this.pumping = work
    void work.finally(() => { if (this.pumping === work) this.pumping = undefined }).catch(() => {})
    return work
  }
  private async pump(deliver: (watch: AppWatch) => Promise<void>) {
    for (const watch of this.watches) {
      if (this.closed) return
      if (watch.state !== 'waiting' || (watch.nextDeliveryAt ?? 0) > Date.now()) continue
      try {
        const observation = watch.observation ?? (Date.now() >= Date.parse(watch.deadline)
          ? { terminal: true, status: 'watch-timeout', detail: 'Reconcile current work; timeout does not mean the engineering process stopped.' }
          : await this.observation(watch.resource))
        if (this.closed || this.watches.some(item => item.id === watch.id && item.state === 'cancelled')) continue
        if (!observation.terminal) continue
        watch.observation = observation; watch.state = 'delivering'; this.save()
        await deliver(structuredClone(watch))
        if (watch.state === 'delivering') { watch.state = 'delivered'; watch.error = undefined; this.save() }
      } catch (error) {
        if (this.watches.some(item => item.id === watch.id && item.state === 'cancelled')) continue
        watch.state = 'waiting'; watch.error = error instanceof Error ? error.message : String(error)
        watch.nextDeliveryAt = Date.now() + 5000; this.save()
      }
    }
  }
  async close() { this.closed = true; await this.pumping; await Promise.allSettled([...this.pending.values()]) }
}
