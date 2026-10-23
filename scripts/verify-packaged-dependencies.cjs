const { existsSync, readFileSync, readdirSync, realpathSync } = require('node:fs')
const { resolve, join, dirname, relative, isAbsolute } = require('node:path')

// Resolve only inside the artifact. Node's normal resolution can silently borrow
// dependencies from the checkout containing release/, masking missing packages.
function verifyPackagedDependencies(unpacked) {
  const boundary = realpathSync(unpacked)
  const inside = path => { const rel = relative(boundary, path); return rel !== '..' && !rel.startsWith('..' + require('node:path').sep) && !isAbsolute(rel) }
  const missing = new Set()
  let packages = 0
  function hasPackage(consumer, name) {
    for (let dir = consumer; inside(dir); dir = dirname(dir)) {
      const manifest = join(dir, 'node_modules', name, 'package.json')
      if (existsSync(manifest) && inside(realpathSync(manifest))) return true
      if (dir === boundary) break
    }
    return false
  }
  function scan(modules) {
    if (!existsSync(modules)) return
    for (const entry of readdirSync(modules, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const directory = join(modules, entry.name)
      if (entry.name.startsWith('@')) { scan(directory); continue }
      const manifest = join(directory, 'package.json')
      if (!existsSync(manifest)) continue
      if (!inside(realpathSync(manifest))) throw new Error(`Packaged dependency escapes artifact: ${directory}`)
      const pkg = JSON.parse(readFileSync(manifest, 'utf8')); packages++
      for (const kind of ['dependencies', 'peerDependencies']) {
        for (const name of Object.keys(pkg[kind] ?? {})) {
          // Type declarations have no runtime imports; builder intentionally omits them.
          if (name.startsWith('@types/') || pkg.optionalDependencies?.[name] ||
            (kind === 'peerDependencies' && pkg.peerDependenciesMeta?.[name]?.optional)) continue
          if (!hasPackage(directory, name)) missing.add(`${pkg.name}: ${kind} -> ${name}`)
        }
      }
      scan(join(directory, 'node_modules'))
    }
  }
  scan(join(resolve(boundary), 'node_modules'))
  if (!packages) throw new Error('Packaged runtime contains no dependency manifests')
  if (missing.size) throw new Error(`Packaged runtime dependencies missing:\n${[...missing].sort().join('\n')}`)
  return { packages, missing: 0 }
}
module.exports = { verifyPackagedDependencies }
