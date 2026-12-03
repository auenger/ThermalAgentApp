import { parsePluginExecutionIdentity } from '@thermal-agent/contracts'
import type { DshStatus } from './dsh-host.js'
import type { ModelPreparationManager } from './model-preparations.js'
import type { ModelJobRepairs } from './model-job-repairs.js'
import type { PluginHost } from './plugin-host.js'
import { pluginEnvironmentDigest } from './plugin-store.js'

/** No model request, policy write, candidate execution or AEDT launch. */
export async function inspectModelJobRepairReadiness(taskId: string, jobId: string, dependencies: {
  manager: ModelPreparationManager; repairs: ModelJobRepairs; plugins: PluginHost; dsh: DshStatus
  platform?: NodeJS.Platform
}) {
  const { manager, repairs, plugins, dsh } = dependencies
  const diagnosis = await manager.diagnosis(taskId, jobId)
  const status = plugins.status()
  const identity = parsePluginExecutionIdentity(diagnosis.evidence.PLUGIN_RUNTIME)
  const runtime = status.runtimes.find(item => item.id === 'icepak-pyaedt')
  const digest = status.active?.['icepak-pyaedt']?.current
  const revision = status.revisions?.find(item => item.digest === digest)
  const currentIdentity = digest && revision && runtime?.environment ? { pluginId: 'icepak-pyaedt', pluginVersion: revision.manifest.version,
    packageDigest: digest, environmentDigest: pluginEnvironmentDigest(runtime.environment) } : null
  const matches = !!identity && plugins.isCurrentIcepakRuntime(identity)
  const differences: string[] = []
  if (!identity?.packageDigest) differences.push('missing-job-runtime')
  if (runtime?.phase && runtime.phase !== 'ready' || runtime?.error || runtime?.result?.status === 'busy') differences.push('runtime-not-ready')
  if (identity && currentIdentity) {
    if (identity.packageDigest !== currentIdentity.packageDigest || identity.pluginVersion !== currentIdentity.pluginVersion) differences.push('plugin-changed')
    if (identity.environmentDigest !== currentIdentity.environmentDigest) differences.push('environment-changed')
  }
  if (!matches && !differences.length) differences.push('runtime-unavailable-or-untrusted')
  const recreate = !matches && differences.some(value => value !== 'runtime-not-ready' && value !== 'runtime-unavailable-or-untrusted')
  const runtimeDetail = differences.includes('runtime-not-ready') ? '运行时正在检查、忙碌或不可用；先读取 plugin.status，等待空闲并刷新环境。'
    : `原作业身份与当前运行身份不匹配（${differences.join('、')}）。${recreate ? '请在当前环境重新导入 CAD、按真实对象恢复配置、重新生成并验证工程；仅重试旧验证会继续沿用旧插件身份。' : '先刷新插件环境并读取实际身份，再决定是否需要重新建立故障证据。'}`
  const existingRepair = repairs.list(taskId).find(item => item.jobId === jobId) ?? null
  const checks: Array<{ id: string; label: string; passed: boolean; detail: string }> = []
  const check = (id: string, label: string, passed: boolean, detail: string) => checks.push({ id, label, passed, detail })
  check('windows', 'Windows AEDT 执行环境', (dependencies.platform ?? process.platform) === 'win32', '真实 AEDT 修复验收需要 Windows；其他平台只能检查流程，不能作为实机通过证据。')
  check('dsh-ready', 'DSH 服务已就绪', dsh.phase === 'ready', `当前状态：${dsh.phase}。服务就绪不代表模型账号或额度可用。`)
  check('draft-task', '任务处于草稿阶段', diagnosis.taskStatus === 'DRAFT', `当前任务状态：${diagnosis.taskStatus}`)
  check('failed-job', '存在可修复的失败建模作业', diagnosis.job.status === 'FAILED' && ['INSPECT', 'PREPARE', 'VALIDATE'].includes(diagnosis.job.kind), `${diagnosis.job.kind} / ${diagnosis.job.status}；不包含 Baseline 求解重放。`)
  check('runtime-evidence', '原作业包含受管执行身份', !!identity?.packageDigest && !!identity.environmentDigest, '需要原作业的插件包和环境摘要；旧记录缺失时须重新收集故障证据。')
  check('current-runtime', '故障版本与当前环境一致', matches, runtimeDetail)
  check('updates-enabled', '允许插件版本切换', status.automaticUpdates, '请在设置 → 插件管理开启自动获取并选择兼容版本。')
  check('engineering-validation', '已配置工程样例与求解预算', runtime?.engineeringValidation?.configured === true, '请在高级维护导入工程验证配置；修复应用会执行配置授权的参考与候选样例求解。')
  check('version-not-held', '插件未固定在回退版本', !status.held['icepak-pyaedt'], '固定版本时应先确认是否恢复版本选择。')
  check('host-idle', '没有冲突的工程或修复作业', !manager.busy && !repairs.busy && !runtime?.busy && !status.repairJobs.jobs.some(job => ['running', 'dispatching', 'stopping'].includes(job.state)), '等待其他作业结束后重试；检查结果不会预占执行锁，启动时仍会再次核对。')
  check('not-already-requested', '此故障尚未发起修复', !existingRepair, existingRepair ? `已存在 ${existingRepair.state} 修复记录；请查看原记录，不重复消耗模型或求解预算。` : '每个失败作业只发起一次修复流程。')
  const blocked = checks.filter(item => !item.passed).map(item => item.id)
  const version = diagnosis.inputIdentity?.spec?.aedtVersion ?? diagnosis.job.input?.version ?? null
  const configurationOperation = diagnosis.job.preparationId ? 'model.rebase-spec' : 'model.initial-spec'
  const rebuildOperations = ['model.context', 'model.inspect', configurationOperation, 'model.save-spec', 'model.prepare', 'model.validate']
  const steps: Array<{ condition: string; operations: string[]; instruction: string; input?: unknown }> = []
  if (blocked.includes('windows')) steps.push({ condition: 'windows', operations: ['node.local', 'node.discovery'], instruction: '确认可访问的真实 Windows AEDT 执行环境；当前节点不支持时明确说明所缺执行条件，不把模拟检查当作实机通过。' })
  if (blocked.includes('dsh-ready')) steps.push({ condition: 'dsh-ready', operations: ['agent.status', 'agent.restart'], instruction: '恢复 DSH 运行时后继续同一任务；账号或网络不可用时报告真实原因。' })
  if (blocked.includes('host-idle') || differences.includes('runtime-not-ready')) steps.push({ condition: 'host-idle', operations: ['model.context', 'app.history', 'plugin.status'], instruction: '读取占用中的实际作业并登记 thermal_app_watch，结束当前轮等待完成事件；运行时刷新可通过 plugin.reconcile 等待，不反复请求模型轮询。' })
  if (blocked.includes('updates-enabled')) steps.push({ condition: 'updates-enabled', operations: ['plugin.policy'], input: { automaticUpdates: true }, instruction: '依据既有任务授权调整插件更新策略；该变化可能改变环境身份，应在重新收集故障证据前完成。' })
  if (blocked.includes('version-not-held')) steps.push({ condition: 'version-not-held', operations: ['plugin.resume'], input: { id: 'icepak-pyaedt' }, instruction: '解除旧回退版本固定并重新检查当前兼容版本。' })
  if (blocked.includes('engineering-validation')) steps.push({ condition: 'engineering-validation', operations: ['plugin.status', 'plugin.engineering-policy'], instruction: '由 DSH 检查本机可信工程样例、实际 AEDT 路径及既有求解预算并配置验证。只有确实缺少样例、许可证或无法确定的工程预算时询问，不要求用户去设置页面点按钮。' })
  if (blocked.includes('draft-task')) steps.push({ condition: 'draft-task', operations: ['task.get', 'task.replace-model'], instruction: '保留已开始任务的历史，以同一源 CAD 派生任务草稿；后续使用返回的 task.id。配置迁移时 sourceTaskId 指向原任务。' })
  if (recreate || blocked.includes('draft-task')) steps.push({ condition: 'refresh-task-evidence', operations: rebuildOperations,
    input: { taskId, sourceJobId: jobId, version, configuration: diagnosis.job.preparationId ? { operation: 'model.rebase-spec', sourceTaskId: taskId, sourceJobId: jobId } : { operation: 'model.initial-spec' } },
    instruction: '先完成策略和环境配置，再重新导入同一源 CAD。依据原失败作业的冻结配置迁移材料、功率与工况，使用返回的新 inspectionId、draftVersion 和 job.id；重新生成并验证，不能只重试沿用旧身份的验证。迁移的差异由 DSH 根据证据处理，已有工程输入不重复询问。' })
  else if (!matches && !differences.includes('runtime-not-ready')) steps.push({ condition: 'refresh-runtime', operations: ['plugin.status', 'plugin.reconcile', 'repair.preflight'], instruction: '先恢复可信且可用的运行时，再按新身份核对旧故障；不关闭版本校验。' })
  if (blocked.includes('not-already-requested')) steps.push({ condition: 'existing-repair', operations: ['repair.list', 'repair.diagnosis'], instruction: '继续检查已有修复和 retryJobId；运行中等待终态，失败或中断后先读取新证据，不重复启动同一旧故障记录。' })
  const ready = !blocked.length
  if (ready) steps.push({ condition: 'ready', operations: ['repair.start'], input: { taskId, jobId }, instruction: '在既有任务目标内直接启动受管修复，由宿主验证候选并一次重试；等待真实终态。' })
  return { schemaVersion: 1, scope: 'windows-aedt-model-job-repair', taskId, jobId,
    canStart: ready, existingRepair: existingRepair ? { state: existingRepair.state, retryJobId: existingRepair.retryJobId, error: existingRepair.error } : null,
    resolution: { mode: 'agent-managed', status: ready ? 'ready' : blocked.includes('windows') ? 'executor-unavailable' : blocked.includes('host-idle') ? 'waiting' : 'recover-prerequisites',
      taskId, sourceJobId: jobId, originalFailure: diagnosis.job.error ?? null, blockedChecks: blocked, steps,
      userInteraction: '仅缺少无法推断的工程输入、执行环境访问或外部账号/许可证时询问；应用内的恢复步骤由 DSH 执行。',
      completion: '重新验证通过即继续原任务后续目标；仍失败则对新失败 job.id 读取诊断、重新检查并启动修复。几何验证、真实 AEDT 版本与原始失败证据必须保留。' },
    runtimeComparison: { matches, original: identity ?? null, current: currentIdentity, differences,
      note: '环境摘要包含 Python、AEDT 安装与启动绑定、工程样例和验证策略；配置变化也会使旧证据过期。' },
    recovery: matches ? null : { reason: differences,
      operations: recreate ? [...rebuildOperations, 'repair.preflight'] : ['plugin.status', 'plugin.reconcile', 'repair.preflight'],
      instruction: runtimeDetail },
    checks, warnings: ['未发送模型请求，模型账号、额度与响应质量需由后续真实修复会话验证。', '此检查不会开启策略或启动求解；可由 Agent 根据既有目标执行后续操作。'] }
}
