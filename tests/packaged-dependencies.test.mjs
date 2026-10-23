import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { verifyPackagedDependencies } from '../scripts/verify-packaged-dependencies.cjs'

test('packaged dependency check rejects missing peers even when checkout supplies them', () => {
  const root = mkdtempSync(join(tmpdir(), 'thermal packaging '))
  const artifact = join(root, 'release', 'app.asar.unpacked')
  function pkg(base, name, fields = {}) {
    const dir = join(base, 'node_modules', name); mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...fields }))
  }
  try {
    pkg(root, '@deepseek-ai/dsh-scope')
    pkg(artifact, '@deepseek-ai/dsh-session', { peerDependencies: { '@deepseek-ai/dsh-scope': '1.0.0' } })
    pkg(artifact, 'consumer', { dependencies: { 'runtime-helper': '1.0.0', '@types/node': '*' }, peerDependencies: { 'optional-peer': '*' }, peerDependenciesMeta: { 'optional-peer': { optional: true } } })
    assert.throws(() => verifyPackagedDependencies(artifact), /dsh-scope/)
    pkg(artifact, '@deepseek-ai/dsh-scope')
    assert.throws(() => verifyPackagedDependencies(artifact), /runtime-helper/)
    pkg(join(artifact, 'node_modules', 'consumer'), 'runtime-helper')
    assert.equal(verifyPackagedDependencies(artifact).missing, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
