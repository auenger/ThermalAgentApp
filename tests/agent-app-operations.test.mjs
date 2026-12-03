import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentAppOperations } from '../apps/core/dist/agent-app-operations.js'
import { APP_OPERATIONS, resolveAppOperation } from '../apps/core/dist/app-operation-catalog.js'
import { modelApp, waitModel, confirmSpec } from './fixtures/model-preparation-app.mjs'

const session = `session-${randomUUID()}`
async function fixture(t, dispatch, observe = () => ({ terminal: false, status: 'RUNNING' })) {
  const home = await mkdtemp(join(tmpdir(), 'agent-operations-'))
  const operations = new AgentAppOperations(home, dispatch, observe)
  t.after(async () => { await operations.close(); await rm(home, { recursive: true, force: true }) })
  return { home, operations }
}

test('operation discovery has unique IDs and prevents arbitrary URLs or path traversal', () => {
  assert.equal(new Set(APP_OPERATIONS.map(op => op.id)).size, APP_OPERATIONS.length)
  for (const id of ['model.inspect', 'model.prepare', 'model.validate', 'repair.start', 'solve.baseline', 'iteration.start', 'plugin.engineering-policy', 'agent.restart', 'report.create']) assert.ok(APP_OPERATIONS.some(op => op.id === id))
  assert.throws(() => resolveAppOperation('http://external.example'), /Unknown/)
  for (const taskId of ['../secret', 'x?query=1', 'x/y', '%2e%2e']) assert.throws(() => resolveAppOperation('task.get', { taskId }), /parameter/)
})

test('durable command deduplication rejects changed input and never repeats an accepted side effect', async t => {
  let calls = 0
  const dispatch = async () => { calls++; return { status: 200, body: { saved: true } } }
  const f = await fixture(t, dispatch)
  const input = { operation: 'task.note', requestId: randomUUID(), params: { taskId: randomUUID() }, body: { author: 'DSH', content: 'one note' } }
  const results = await Promise.all([f.operations.execute(input, session), f.operations.execute({ ...input, body: { content: 'one note', author: 'DSH' } }, session)])
  assert.equal(calls, 1); assert.equal(results[0].command.id, results[1].command.id)
  await assert.rejects(f.operations.execute({ ...input, body: { author: 'DSH', content: 'different' } }, session), /different input/)
  const restored = new AgentAppOperations(f.home, dispatch, () => ({ terminal: false, status: 'RUNNING' }))
  t.after(() => restored.close())
  assert.equal((await restored.execute(input, session)).command.state, 'succeeded'); assert.equal(calls, 1)
})

test('only terminal engineering evidence wakes the session and transport retries preserve the event ID', async t => {
  const taskId = randomUUID(), jobId = randomUUID()
  let terminal = false
  const f = await fixture(t, async () => ({ status: 202, body: { job: { id: jobId, taskId, status: 'RUNNING' } } }), () => ({ terminal, status: terminal ? 'FAILED' : 'RUNNING' }))
  const input = { operation: 'model.inspect', requestId: randomUUID(), params: { taskId }, body: { version: '2024.2', healing: false } }
  const started = await f.operations.execute(input, session)
  assert.ok(started.watch)
  const delivered = []
  await f.operations.tick(async watch => { delivered.push(watch) })
  assert.equal(delivered.length, 0)
  terminal = true
  await f.operations.tick(async () => { throw new Error('DSH temporarily unavailable') })
  assert.equal(f.operations.list().watches[0].state, 'waiting')
  const saved = JSON.parse(await readFile(join(f.home, 'operations.json'), 'utf8'))
  saved.watches[0].nextDeliveryAt = 0
  await writeFile(join(f.home, 'operations.json'), JSON.stringify(saved))
  const restored = new AgentAppOperations(f.home, async () => { throw new Error('must not dispatch again') }, () => ({ terminal: true, status: 'FAILED' }))
  t.after(() => restored.close())
  await restored.tick(async watch => { delivered.push(watch) })
  await restored.tick(async watch => { delivered.push(watch) })
  assert.equal(delivered.length, 1); assert.equal(delivered[0].id, started.watch.id)
  assert.equal(delivered[0].observation.status, 'FAILED')
  await restored.execute(input, session)
  assert.equal(restored.list().watches.length, 1, 're-reading an accepted request must not create another continuation')
})

test('restart with an unknown dispatch outcome requests reconciliation without replaying', async t => {
  let finish
  const f = await fixture(t, () => new Promise(resolve => { finish = resolve }))
  const input = { operation: 'solve.baseline', requestId: randomUUID(), params: { taskId: randomUUID() }, body: {} }
  const started = await f.operations.execute(input, session)
  assert.equal(started.command.state, 'running'); assert.ok(started.watch)
  let calls = 0
  const restored = new AgentAppOperations(f.home, async () => { calls++; return { status: 200, body: {} } }, () => ({ terminal: false, status: 'RUNNING' }))
  assert.equal((await restored.execute(input, session)).command.state, 'interrupted')
  const events = []; await restored.tick(async watch => { events.push(watch) })
  assert.equal(calls, 0); assert.equal(events[0].observation.status, 'interrupted')
  await restored.close()
  finish({ status: 202, body: {} })
})

test('cancelling a watch during observation cannot re-enable continuation', async t => {
  let completeObservation
  const f = await fixture(t, async () => ({ status: 200, body: {} }), () => new Promise(resolve => { completeObservation = resolve }))
  const watch = f.operations.watch({ kind: 'model-job', id: randomUUID(), taskId: randomUUID() }, session, 'continue authorized task')
  const events = []
  const sweep = f.operations.tick(async event => { events.push(event) })
  f.operations.cancelWatch(watch.id, session)
  completeObservation({ terminal: true, status: 'SUCCEEDED' })
  await sweep
  assert.equal(events.length, 0); assert.equal(f.operations.list().watches[0].state, 'cancelled')
})

test('Agent commands complete CAD import, generation, validation, activation and Baseline through real App handlers', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const operations = f.app.appOperations
  async function command(operation, body, params = {}) {
    const result = await operations.execute({ operation, requestId: randomUUID(), params: { taskId: f.task.id, ...params }, ...(body ? { body } : {}) }, session)
    const deadline = Date.now() + 5000
    let entry = result.command
    while (entry.state === 'running' && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 10)); entry = operations.getCommand(entry.id, session) }
    assert.equal(entry.state, 'succeeded', JSON.stringify(entry))
    return entry.result
  }
  f.controls.delay = 30
  const imported = await command('model.inspect', { version: '2024.2', healing: false })
  await waitModel(f, imported.job.id)
  const context = await command('model.context')
  const { spec } = await command('model.initial-spec', undefined, { inspectionId: context.inspections[0].id })
  const saved = await command('model.save-spec', { spec: confirmSpec(spec), expectedVersion: 0 })
  const prepared = await command('model.prepare', { draftVersion: saved.draft.version })
  const generated = await waitModel(f, prepared.job.id)
  const preparation = generated.context.preparations.at(-1)
  const validation = await command('model.validate', {}, { preparationId: preparation.id })
  await waitModel(f, validation.job.id)
  const activated = await command('model.activate', { expectedVersion: f.task.version }, { preparationId: preparation.id })
  const ready = await command('task.transition', { expectedVersion: activated.task.version, status: 'READY' })
  const solve = await command('solve.baseline', { projectPath: ready.task.requirementSnapshot.projectPath })
  assert.ok(solve.attempt.id)
  const deadline = Date.now() + 5000
  while (f.app.database.getAttempt(solve.attempt.id).status === 'RUNNING' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(f.app.database.getAttempt(solve.attempt.id).status, 'SUCCEEDED')
  const events = []; await operations.tick(async watch => { events.push(watch) })
  assert.ok(events.length >= 4)
  assert.ok(events.every(event => event.observation.terminal))
  assert.deepEqual(f.controls.calls.map(call => call.method), ['inspect', 'prepare', 'validate', 'solve'])
  const preflight = await fetch(`${f.base}/api/app-operations`)
  assert.equal(preflight.status, 200)
  const remoteOrigin = await fetch(`${f.base}/api/agent/operations/watches/${events[0].id}/cancel`, { method: 'POST', headers: { Origin: 'https://untrusted.example' } })
  assert.equal(remoteOrigin.status, 403)
})

test('shared handler preserves engineering failures and stale versions for Agent callers', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const input = { operation: 'model.prepare', requestId: randomUUID(), params: { taskId: f.task.id }, body: { draftVersion: 99 } }
  const failed = await f.app.appOperations.execute(input, session)
  assert.equal(failed.command.state, 'failed')
  assert.equal(failed.command.httpStatus, 409)
  assert.equal(failed.command.result.error.code, 'DRAFT_CONFLICT')
  assert.equal(f.controls.calls.length, 0)
})

test('model files stream through the App upload/download contract without embedding binary data in model context', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const bytes = Buffer.from('STEP streamed fixture')
  const source = join(f.home, 'agent-upload.step'); await writeFile(source, bytes)
  const uploaded = await f.app.appOperations.execute({ operation: 'model.upload', requestId: randomUUID(), filePath: source }, session)
  assert.equal(uploaded.command.state, 'succeeded')
  const model = uploaded.command.result.model
  assert.equal(model.originalName, 'agent-upload.step')
  assert.equal(model.sizeBytes, bytes.length)
  assert.deepEqual(await readFile(f.app.artifacts.resolveArtifact(model.sha256)), bytes)
  const downloaded = await f.app.appOperations.execute({ operation: 'model.file', requestId: randomUUID(), params: { taskId: f.task.id, sha256: f.task.requirementSnapshot.modelSha256 } }, session)
  assert.equal(downloaded.command.state, 'succeeded', JSON.stringify(downloaded.command))
  assert.ok(downloaded.command.result.download.path.includes('agent-downloads'))
  assert.deepEqual(await readFile(downloaded.command.result.download.path), Buffer.from('STEP TEST DOUBLE'))
})

test('cancelling a task revokes its automatic continuation while preserving its failed/cancelled job evidence', async t => {
  const f = await modelApp(); t.after(() => f.close())
  f.controls.delay = 500
  const started = await f.app.appOperations.execute({ operation: 'model.inspect', requestId: randomUUID(), params: { taskId: f.task.id }, body: { version: '2024.2', healing: false } }, session)
  assert.ok(started.watch)
  const cancelled = await f.request('/transitions', { status: 'CANCELLED', expectedVersion: f.task.version })
  assert.equal(cancelled.response.status, 200)
  await waitModel(f, started.command.result.job.id)
  assert.equal(f.app.appOperations.list(session).watches.find(watch => watch.id === started.watch.id).state, 'cancelled')
  let wakes = 0; await f.app.appOperations.tick(async () => { wakes++ })
  assert.equal(wakes, 0)
})

test('task cancellation fences a command whose asynchronous response has not yet registered its watch', async t => {
  let completeDispatch
  const taskId = randomUUID()
  const f = await fixture(t, () => new Promise(resolve => { completeDispatch = resolve }))
  const admission = f.operations.execute({ operation: 'model.inspect', requestId: randomUUID(), params: { taskId }, body: { version: '2024.2', healing: false } }, session)
  f.operations.cancelTaskWatches(taskId)
  completeDispatch({ status: 202, body: { job: { id: randomUUID(), taskId, status: 'RUNNING' } } })
  const result = await admission
  assert.equal(result.command.continuationCancelled, true)
  assert.equal(result.watch, undefined)
  assert.equal(f.operations.list().watches.length, 0)
})

test('DSH replaces a draft CAD model, clears stale identities and cannot reuse the old model configuration', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const imported = await f.request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  const done = await waitModel(f, imported.body.job.id)
  const { spec } = (await f.request(`/cad-inspections/${done.job.inspectionId}/initial-spec`)).body
  await f.request('/model-spec', { spec: confirmSpec(spec), expectedVersion: 0 }, 'PUT')
  const generated = await f.request('/model-preparations', { requestId: randomUUID(), draftVersion: 1 })
  const oldPrep = (await waitModel(f, generated.body.job.id)).context.preparations.at(-1)
  const newer = await f.app.artifacts.putBytes(Buffer.from('replacement CAD bytes'), 'replacement.step')
  f.app.database.upsertArtifact(newer)
  const oldTask = f.app.database.getTask(f.task.id)
  const replaced = await f.app.appOperations.execute({ operation: 'task.replace-model', requestId: randomUUID(), params: { taskId: f.task.id }, body: { sha256: newer.sha256, expectedVersion: oldTask.version } }, session)
  assert.equal(replaced.command.state, 'succeeded', JSON.stringify(replaced.command))
  const { task, mode } = replaced.command.result
  assert.equal(mode, 'updated-draft'); assert.equal(task.id, f.task.id)
  assert.equal(task.requirementSnapshot.modelSha256, newer.sha256)
  assert.equal(task.requirementSnapshot.sourceModel, undefined)
  assert.equal(task.requirementSnapshot.simulationInput, undefined)
  assert.equal(task.requirementSnapshot.planConfirmed, false)
  const invalid = await f.request('/model-preparations', { requestId: randomUUID(), draftVersion: 1 })
  assert.equal(invalid.body.error.code, 'MODEL_SOURCE_CHANGED')
  const oldValidation = await f.request(`/model-preparations/${oldPrep.id}/validate`, { requestId: randomUUID() })
  assert.equal(oldValidation.body.error.code, 'MODEL_SOURCE_CHANGED')
  assert.equal((await f.request('/model-preparations')).body.preparations[0].projectSha256, oldPrep.projectSha256)
  const newImport = await f.request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  const newDone = await waitModel(f, newImport.body.job.id)
  assert.equal(newDone.context.inspections.at(-1).sourceSha256, newer.sha256)
})

test('model replacement after task confirmation creates a related draft without rewriting the original task', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const original = f.app.database.transitionTask(f.task.id, 'READY', f.task.version)
  const artifact = await f.app.artifacts.putBytes(Buffer.from('replacement AEDT'), 'replacement.aedt'); f.app.database.upsertArtifact(artifact)
  const result = await f.app.appOperations.execute({ operation: 'task.replace-model', requestId: randomUUID(), params: { taskId: original.id }, body: { sha256: artifact.sha256, expectedVersion: original.version } }, session)
  assert.equal(result.command.state, 'succeeded', JSON.stringify(result.command))
  assert.equal(result.command.result.mode, 'forked')
  const child = result.command.result.task
  assert.notEqual(child.id, original.id)
  assert.equal(child.executionStatus, 'DRAFT')
  assert.equal(child.requirementSnapshot.parentTaskId, original.id)
  assert.equal(child.requirementSnapshot.modelKind, 'AEDT')
  assert.deepEqual(f.app.database.getTask(original.id), original)
})
