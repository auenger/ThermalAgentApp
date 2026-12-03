import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { CadVisualStateStore } from '../packages/sqlite-store/dist/index.js'
import { createThermalModelSpec, defaultCadVisualPreferences } from '../packages/contracts/dist/index.js'
import { modelApp, waitModel, confirmSpec } from './fixtures/model-preparation-app.mjs'

async function inspect(f) {
  const started = await f.request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  const completed = await waitModel(f, started.body.job.id)
  assert.equal(completed.job.status, 'SUCCEEDED')
  return completed.context.inspections.at(-1)
}
function visual(f, inspection) {
  const object = inspection.catalog.objects[0]
  return { schemaVersion: 1, taskId: f.task.id, inspectionId: inspection.id, sourceSha256: inspection.sourceSha256,
    catalogSha256: inspection.catalogSha256, sceneDigest: 'a'.repeat(64), importerVersion: 'occt-import-js/0.0.23', displaySchemaVersion: 2,
    meshCatalog: [{ id: 'root/CPU', name: object.name, bounds: object.boundingBox }],
    bindings: [{ meshId: 'root/CPU', objectKey: object.key, confirmation: 'USER_CONFIRMED', confirmedBy: '工程师', confirmedAt: new Date().toISOString() }],
    groups: [{ id: 'heat', name: '发热组件', objectKeys: [object.key] }], preferences: defaultCadVisualPreferences() }
}

test('CAD visual correspondence, groups and view settings survive restart independently of thermal drafts', async () => {
  let f = await modelApp()
  try {
    const inspection = await inspect(f)
    assert.equal((await f.request(`/cad-visual-state?inspectionId=${inspection.id}`, undefined, 'GET')).body.state, null)
    const input = visual(f, inspection)
    const saved = await f.request('/cad-visual-state', { state: input, expectedVersion: 0 }, 'PUT')
    assert.equal(saved.response.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.state.version, 1)
    const next = structuredClone(saved.body.state)
    next.preferences.explode = 0.7
    next.preferences.opacity = 0.3
    next.preferences.camera = { position: [30, -40, 20], target: [10, 10, 5] }
    const changed = await f.request('/cad-visual-state', { state: next, expectedVersion: 1 }, 'PUT')
    assert.equal(changed.body.state.version, 2)
    assert.equal((await f.request('/model-preparations', undefined, 'GET')).body.draft, null)
    const history = new CadVisualStateStore(f.app.database.path)
    try { assert.equal(history.revision(f.task.id, inspection.id, 1).preferences.explode, 0) }
    finally { history.close() }
    const home = f.home
    await f.close(false)
    f = await modelApp(home)
    const restored = (await f.request(`/cad-visual-state?inspectionId=${inspection.id}`, undefined, 'GET')).body.state
    assert.deepEqual(restored, changed.body.state)
    assert.deepEqual(restored.bindings, input.bindings)
    assert.equal(f.controls.calls.length, 0, 'restoring view settings never launches the plugin')
  } finally { await f.close() }
})

test('visual saves surface concurrent edits and reject obsolete or incorrectly matched correspondence', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const inspection = await inspect(f), input = visual(f, inspection)
  assert.equal((await f.request('/cad-visual-state', { state: input, expectedVersion: 0 }, 'PUT')).response.status, 200)
  const conflict = await f.request('/cad-visual-state', { state: input, expectedVersion: 0 }, 'PUT')
  assert.equal(conflict.response.status, 409)
  assert.equal(conflict.body.error.code, 'VISUAL_VERSION_CONFLICT')
  const stale = { ...input, catalogSha256: 'b'.repeat(64) }
  assert.equal((await f.request('/cad-visual-state', { state: stale, expectedVersion: 1 }, 'PUT')).body.error.code, 'VISUAL_IDENTITY_MISMATCH')
  const wrong = structuredClone(input)
  wrong.bindings[0].objectKey = inspection.catalog.objects[1].key
  assert.equal((await f.request('/cad-visual-state', { state: wrong, expectedVersion: 1 }, 'PUT')).body.error.code, 'VISUAL_BINDING_MISMATCH')
  assert.equal((await f.request(`/cad-visual-state?inspectionId=${inspection.id}`, undefined, 'GET')).body.state.version, 1)
  const reimported = await inspect(f)
  assert.equal((await f.request(`/cad-visual-state?inspectionId=${reimported.id}`, undefined, 'GET')).body.state, null)
})

test('model generation freezes optional saved visual context without changing thermal spec or requiring all meshes bound', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const inspection = await inspect(f), state = visual(f, inspection)
  await f.request('/cad-visual-state', { state, expectedVersion: 0 }, 'PUT')
  const spec = confirmSpec(createThermalModelSpec(inspection))
  const saved = await f.request('/model-spec', { spec, expectedVersion: 0 }, 'PUT')
  const started = await f.request('/model-preparations', { requestId: randomUUID(), draftVersion: saved.body.draft.version })
  const completed = await waitModel(f, started.body.job.id)
  assert.equal(completed.job.status, 'SUCCEEDED', JSON.stringify(completed.job))
  const contextArtifact = completed.job.artifacts.find(artifact => artifact.role === 'CAD_VISUAL_CONTEXT')
  assert.ok(contextArtifact)
  const trace = JSON.parse(await readFile(f.app.artifacts.resolveArtifact(contextArtifact.sha256), 'utf8'))
  assert.equal(trace.visualState.version, 1)
  assert.equal(trace.visualState.bindings.length, 1)
  assert.equal(trace.evidenceKind, 'USER_CONFIRMED_DISPLAY_CONTEXT')
  assert.deepEqual(f.controls.calls.find(call => call.method === 'prepare').input.spec, spec)
  state.preferences.explode = 0.8
  assert.equal((await f.request('/cad-visual-state', { state, expectedVersion: 1 }, 'PUT')).response.status, 200)
  assert.equal(JSON.parse(await readFile(f.app.artifacts.resolveArtifact(contextArtifact.sha256), 'utf8')).visualState.preferences.explode, 0)
})

test('automatic matching requires reciprocal unique bounds and millimeter solids', async () => {
  const { uniqueCadDisplayMatches } = await import('../packages/contracts/dist/index.js')
  const meshes = [{ id: 'm', name: 'different name', bounds: [0, 0, 0, 1, 2, 3] }]
  const objects = [{ key: 'o', type: 'Solid', boundingBox: [0, 0, 0, 1, 2, 3] }]
  assert.deepEqual(uniqueCadDisplayMatches(meshes, objects, 'mm'), [{ meshId: 'm', objectKey: 'o' }])
  assert.deepEqual(uniqueCadDisplayMatches(meshes, objects, 'in'), [])
  assert.deepEqual(uniqueCadDisplayMatches(meshes, [...objects, { ...objects[0], key: 'duplicate' }], 'mm'), [])
  assert.deepEqual(uniqueCadDisplayMatches([...meshes, { ...meshes[0], id: 'duplicate' }], objects, 'mm'), [])
  assert.deepEqual(uniqueCadDisplayMatches(meshes, [{ ...objects[0], type: 'Sheet' }], 'mm'), [])
  assert.deepEqual(uniqueCadDisplayMatches(meshes, [{ ...objects[0], boundingBox: [10, 0, 0, 11, 2, 3] }], 'mm'), [])
})

test('host verifies automatic mapping and refuses ambiguous claims', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const inspection = await inspect(f)
  const state = visual(f, inspection)
  state.bindings[0].confirmation = 'AUTO_MATCHED'
  state.bindings[0].confirmedBy = '自动映射'
  const saved = await f.request('/cad-visual-state', { state, expectedVersion: 0 }, 'PUT')
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body))
  state.meshCatalog.push({ ...state.meshCatalog[0], id: 'duplicate' })
  const rejected = await f.request('/cad-visual-state', { state, expectedVersion: 1 }, 'PUT')
  assert.equal(rejected.response.status, 409)
  assert.equal(rejected.body.error.code, 'AMBIGUOUS_AUTO_BINDING')
})
