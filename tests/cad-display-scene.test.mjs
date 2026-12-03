import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import ts from 'typescript'

// Run the pure Worker adapter without compiling the whole App or launching AEDT.
const directory = await mkdtemp(join(tmpdir(), 'thermal-display-scene-'))
after(() => rm(directory, { recursive: true, force: true }))
globalThis.crypto ??= webcrypto
for (const name of ['types', 'display-scene', 'display-geometry']) {
  const source = await readFile(new URL(`../apps/web/src/cad-viewer/${name}.ts`, import.meta.url), 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText.replace(/from '\.\/types'/g, "from './types.mjs'")
  await writeFile(join(directory, `${name}.mjs`), output)
}
const { createDisplayScene } = await import(pathToFileURL(join(directory, 'display-scene.mjs')).href)
const { combinedBounds, explodedOffset } = await import(pathToFileURL(join(directory, 'display-geometry.mjs')).href)
const { TESSELLATION_OPTIONS } = await import(pathToFileURL(join(directory, 'types.mjs')).href)

test('real STEP keeps CAD coordinates, face groups and a reproducible assembly identity', async () => {
  const occt = await createRequire(import.meta.url)('occt-import-js')()
  const bytes = await readFile(new URL('../assets/cad/reference-natural-convection.step', import.meta.url))
  const sourceSha = createHash('sha256').update(bytes).digest('hex')
  const raw = occt.ReadStepFile(bytes, TESSELLATION_OPTIONS)
  const scene = await createDisplayScene(raw, sourceSha)
  assert.equal(scene.meshes.length, 2)
  assert.equal(scene.sceneDigest, (await createDisplayScene(raw, sourceSha)).sceneDigest)
  assert.equal(scene.nodes[0].name, raw.root.name || 'CAD 装配')
  for (const mesh of scene.meshes) {
    assert.ok(mesh.faces.length > 0)
    assert.deepEqual(mesh.positions, raw.meshes.find(m => m.name === mesh.name).attributes.position.array)
  }
  const original = JSON.stringify(scene), bounds = combinedBounds(scene.meshes.map(mesh => mesh.bounds))
  for (const [index, mesh] of scene.meshes.entries()) {
    assert.ok(explodedOffset(mesh.bounds, bounds, index, scene.meshes.length, 1, 'radial').some(n => n !== 0))
    assert.deepEqual(explodedOffset(mesh.bounds, bounds, index, scene.meshes.length, 0, 'radial'), [0, 0, 0])
  }
  assert.equal(JSON.stringify(scene), original, 'display explosion must not mutate coordinates or identity')
})

test('nested repeated part references retain separate selectable occurrences', async () => {
  const mesh = { name: '重复件', attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, index: { array: [0, 1, 2] }, brep_faces: [{ first: 0, last: 0 }] }
  const raw = { success: true, meshes: [mesh], root: { name: '装配', meshes: [], children: [{ name: '模块 A', meshes: [0] }, { name: '模块 B', meshes: [0] }] } }
  const scene = await createDisplayScene(raw, 'a'.repeat(64))
  assert.equal(scene.meshes.length, 2)
  assert.notEqual(scene.meshes[0].id, scene.meshes[1].id)
  assert.equal(scene.meshes[0].geometryDigest, scene.meshes[1].geometryDigest)
  assert.equal(scene.nodes[0].children[1].meshIds[0], scene.meshes[1].id)
})
