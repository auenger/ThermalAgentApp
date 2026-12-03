import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rebaseModelSpec } from '../apps/core/dist/rebase-model-spec.js'
import { modelApp, waitModel, confirmSpec } from './fixtures/model-preparation-app.mjs'
import { createThermalModelSpec } from '../packages/contracts/dist/index.js'

async function prepared(t, options = {}) {
  const f = await modelApp(undefined, options); t.after(() => f.close())
  const imported = await f.request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  const context = (await waitModel(f, imported.body.job.id)).context
  const oldImport = context.inspections.at(-1)
  const spec = confirmSpec(createThermalModelSpec(oldImport))
  await f.request('/model-spec', { spec, expectedVersion: 0 }, 'PUT')
  const generation = await f.request('/model-preparations', { requestId: randomUUID(), draftVersion: 1 })
  const prep = (await waitModel(f, generation.body.job.id)).context.preparations.at(-1)
  return { f, oldImport, spec, prep }
}
function newInspection(old) {
  const next = structuredClone(old); next.id = randomUUID(); next.catalogSha256 = 'e'.repeat(64)
  next.catalog.inspectionId = next.id
  for (const item of next.catalog.objects) item.key = `${next.id}:${item.name}`
  return next
}

test('DSH rebuilds a failed task after package/environment changes and restores its frozen inputs without asking them again', async t => {
  let identity = { pluginId: 'icepak-pyaedt', pluginVersion: '0.3.8', packageDigest: 'a'.repeat(64), environmentDigest: 'b'.repeat(64) }
  const { f, oldImport, spec, prep } = await prepared(t, { runtimeIdentity: () => identity })
  f.controls.failedValidation = true
  const validation = await f.request(`/model-preparations/${prep.id}/validate`, { requestId: randomUUID() })
  const original = (await waitModel(f, validation.body.job.id)).job
  assert.equal(original.status, 'FAILED')
  const newerDraft = structuredClone(spec); newerDraft.objects[0].powerW.value = 99
  await f.request('/model-spec', { spec: newerDraft, expectedVersion: 1 }, 'PUT')
  identity = { ...identity, pluginVersion: '0.3.9', packageDigest: 'c'.repeat(64), environmentDigest: 'd'.repeat(64) }
  f.controls.failedValidation = false
  const staleRetry = await f.request(`/model-preparations/${prep.id}/validate`, { requestId: randomUUID() })
  const stale = (await waitModel(f, staleRetry.body.job.id)).job
  assert.equal(stale.status, 'FAILED'); assert.match(stale.error.message, /identity changed/)
  const sessionId = `session-${randomUUID()}`
  async function command(operation, body, params = {}) {
    const value = await f.app.appOperations.execute({ operation, requestId: randomUUID(), params: { taskId: f.task.id, ...params }, ...(body ? { body } : {}) }, sessionId)
    assert.equal(value.command.state, 'succeeded', JSON.stringify(value.command))
    return value.command.result
  }
  const imported = await command('model.inspect', { version: '2024.2', healing: false })
  const next = (await waitModel(f, imported.job.id)).context.inspections.at(-1)
  const migration = await command('model.rebase-spec', { sourceJobId: original.id }, { inspectionId: next.id })
  assert.equal(migration.persisted, false)
  assert.equal(migration.canGenerate, true)
  assert.equal(migration.spec.objects[0].powerW.value, 10, 'recover the immutable failed preparation, not the latest editable draft')
  assert.equal(migration.spec.contactNotes, spec.contactNotes)
  assert.equal(migration.spec.ambientTemperatureC.value, spec.ambientTemperatureC.value)
  assert.equal(migration.spec.inspectionId, next.id)
  assert.notEqual(migration.spec.objects[0].objectKey, spec.objects[0].objectKey)
  assert.equal(migration.mapping.length, 2); assert.deepEqual(migration.unresolved, [])
  assert.equal(migration.target.draftVersion, 2)
  assert.equal((await f.request('/model-preparations')).body.draft.spec.objects[0].powerW.value, 99)
  const saved = await command('model.save-spec', { spec: migration.spec, expectedVersion: migration.target.draftVersion })
  const generated = await command('model.prepare', { draftVersion: saved.draft.version })
  const rebuilt = (await waitModel(f, generated.job.id)).context.preparations.at(-1)
  const checked = await command('model.validate', {}, { preparationId: rebuilt.id })
  const result = await waitModel(f, checked.job.id)
  assert.equal(result.job.status, 'SUCCEEDED')
  const diagnosis = (await f.request(`/model-job-repairs/${checked.job.id}/diagnosis`)).body
  assert.equal(diagnosis.evidence.PLUGIN_RUNTIME.packageDigest, identity.packageDigest)
  assert.equal(diagnosis.evidence.PLUGIN_RUNTIME.environmentDigest, identity.environmentDigest)
  assert.equal(result.context.jobs.find(job => job.id === original.id).status, 'FAILED')
  assert.equal(result.context.preparations.find(item => item.id === prep.id).spec.objects[0].powerW.value, 10)
  assert.notEqual(rebuilt.inspectionId, oldImport.id)
})

test('configuration migration handles renamed unique geometry and rejects changed or ambiguous object mappings', async t => {
  const { oldImport, spec } = await prepared(t)
  const renamed = newInspection(oldImport)
  renamed.catalog.objects[0].name = 'Renamed CPU'
  const good = rebaseModelSpec(spec, oldImport, renamed)
  assert.equal(good.canGenerate, true)
  assert.equal(good.mapping[0].evidence, 'unique-identical-geometry')
  const changed = newInspection(oldImport); changed.catalog.objects[0].boundingBox[0] += 0.1
  const drift = rebaseModelSpec(spec, oldImport, changed)
  assert.equal(drift.canGenerate, false); assert.equal(drift.spec.dimensionsConfirmed, false)
  assert.equal(drift.spec.objects[0].powerW.value, 0)
  assert.ok(drift.unresolved.length > 0)
  const ambiguousOld = structuredClone(oldImport)
  ambiguousOld.catalog.objects[1] = { ...structuredClone(ambiguousOld.catalog.objects[0]), key: 'other-old-key' }
  const ambiguousSpec = structuredClone(spec); ambiguousSpec.objects[1].objectKey = 'other-old-key'
  const ambiguousNew = newInspection(ambiguousOld)
  ambiguousNew.catalog.objects[1].key = 'other-new-key'
  const unresolved = rebaseModelSpec(ambiguousSpec, ambiguousOld, ambiguousNew)
  assert.equal(unresolved.canGenerate, false); assert.equal(unresolved.mapping.length, 0)
  assert.ok(unresolved.spec.objects.every(item => !item.material.confirmed && !item.powerW.confirmed))
})

test('a different source model and a foreign task cannot receive a failed task configuration', async t => {
  const { f, oldImport, spec, prep } = await prepared(t)
  const changed = newInspection(oldImport); changed.sourceSha256 = 'f'.repeat(64)
  assert.throws(() => rebaseModelSpec(spec, oldImport, changed), /same source CAD/)
  f.controls.failedValidation = true
  const validation = await f.request(`/model-preparations/${prep.id}/validate`, { requestId: randomUUID() })
  const failed = (await waitModel(f, validation.body.job.id)).job
  const rebound = await f.request(`/cad-inspections/${oldImport.id}/rebase-spec`, { sourceJobId: failed.id, sourceTaskId: randomUUID() })
  assert.notEqual(rebound.response.status, 200)
})

test('a derived recovery task can restore a successful preparation from its parent after a later solve/environment failure', async t => {
  const { f, prep } = await prepared(t)
  const validation = await f.request(`/model-preparations/${prep.id}/validate`, { requestId: randomUUID() })
  const source = (await waitModel(f, validation.body.job.id)).job
  assert.equal(source.status, 'SUCCEEDED')
  const ready = f.app.database.transitionTask(f.task.id, 'READY', f.task.version)
  const sessionId = `session-${randomUUID()}`
  const replaced = await f.app.appOperations.execute({ operation: 'task.replace-model', requestId: randomUUID(), params: { taskId: f.task.id }, body: { sha256: f.task.requirementSnapshot.modelSha256, expectedVersion: ready.version } }, sessionId)
  const child = replaced.command.result.task
  const request = async (suffix, body) => {
    const response = await fetch(`${f.base}/api/tasks/${child.id}${suffix}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { response, body: await response.json() }
  }
  const imported = await request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  const completed = await waitModel({ request }, imported.body.job.id)
  const migration = await request(`/cad-inspections/${completed.job.inspectionId}/rebase-spec`, { sourceTaskId: f.task.id, sourceJobId: source.id })
  assert.equal(migration.response.status, 200, JSON.stringify(migration.body))
  assert.equal(migration.body.canGenerate, true)
  assert.equal(migration.body.source.taskId, f.task.id)
  assert.equal(migration.body.target.taskId, child.id)
  assert.equal(migration.body.spec.objects[0].powerW.value, 10)
})
