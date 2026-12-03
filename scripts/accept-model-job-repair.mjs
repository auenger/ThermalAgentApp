/** Observe an installed App's real repair workflow. --start is explicit authorization,
 * not a fault injector, policy editor, dependency installer, or alternate solver. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const live = state => ['generating', 'applying', 'replaying'].includes(state)
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
async function hashFile(path) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(path)) digest.update(bytes)
  return digest.digest('hex')
}
export function parseModelRepairAcceptanceArgs(args) {
  const options = { start: false, timeoutMinutes: 60, pollSeconds: 2 }
  const keys = { '--origin': 'origin', '--task-id': 'taskId', '--job-id': 'jobId', '--output': 'output', '--timeout-minutes': 'timeoutMinutes', '--poll-seconds': 'pollSeconds' }
  const seen = new Set()
  for (let i = 0; i < args.length; i++) {
    const key = args[i]
    if (seen.has(key)) throw new Error(`Duplicate option: ${key}`)
    seen.add(key)
    if (key === '--help') { options.help = true; continue }
    if (key === '--start') { options.start = true; continue }
    if (!keys[key] || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Unknown or incomplete option: ${key}`)
    options[keys[key]] = args[++i]
  }
  if (options.help) return options
  for (const key of ['origin', 'taskId', 'jobId', 'output']) if (!options[key]) throw new Error(`--${key.replace(/[A-Z]/gu, x => '-' + x.toLowerCase())} is required`)
  const origin = new URL(options.origin)
  if (origin.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('--origin must be a loopback HTTP origin without credentials, path, query or fragment')
  options.origin = origin.origin
  if (!uuid.test(options.taskId) || !uuid.test(options.jobId)) throw new Error('--task-id and --job-id must be UUIDs')
  options.timeoutMinutes = Number(options.timeoutMinutes); options.pollSeconds = Number(options.pollSeconds)
  if (!Number.isFinite(options.timeoutMinutes) || options.timeoutMinutes < 1 || options.timeoutMinutes > 1440) throw new Error('--timeout-minutes must be in [1, 1440]')
  if (!Number.isFinite(options.pollSeconds) || options.pollSeconds < 1 || options.pollSeconds > 30) throw new Error('--poll-seconds must be in [1, 30]')
  return options
}

export async function runModelRepairAcceptance(options, dependencies = {}) {
  // Validate programmatic callers exactly as the CLI; a helper is not a bypass.
  options = parseModelRepairAcceptanceArgs(['--origin', options.origin, '--task-id', options.taskId, '--job-id', options.jobId, '--output', options.output,
    '--timeout-minutes', String(options.timeoutMinutes ?? 60), '--poll-seconds', String(options.pollSeconds ?? 2), ...(options.start ? ['--start'] : [])])
  const fetchImpl = dependencies.fetchImpl ?? fetch
  const platform = dependencies.platform ?? process.platform, arch = dependencies.arch ?? process.arch
  const now = dependencies.now ?? Date.now
  const wait = dependencies.wait ?? (ms => new Promise(done => setTimeout(done, ms)))
  const simulated = ['fetchImpl', 'platform', 'arch', 'now', 'wait'].some(key => Object.hasOwn(dependencies, key))
  const output = resolve(options.output)
  const record = { schemaVersion: 1, purpose: 'model-job-repair-acceptance', runId: randomUUID(),
    execution: simulated ? 'simulated' : 'native', platform, architecture: arch,
    origin: options.origin, taskId: options.taskId, jobId: options.jobId, startAuthorized: options.start,
    startedAt: new Date(now()).toISOString(), status: 'checking', startAttempted: false,
    checks: [], requests: [], evidence: null, evidenceSha256: null,
    scope: 'Observe or explicitly admit one existing failed model job. Never changes policy, injects faults, installs packages or repeatedly starts a job. Evidence requires engineering review; success is not proof of model authorship.' }
  await mkdir(dirname(output), { recursive: true })
  // Never overwrite an earlier acceptance record. Every invocation needs a new output file.
  await writeFile(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const persist = async () => {
    const temp = `${output}.${randomUUID()}.tmp`
    try { await writeFile(temp, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await rename(temp, output) }
    finally { await rm(temp, { force: true }) }
  }
  const deadline = now() + options.timeoutMinutes * 60_000
  const taskPath = `/api/tasks/${options.taskId}/model-job-repairs`
  const call = async (path, method = 'GET') => {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error('Observation deadline exceeded')
    const response = await fetchImpl(options.origin + path, { method, redirect: 'error', signal: AbortSignal.timeout(Math.min(30_000, remaining)),
      headers: { Accept: 'application/json', Origin: options.origin, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: '{}' } : {}) })
    const body = await response.json()
    record.requests.push({ at: new Date(now()).toISOString(), method, path, status: response.status, sha256: hash(body) })
    if (!response.ok) throw new Error(`${path}: ${body.error?.code ?? response.status}: ${body.error?.message ?? 'request failed'}`)
    return body
  }
  const collect = async () => {
    const evidence = await call(`${taskPath}/${options.jobId}/evidence`)
    if (evidence.schemaVersion !== 1 || evidence.purpose !== 'model-job-repair-evidence' || evidence.taskId !== options.taskId || evidence.jobId !== options.jobId) throw new Error('Evidence schema or task/job identity mismatch')
    record.evidence = evidence; record.evidenceSha256 = hash(evidence)
    record.engineeringReplayVerified = evidence.acceptance?.engineeringReplayVerified === true
    return evidence
  }
  const finish = async () => { record.finishedAt = new Date(now()).toISOString(); await persist(); return record }
  const settle = evidence => {
    const state = evidence.repair?.state
    record.repairState = state ?? null
    if (state === 'interrupted') record.status = 'interrupted'
    else if (state === 'failed' || evidence.acceptance?.status === 'failed') record.status = 'failed'
    else if (state === 'succeeded') {
      // The current host conservatively cannot prove model authorship. Keep that boundary.
      record.status = !simulated && platform === 'win32' && arch === 'x64' && evidence.status === 'collected' &&
        evidence.acceptance?.status === 'passed' && evidence.acceptance?.evidenceKind === 'NATIVE' &&
        evidence.acceptance?.closedLoopVerified === true && evidence.acceptance?.engineeringReplayVerified === true
        ? 'passed' : 'manual-review-required'
    } else record.status = state && live(state) ? 'observing' : 'ready-to-start'
  }
  try {
    if (platform !== 'win32' || arch !== 'x64') { record.status = 'unsupported'; record.error = 'Run with the installed Windows x64 resources/node/node.exe'; return await finish() }
    if (!simulated) {
      const script = fileURLToPath(import.meta.url)
      const bundledNode = resolve(dirname(script), '../node/node.exe')
      if ((await realpath(process.execPath)).toLowerCase() !== (await realpath(bundledNode)).toLowerCase()) throw new Error('Run this installed script with its sibling resources/node/node.exe')
      record.collectorRuntime = { executable: await realpath(process.execPath), nodeVersion: process.version,
        nodeSha256: await hashFile(process.execPath), scriptSha256: await hashFile(script) }
    }
    const preflight = await call(`${taskPath}/${options.jobId}/preflight`)
    if (preflight.schemaVersion !== 1 || preflight.taskId !== options.taskId || preflight.jobId !== options.jobId || !Array.isArray(preflight.checks)) throw new Error('Preflight schema or task/job identity mismatch')
    record.preflight = preflight
    record.checks = preflight.checks
    let evidence = await collect()
    const prior = evidence.repair
    if (!prior && options.start) {
      if (preflight.existingRepair) throw new Error('Preflight reports an existing repair but evidence does not; observe again without --start')
      if (!preflight.canStart || !record.checks.length || record.checks.some(check => !check.passed)) { record.status = 'blocked'; return await finish() }
      // Persist BEFORE the POST. A network failure is uncertain admission, never a reason to retry.
      record.startAttempted = true; record.status = 'starting'; await persist()
      await call(`${taskPath}/${options.jobId}/start`, 'POST')
      evidence = await collect()
      if (!evidence.repair) throw new Error('Start accepted but no repair record is available; inspect the App before any further action')
    }
    settle(evidence)
    if (!evidence.repair) { if (!preflight.canStart || record.checks.some(check => !check.passed)) record.status = 'blocked'; return await finish() }
    while (live(evidence.repair?.state) && now() < deadline) {
      await persist()
      await wait(Math.min(options.pollSeconds * 1000, Math.max(0, deadline - now())))
      if (now() >= deadline) break
      evidence = await collect(); settle(evidence)
    }
    if (live(evidence.repair?.state)) {
      record.status = 'observation-timeout'
      record.error = 'The App operation may still be running. Resume with the same task/job IDs and a new output file, WITHOUT --start. This tool did not cancel it.'
    }
  } catch (error) {
    record.status = record.startAttempted ? 'admission-or-observation-error' : 'error'
    record.error = String(error?.message ?? error)
    record.recovery = 'Inspect the App or run read-only observation with the same task/job IDs and a new output file. Never repeat admission because a request timed out.'
  }
  return await finish()
}

const help = `Usage: resources/node/node.exe resources/runtime-checks/accept-model-job-repair.mjs
  --origin http://127.0.0.1:<App port> --task-id <UUID> --job-id <failed model job UUID>
  --output <new report.json> [--timeout-minutes 60] [--poll-seconds 2] [--start]
Default: read prerequisites and evidence; observe an existing repair without starting one.
--start explicitly authorizes model generation, configured engineering validation (including its solve budget),
activation if validated, and one replay of this failed job. It does not modify policies or configuration.
Run with the installed Windows x64 Node; use a fresh output path for every observation.
A timeout does not stop the App operation. Resume WITHOUT --start; never inject a failure for this check.
Engineering replay success alone is not proof of model-generated repair or full closed-loop acceptance.`
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseModelRepairAcceptanceArgs(process.argv.slice(2))
    if (options.help) console.log(help)
    else {
      const report = await runModelRepairAcceptance(options)
      console.log(JSON.stringify({ status: report.status, execution: report.execution, output: resolve(options.output), engineeringReplayVerified: report.engineeringReplayVerified ?? false }))
      process.exitCode = report.status === 'passed' ? 0 : ['failed', 'error', 'admission-or-observation-error'].includes(report.status) ? 1 : 2
    }
  } catch (error) { console.error(String(error?.message ?? error)); process.exitCode = 1 }
}
