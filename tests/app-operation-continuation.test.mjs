import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { continueAppOperation } from '../plugins/dsh-thermal/dist/operation-continuation.js'

async function fixture(t) {
  const sessionId = `session-${randomUUID()}`, watchId = randomUUID(), workspace = '/test/App workspace'
  const watch = { id: watchId, state: 'delivering', observation: { terminal: true, status: 'SUCCEEDED' }, resource: { kind: 'operation', id: randomUUID() } }
  const prompts = [], calls = []
  let meta = { cwd: workspace, agentPreset: 'thermal-agent', origin: 'user' }
  const ctx = { workspaceRegistry: { archivedSessionIds: [] }, sessionController: {
    inspect: async id => { calls.push(id); return { meta } },
    prompt: async request => { prompts.push(request); return { accepted: true } },
  } }
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer test-token')
    response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ watches: [watch] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const run = () => continueAppOperation(ctx, workspace, `http://127.0.0.1:${server.address().port}`, 'test-token', { sessionId, watchId })
  return { ctx, watch, prompts, calls, sessionId, watchId, run, setMeta: value => { meta = value } }
}
test('terminal Core events queue a continuation in the original session with a stable deduplicated request ID', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.run(), { accepted: true })
  await f.run()
  assert.equal(f.prompts[0].sessionId, f.sessionId)
  assert.equal(f.prompts[0].mode, 'queue')
  assert.equal(f.prompts[0].requestId, f.prompts[1].requestId)
  assert.match(f.prompts[0].content[0].text, /thermal_app_state/)
  assert.match(f.prompts[0].content[0].text, /不增加新目标/)
})
test('cancelled/nonterminal watches and repair or foreign sessions cannot trigger an ordinary continuation', async t => {
  const f = await fixture(t)
  f.watch.state = 'cancelled'; await assert.rejects(f.run(), /not admitted/)
  f.watch.state = 'delivering'; f.watch.observation.terminal = false; await assert.rejects(f.run(), /not admitted/)
  f.watch.observation.terminal = true
  f.setMeta({ cwd: '/other', agentPreset: 'thermal-agent' }); await assert.rejects(f.run(), /ordinary/)
  f.setMeta({ cwd: '/test/App workspace', agentPreset: 'thermal-plugin-repair' }); await assert.rejects(f.run(), /ordinary/)
  assert.equal(f.prompts.length, 0)
})
test('archiving a session settles its watch without resuming or inspecting it', async t => {
  const f = await fixture(t)
  f.ctx.workspaceRegistry.archivedSessionIds.push(f.sessionId)
  assert.deepEqual(await f.run(), { accepted: true, skipped: 'archived' })
  assert.equal(f.calls.length, 0); assert.equal(f.prompts.length, 0)
})
