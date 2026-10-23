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
  const state = { candidates: [], active: { current: base }, retryStatus: 'RUNNING', retryCalls: 0, rolledBack: false, configured: true, updates: true }
  const original = { id: 'original', taskId: 'task', status: 'FAILED', kind: 'INSPECT', input: { version: '2024.2' } }
  const manager = { context: () => ({}), diagnosis: async (_task, id) => ({ taskStatus: 'DRAFT', job: id === 'original' ? original : { id, status: state.retryStatus, error: { message: 'still incorrect' } }, evidence: { PLUGIN_RUNTIME: id === 'original' ? identity : { ...identity, packageDigest: repaired, pluginVersion: '1.0.1' }, FAILURE_EVIDENCE: { details: { expectedVersion: '2024.2', actualVersion: '2024 R2' } } } }),
    retryRepair: (_task, id, runtime) => { assert.equal(id, 'original'); assert.equal(runtime.packageDigest, repaired); state.retryCalls++; return { id: 'retry' } } }
  const plugins = { attachJobRepairEvidence: fn => { state.evidence = fn }, isCurrentIcepakRuntime: runtime => runtime.packageDigest === state.active.current,
    status: () => ({ automaticUpdates: state.updates, repairJobs: { jobs: [] }, repairCandidates: { candidates: state.candidates }, active: { 'icepak-pyaedt': state.active } }),
    repairContext: () => ({ application: { engineeringConfigured: state.configured } }),
    applyRepairCandidate: async id => { assert.equal(id, candidateId); state.active = { current: repaired, previous: base } },
    rollback: async () => { state.active = { current: base }; state.rolledBack = true } }
  const service = new ModelJobRepairs(home, manager, plugins)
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
