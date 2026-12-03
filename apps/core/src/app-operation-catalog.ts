/** Public App commands. DSH and the UI execute the same HTTP handlers and checks. */
export interface AppOperation {
  id: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  description: string
  input?: Record<string, string>
  file?: boolean
}
const op = (id: string, method: AppOperation['method'], path: string, description: string, input?: Record<string, string>): AppOperation => ({ id, method, path, description, ...(input ? { input } : {}) })
const task = '/api/tasks/{taskId}'
const plugin = '/api/plugin-runtime'
const script = `${task}/script-iterations`
export const APP_OPERATIONS: readonly AppOperation[] = [
  op('app.health', 'GET', '/api/health', 'Core 健康状态'),
  op('app.workspace', 'GET', '/api/workspace', '本地工作目录'),
  op('app.operations', 'GET', '/api/app-operations', '操作目录；query.query 可搜索'),
  op('app.history', 'GET', '/api/agent/operations', '持久化操作摘要与等待事件'),
  op('app.cancel-watch', 'POST', '/api/agent/operations/watches/{watchId}/cancel', '停止指定自动续跑等待；实际工程进程另行取消'),
  op('task.list', 'GET', '/api/tasks', '任务列表；query.limit 可控制数量'),
  op('task.get', 'GET', task, '任务、运行、尝试、事件和参数计划'),
  op('task.create', 'POST', '/api/tasks', '创建任务；已有任务优先继续', { title: 'string', description: 'string', requirementSnapshot: 'object；模型摘要、版本、目标、约束等' }),
  op('task.update', 'PATCH', task, '更新草稿；先读取当前任务，不丢弃原有 requirementSnapshot', { title: 'string', description: 'string', requirementSnapshot: '完整 object；planConfirmed 可由 Agent 基于已有需求设为 true', expectedVersion: '当前 task.version' }),
  op('task.replace-model', 'POST', `${task}/replace-model`, '更换任务工程模型；草稿更新绑定，已开始的任务派生新草稿，保留原任务与证据；不继承旧模型验证或计划确认', { sha256: 'model.upload 返回的工程文件摘要', expectedVersion: '当前 task.version' }),
  op('task.transition', 'POST', `${task}/transitions`, '确认任务 READY 或取消 CANCELLED；工程完整性检查仍适用', { status: 'READY | CANCELLED', expectedVersion: '当前 task.version', reason: 'string' }),
  op('task.note', 'POST', `${task}/notes`, '添加执行说明', { author: 'string', content: 'string' }),
  op('task.approve', 'POST', `${task}/approval`, '记录任务结果判定；根据实际证据执行', { decision: 'APPROVED | REJECTED', expectedVersion: '当前 task.version', reason: 'string' }),
  { ...op('model.upload', 'POST', '/api/models/upload', '上传本机模型文件；传 filePath，返回模型摘要与托管路径'), file: true },
  op('model.check', 'POST', '/api/models/{sha256}/check', '检查模型求解能力', { version: 'AEDT 版本，例如 2024.2' }),
  op('model.files', 'GET', `${task}/model-files`, '任务关联的模型与产物文件'),
  op('model.file', 'GET', `${task}/model-files/{sha256}`, '下载任务模型到工作目录'),
  op('model.location', 'POST', `${task}/model-files/{sha256}/location`, '获取模型本机路径'),
  op('model.workspace-location', 'POST', `${task}/model-files/location`, '获取任务文件工作目录'),
  op('model.cad-source', 'GET', `${task}/cad-source/{sha256}`, '下载原始 CAD'),
  op('model.artifact', 'GET', `${task}/model-artifacts/{sha256}`, '下载建模产物'),
  op('model.context', 'GET', `${task}/model-preparations`, '导入、配置草稿、建模版本、作业、材料与模板'),
  op('model.inspect', 'POST', `${task}/cad-inspections`, '用当前运行环境重新导入 CAD；环境变化时从此处建立新证据', { requestId: '8–100 字符的幂等请求 ID', version: '2024.2 等真实 AEDT 版本', healing: 'boolean' }),
  op('model.initial-spec', 'GET', `${task}/cad-inspections/{inspectionId}/initial-spec`, '根据成功导入创建配置骨架；补全真实材料、功率、工况'),
  op('model.rebase-spec', 'POST', `${task}/cad-inspections/{inspectionId}/rebase-spec`, '环境或插件变化后，把原建模作业冻结的工程输入迁移至同一 CAD 的新导入；只对唯一且几何一致的实体保留材料、功率和确认，返回差异后由 Agent 继续；不保存或生成工程', { sourceJobId: '原建模作业 ID，需有 preparationId；也可用于求解失败后迁移成功建模版本', sourceTaskId: '可选；跨派生任务迁移时为 parentTaskId' }),
  op('model.save-spec', 'PUT', `${task}/model-spec`, '保存完整热模型配置；确认字段须有用户需求或工程证据依据', { spec: '完整 ThermalModelSpec；来自 initial-spec', expectedVersion: '配置草稿版本，首次为 0' }),
  op('model.prepare', 'POST', `${task}/model-preparations`, '从已保存配置生成工程', { requestId: '幂等请求 ID', draftVersion: '当前配置草稿版本' }),
  op('model.validate', 'POST', `${task}/model-preparations/{preparationId}/validate`, '验证生成工程；沿用生成时的插件身份', { requestId: '新的幂等请求 ID' }),
  op('model.activate', 'POST', `${task}/model-preparations/{preparationId}/activate`, '把通过检查的工程绑定为任务求解输入', { expectedVersion: '当前 task.version' }),
  op('model.cancel', 'POST', `${task}/model-preparation-jobs/{jobId}/cancel`, '取消建模作业'),
  op('model.visual-state', 'GET', `${task}/cad-visual-state`, '读取对象对应与可视配置；query.inspectionId 可指定导入'),
  op('model.save-visual-state', 'PUT', `${task}/cad-visual-state`, '保存对象对应与可视配置', { state: 'CadVisualState', expectedVersion: '当前显示配置版本' }),
  op('repair.list', 'GET', `${task}/model-job-repairs`, '建模修复记录'),
  op('repair.diagnosis', 'GET', `${task}/model-job-repairs/{jobId}/diagnosis`, '失败阶段、输入与运行身份'),
  op('repair.preflight', 'GET', `${task}/model-job-repairs/{jobId}/preflight`, '修复条件及环境变化后的恢复路径'),
  op('repair.start', 'POST', `${task}/model-job-repairs/{jobId}/start`, '启动经过工程验证的插件修复与一次原作业重试；旧身份不匹配时先重新导入和建模'),
  op('repair.evidence', 'GET', `${task}/model-job-repairs/{jobId}/evidence`, '修复闭环证据'),
  op('solve.baseline', 'POST', `${task}/runs/baseline`, '启动 Baseline；任务需 READY 且工程检查通过', { projectPath: '任务工程托管路径', version: '真实 AEDT 版本', design: '设计名（可选）', setup: '求解设置（可选）', cores: '核数（可选）' }),
  op('solve.candidate', 'POST', `${task}/runs/candidate`, '启动风扇候选求解；通用参数变更使用 parameters.plan/execute', { expectedVersion: '当前 task.version（可选）', fanSpeedRatio: '大于 1 且不超过 1.5', version: 'AEDT 版本（可选）', setup: '设置名（可选）', cores: '核数（可选）', minImprovementC: '非负改善目标（可选）' }),
  op('solve.retry', 'POST', `${task}/runs/retry`, '重试最新求解', { expectedVersion: '当前 task.version' }),
  op('solve.cancel', 'POST', '/api/attempts/{attemptId}/cancel', '取消求解；检查终态确认进程退出'),
  op('solve.artifact', 'GET', `${task}/runs/{runId}/attempts/{attemptId}/artifacts/{sha256}`, '下载求解产物'),
  op('parameters.context', 'GET', `${task}/parameters`, '当前成功求解工程的参数与历史计划；query.sourceAttemptId 可指定同任务历史来源'),
  op('parameters.refresh', 'POST', `${task}/parameters/refresh`, '从真实工程刷新参数目录'),
  op('parameters.plan', 'POST', `${task}/parameter-plans`, '提交参数变更计划', { changes: '参数变更数组；先读参数目录', sourceAttemptId: '来源尝试 ID', author: 'string', reason: 'string' }),
  op('parameters.list', 'GET', `${task}/parameter-plans`, '参数计划列表'),
  op('parameters.execute', 'POST', `${task}/parameter-plans/{planId}/execute`, '求解已验证参数计划；首次 FAIL 结构候选可原任务对比，其余设计和工况方案自动派生新基准任务，支持继续多轮修改', { expectedVersion: '当前 task.version' }),
  op('parameters.project', 'GET', `${task}/parameter-plans/{planId}/project`, '下载计划工程'),
  op('parameters.evidence', 'GET', `${task}/parameter-plans/{planId}/evidence`, '参数计划验证证据'),
  op('script.list', 'GET', '/api/dynamic-scripts', '脚本库；query.query 可搜索'),
  op('script.get', 'GET', '/api/dynamic-scripts/{scriptId}', '读取脚本完整定义及验证记录'),
  op('script.stage', 'POST', '/api/dynamic-scripts', '保存不可变脚本版本；先读 thermal_app_harness 的脚本契约', { name: 'string', version: 'string', description: 'string', source: 'Python apply 与 verify', parameters: '参数定义 object', applicability: '适用版本和对象' }),
  op('script.disable', 'POST', '/api/dynamic-scripts/{scriptId}/disable', '启用或停用脚本', { disabled: 'boolean' }),
  op('script.context', 'GET', `${task}/script-context`, '脚本执行所需的任务工程上下文'),
  op('script.runs', 'GET', `${task}/script-runs`, '脚本作业列表'),
  op('script.run', 'POST', `${task}/script-runs`, '在任务工程副本执行脚本', { scriptId: '脚本摘要', parameters: '参数值 object', projectSha256: '可选；同任务成功产物摘要' }),
  op('script.cancel', 'POST', `${task}/script-runs/{runId}/cancel`, '取消脚本执行'),
  op('script.evidence', 'GET', `${task}/script-evidence`, '脚本执行证据'),
  op('iteration.plan', 'POST', script, '创建有参数范围、轮数与耗时限制的自动迭代计划', { scriptId: '脚本摘要', parameters: '初值 object', adjustable: '[{name,minimum,maximum,step,minimumStep}]', targetTmaxC: '目标温度', setup: '求解设置', maxRounds: '1–64', maxDurationMs: '1000–86400000' }),
  op('iteration.list', 'GET', script, '迭代轮次、最优结果与停止原因'),
  op('iteration.start', 'POST', `${script}/{iterationId}/start`, '启动自动迭代；Agent 可依据已有任务目标自行执行', { expectedTaskVersion: '当前 task.version' }),
  op('iteration.cancel', 'POST', `${script}/{iterationId}/cancel`, '停止自动迭代'),
  op('plugin.status', 'GET', plugin, '插件身份、环境、修复与验证配置状态'),
  ...(['policy', 'repair-application-policy', 'engineering-policy', 'install', 'apply-repair', 'reconcile', 'rollback', 'resume'] as const).map(action => op(`plugin.${action}`, 'POST', `${plugin}/${action}`, ({ policy: '更新插件策略', 'repair-application-policy': '配置自动应用修复', 'engineering-policy': '导入工程样例与验证预算；会改变环境身份', install: '导入可信插件发布 JSON', 'apply-repair': '验证并应用 candidateId', reconcile: '刷新并选择兼容环境', rollback: '回退指定 id 插件', resume: '解除指定 id 插件的版本固定' })[action], ({ policy: { automaticUpdates: 'boolean（可选）', automaticRepair: 'boolean（可选）' }, 'repair-application-policy': { enabled: 'boolean' }, 'engineering-policy': { schemaVersion: '1', profile: 'project-parameters-solve-v1', allowValidationSolves: 'true', fixturePath: '参考 .aedt 绝对路径', fixtureSha256: '参考工程 SHA-256', aedtExecutablePath: 'ansysedt.exe 绝对路径', aedtExecutableSha256: '可执行文件 SHA-256', aedtVersion: '2024.2 等真实版本', design: '真实设计名', setup: '真实求解设置', changes: '[{parameterId,value,role:design|operating-condition}]；来自工程参数目录', cores: '1–64', timeoutMs: '1000–1800000', tmaxRangeC: '{minimum,maximum}；样例的合理温度范围', maxDeltaC: '参考与候选允许温差，大于 0 且不超过 5' }, install: { release: '直接提交签名发布包全部字段' }, 'apply-repair': { candidateId: '候选 ID' }, reconcile: {}, rollback: { id: 'icepak-pyaedt | report-reportlab' }, resume: { id: 'icepak-pyaedt | report-reportlab' } })[action])),
  ...(['probe', 'probe-launchability', 'sample-inspect', 'verify-solver', 'inspect', 'fan-check'] as const).map(action => op(`icepak.${action}`, action === 'probe' ? 'GET' : 'POST', `/api/plugins/icepak/${action}`, `Icepak ${action}`, action === 'probe' ? undefined : { projectPath: '本机工程路径（sample-inspect/probe-launchability 不需要）', version: 'AEDT 版本', authorizeSolve: 'verify-solver 需为 true；执行目标中包含求解时可设置' })),
  op('report.create', 'POST', `${task}/report`, '生成任务报告'),
  op('report.download', 'GET', `${task}/report`, '下载任务报告'),
  op('skill.list', 'GET', '/api/skills', '工作流与策略库'),
  op('skill.get', 'GET', '/api/skills/{skillId}', '工作流定义与证据'),
  op('skill.run', 'POST', '/api/skills/{skillId}/runs', '创建工作流任务', { title: '任务标题', description: '任务需求', projectPath: '工程绝对路径', version: 'AEDT 版本（可选）', targetTmaxC: '温度目标（可选）', cores: '核数（可选）' }),
  op('skill.draft', 'POST', `${task}/skill-draft`, '从任务创建工作流草稿'),
  op('skill.enable', 'POST', '/api/skills/{skillId}/enable', '验证并启用工作流', { expectedUpdatedAt: 'skill.updatedAt', reviewer: 'string' }),
  op('skill.disable', 'POST', '/api/skills/{skillId}/disable', '停用工作流', { expectedUpdatedAt: 'skill.updatedAt', reviewer: 'string' }),
  op('optimization.recommend', 'POST', '/api/optimization/recommendations', '根据需求检索优化策略', { requirement: 'string' }),
  op('optimization.create', 'POST', '/api/optimization/skills', '创建优化策略', { name: 'string', description: 'string', guidance: '完整策略对象；可参考已有策略' }),
  op('optimization.update', 'PATCH', '/api/optimization/skills/{skillId}', '更新优化策略', { expectedVersion: '当前版本', name: 'string', description: 'string', guidance: '完整策略对象', changeSummary: 'string' }),
  op('node.local', 'GET', '/api/nodes/local', '本机身份'),
  op('node.discovery', 'GET', '/api/nodes/discovery', '可发现执行节点'),
  op('node.peers', 'GET', '/api/nodes/peers', '已登记节点'),
  op('node.trust', 'POST', '/api/nodes/peers', '登记执行节点', { nodeId: '节点 ID', publicKey: '公钥', displayName: '名称' }),
  ...(['revoke', 'verify', 'connect'] as const).map(action => op(`node.${action}`, 'POST', `/api/nodes/peers/{nodeId}/${action}`, `节点 ${action}`)),
  op('node.execution', 'GET', '/api/nodes/remote-execution', '远程执行设置'),
  op('node.configure-execution', 'POST', '/api/nodes/remote-execution', '修改远程执行设置', { enabled: 'boolean' }),
  op('lan.status', 'GET', '/api/lan/status', '局域网发布状态'),
  op('lan.start', 'POST', '/api/lan/start', '启动局域网服务', { port: '端口，默认 43111' }),
  op('lan.stop', 'POST', '/api/lan/stop', '停止局域网服务'),
  op('dispatch.list', 'GET', '/api/auto-dispatch', '自动调度列表'),
  op('dispatch.start', 'POST', `${task}/auto-dispatch`, '启用任务调度', { expectedVersion: '当前 task.version', projectPath: '任务工程路径', version: 'AEDT 版本（可选）', setup: '设置名（可选）', cores: '核数（可选）' }),
  op('dispatch.cancel', 'DELETE', `${task}/auto-dispatch`, '取消自动调度'),
  op('solve.remote', 'POST', `${task}/runs/remote-baseline`, '向节点提交 Baseline', { peerNodeId: '节点 ID', expectedVersion: '当前 task.version', projectPath: '任务工程路径', version: 'AEDT 版本（可选）' }),
  op('solve.remote-retry-offer', 'POST', `${task}/runs/remote-baseline/retry-offer`, '重试远程运行派发', { expectedVersion: '当前 task.version', peerNodeId: '节点 ID' }),
  op('agent.status', 'GET', '/api/agent/status', 'DSH 状态'),
  op('agent.models', 'GET', '/api/agent/models', '列出 DSH 已配置并可路由的大模型、供应商与推理强度'),
  op('agent.model', 'GET', '/api/agent/sessions/{sessionId}/model', '读取 DSH 会话当前与下次请求的大模型；统一工具省略 sessionId 时使用当前会话'),
  op('agent.select-model', 'POST', '/api/agent/sessions/{sessionId}/model', '切换 DSH 会话的大模型；沿用原会话与任务，下次模型请求生效，使用 agent.models 返回的真实路由', { provider: '真实供应商 ID', model: '真实大模型 ID', reasoningEffort: '支持时传推理强度（可选）' }),
  op('agent.runtime', 'GET', '/api/agent/runtime', 'DSH 运行时版本与候选'),
  op('agent.stage-runtime', 'POST', '/api/agent/runtime/stage', '导入 DSH 完整运行时包', { path: '本机运行时包目录' }),
  op('agent.rollback-runtime', 'POST', '/api/agent/runtime/rollback', '安排 DSH 运行时回退'),
  op('agent.restart', 'POST', '/api/agent/restart', '重启 DSH；先登记等待任务，重启后核对结果'),
  op('agent.sessions', 'GET', '/api/agent/sessions', 'DSH 会话列表'),
  op('agent.create-session', 'POST', '/api/agent/sessions', '新建会话'),
  op('agent.repair-session', 'POST', '/api/agent/repair-sessions', '新建插件源码修复会话'),
  op('agent.archive-session', 'POST', '/api/agent/sessions/{sessionId}/archive', '归档会话'),
]

export function resolveAppOperation(id: string, params: Record<string, unknown> = {}, query: Record<string, unknown> = {}) {
  const operation = APP_OPERATIONS.find(item => item.id === id)
  if (!operation) throw new Error(`Unknown App operation: ${id}`)
  const path = operation.path.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/gu, (_, key: string) => {
    const value = params[key]
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/u.test(value)) throw new Error(`Invalid or missing path parameter: ${key}`)
    return value
  })
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error(`Invalid query value: ${key}`)
    search.set(key, String(value))
  }
  return { operation, path: `${path}${search.size ? `?${search}` : ''}` }
}
