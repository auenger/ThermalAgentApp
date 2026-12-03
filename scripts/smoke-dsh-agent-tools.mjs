import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { boot, createRuntimeResolution, PluginPackages, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { SessionId } from '@deepseek-ai/dsh-session'
import { prepareDshProfile } from '../apps/core/dist/dsh-profile.js'
import { ThermalToolsBridge } from '../apps/core/dist/thermal-tools-bridge.js'
import { modelApp, waitModel, confirmSpec } from '../tests/fixtures/model-preparation-app.mjs'
import { parameterApp, waitFor } from '../tests/fixtures/parameter-app.mjs'

const home = mkdtempSync(join(tmpdir(), 'thermal-agent-tools-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home
let ctx
let handle
let repairHandle
let resolution
let appFixture
let operationBridge
const previousBridgeEnvironment = Object.fromEntries(['THERMAL_AGENT_BRIDGE_URL', 'THERMAL_AGENT_BRIDGE_TOKEN', 'THERMAL_AGENT_WORKSPACE_DIR'].map(key => [key, process.env[key]]))

try {
  const profileDir = join(home, 'profiles', 'spec')
  mkdirSync(profileDir, { recursive: true })
  const config = join(profileDir, 'cordis.yml')
  writeFileSync(config, '[]\n')
  const settings = join(home, 'settings.yaml')
  writeFileSync(settings, '{}\n')
  const installAnchor = resolve('node_modules/@deepseek-ai/dsh/package.json')
  const patch = prepareDshProfile(home, resolve('plugins/dsh-thermal/dist/index.js'))
  resolution = await createRuntimeResolution({ installAnchor, home })
  const patches = [
    ...loadOverlayPatches('thermal-smoke', resolve('node_modules/@deepseek-ai/dsh-base/cordis.patch.yml')),
    ...loadOverlayPatches('thermal-smoke', resolve('node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml')),
    { id: 'settings', config: { path: settings, watch: false } },
    { id: 'storage-json', config: { root: join(home, 'storages') } },
    { id: 'session-persistence-jsonl', config: { root: join(home, 'sessions') } },
    { id: 'webserver', disabled: true },
    { id: 'web-runtime', disabled: true },
    { id: 'session-telemetry-otel', disabled: true },
    { id: 'modules', disabled: true },
    { id: 'connection', disabled: true },
    { id: 'session-log-download', disabled: true },
    { id: 'open-in-app', disabled: true },
    { id: 'client-hmr', disabled: true },
    { id: 'directory-picker', disabled: true },
    { insert: [
      { id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' },
      { id: 'ui-directory-picker-browse', name: '@deepseek-ai/dsh-client-ui-directory-picker-browse' },
    ] },
    ...loadOverlayPatches('thermal-smoke', patch),
    { id: 'thermal-session-control', disabled: true },
  ]
  ctx = await boot('thermal-smoke', config, patches, async bootContext => {
    bootContext.provide('connection', {
      fetch: { register: () => () => {} },
      rpc: { intercept: () => () => {} },
    })
    await bootContext.plugin(PluginPackages, { resolution })
    provideCmdline(bootContext, { args: [], exit: () => {} })
  })
  const presets = await ctx.agentPresets.list()
  assert.ok(presets.some(preset => preset.id === 'thermal-agent'))
  handle = await ctx.agents.create({
    sessionId: SessionId('thermal-smoke'),
    setup: agentContext => ctx.agentPresets.mount(agentContext).then(() => undefined),
  })
  const names = ctx.tools.schemas(handle.agent).map(tool => tool.name).sort()
  for (const expected of [
    'thermal_app_operations', 'thermal_app_execute', 'thermal_app_state', 'thermal_app_watch', 'thermal_app_cancel_watch',
    'thermal_list_tasks',
    'thermal_list_skills',
    'thermal_recommend_optimizations',
    'thermal_create_optimization_skill',
    'thermal_update_optimization_skill',
    'thermal_get_task',
    'thermal_create_task',
    'thermal_probe_icepak',
    'thermal_inspect_project',
    'thermal_plugin_status',
    'thermal_app_harness',
    'thermal_plugin_repair_context',
    'thermal_stage_plugin_repair',
    'thermal_model_job_repair_status', 'thermal_model_job_repair_diagnosis', 'thermal_model_job_repair_start',
    'thermal_reconcile_plugins',
    'thermal_install_plugin_release',
    'thermal_script_library', 'thermal_stage_script', 'thermal_script_task_context',
    'thermal_run_script', 'thermal_script_runs', 'thermal_cancel_script',
    'thermal_plan_script_iteration', 'thermal_script_iterations', 'thermal_cancel_script_iteration',
    'read',
    'write',
  ]) assert.ok(names.includes(expected), `missing DSH tool: ${expected}`)
  assert.ok(names.includes('thermal_app_execute'), 'DSH must have the shared App operation entry')
  // Exercise the real DSH tool pipeline against the same Core handlers as the App.
  // Engineering is a deterministic test double; no model-provider request is made.
  let runtimeGeneration = 0
  appFixture = await modelApp(join(home, 'operation-app'), { runtimeIdentity: () => ({ pluginId: 'icepak-pyaedt', pluginVersion: runtimeGeneration ? '0.3.9' : '0.3.8', packageDigest: (runtimeGeneration ? 'c' : 'a').repeat(64), environmentDigest: (runtimeGeneration ? 'd' : 'b').repeat(64) }) })
  operationBridge = new ThermalToolsBridge(appFixture.home, appFixture.app.database, {}, appFixture.app.nodeIdentity.nodeId)
  operationBridge.appOperations = appFixture.app.appOperations
  const operationAddress = await operationBridge.start()
  const workspaceDir = realpathSync(join(appFixture.home, 'workspace'))
  process.env.THERMAL_AGENT_BRIDGE_URL = operationAddress.url
  process.env.THERMAL_AGENT_BRIDGE_TOKEN = operationAddress.token
  process.env.THERMAL_AGENT_WORKSPACE_DIR = workspaceDir
  const operationWorkspace = await ctx.workspaceRegistry.create(workspaceDir)
  const operationSession = await ctx.sessionController.create({ workspaceId: operationWorkspace.id })
  let resolvedAgent = await ctx.sessionController.resolveAgent(operationSession.sessionId)
  let drivenSessionId = operationSession.sessionId
  assert.ok(resolvedAgent.agent, 'ordinary App Agent must be resolvable')
  let appCall = 0
  const appTool = async (name, args = {}) => {
    const result = await ctx.tools.execute({ name, arguments: args, agent: resolvedAgent.agent,
      callId: `app-operation-${appCall++}`, signal: new AbortController().signal })
    assert.equal(result.isError, false, JSON.stringify(result.error))
    return JSON.parse(result.value)
  }
  const discovery = await appTool('thermal_app_operations')
  for (const id of ['task.create', 'task.update', 'task.replace-model', 'model.save-spec', 'model.rebase-spec', 'parameters.execute', 'agent.select-model']) assert.ok(discovery.operations.some(op => op.id === id))
  const appCommand = async (operation, body, params = {}) => {
    let value = await appTool('thermal_app_execute', { command: JSON.stringify({ operation, requestId: randomUUID(), params: { taskId: appFixture.task.id, ...params }, ...(body === undefined ? {} : { body }) }) })
    const deadline = Date.now() + 5000
    while (value.command.state === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 15))
      value = await appTool('thermal_app_state', { commandId: value.command.id })
    }
    assert.equal(value.command.state, 'succeeded', JSON.stringify(value.command))
    assert.equal(value.command.sessionId, drivenSessionId)
    return value.command.result
  }
  const added = await appCommand('task.create', { title: 'DSH drive audit', description: 'Test task creation', requirementSnapshot: {} })
  const edited = await appCommand('task.update', { title: 'DSH edited audit', description: added.task.description, requirementSnapshot: {}, expectedVersion: added.task.version }, { taskId: added.task.id })
  assert.equal(edited.task.title, 'DSH edited audit')
  const replacement = await appFixture.app.artifacts.putBytes(Buffer.from('DSH tool pipeline CAD fixture'), 'replacement.step')
  appFixture.app.database.upsertArtifact(replacement)
  await appCommand('task.replace-model', { sha256: replacement.sha256, expectedVersion: appFixture.task.version })
  const imported = await appCommand('model.inspect', { version: '2024.2', healing: false })
  const importedJob = await waitModel(appFixture, imported.job.id)
  const initial = await appCommand('model.initial-spec', undefined, { inspectionId: importedJob.job.inspectionId })
  const saved = await appCommand('model.save-spec', { spec: confirmSpec(initial.spec), expectedVersion: 0 })
  const prepared = await appCommand('model.prepare', { draftVersion: saved.draft.version })
  const generated = await waitModel(appFixture, prepared.job.id)
  let preparationId = generated.job.preparationId
  appFixture.controls.failedValidation = true
  const originalFailure = await appCommand('model.validate', {}, { preparationId })
  const originalFailedJob = (await waitModel(appFixture, originalFailure.job.id)).job
  assert.equal(originalFailedJob.status, 'FAILED')
  appFixture.controls.failedValidation = false; runtimeGeneration = 1
  const newImport = await appCommand('model.inspect', { version: '2024.2', healing: false })
  const reimported = await waitModel(appFixture, newImport.job.id)
  const restored = await appCommand('model.rebase-spec', { sourceJobId: originalFailedJob.id }, { inspectionId: reimported.job.inspectionId })
  assert.equal(restored.canGenerate, true)
  assert.equal(restored.spec.objects[0].powerW.value, 10)
  const resaved = await appCommand('model.save-spec', { spec: restored.spec, expectedVersion: restored.target.draftVersion })
  const regenerated = await appCommand('model.prepare', { draftVersion: resaved.draft.version })
  preparationId = (await waitModel(appFixture, regenerated.job.id)).job.preparationId
  const validation = await appCommand('model.validate', {}, { preparationId })
  await waitModel(appFixture, validation.job.id)
  const active = await appCommand('model.activate', { expectedVersion: appFixture.app.database.getTask(appFixture.task.id).version }, { preparationId })
  const ready = await appCommand('task.transition', { expectedVersion: active.task.version, status: 'READY' })
  const solve = await appCommand('solve.baseline', { projectPath: ready.task.requirementSnapshot.projectPath })
  const solveDeadline = Date.now() + 5000
  while (['STARTING', 'RUNNING'].includes(appFixture.app.database.getAttempt(solve.attempt.id).status) && Date.now() < solveDeadline) await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(appFixture.app.database.getAttempt(solve.attempt.id).status, 'SUCCEEDED')
  process.stdout.write('Real DSH tool pipeline: task create/edit, model replacement, CAD import, generation, failed-validation recovery across changed runtime, configuration migration and Baseline passed (engineering test double).\n')
  await operationBridge.stop(); await appFixture.close()
  appFixture = await parameterApp()
  operationBridge = new ThermalToolsBridge(appFixture.home, appFixture.app.database, {}, appFixture.app.nodeIdentity.nodeId)
  operationBridge.appOperations = appFixture.app.appOperations
  const parameterAddress = await operationBridge.start()
  const parameterWorkspaceDir = realpathSync(join(appFixture.home, 'workspace'))
  process.env.THERMAL_AGENT_BRIDGE_URL = parameterAddress.url
  process.env.THERMAL_AGENT_BRIDGE_TOKEN = parameterAddress.token
  process.env.THERMAL_AGENT_WORKSPACE_DIR = parameterWorkspaceDir
  const parameterWorkspace = await ctx.workspaceRegistry.create(parameterWorkspaceDir)
  const parameterSession = await ctx.sessionController.create({ workspaceId: parameterWorkspace.id })
  resolvedAgent = await ctx.sessionController.resolveAgent(parameterSession.sessionId)
  drivenSessionId = parameterSession.sessionId
  assert.ok(resolvedAgent.agent)
  const parameterContext = await appCommand('parameters.context')
  const changes = (context, parameterId, value) => ({ sourceAttemptId: context.sourceAttemptId, author: 'DSH audit', reason: 'User authorized test parameter edit', changes: [{ parameterId, value, role: 'design' }] })
  const firstPlan = await appCommand('parameters.plan', changes(parameterContext, 'variable:FinGap', '1.5mm'))
  await waitFor(() => appFixture.app.database.getParameterPlan(firstPlan.plan.id).status === 'VERIFIED')
  await appCommand('parameters.execute', { expectedVersion: appFixture.app.database.getTask(appFixture.task.id).version }, { planId: firstPlan.plan.id })
  await waitFor(() => appFixture.app.database.getTask(appFixture.task.id).executionStatus === 'WAITING_FOR_APPROVAL')
  const nextContext = await appCommand('parameters.context')
  assert.notEqual(nextContext.sourceAttemptId, parameterContext.sourceAttemptId)
  const secondPlan = await appCommand('parameters.plan', changes(nextContext, 'material:HeatSink', 'copper'))
  await waitFor(() => appFixture.app.database.getParameterPlan(secondPlan.plan.id).status === 'VERIFIED')
  const secondExecution = await appCommand('parameters.execute', { expectedVersion: appFixture.app.database.getTask(appFixture.task.id).version }, { planId: secondPlan.plan.id })
  assert.notEqual(secondExecution.plan.executionTaskId, appFixture.task.id)
  await waitFor(() => appFixture.app.database.getTask(secondExecution.plan.executionTaskId).executionStatus === 'WAITING_FOR_APPROVAL')
  process.stdout.write('Real DSH tool pipeline: parameter discovery, persisted verification, candidate solve and further design branch passed (engineering test double).\n')
  assert.ok(presets.some(preset => preset.id === 'thermal-plugin-repair'))
  repairHandle = await ctx.agents.create({ sessionId: SessionId('thermal-repair-smoke'),
    setup: agentContext => ctx.agentPresets.mount(agentContext, 'thermal-plugin-repair').then(() => undefined) })
  const repairNames = ['thermal_plugin_status', 'thermal_plugin_repair_context', 'thermal_stage_plugin_repair'].sort()
  assert.deepEqual(ctx.tools.schemas(repairHandle.agent).map(tool => tool.name).sort(), repairNames)
  assert.deepEqual(ctx.tools.schemas(handle.agent).map(tool => tool.name).sort(), names, 'repair restrictions do not change the task assistant')
  let sequence = 0, forbiddenExecutions = 0, allowedExecutions = 0
  const invoke = name => ctx.tools.execute({ name, arguments: {}, agent: repairHandle.agent,
    callId: `repair-policy-${sequence++}`, signal: new AbortController().signal })
  for (const name of ['bash', 'pwsh', 'read', 'write', 'run_code', 'thermal_create_task', 'thermal_install_plugin_release', 'thermal_reconcile_plugins']) {
    assert.equal((await invoke(name)).isError, true, `repair session must reject ${name}`)
  }
  // A late scoped registration is exempt from inherited schema filters. The execution guard must still deny it.
  const output = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }
  repairHandle.agent.ctx.tools.register({ name: 'fixture_forbidden', description: 'Test late registration', parameters: {}, output,
    async execute() { forbiddenExecutions++; return 'unexpected' } })
  repairHandle.agent.ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }))
  const forbidden = await invoke('fixture_forbidden')
  assert.equal(forbidden.isError, true); assert.match(forbidden.error.message, /Repair sessions may only/)
  assert.equal(forbiddenExecutions, 0, 'pre-execute allow cannot override the monotonic repair guard')
  // Trusted test doubles replace bridge I/O only; calls still traverse the real DSH execution pipeline.
  for (const name of repairNames) repairHandle.agent.ctx.tools.register({ name, description: 'Policy test fixture', parameters: {}, output,
    async execute() { allowedExecutions++; return 'fixture' } })
  for (let i = 0; i < 3; i++) assert.equal((await invoke('thermal_stage_plugin_repair')).isError, false)
  const extraProposal = await invoke('thermal_stage_plugin_repair')
  assert.equal(extraProposal.isError, true); assert.match(extraProposal.error.message, /3 proposal-attempt/)
  for (let i = 0; i < 61; i++) assert.equal((await invoke('thermal_plugin_repair_context')).isError, false)
  const exhausted = await invoke('thermal_plugin_status')
  assert.equal(exhausted.isError, true); assert.match(exhausted.error.message, /64 tool-call/)
  assert.equal(allowedExecutions, 64)
  process.stdout.write('Repair preset: exactly 3 tools; forbidden dispatch and late registrations denied; 64 calls and 3 proposals bounded.\n')

  process.stdout.write(`Thermal Agent DSH preset exposes ${names.length} tools with ${names.filter(name => name.startsWith('thermal_')).length} controlled thermal tools.\n`)
} finally {
  await repairHandle?.dispose()
  await handle?.dispose()
  await ctx?.fiber.dispose()
  await operationBridge?.stop()
  await appFixture?.close()
  for (const [key, value] of Object.entries(previousBridgeEnvironment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(home, { recursive: true, force: true })
}
