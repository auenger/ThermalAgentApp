import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectModelJobRepairReadiness } from '../apps/core/dist/model-job-repair-readiness.js'

function fixture() {
  const identity = { pluginId: 'icepak-pyaedt', pluginVersion: '0.3.2', packageDigest: 'a'.repeat(64), environmentDigest: 'b'.repeat(64) }
  const diagnosis = { taskStatus: 'DRAFT', job: { status: 'FAILED', kind: 'INSPECT' }, evidence: { PLUGIN_RUNTIME: identity } }
  const state = { automaticUpdates: true, held: {}, repairJobs: { jobs: [] }, runtimes: [{ id: 'icepak-pyaedt', busy: false, engineeringValidation: { configured: true } }] }
  const deps = { platform: 'win32', dsh: { phase: 'ready' }, manager: { busy: false, diagnosis: async () => diagnosis },
    repairs: { busy: false, list: () => [] }, plugins: { status: () => state, isCurrentIcepakRuntime: () => true } }
  return { deps, diagnosis, state }
}
test('readiness reports prerequisites without dispatching model or engineering actions', async () => {
  const { deps } = fixture()
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.equal(result.canStart, true)
  assert.equal(result.checks.every(check => check.passed), true)
  assert.ok(result.warnings.some(value => value.includes('未发送模型请求')))
})
test('missing policy, stale evidence, unavailable DSH and non-Windows all remain visible', async () => {
  const { deps, state } = fixture()
  deps.platform = 'darwin'; deps.dsh.phase = 'failed'; deps.plugins.isCurrentIcepakRuntime = () => false
  state.automaticUpdates = false; state.runtimes[0].engineeringValidation.configured = false
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.equal(result.canStart, false)
  assert.deepEqual(result.checks.filter(item => !item.passed).map(item => item.id), ['windows', 'dsh-ready', 'current-runtime', 'updates-enabled', 'engineering-validation'])
})
test('existing repairs and busy work prevent a duplicate start without hiding prior state', async () => {
  const { deps } = fixture()
  deps.repairs.busy = true; deps.repairs.list = () => [{ jobId: 'job', state: 'replaying', retryJobId: 'retry' }]
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.equal(result.canStart, false)
  assert.equal(result.existingRepair.retryJobId, 'retry')
  assert.equal(result.checks.find(item => item.id === 'not-already-requested').passed, false)
})
test('wrong task phase, unsupported job and missing runtime evidence cannot be admitted', async () => {
  const { deps, diagnosis } = fixture()
  diagnosis.taskStatus = 'COMPLETED'; diagnosis.job.kind = 'SOLVE'; diagnosis.evidence = {}
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  for (const id of ['draft-task', 'failed-job', 'runtime-evidence', 'current-runtime']) assert.equal(result.checks.find(item => item.id === id).passed, false)
  assert.equal(result.canStart, false)
})

test('changed package or environment exposes both identities and a rebuild path instead of retrying old validation', async () => {
  const { deps, state, diagnosis } = fixture()
  deps.plugins.isCurrentIcepakRuntime = () => false
  state.active = { 'icepak-pyaedt': { current: 'c'.repeat(64) } }
  state.revisions = [{ digest: 'c'.repeat(64), manifest: { version: '0.3.7' } }]
  state.runtimes[0].environment = { platform: 'win32', architecture: 'x64', versions: { python: '3.11', 'engineering-validation': 'new-policy' } }
  diagnosis.job.kind = 'VALIDATE'
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.deepEqual(result.runtimeComparison.differences, ['plugin-changed', 'environment-changed'])
  assert.equal(result.runtimeComparison.original.packageDigest, 'a'.repeat(64))
  assert.equal(result.runtimeComparison.current.packageDigest, 'c'.repeat(64))
  assert.ok(result.recovery.operations.includes('model.inspect'))
  assert.ok(result.recovery.operations.indexOf('model.prepare') < result.recovery.operations.indexOf('model.validate'))
  assert.match(result.recovery.instruction, /沿用旧插件身份/)
  assert.equal(result.canStart, false)
})
test('a pending runtime scan is distinguished from a changed package', async () => {
  const { deps, state } = fixture()
  deps.plugins.isCurrentIcepakRuntime = () => false
  state.runtimes[0].phase = 'checking'
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.deepEqual(result.runtimeComparison.differences, ['runtime-not-ready'])
  assert.deepEqual(result.recovery.operations, ['plugin.status', 'plugin.reconcile', 'repair.preflight'])
})

test('prerequisite failures give DSH task-scoped actions in dependency order, including frozen configuration migration', async () => {
  const { deps, state, diagnosis } = fixture()
  diagnosis.job.kind = 'VALIDATE'; diagnosis.job.preparationId = 'preparation'; diagnosis.job.input = {}
  diagnosis.inputIdentity = { spec: { aedtVersion: '2024.2' } }
  deps.plugins.isCurrentIcepakRuntime = () => false
  state.active = { 'icepak-pyaedt': { current: 'c'.repeat(64) } }
  state.revisions = [{ digest: 'c'.repeat(64), manifest: { version: '0.3.9' } }]
  state.runtimes[0].environment = { platform: 'win32', architecture: 'x64', versions: { python: '3.11' } }
  state.automaticUpdates = false; state.held['icepak-pyaedt'] = 'old'; state.runtimes[0].engineeringValidation.configured = false
  const result = await inspectModelJobRepairReadiness('task', 'job', deps)
  assert.equal(result.resolution.mode, 'agent-managed')
  const steps = result.resolution.steps
  const rebuild = steps.find(step => step.condition === 'refresh-task-evidence')
  assert.ok(rebuild.operations.includes('model.rebase-spec'))
  assert.equal(rebuild.input.sourceJobId, 'job')
  assert.equal(rebuild.input.version, '2024.2')
  assert.ok(steps.indexOf(steps.find(step => step.condition === 'engineering-validation')) < steps.indexOf(rebuild))
  assert.ok(steps.indexOf(steps.find(step => step.condition === 'updates-enabled')) < steps.indexOf(rebuild))
  assert.deepEqual(steps.find(step => step.condition === 'updates-enabled').input, { automaticUpdates: true })
  assert.match(result.resolution.completion, /新失败 job.id/)
})
