import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ArtifactStore } from '@thermal-agent/artifact-store'
import { collectModelJobRepairEvidence } from '../apps/core/dist/model-job-repair-evidence.js'
import { ModelPreparationManager } from '../apps/core/dist/model-preparations.js'

const base = 'a'.repeat(64), environmentDigest = 'b'.repeat(64), repaired = 'c'.repeat(64), candidateId = 'd'.repeat(64)
async function fixture(t, evidenceKind = 'REAL_ICEPAK') {
  const home = await mkdtemp(join(tmpdir(), 'repair evidence ')); t.after(() => rm(home, { recursive: true, force: true }))
  const artifacts = new ArtifactStore(join(home, 'artifacts'))
  const json = async (role, value) => {
    const artifact = await artifacts.putBytes(Buffer.from(JSON.stringify(value)), `${role}.json`, 'application/json')
    return { role, sha256: artifact.sha256, originalName: artifact.originalName }
  }
  const source = await artifacts.putBytes(Buffer.from('fixture source CAD'), 'source.step')
  const project = await artifacts.putBytes(Buffer.from('fixture imported AEDT'), 'Imported.aedt')
  const identity = { pluginId: 'icepak-pyaedt', pluginVersion: '1.0.0', packageDigest: base, environmentDigest }
  const input = { version: '2024.2', healing: false, sourceSha256: source.sha256 }
  const failure = { code: 'ENVIRONMENT_MISMATCH', message: 'incorrect normalized version' }
  const result = { status: 'ok', operation: 'inspect_cad', inputSha256: source.sha256,
    environment: { aedtVersion: '2024.2', platform: 'Windows', evidenceKind },
    artifacts: [{ role: 'IMPORTED_PROJECT', path: join(home, 'must-not-read-native-path.aedt') }] }
  const original = { taskStatus: 'DRAFT', job: { id: 'original', taskId: 'task', kind: 'INSPECT', status: 'FAILED', input, requestId: 'first', error: failure,
    artifacts: [await json('PLUGIN_RUNTIME', identity), await json('FAILURE_EVIDENCE', { jobId: 'original', input, status: 'FAILED', error: failure, runtime: identity })] }, evidence: {} }
  const retry = { taskStatus: 'DRAFT', job: { id: 'retry', taskId: 'task', kind: 'INSPECT', status: 'SUCCEEDED', input: structuredClone(input), requestId: 'repair-original', error: null,
    artifacts: [await json('PLUGIN_RUNTIME', { ...identity, pluginVersion: '1.0.1', packageDigest: repaired }), await json('PLUGIN_RESULT', result),
      { role: 'IMPORTED_PROJECT', sha256: project.sha256, originalName: 'Imported.aedt' }, await json('OBJECT_CATALOG', { sourceSha256: source.sha256, objects: [{ key: 'body' }] })] }, evidence: {} }
  const candidate = { id: candidateId, pluginId: identity.pluginId, version: '1.0.1', basePackageDigest: base, environmentDigest, packageDigest: repaired }
  const repair = { taskId: 'task', jobId: 'original', state: 'succeeded', diagnosis: structuredClone(original), verification: structuredClone(retry), candidateId, candidateDigest: repaired, retryJobId: 'retry' }
  const application = { candidateId, admitted: true, state: 'active', receipts: [{ packageDigest: repaired, environmentDigest, passed: true, validatedAt: '2026-10-29T01:00:00Z',
    checks: ['engineering-discovery', 'engineering-readback', 'engineering-solve-comparison', 'engineering-evidence'].map(name => ({ name, passed: true, detail: 'fixture receipt, not a real acceptance run' })) }] }
  const session = { id: 'e'.repeat(64), basePackageDigest: base, environmentDigest, candidateId, state: 'candidate-ready', sessionId: 'session-fixture', requestId: 'repair-fixture' }
  const state = { repair, original, retry, candidate, application, sessions: [session], errors: {} }
  const dependencies = {
    artifacts,
    repairs: { list: taskId => { assert.equal(taskId, 'task'); return state.repair ? [state.repair] : [] }, readAudit: () => ({ jobs: state.sessions }) },
    manager: { diagnosis: async (taskId, id) => { assert.equal(taskId, 'task'); if (state.errors[id]) throw Error(state.errors[id]); return id === 'original' ? state.original : state.retry } },
    plugins: { status: () => ({ repairCandidates: { candidates: state.candidate ? [state.candidate] : [] }, repairApplications: state.application ? [state.application] : [], runtimes: [], active: { 'icepak-pyaedt': { current: repaired, previous: base } } }) },
  }
  return { home, dependencies, state, json, artifacts, source, project, collect: () => collectModelJobRepairEvidence('task', 'original', dependencies) }
}

test('read-only export verifies archived bytes and lineage but never claims model authorship or full acceptance', async t => {
  const f = await fixture(t)
  const before = JSON.stringify(f.state)
  const output = await f.collect()
  assert.equal(output.schemaVersion, 1); assert.equal(output.purpose, 'model-job-repair-evidence')
  assert.equal(output.status, 'collected'); assert.equal(output.acceptance.evidenceKind, 'NATIVE')
  assert.equal(output.acceptance.engineeringReplayVerified, true)
  assert.equal(output.acceptance.status, 'incomplete'); assert.equal(output.acceptance.closedLoopVerified, false)
  assert.equal(output.acceptance.modelGeneration, 'unproven')
  assert.equal(output.linkedAgentJobs[0].sessionId, 'session-fixture')
  assert.ok(output.artifactChecks.every(item => item.verified))
  assert.ok(output.artifactChecks.some(item => item.sha256 === f.source.sha256))
  assert.equal(JSON.stringify(f.state), before)
  assert.match(output.acceptance.reasons.join(' '), /transcripts.*manual review/)
})

test('TEST_DOUBLE marker is rejected even with Windows result metadata and a succeeded repair', async t => {
  const f = await fixture(t, 'TEST_DOUBLE'), output = await f.collect()
  assert.equal(output.acceptance.evidenceKind, 'TEST_DOUBLE')
  assert.equal(output.acceptance.status, 'failed'); assert.equal(output.acceptance.engineeringReplayVerified, false)
})

test('corrupt artifact bytes cannot inherit successful diagnosis evidence', async t => {
  const f = await fixture(t)
  const link = f.state.retry.job.artifacts.find(item => item.role === 'PLUGIN_RESULT')
  f.state.retry.evidence.PLUGIN_RESULT = { status: 'ok', environment: { evidenceKind: 'REAL_ICEPAK', platform: 'Windows' } }
  await writeFile(f.artifacts.resolveArtifact(link.sha256), JSON.stringify(f.state.retry.evidence.PLUGIN_RESULT))
  const output = await f.collect()
  assert.equal(output.status, 'artifact-errors'); assert.equal(output.acceptance.evidenceKind, 'UNVERIFIED')
  assert.equal(output.acceptance.status, 'failed'); assert.equal(output.receipts[link.sha256], undefined)
  assert.match(output.artifactChecks.find(item => item.sha256 === link.sha256).error, /SHA256 mismatch/)
})

test('result paths are never read and missing required artifacts cannot pass', async t => {
  const f = await fixture(t)
  await writeFile(join(f.home, 'must-not-read-native-path.aedt'), 'PRIVATE_SENTINEL')
  f.state.retry.job.artifacts = f.state.retry.job.artifacts.filter(item => item.role !== 'IMPORTED_PROJECT')
  const output = await f.collect()
  assert.equal(output.acceptance.engineeringReplayVerified, false)
  assert.ok(!JSON.stringify(output).includes('PRIVATE_SENTINEL'))
  assert.equal(output.checks.find(item => item.name === 'retry-required-artifacts').passed, false)
})

test('symlinked content addressed artifacts are rejected even when the target hash matches', async t => {
  const f = await fixture(t), path = f.artifacts.resolveArtifact(f.project.sha256), outside = join(f.home, 'outside.aedt')
  await writeFile(outside, await readFile(path)); await unlink(path)
  try { await symlink(outside, path) }
  catch (error) { if (error.code === 'EPERM') { t.skip('Windows symlink privilege unavailable'); return }; throw error }
  const output = await f.collect()
  assert.equal(output.acceptance.status, 'failed')
  assert.match(output.artifactChecks.find(item => item.sha256 === f.project.sha256).error, /regular file/)
})

test('candidate or replay environment mismatch and unassociated sessions remain unverified', async t => {
  const f = await fixture(t)
  f.state.candidate.environmentDigest = 'f'.repeat(64); f.state.sessions = []
  const output = await f.collect()
  assert.equal(output.acceptance.engineeringReplayVerified, false)
  for (const name of ['candidate-lineage', 'candidate-application-receipts', 'retry-runtime-identity', 'agent-session-candidate-association']) {
    assert.equal(output.checks.find(item => item.name === name).passed, false)
  }
})

test('a failed later validation receipt cannot be hidden by an earlier passing receipt', async t => {
  const f = await fixture(t)
  f.state.application.receipts.push({ ...f.state.application.receipts[0], passed: false, validatedAt: '2026-10-29T02:00:00Z' })
  const output = await f.collect()
  assert.equal(output.checks.find(item => item.name === 'candidate-application-receipts').passed, false)
  assert.equal(output.acceptance.engineeringReplayVerified, false)
})

test('changed operation input or unrelated failure evidence cannot satisfy the replay checks', async t => {
  const f = await fixture(t)
  f.state.retry.job.input.healing = true
  const failure = await f.json('FAILURE_EVIDENCE', { jobId: 'another-job', input: f.state.original.job.input, status: 'FAILED', error: f.state.original.job.error })
  f.state.original.job.artifacts = f.state.original.job.artifacts.map(item => item.role === failure.role ? failure : item)
  const output = await f.collect()
  assert.equal(output.checks.find(item => item.name === 'original-failed-job').passed, false)
  assert.equal(output.checks.find(item => item.name === 'same-operation-retry').passed, false)
  assert.equal(output.acceptance.engineeringReplayVerified, false)
})

test('a missing repair is exported as incomplete without starting a repair or inventing a session', async t => {
  const f = await fixture(t); f.state.repair = null
  const output = await f.collect()
  assert.equal(output.repair, null); assert.equal(output.retry, null)
  assert.equal(output.acceptance.status, 'incomplete'); assert.equal(output.acceptance.engineeringReplayVerified, false)
  assert.deepEqual(output.agentRepairJobs, [])
})

test('diagnosis read failures retain the saved snapshot and prevent verified replay classification', async t => {
  const f = await fixture(t); f.state.errors.retry = 'receipt cannot be parsed'
  const output = await f.collect()
  assert.equal(output.retry.job.id, 'retry'); assert.equal(output.status, 'incomplete')
  assert.equal(output.acceptance.engineeringReplayVerified, false)
  assert.match(output.collectionErrors.join(' '), /receipt cannot be parsed/)
})

test('task ownership is checked before plugin or artifact access', async t => {
  await assert.rejects(collectModelJobRepairEvidence('foreign-task', 'job', {
    repairs: { list: () => { throw Error('task not found') } },
    manager: { diagnosis: () => { throw Error('unexpected diagnosis access') } },
    plugins: { status: () => { throw Error('unexpected plugin access') } },
  }), /task not found/)
})

async function modelFixture(t, kind) {
  const f = await fixture(t), spec = { aedtVersion: '2024.2', sourceSha256: f.source.sha256, revision: 'original spec' }
  const specLink = await f.json('MODEL_SPEC', spec)
  const input = kind === 'PREPARE' ? { draftVersion: 4 } : { preparationId: 'prepared-model' }
  for (const [label, diagnosis] of [['original', f.state.original], ['retry', f.state.retry]]) {
    Object.assign(diagnosis.job, { kind, input: structuredClone(input), inspectionId: 'inspection', preparationId: kind === 'PREPARE' ? `${label}-preparation` : 'prepared-model' })
    diagnosis.inputIdentity = { inputSha256: f.project.sha256, specSha256: specLink.sha256, spec, inspectionId: diagnosis.job.inspectionId, preparationId: diagnosis.job.preparationId }
    diagnosis.job.artifacts = diagnosis.job.artifacts.filter(item => item.role === 'PLUGIN_RUNTIME')
  }
  f.state.original.job.artifacts.push(await f.json('FAILURE_EVIDENCE', { jobId: 'original', input, status: 'FAILED', error: f.state.original.job.error }))
  const result = { status: 'ok', operation: kind === 'PREPARE' ? 'prepare_model' : 'validate_model', inputSha256: f.project.sha256, specSha256: specLink.sha256,
    environment: { aedtVersion: '2024.2', platform: 'Windows', evidenceKind: 'REAL_ICEPAK' } }
  f.state.retry.job.artifacts.push(await f.json('PLUGIN_RESULT', result))
  if (kind === 'PREPARE') f.state.retry.job.artifacts.push(specLink, await f.json('PREPARATION_EVIDENCE', result), { role: 'GENERATED_PROJECT', sha256: f.project.sha256, originalName: 'Generated.aedt' })
  else {
    const mesh = await f.artifacts.putBytes(Buffer.from('Mesh statistics: 123 tetrahedra'), 'mesh-stats.txt', 'text/plain')
    f.state.retry.job.artifacts.push(await f.json('VALIDATION_EVIDENCE', result), { role: 'MESH_STATS', sha256: mesh.sha256, originalName: mesh.originalName })
  }
  return f
}

for (const kind of ['PREPARE', 'VALIDATE']) test(`${kind} can bind the original host inputs when the failing plugin never returned a result`, async t => {
  const f = await modelFixture(t, kind), output = await f.collect()
  assert.equal(output.original.job.artifacts.some(item => item.role === 'PLUGIN_RESULT'), false)
  assert.equal(output.checks.find(item => item.name === 'retry-result-identity').passed, true)
  assert.equal(output.acceptance.engineeringReplayVerified, true)
  assert.equal(output.acceptance.status, 'incomplete')
  if (kind === 'VALIDATE') {
    const mesh = output.retry.job.artifacts.find(item => item.role === 'MESH_STATS')
    assert.equal(output.artifactChecks.find(item => item.sha256 === mesh.sha256).verified, true)
    assert.equal(output.receipts[mesh.sha256], undefined)
  }
})

test('input binding rejects a changed draft/spec even if the replay request version is unchanged', async t => {
  const f = await modelFixture(t, 'PREPARE')
  const changed = { ...f.state.retry.inputIdentity.spec, revision: 'unexpected new draft' }, link = await f.json('MODEL_SPEC', changed)
  f.state.retry.inputIdentity.spec = changed; f.state.retry.inputIdentity.specSha256 = link.sha256
  const output = await f.collect()
  assert.equal(output.checks.find(item => item.name === 'retry-result-identity').passed, false)
  assert.equal(output.acceptance.engineeringReplayVerified, false)
})

test('diagnosis binds a preparation job to its recorded preparation and inspection, never the latest draft', async t => {
  const f = await modelFixture(t, 'PREPARE')
  const binding = f.state.original.inputIdentity
  const manager = new ModelPreparationManager(f.home, { getTask: () => ({ executionStatus: 'DRAFT' }) }, f.artifacts, {
    job: () => f.state.original.job,
    preparation: id => { assert.equal(id, 'original-preparation'); return { id, taskId: 'task', inspectionId: 'inspection', spec: binding.spec, specSha256: binding.specSha256 } },
    inspection: id => ({ id, taskId: 'task', projectSha256: f.project.sha256 }),
    draft: () => { throw Error('must not read latest draft') },
  }, {})
  const diagnosis = await manager.diagnosis('task', 'original')
  assert.deepEqual(diagnosis.inputIdentity, binding)
})
