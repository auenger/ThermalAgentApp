import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { IcepakPluginClient } from '../apps/core/dist/icepak-plugin-client.js'
import { pythonPluginArgs, pythonPluginEnv } from '../apps/core/dist/python-plugin-launch.js'

test('Python plugin launcher ignores a conflicting host PYTHONPATH', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Thermal Agent Python '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bundled = join(root, 'bundled plugin')
  const external = join(root, 'external')
  for (const [path, marker] of [[bundled, 'bundled'], [external, 'external']]) {
    await mkdir(join(path, 'testplugin'), { recursive: true })
    await writeFile(join(path, 'testplugin', '__init__.py'), '')
    await writeFile(join(path, 'testplugin', '__main__.py'), `print('${marker}')\n`)
  }
  const args = pythonPluginArgs(bundled, 'testplugin')
  assert.equal(args[0], '-I')
  const output = execFileSync('python3', args, {
    encoding: 'utf8', env: { ...pythonPluginEnv(), PYTHONPATH: external },
  }).trim()
  assert.equal(output, 'bundled')

  const client = new IcepakPluginClient({ python: 'python3', pluginRoot: resolve('plugins/icepak-pyaedt/python') })
  const health = await client.health()
  assert.equal(health.pluginId, 'icepak-pyaedt')
})

test('isolated bootstrap transports Chinese JSON as UTF-8 and leaves package contents unchanged', async t => {
  const root = await mkdtemp(join(tmpdir(), 'thermal-protocol-utf8-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'testplugin')
  await mkdir(packageRoot)
  await writeFile(join(packageRoot, '__init__.py'), '')
  await writeFile(join(packageRoot, '__main__.py'), `import json, sys
from pathlib import Path
request = json.loads(sys.stdin.readline())
catalog = {"diagnostics": [{"message": request["message"]}]}
Path(request["outputPath"]).write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
print(json.dumps({"catalog": catalog, "encodings": [s.encoding for s in (sys.stdin, sys.stdout, sys.stderr)]}, ensure_ascii=False))
print(request["message"], file=sys.stderr)
`)
  const args = pythonPluginArgs(root, 'testplugin')
  // Simulate Windows legacy streams even on a UTF-8 development machine.
  const bootstrapIndex = args.indexOf('-c') + 1
  args[bootstrapIndex] = 'import sys;[s.reconfigure(encoding="gbk") for s in (sys.stdin,sys.stdout,sys.stderr)];' + args[bootstrapIndex]
  const message = '当前环境无法导出预览，可下载工程查看。🔥'
  const outputPath = join(root, 'objects.json')
  const result = spawnSync('python3', args, {
    encoding: 'utf8', input: JSON.stringify({ message, outputPath }) + '\n',
    env: { ...pythonPluginEnv(), PYTHONIOENCODING: 'gbk', PYTHONDONTWRITEBYTECODE: '0' },
  })
  assert.equal(result.status, 0, result.stderr)
  const response = JSON.parse(result.stdout)
  assert.deepEqual(response.encodings, ['utf-8', 'utf-8', 'utf-8'])
  assert.deepEqual(response.catalog, JSON.parse(await readFile(outputPath, 'utf8')))
  assert.equal(response.catalog.diagnostics[0].message, message)
  assert.equal(result.stderr.trim(), message)
  assert.deepEqual((await readdir(packageRoot)).sort(), ['__init__.py', '__main__.py'])
})
