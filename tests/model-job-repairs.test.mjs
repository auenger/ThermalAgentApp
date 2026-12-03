import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ModelJobRepairs } from '../apps/core/dist/model-job-repairs.js'
const base = 'a'.repeat(64), env = 'b'.repeat(64), repaired = 'c'.repeat(64), candidateId = 'd'.repeat(64)
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'job repair ')); t.after(() => rmSync(home, { recursive: true, force: true }))
  const identity = { pluginId: 'icepak-pyaedt', pluginVersion: '1.0.0', packageDigest: base, environmentDigest: env }
  const state = { ready: true, candidates: [], active: { current: base }, retryStatus: 'RUNNING', retryCalls: 0, rolledBack: false, configured: true, updates: true }
  const original = { id: 'original', taskId: 'task', status: 'FAILED', kind: 'INSPECT', input: { version: '2024.2' } }
  const manager = { context: () => ({}), diagnosis: async (_task, id) => ({ taskStatus: 'DRAFT', job: id === 'original' ? original : { id, status: state.retryStatus, error: { message: 'still incorrect' } }, evidence: { PLUGIN_RUNTIME: id === 'original' ? identity : { ...identity, packageDigest: repaired, pluginVersion: '1.0.1' }, FAILURE_EVIDENCE: { details: { expectedVersion: '2024.2', actualVersion: '2024 R2' } } } }),
    retryRepair: (_task, id, runtime) => { assert.equal(id, 'original'); assert.equal(runtime.packageDigest, repaired); state.retryCalls++; return { id: 'retry' } } }
  const plugins = { attachJobRepairEvidence: fn => { state.evidence = fn }, isCurrentIcepakRuntime: runtime => runtime.packageDigest === state.active.current,
    status: () => ({ automaticUpdates: state.updates, repairJobs: { jobs: [] }, repairCandidates: { candidates: state.candidates }, active: { 'icepak-pyaedt': state.active } }),
    repairContext: () => ({ application: { engineeringConfigured: state.configured } }),
    applyRepairCandidate: async id => { assert.equal(id, candidateId); state.active = { current: repaired, previous: base } },
    rollback: async () => { state.active = { current: base }; state.rolledBack = true } }
  const service = new ModelJobRepairs(home, manager, plugins)
  service.setRuntimeAvailability(() => state.ready)
  const transport = { dispatch: async () => {}, stop: async () => {} }
  const propose = () => { state.candidates.push({ id: candidateId, basePackageDigest: base, environmentDigest: env, packageDigest: repaired, version: '1.0.1' }) }
  return { home, state, service, manager, plugins, transport, propose }
}
test('admitted repair exposes host evidence, replays once, and retains reusable success lineage', async t => {
  const f = fixture(t)
  await f.service.start('task', 'original')
  assert.equal(f.state.evidence(base)[0].evidence.FAILURE_EVIDENCE.details.actualVersion, '2024 R2')
  await f.service.tick(f.transport); f.propose(); await f.service.tick(f.transport)
  assert.equal(f.state.retryCalls, 1)
  await f.service.start('task', 'original'); await f.service.tick(f.transport)
  assert.equal(f.state.retryCalls, 1)
  f.state.retryStatus = 'SUCCEEDED'; await f.service.tick(f.transport)
  const record = f.service.list('task')[0]
  assert.equal(record.state, 'succeeded'); assert.equal(record.retryJobId, 'retry'); assert.equal(record.candidateId, candidateId)
})
test('failed replay rolls back the exact applied candidate and retains the failed attempt', async t => {
  const f = fixture(t); await f.service.start('task', 'original'); await f.service.tick(f.transport)
  f.propose(); await f.service.tick(f.transport); f.state.retryStatus = 'FAILED'; await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'failed'); assert.equal(f.state.rolledBack, true); assert.equal(f.state.retryCalls, 1)
})
test('missing validation policy blocks admission before a model or engineering call', async t => {
  const f = fixture(t); f.state.configured = false
  await assert.rejects(f.service.start('task', 'original'), /工程验证/)
  assert.equal(f.service.list('task').length, 0)
})
test('restarting during replay records interruption without repeating the operation', async t => {
  const f = fixture(t); await f.service.start('task', 'original'); await f.service.tick(f.transport)
  f.propose(); await f.service.tick(f.transport)
  const restored = new ModelJobRepairs(f.home, f.manager, f.plugins)
  assert.equal(restored.list('task')[0].state, 'interrupted'); await restored.tick(f.transport)
  assert.equal(f.state.retryCalls, 1)
})
test('a changed active plugin blocks repair of stale job evidence', async t => {
  const f = fixture(t); f.state.active.current = repaired
  await assert.rejects(f.service.start('task', 'original'), /已变化/)
})

test('unrelated pre-existing candidates cannot satisfy a newly admitted repair', async t => {
  const f = fixture(t); f.propose()
  await f.service.start('task', 'original'); await f.service.tick(f.transport); await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'generating'); assert.equal(f.state.retryCalls, 0)
  await f.service.close(f.transport)
})
test('application rejection never executes the original engineering job', async t => {
  const f = fixture(t); f.plugins.applyRepairCandidate = async () => { throw Error('engineering validation failed') }
  await f.service.start('task', 'original'); await f.service.tick(f.transport); f.propose(); await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'failed'); assert.equal(f.state.retryCalls, 0)
  assert.equal(f.state.active.current, base)
})
test('an unrelated current version is never rolled back after a failed replay', async t => {
  const f = fixture(t); await f.service.start('task', 'original'); await f.service.tick(f.transport)
  f.propose(); await f.service.tick(f.transport); f.state.active.current = 'e'.repeat(64); f.state.retryStatus = 'FAILED'
  await f.service.tick(f.transport); assert.equal(f.state.rolledBack, false)
})


test('repair admission rejects unavailable DSH and rechecks readiness after diagnosis IO', async t => {
  const f = fixture(t)
  f.state.ready = false
  await assert.rejects(f.service.start('task', 'original'), /DSH/)
  assert.equal(f.service.list('task').length, 0)
  f.state.ready = true
  const diagnosis = f.manager.diagnosis
  f.manager.diagnosis = async (...args) => { const result = await diagnosis(...args); f.state.ready = false; return result }
  await assert.rejects(f.service.start('task', 'original'), /DSH/)
  assert.equal(f.service.list('task').length, 0)
})

test('DSH loss during candidate generation persists interruption before late dispatch completes', async t => {
  const f = fixture(t)
  let dispatched, finish
  const entered = new Promise(resolve => { dispatched = resolve })
  f.transport.dispatch = () => { dispatched(); return new Promise(resolve => { finish = resolve }) }
  await f.service.start('task', 'original')
  const tick = f.service.tick(f.transport)
  await entered
  f.service.interrupt('DSH failed; no automatic replay')
  assert.equal(f.service.list('task')[0].state, 'interrupted')
  finish(); await tick
  f.propose(); await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'interrupted')
  assert.equal(f.state.retryCalls, 0)
  assert.equal(f.service.busy, false)
})

test('DSH loss during candidate validation never replays or rolls back a late activation', async t => {
  const f = fixture(t)
  let entered, finish
  const applying = new Promise(resolve => { entered = resolve })
  f.plugins.applyRepairCandidate = async () => {
    entered(); await new Promise(resolve => { finish = resolve })
    f.state.active = { current: repaired, previous: base }
  }
  await f.service.start('task', 'original'); await f.service.tick(f.transport); f.propose()
  const tick = f.service.tick(f.transport)
  await applying
  f.service.interrupt('DSH exited during validation')
  finish(); await tick; await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'interrupted')
  assert.equal(f.state.active.current, repaired)
  assert.equal(f.state.retryCalls, 0)
  assert.equal(f.state.rolledBack, false)
})

test('DSH loss during replay result IO retains the retry identity without automatic rollback', async t => {
  const f = fixture(t)
  await f.service.start('task', 'original'); await f.service.tick(f.transport); f.propose(); await f.service.tick(f.transport)
  let entered, finish
  const diagnosing = new Promise(resolve => { entered = resolve })
  const diagnosis = f.manager.diagnosis
  f.manager.diagnosis = async (...args) => { entered(); await new Promise(resolve => { finish = resolve }); return diagnosis(...args) }
  const tick = f.service.tick(f.transport)
  await diagnosing
  f.service.interrupt('DSH connection lost')
  f.state.retryStatus = 'FAILED'; finish(); await tick; await f.service.tick(f.transport)
  const record = f.service.list('task')[0]
  assert.equal(record.state, 'interrupted'); assert.equal(record.retryJobId, 'retry')
  assert.equal(f.state.retryCalls, 1); assert.equal(f.state.rolledBack, false)
})

test('generation timeout has a terminal model repair state even when DSH cancellation is unreachable', async t => {
  const f = fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  await f.service.start('task', 'original'); await f.service.tick(f.transport)
  f.transport.stop = async () => { throw new Error('DSH cancellation unreachable') }
  t.mock.timers.tick(300_001)
  await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'failed')
  assert.match(f.service.list('task')[0].error, /unreachable/)
  assert.equal(f.state.retryCalls, 0)
  assert.equal(f.service.busy, true, 'new admission waits for old session cancellation')
  f.transport.stop = async () => {}
  await f.service.tick(f.transport)
  assert.equal(f.service.busy, false)
})

test('provider failure while DSH remains ready becomes persisted failure without candidate apply or replay', async t => {
  const f = fixture(t)
  f.transport.status = async () => ({ state: 'failed', error: 'DSH model turn failed: AUTHENTICATION; HTTP 401' })
  await f.service.start('task', 'original'); await f.service.tick(f.transport); await f.service.tick(f.transport)
  const record = f.service.list('task')[0]
  assert.equal(record.state, 'failed'); assert.match(record.error, /AUTHENTICATION.*401/)
  assert.equal(f.state.ready, true); assert.equal(f.state.retryCalls, 0); assert.equal(f.state.rolledBack, false)
  const audit = f.service.readAudit('task', 'original')
  assert.match(audit.jobs[0].error, /AUTHENTICATION.*401/)
  assert.equal(audit.jobs[0].state, 'failed')
  await f.service.tick(f.transport); assert.equal(f.service.busy, false)
})

test('a lost repair status connection fails generation and waits for cancellation before releasing admission', async t => {
  const f = fixture(t)
  f.transport.status = async () => { throw new Error('DSH repair control disconnected') }
  await f.service.start('task', 'original'); await f.service.tick(f.transport); await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'failed')
  assert.match(f.service.list('task')[0].error, /disconnected/)
  assert.equal(f.service.busy, true); assert.equal(f.state.retryCalls, 0)
  await f.service.tick(f.transport)
  assert.equal(f.service.busy, false)
})

test('provider failure evidence is retained when ending that session also fails', async t => {
  const f = fixture(t)
  f.transport.status = async () => ({ state: 'failed', error: 'DSH model turn failed: RATE_LIMIT; HTTP 429' })
  f.transport.stop = async () => { throw new Error('DSH cancellation unreachable') }
  await f.service.start('task', 'original'); await f.service.tick(f.transport); await f.service.tick(f.transport)
  const record = f.service.list('task')[0]
  assert.equal(record.state, 'failed')
  assert.match(record.error, /RATE_LIMIT.*429.*cancellation unreachable/)
  assert.equal(f.service.busy, true); assert.equal(f.state.retryCalls, 0)
  assert.match(f.service.readAudit('task', 'original').jobs[0].error, /RATE_LIMIT.*429/)
  f.transport.stop = async () => {}; await f.service.tick(f.transport)
  assert.equal(f.service.busy, false)
})

test('audit reads retain session/request identities without changing a live ledger', async t => {
  const f = fixture(t)
  const { readFileSync } = await import('node:fs')
  await f.service.start('task', 'original'); await f.service.tick(f.transport)
  const path = join(f.home, 'original.json'), before = readFileSync(path, 'utf8')
  const audit = f.service.readAudit('task', 'original')
  assert.equal(audit.jobs[0].state, 'running')
  assert.match(audit.jobs[0].sessionId, /^session-/)
  assert.match(audit.jobs[0].requestId, /^repair-/)
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.throws(() => f.service.readAudit('foreign-task', 'original'), /not found/)
  await f.service.close(f.transport)
})

test('a real DSH child exit interrupts admitted work and blocks new admission without replay', async t => {
  const f = fixture(t)
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const { DshRuntime } = await import('../apps/core/dist/dsh-runtime.js')
  const { PluginRepairJobs } = await import('../apps/core/dist/plugin-repair-jobs.js')
  const pluginDir = join(f.home, 'fixture-plugin'), trigger = join(pluginDir, 'exit')
  mkdirSync(pluginDir)
  writeFileSync(join(pluginDir, 'index.js'), '')
  writeFileSync(join(pluginDir, 'bin.js'), '')
  writeFileSync(join(pluginDir, 'launcher.mjs'), `import { existsSync } from 'node:fs';
process.send({type:'thermal-dsh-ready',protocol:1,url:'http://127.0.0.1:'+process.argv[3]+'/?token=fixture'});
setInterval(()=>{if(existsSync(${JSON.stringify(trigger)}))process.exit(1)},10);`)
  const old = { cli: process.env.THERMAL_AGENT_DSH_CLI, plugin: process.env.THERMAL_AGENT_DSH_PLUGIN }
  process.env.THERMAL_AGENT_DSH_CLI = join(pluginDir, 'bin.js')
  process.env.THERMAL_AGENT_DSH_PLUGIN = join(pluginDir, 'index.js')
  t.after(() => {
    if (old.cli === undefined) delete process.env.THERMAL_AGENT_DSH_CLI; else process.env.THERMAL_AGENT_DSH_CLI = old.cli
    if (old.plugin === undefined) delete process.env.THERMAL_AGENT_DSH_PLUGIN; else process.env.THERMAL_AGENT_DSH_PLUGIN = old.plugin
  })
  f.plugins.repairJobs = new PluginRepairJobs(join(f.home, 'auto-repair-jobs.json'))
  const runtime = new DshRuntime(join(f.home, 'runtime'), {}, {}, 'node-test', f.plugins, undefined, f.service, f.manager)
  t.after(() => runtime.close())
  await assert.rejects(f.service.start('task', 'original'), /DSH/)
  await runtime.start()
  const waitFor = async predicate => {
    const deadline = Date.now() + 5000
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(predicate(), 'DSH state transition did not settle')
  }
  await waitFor(() => runtime.getStatus().phase === 'ready')
  await f.service.start('task', 'original'); await f.service.tick(f.transport)
  writeFileSync(trigger, '')
  await waitFor(() => runtime.getStatus().phase === 'failed')
  assert.equal(f.service.list('task')[0].state, 'interrupted')
  assert.equal(f.state.retryCalls, 0); assert.equal(f.state.rolledBack, false)
  await assert.rejects(f.service.start('task', 'new-job'), /DSH/)
  await runtime.close()
  assert.equal(f.service.busy, false)
})

test('task cancellation interrupts only its own repair and prevents later candidate replay', async t => {
  const f = fixture(t)
  await f.service.start('task', 'original'); await f.service.tick(f.transport)
  f.service.interruptTask('other-task', 'unrelated cancellation')
  assert.equal(f.service.list('task')[0].state, 'generating')
  f.service.interruptTask('task', 'Task cancelled')
  f.propose(); await f.service.tick(f.transport)
  assert.equal(f.service.list('task')[0].state, 'interrupted')
  assert.equal(f.state.retryCalls, 0)
})
