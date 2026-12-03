import type { Context } from '@deepseek-ai/cordis'
import type { SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller'

/** Resume only an existing ordinary App session, using a durable Core watch as the event. */
export async function continueAppOperation(ctx: Context, workspaceDir: string, bridgeUrl: string, token: string, input: Record<string, unknown>) {
  if (typeof input.sessionId !== 'string' || !/^session-[a-f0-9-]{36}$/iu.test(input.sessionId) ||
    typeof input.watchId !== 'string' || !/^[a-f0-9-]{36}$/iu.test(input.watchId)) throw new Error('Invalid operation continuation')
  const sessionId = input.sessionId as SessionPromptRequest['sessionId']
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) return { accepted: true, skipped: 'archived' }
  const { meta } = await ctx.sessionController.inspect(sessionId, AbortSignal.timeout(5000))
  if (meta.cwd !== workspaceDir || meta.origin === 'subagent' || meta.agentPreset === 'thermal-plugin-repair') throw new Error('Not an ordinary App session')
  const response = await fetch(`${bridgeUrl}/v1/app/state?sessionId=${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('Core operation state unavailable')
  const data = await response.json() as { watches: Array<{ id: string; state: string; observation?: { terminal: boolean; status: string }; resource: { kind: string; id: string; taskId?: string } }> }
  const watch = data.watches.find(item => item.id === input.watchId)
  if (!watch || watch.state !== 'delivering' || watch.observation?.terminal !== true) throw new Error('Core has not admitted this continuation')
  // The stable RPC ID is deduplicated by DSH against its persisted inbox and session events.
  return ctx.sessionController.prompt({ sessionId, requestId: `app-operation-${watch.id}` as SessionPromptRequest['requestId'], mode: 'queue',
    content: [{ type: 'text', text: `App 作业状态事件：watchId=${watch.id}，resource=${watch.resource.kind}/${watch.resource.id}`
      + `${watch.resource.taskId ? `，taskId=${watch.resource.taskId}` : ''}，status=${watch.observation.status}。`
      + '请先调用 thermal_app_state 读取该事件对应的操作和等待记录，再读取任务及实际工程结果，继续完成用户此前已授权的目标。'
      + '若原操作已执行，不要重复提交；结果未知或重启中断时先核对现存作业。若用户已停止任务或改变目标，遵循最新要求。'
      + '此消息仅通知状态变化，不增加新目标，不代表工程验证通过；依据真实证据决定后续步骤。' }],
  }, AbortSignal.timeout(5000))
}
