import type { Context } from '@deepseek-ai/cordis'
import type { SessionSelectModelRequest } from '@deepseek-ai/dsh-api-session-controller'

/** Use the same native selection API as the DSH model picker; never edit provider storage. */
export async function controlSessionModel(ctx: Context, workspaceDir: string, action: 'models' | 'get-model' | 'select-model', input: Record<string, unknown>) {
  if (action === 'models') {
    const catalog = await ctx.sessionController.modelCatalog()
    return { ...catalog, failures: catalog.failures.map(item => ({ id: item.id, name: item.name, message: 'Provider catalog unavailable; inspect DSH provider settings.' })) }
  }
  if (typeof input.sessionId !== 'string' || !/^session-[a-f0-9-]{36}$/iu.test(input.sessionId)) throw new Error('Invalid session ID')
  const sessionId = input.sessionId as SessionSelectModelRequest['sessionId']
  const { meta } = await ctx.sessionController.inspect(sessionId, AbortSignal.timeout(5000))
  if (meta.cwd !== workspaceDir || meta.origin === 'subagent' || meta.agentPreset === 'thermal-plugin-repair') throw new Error('Model selection requires an ordinary App session')
  if (action === 'get-model') {
    const projection = await ctx.sessionController.projections({ sessionId }, AbortSignal.timeout(5000))
    return { sessionId, selection: projection?.values.modelSelection ?? null }
  }
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) throw new Error('Cannot change the model of an archived session')
  for (const key of ['provider', 'model']) if (typeof input[key] !== 'string' || !String(input[key]).trim() || String(input[key]).length > 500) throw new Error(`Invalid ${key}`)
  if (input.reasoningEffort !== undefined && (typeof input.reasoningEffort !== 'string' || input.reasoningEffort.length > 100)) throw new Error('Invalid reasoning effort')
  const result = await ctx.sessionController.selectModel({ sessionId, provider: String(input.provider), model: String(input.model),
    ...(input.reasoningEffort !== undefined ? { reasoningEffort: String(input.reasoningEffort) } : {}) })
  return { sessionId, ...result, effective: 'next-model-request' }
}
