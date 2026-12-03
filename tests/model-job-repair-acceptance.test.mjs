import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { parseModelRepairAcceptanceArgs, runModelRepairAcceptance } from '../scripts/accept-model-job-repair.mjs'

const taskId = '11111111-1111-4111-8111-111111111111', jobId = '22222222-2222-4222-8222-222222222222'
const args = ['--origin', 'http://127.0.0.1:43110', '--task-id', taskId, '--job-id', jobId, '--output', '/tmp/unused-acceptance.json']
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'repair acceptance ')); t.after(() => rm(dir, { recursive: true, force: true }))
  const state = { repair: null, posts: 0, requests: [], time: 0, canStart: true, evidenceKind: 'NATIVE', closeVerified: false }
  const identity = { packageDigest: 'a'.repeat(64), environmentDigest: 'b'.repeat(64) }
  const evidence = () => ({ schemaVersion: 1, purpose: 'model-job-repair-evidence', taskId, jobId, status: 'collected',
    repair: state.repair, original: { evidence: { PLUGIN_RUNTIME: identity } },
    acceptance: { status: state.closeVerified ? 'passed' : 'incomplete', evidenceKind: state.evidenceKind, reasons: ['Model authorship unproven'], modelGeneration: 'unproven', closedLoopVerified: state.closeVerified, engineeringReplayVerified: state.repair?.state === 'succeeded' } })
  const dependencies = { platform: 'win32', arch: 'x64', now: () => state.time, wait: async ms => { state.time += ms },
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname; state.requests.push({ path, options }); assert.equal(options.redirect, 'error'); assert.equal(options.headers.Origin, 'http://127.0.0.1:43110')
      let body
      if (path.endsWith('/preflight')) body = { schemaVersion: 1, taskId, jobId, canStart: state.canStart, existingRepair: state.repair, checks: [{ id: 'policy', label: 'Policy', passed: state.canStart, detail: 'reviewed' }], warnings: ['Model connection not probed'] }
      else if (path.endsWith('/evidence')) body = evidence()
      else if (path.endsWith('/start')) { assert.equal(options.method, 'POST'); state.posts++; state.repair = { state: 'succeeded', taskId, jobId, candidateDigest: 'c'.repeat(64), retryJobId: '33333333-3333-4333-8333-333333333333' }; body = { repair: state.repair } }
      else throw new Error(`Unexpected request: ${url}`)
      return { ok: true, status: 200, json: async () => body }
    } }
  return { state, dependencies, options: { origin: 'http://127.0.0.1:43110', taskId, jobId, output: join(dir, 'report.json'), timeoutMinutes: 1, pollSeconds: 1 }, evidence }
}

test('acceptance rejects remote/credentialed origins, invalid identity, duplicates and invalid deadlines', () => {
  for (const origin of ['https://127.0.0.1', 'http://example.com', 'http://192.168.1.2:43110', 'http://u:p@localhost', 'http://localhost/path', 'http://localhost/?x=1']) {
    assert.throws(() => parseModelRepairAcceptanceArgs([...args.slice(0, 1), origin, ...args.slice(2)]), /loopback/)
  }
  assert.throws(() => parseModelRepairAcceptanceArgs([...args, '--start', '--start']), /Duplicate/)
  assert.throws(() => parseModelRepairAcceptanceArgs([...args, '--timeout-minutes', '0']), /timeout/)
  assert.throws(() => parseModelRepairAcceptanceArgs([...args, '--poll-seconds', '31']), /poll/)
  assert.throws(() => parseModelRepairAcceptanceArgs(args.map(x => x === jobId ? '../other' : x)), /UUID/)
  assert.equal(parseModelRepairAcceptanceArgs(args).start, false)
})

test('default only collects prerequisites and evidence with hashes, never starts a job', async t => {
  const f = await fixture(t), report = await runModelRepairAcceptance(f.options, f.dependencies)
  assert.equal(report.status, 'ready-to-start'); assert.equal(f.state.posts, 0)
  assert.equal(report.execution, 'simulated'); assert.equal(report.startAttempted, false)
  assert.equal(report.evidenceSha256, createHash('sha256').update(JSON.stringify(report.evidence)).digest('hex'))
  const saved = JSON.parse(await readFile(f.options.output, 'utf8'))
  assert.equal(saved.evidence.original.evidence.PLUGIN_RUNTIME.environmentDigest, 'b'.repeat(64))
  assert.deepEqual(saved.preflight.warnings, ['Model connection not probed'])
})

test('explicit start admits once and keeps replay success separate from full acceptance', async t => {
  const f = await fixture(t), report = await runModelRepairAcceptance({ ...f.options, start: true }, f.dependencies)
  assert.equal(f.state.posts, 1); assert.equal(report.startAttempted, true)
  assert.equal(report.status, 'manual-review-required'); assert.equal(report.engineeringReplayVerified, true)
  assert.equal(report.evidence.repair.candidateDigest, 'c'.repeat(64))
})

test('blocked prerequisites never start or mutate policies', async t => {
  const f = await fixture(t); f.state.canStart = false
  const report = await runModelRepairAcceptance({ ...f.options, start: true }, f.dependencies)
  assert.equal(report.status, 'blocked'); assert.equal(f.state.posts, 0)
  assert.ok(f.state.requests.every(({ options }) => options.method === 'GET'))
})

test('existing interrupted repair is exported without replay even with --start', async t => {
  const f = await fixture(t); f.state.repair = { state: 'interrupted', rolledBack: false, error: 'App restarted; inspect runtime' }
  const report = await runModelRepairAcceptance({ ...f.options, start: true }, f.dependencies)
  assert.equal(report.status, 'interrupted'); assert.equal(f.state.posts, 0)
  assert.equal(report.evidence.repair.error, 'App restarted; inspect runtime')
})

test('observation deadline preserves running job and never cancels or repeats start', async t => {
  const f = await fixture(t); f.state.repair = { state: 'replaying', retryJobId: '33333333-3333-4333-8333-333333333333' }
  const report = await runModelRepairAcceptance({ ...f.options, start: true }, f.dependencies)
  assert.equal(report.status, 'observation-timeout'); assert.equal(f.state.posts, 0)
  assert.match(report.error, /WITHOUT --start/); assert.equal(report.evidence.repair.state, 'replaying')
  assert.ok(f.state.requests.every(({ options }) => options.method === 'GET'))
})

test('uncertain start failure is persisted and never retried', async t => {
  const f = await fixture(t), original = f.dependencies.fetchImpl
  f.dependencies.fetchImpl = async (url, options) => {
    if (options.method === 'POST') { f.state.posts++; throw new Error('connection dropped after admission') }
    return original(url, options)
  }
  const report = await runModelRepairAcceptance({ ...f.options, start: true }, f.dependencies)
  assert.equal(f.state.posts, 1); assert.equal(report.startAttempted, true); assert.equal(report.status, 'admission-or-observation-error')
  assert.match(report.recovery, /Never repeat admission/)
})

test('test-double or injected success is never classified as passed', async t => {
  const f = await fixture(t); f.state.repair = { state: 'succeeded' }; f.state.closeVerified = true; f.state.evidenceKind = 'TEST_DOUBLE'
  const report = await runModelRepairAcceptance(f.options, f.dependencies)
  assert.equal(report.status, 'manual-review-required'); assert.equal(report.execution, 'simulated')
})

test('wrong evidence identity fails and existing output is never overwritten', async t => {
  const f = await fixture(t), original = f.dependencies.fetchImpl
  f.dependencies.fetchImpl = async (url, options) => {
    const response = await original(url, options)
    if (url.endsWith('/evidence')) { const body = await response.json(); body.jobId = taskId; return { ...response, json: async () => body } }
    return response
  }
  const report = await runModelRepairAcceptance(f.options, f.dependencies)
  assert.equal(report.status, 'error'); assert.match(report.error, /identity mismatch/)
  await writeFile(f.options.output, 'previous evidence')
  await assert.rejects(runModelRepairAcceptance(f.options, f.dependencies), { code: 'EEXIST' })
  assert.equal(await readFile(f.options.output, 'utf8'), 'previous evidence')
})

test('non-Windows host reports unsupported without touching the App', async t => {
  const f = await fixture(t), report = await runModelRepairAcceptance(f.options, { ...f.dependencies, platform: 'darwin' })
  assert.equal(report.status, 'unsupported'); assert.equal(f.state.requests.length, 0)
})
