import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { controlSessionModel } from '../plugins/dsh-thermal/dist/session-model-control.js'

function fixture() {
  const sessionId = `session-${randomUUID()}`, calls = []
  const state = { meta: { cwd: '/App workspace', origin: 'user', agentPreset: 'thermal-agent' }, selected: { provider: 'provider-a', model: 'model-a' } }
  const ctx = { workspaceRegistry: { archivedSessionIds: [] }, sessionController: {
    inspect: async id => { assert.equal(id, sessionId); return { meta: state.meta } },
    projections: async () => ({ values: { modelSelection: { lastUsed: state.selected, next: state.selected } } }),
    selectModel: async request => { calls.push(request); const { sessionId: _id, ...selected } = request; state.selected = selected; return { selected } },
    modelCatalog: async () => ({ default: state.selected, routableProviders: ['provider-a'], groups: [{ id: 'provider-a', models: [{ id: 'model-a' }, { id: 'model-b' }] }], failures: [{ id: 'offline', name: 'Unavailable', message: 'provider-sensitive-error' }] }),
  } }
  return { sessionId, calls, state, ctx, run: (action, input = {}) => controlSessionModel(ctx, '/App workspace', action, { sessionId, ...input }) }
}
test('DSH reads routable models and switches its session through the native model picker API', async () => {
  const f = fixture()
  const catalog = await f.run('models')
  assert.equal(catalog.groups[0].models.length, 2)
  assert.ok(!JSON.stringify(catalog).includes('provider-sensitive-error'))
  const result = await f.run('select-model', { provider: 'provider-a', model: 'model-b', reasoningEffort: 'high' })
  assert.equal(result.effective, 'next-model-request')
  assert.deepEqual(f.calls, [{ sessionId: f.sessionId, provider: 'provider-a', model: 'model-b', reasoningEffort: 'high' }])
  assert.equal((await f.run('get-model')).selection.next.model, 'model-b')
})
test('foreign, repair and archived sessions cannot have their model changed', async () => {
  const f = fixture(), selection = { provider: 'provider-a', model: 'model-b' }
  f.state.meta.cwd = '/foreign'; await assert.rejects(f.run('select-model', selection), /ordinary App/)
  f.state.meta.cwd = '/App workspace'; f.state.meta.agentPreset = 'thermal-plugin-repair'; await assert.rejects(f.run('select-model', selection), /ordinary App/)
  f.state.meta.agentPreset = 'thermal-agent'; f.ctx.workspaceRegistry.archivedSessionIds.push(f.sessionId)
  await assert.rejects(f.run('select-model', selection), /archived/)
  assert.equal(f.calls.length, 0)
})
