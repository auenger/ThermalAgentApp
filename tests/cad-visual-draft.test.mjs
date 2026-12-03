import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { defaultCadVisualPreferences } from '../packages/contracts/dist/index.js'

// Exercise the UI save queue directly, without WebGL, Electron, or a solver.
const directory = await mkdtemp(join(tmpdir(), 'thermal-visual-draft-'))
after(() => rm(directory, { recursive: true, force: true }))
const source = await readFile(new URL('../apps/web/src/cad-viewer/visual-state-draft.ts', import.meta.url), 'utf8')
const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
  .replaceAll("'@thermal-agent/contracts'", JSON.stringify(new URL('../packages/contracts/dist/index.js', import.meta.url).href))
await writeFile(join(directory, 'visual-state-draft.mjs'), output)
const { CadVisualDraftSession, getCadVisualDraftSession, visualDraftKey } = await import(pathToFileURL(join(directory, 'visual-state-draft.mjs')).href)

function template(taskId) {
  return { schemaVersion: 1, taskId, inspectionId: 'inspection', sourceSha256: 'a'.repeat(64), catalogSha256: 'b'.repeat(64), sceneDigest: 'c'.repeat(64), importerVersion: 'test/1', displaySchemaVersion: 2,
    meshCatalog: [{ id: 'mesh', name: '外壳', bounds: [0, 0, 0, 10, 10, 10] }], bindings: [], groups: [], preferences: defaultCadVisualPreferences() }
}
function storage() {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
}
function saved(state, version) { return { ...structuredClone(state), version, updatedAt: '2026-10-30T00:00:00.000Z' } }
function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

test('leaving before debounce retains mappings, groups and view; flush saves the restored draft immediately', async () => {
  const input = template('restore'), local = storage()
  let remote = null
  const request = async body => {
    if (body) { assert.equal(body.expectedVersion, remote?.version ?? 0); remote = saved(body.state, (remote?.version ?? 0) + 1) }
    return remote
  }
  const first = new CadVisualDraftSession(input, request, local)
  first.saveAllowed = true; first.setTemplate(input); await first.load()
  first.update(v => ({ ...v, bindings: [{ meshId: 'mesh', objectKey: 'solid', confirmation: 'USER_CONFIRMED', confirmedBy: '工程师', confirmedAt: '2026-10-30T00:00:00.000Z' }],
    groups: [{ id: 'group', name: '外壳组件', objectKeys: ['solid'] }], preferences: { ...v.preferences, explode: 0.4 } }))
  assert.equal(remote, null, 'the synchronous local backup does not need the autosave timer')
  assert.ok(local.getItem(visualDraftKey(input)))
  const restored = new CadVisualDraftSession(input, request, local)
  restored.saveAllowed = true; restored.setTemplate(input); await restored.load()
  assert.deepEqual(restored.getSnapshot().visual, first.getSnapshot().visual)
  await restored.flush()
  assert.equal(remote.version, 1)
  assert.equal(remote.bindings[0].objectKey, 'solid')
  assert.equal(remote.groups[0].name, '外壳组件')
  assert.equal(remote.preferences.explode, 0.4)
  assert.equal(local.getItem(visualDraftKey(input)), null)
})

test('retry keeps edits and save acknowledgements never restore an older camera', async () => {
  const input = template('retry'), local = storage(), camera = { position: [10, 20, 30], target: [0, 0, 0] }
  input.preferences.camera = camera
  let remote = saved(input, 1), fail = true
  const request = async body => {
    if (body) {
      if (fail) { fail = false; throw new Error('连接暂时中断') }
      assert.equal(body.expectedVersion, remote.version); remote = saved(body.state, remote.version + 1)
    }
    return remote
  }
  const session = new CadVisualDraftSession(input, request, local)
  session.saveAllowed = true; session.setTemplate(input); await session.load()
  const newerCamera = { position: [30, 20, 10], target: [5, 5, 5] }
  session.update(v => ({ ...v, preferences: { ...v.preferences, camera: newerCamera, opacity: 0.5 } }))
  await assert.rejects(session.flush(), /连接暂时中断/)
  assert.deepEqual(session.getSnapshot().visual.preferences.camera, newerCamera)
  assert.ok(local.getItem(visualDraftKey(input)))
  await session.flush()
  assert.equal(remote.preferences.opacity, 0.5)
  assert.deepEqual(remote.preferences.camera, newerCamera)
  assert.deepEqual(session.getSnapshot().initialCamera, camera, 'acknowledgement must not move the current viewport')
})

test('switching away and immediately back shares the writer and keeps edits arriving during save', async () => {
  const input = template('rapid-return'), local = storage()
  const firstStarted = deferred(), firstReply = deferred(), secondStarted = deferred(), secondReply = deferred()
  let remote = null, writes = 0
  const request = async body => {
    if (!body) return remote
    writes++
    if (writes === 1) { firstStarted.resolve(); await firstReply.promise }
    else { secondStarted.resolve(); await secondReply.promise }
    assert.equal(body.expectedVersion, remote?.version ?? 0)
    remote = saved(body.state, (remote?.version ?? 0) + 1)
    return remote
  }
  const first = getCadVisualDraftSession(input, request, local)
  first.saveAllowed = true; first.setTemplate(input); await first.load()
  first.update(v => ({ ...v, preferences: { ...v.preferences, explode: 0.2 } }))
  const saving = first.flush(); await firstStarted.promise
  const returned = getCadVisualDraftSession(input, request, local)
  assert.equal(returned, first)
  await returned.load()
  returned.update(v => ({ ...v, preferences: { ...v.preferences, explode: 0.8 } }))
  firstReply.resolve(); await secondStarted.promise
  const backup = JSON.parse(local.getItem(visualDraftKey(input)))
  assert.equal(backup.baseVersion, 1)
  assert.equal(backup.state.preferences.explode, 0.8)
  secondReply.resolve(); await saving
  assert.equal(remote.version, 2)
  assert.equal(remote.preferences.explode, 0.8)
  assert.equal(local.getItem(visualDraftKey(input)), null)
})

test('an older local base is retained for export and requires explicit discard before reload', async () => {
  const input = template('conflict'), local = storage()
  let remote = saved(input, 1)
  const request = async () => remote
  const first = new CadVisualDraftSession(input, request, local)
  first.saveAllowed = true; first.setTemplate(input); await first.load()
  first.update(v => ({ ...v, preferences: { ...v.preferences, explode: 0.6 } }))
  remote = saved({ ...input, preferences: { ...input.preferences, opacity: 0.5 } }, 2)
  const restored = new CadVisualDraftSession(input, request, local)
  restored.saveAllowed = true; restored.setTemplate(input); await restored.load()
  assert.equal(restored.getSnapshot().visual.preferences.opacity, 0.5)
  assert.equal(restored.exportDraft().state.preferences.explode, 0.6)
  await assert.rejects(restored.flush(), /较早的保存版本/)
  assert.ok(local.getItem(visualDraftKey(input)))
  await restored.discardAndReload()
  assert.equal(restored.getSnapshot().recovery, null)
  assert.equal(local.getItem(visualDraftKey(input)), null)
  assert.equal(restored.getSnapshot().visual.version, 2)
})
