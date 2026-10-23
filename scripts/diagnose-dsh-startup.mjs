/** Probe the installed launcher with a fresh profile; no model call or engineering operation. */
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function diagnoseDshStartup({ resources, node, timeoutMs = 60_000 }) {
  resources = resolve(resources)
  node ??= join(resources, 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node')
  const root = join(resources, 'app.asar.unpacked')
  const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const plugin = join(root, 'plugins', 'dsh-thermal', 'dist')
  const token = randomBytes(32).toString('hex')
  const redact = value => String(value).replaceAll(token, '[redacted]').replace(/([?&]token=)[^\s"'<>]+/gu, '$1[redacted]')
  const report = { schema: 1, platform: process.platform, arch: process.arch, resources, node, startedAt: new Date().toISOString(),
    scope: 'Fresh temporary profile startup and Thermal session bridge only; no model, solver or existing profile migration.',
    status: 'failed', checks: [], stdout: '', stderr: '' }
  const home = await mkdtemp(join(tmpdir(), 'Thermal DSH startup '))
  let child, timer, registeredPort
  const bridge = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}` || request.url !== '/v1/dsh-control/register' || request.method !== 'POST') { response.writeHead(403).end(); return }
    let body = ''
    request.on('data', chunk => { body += chunk; if (body.length > 4096) request.destroy() })
    request.on('end', () => {
      try {
        const value = JSON.parse(body)
        if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw Error('Invalid control port')
        registeredPort = value.port
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      } catch { response.writeHead(400).end() }
    })
  })
  try {
    const version = execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true }).trim()
    report.checks.push({ name: 'node', version })
    const metadata = JSON.parse(await readFile(join(root, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
    report.checks.push({ name: 'dsh', version: metadata.version })
    await new Promise((ok, fail) => { bridge.once('error', fail); bridge.listen(0, '127.0.0.1', ok) })
    const workspace = join(home, 'workspace'); await mkdir(workspace)
    const patch = join(home, 'probe.patch.json')
    await writeFile(patch, JSON.stringify([{ insert: [
      { id: 'thermal-session-control', name: join(plugin, 'session-control.js') },
      { id: 'thermal-agent-tools', name: join(plugin, 'index.js') },
    ] }]))
    const portProbe = createServer()
    await new Promise((ok, fail) => { portProbe.once('error', fail); portProbe.listen(0, '127.0.0.1', ok) })
    const port = portProbe.address().port; await new Promise(ok => portProbe.close(ok))
    child = spawn(node, ['--expose-internals', join(plugin, 'launcher.mjs'), patch, String(port)], {
      cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, DSH_HOME: join(home, 'dsh'), THERMAL_AGENT_DSH_CLI: cli,
        THERMAL_AGENT_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}`, THERMAL_AGENT_BRIDGE_TOKEN: token, THERMAL_AGENT_WORKSPACE_DIR: workspace },
    })
    for (const stream of ['stdout', 'stderr']) child[stream].on('data', data => { report[stream] = (report[stream] + data.toString()).slice(-64 * 1024) })
    await new Promise((ok, fail) => {
      timer = setTimeout(() => fail(Error(`Startup timed out after ${timeoutMs} ms`)), timeoutMs)
      child.once('error', fail)
      child.once('exit', (code, signal) => fail(Error(`Launcher exited: code=${code}, signal=${signal}`)))
      child.on('message', value => {
        if (value?.type !== 'thermal-dsh-ready' || value.protocol !== 1) return
        try { const url = new URL(value.url); if (url.origin !== `http://127.0.0.1:${port}` || !url.searchParams.has('token')) throw Error('Invalid ready address'); ok() } catch (error) { fail(error) }
      })
    })
    clearTimeout(timer)
    const registrationDeadline = Date.now() + 10_000
    while (!registeredPort && child.exitCode === null && Date.now() < registrationDeadline) await new Promise(done => setTimeout(done, 100))
    if (!registeredPort) throw Error('Thermal session bridge did not register within 10 seconds')
    const response = await fetch(`http://127.0.0.1:${registeredPort}/v1/list`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000),
    })
    const body = await response.json()
    if (!response.ok || !body.result || !Array.isArray(body.result.items)) throw Error('Thermal session listing failed')
    report.checks.push({ name: 'web-profile-and-thermal-bridge', passed: true })
    report.status = 'passed'
  } catch (error) { report.error = redact(error?.stack ?? error) }
  finally {
    clearTimeout(timer)
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise(done => { const kill = setTimeout(() => { child.kill('SIGKILL') }, 5000); child.once('close', () => { clearTimeout(kill); done() }); child.kill('SIGTERM') })
    }
    await new Promise(done => bridge.listening ? bridge.close(done) : done())
    report.stdout = redact(report.stdout); report.stderr = redact(report.stderr)
    await rm(home, { recursive: true, force: true }).catch(error => { report.cleanupError = redact(error.message) })
    report.finishedAt = new Date().toISOString()
  }
  return report
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), options = {}
  for (let i = 0; i < args.length; i += 2) {
    if (!['--resources', '--output', '--node'].includes(args[i]) || !args[i + 1]) throw Error('Usage: node diagnose-dsh-startup.mjs --resources <App resources> --output <report.json> [--node <node executable>]')
    options[args[i].slice(2)] = args[i + 1]
  }
  if (!options.resources || !options.output) throw Error('--resources and --output are required')
  const report = await diagnoseDshStartup(options)
  await writeFile(resolve(options.output), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ status: report.status, output: resolve(options.output) }))
  process.exitCode = report.status === 'passed' ? 0 : 1
}
