// Isolated M0 prototype. Does not add packages to the application.
// npm pack three-cad-viewer@5.1.3 --pack-destination /tmp/cad-evaluation
// tar -xzf /tmp/cad-evaluation/three-cad-viewer-5.1.3.tgz -C /tmp/cad-evaluation
// node scripts/cad-viewer-evaluation.mjs /tmp/cad-evaluation/package [port] [additional.step]
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve, basename } from 'node:path'
import { performance } from 'node:perf_hooks'

const require = createRequire(import.meta.url)
const candidate = resolve(process.argv[2] ?? '/tmp/thermal-cad-viewer-m0/package')
const port = Number(process.argv[3] ?? 43129)
const threeRoot = dirname(dirname(require.resolve('three')))
const importer = await require('occt-import-js')()
const samples = []
for (const file of [resolve('assets/cad/reference-natural-convection.step'), ...process.argv.slice(4).map(x => resolve(x))]) {
  const bytes = await readFile(file), started = performance.now()
  const scene = importer.ReadStepFile(bytes, { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 })
  if (!scene.success || !scene.meshes?.length) throw new Error(`Cannot import ${file}`)
  samples.push({ name: basename(file), sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    parseMs: performance.now() - started, units: 'mm', scene })
}
const candidatePackage = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'))
const metadata = { candidateVersion: candidatePackage.version, candidateDependencies: candidatePackage.dependencies,
  candidateBundleBytes: (await stat(join(candidate, 'dist/three-cad-viewer.esm.min.js'))).size,
  threeVersion: JSON.parse(await readFile(join(threeRoot, 'package.json'), 'utf8')).version,
  importerVersion: '0.0.23', samples: samples.map(({ scene, ...sample }) => ({ ...sample,
    meshCount: scene.meshes.length, triangleCount: scene.meshes.reduce((n, m) => n + m.index.array.length / 3, 0), root: scene.root })) }

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    let bytes, type = 'application/javascript'
    if (path === '/') { bytes = await readFile(new URL('./cad-viewer-evaluation.html', import.meta.url)); type = 'text/html' }
    else if (path === '/samples.json') { bytes = JSON.stringify({ metadata, samples }); type = 'application/json' }
    else if (path === '/candidate.js') bytes = await readFile(join(candidate, 'dist/three-cad-viewer.esm.min.js'))
    else if (path === '/candidate.css') { bytes = await readFile(join(candidate, 'dist/three-cad-viewer.css')); type = 'text/css' }
    else if (path === '/three.js') bytes = await readFile(join(threeRoot, 'build/three.module.js'))
    else if (path === '/three.core.js') bytes = await readFile(join(threeRoot, 'build/three.core.js'))
    else if (path === '/orbit.js') bytes = await readFile(join(threeRoot, 'examples/jsm/controls/OrbitControls.js'))
    else { res.writeHead(404).end(); return }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(bytes)
  } catch (error) { res.writeHead(500).end(String(error)) }
})
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ origin: `http://127.0.0.1:${port}`, ...metadata })))
process.on('SIGINT', () => server.close(() => process.exit()))
