import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile, rename, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  DshHost,
  createCoreApp,
  ThermalToolsBridge,
  parseDshReadyUrl,
  prepareDshProfile,
  resolveDshCli,
} from '@thermal-agent/core'
import { LocalDatabase } from '@thermal-agent/sqlite-store'
import { describeDshRuntime } from '../apps/core/dist/dsh-host.js'

import { DshRuntimeStore, copyDshProfile } from '../apps/core/dist/dsh-runtime-store.js'

function unused() { throw new Error('not used') }

test('DSH version diagnostics distinguish prereleases and use the selected runtime', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Thermal DSH version '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cli = join(root, 'lib', 'bin.js')
  for (const [version, releaseChannel] of [['0.1.5-rc.2', 'prerelease'], ['0.2.1', 'stable'], ['0.2.1+build-1', 'stable']]) {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
    assert.deepEqual(describeDshRuntime(cli), { version, releaseChannel })
  }
  await writeFile(join(root, 'package.json'), '{broken')
  assert.deepEqual(describeDshRuntime(cli), { releaseChannel: 'unknown' })
})

test('pinned DSH profile loads the Thermal Agent preset and controlled tool plugin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Thermal Agent profile '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cli = resolveDshCli()
  assert.match(cli ?? '', /@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js$/u)
  const plugin = resolve('plugins/dsh-thermal/dist/index.js')
  const patch = prepareDshProfile(root, plugin)
  const persona = await readFile(join(root, 'thermal-presets', 'thermal-agent', 'agent.cordis.yml'), 'utf8')
  assert.match(persona, /自主散热工程 Agent/u)
  assert.match(persona, /无需等待用户在 App 逐步点击确认/u)
  assert.match(persona, /tool-skill/u)
  const repair = await readFile(join(root, 'thermal-presets', 'thermal-plugin-repair', 'agent.cordis.yml'), 'utf8')
  assert.match(repair, /thermal-repair-tool-policy/)
  assert.doesNotMatch(repair, /tool-bash|tool-pwsh|tool-fs|agent-instructions|tool-skill/)
  const configured = spawnSync(process.execPath, [cli, '--profile', 'web', '--patch', patch, '--dump-config'], {
    encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root },
  })
  assert.equal(configured.status, 0, configured.stderr || configured.error?.message)
  assert.match(configured.stdout, /default: thermal-agent/u)
  assert.match(configured.stdout, /thermal-agent-tools/u)
})

test('DSH Host keeps only the authenticated loopback launch URL and reaps its child', async t => {
  assert.equal(
    parseDshReadyUrl('dsh web: http://127.0.0.1:4567/?token=secret (LAN: http://10.0.0.2:4567/?token=secret)\n', 4567),
    'http://127.0.0.1:4567/?token=secret',
  )
  const root = await mkdtemp(join(tmpdir(), 'Thermal Agent host '))
  const workspace = join(root, 'workspace')
  const cli = join(root, 'fake-dsh.mjs')
  const plugin = join(root, 'fake-plugin.mjs')
  const pidFile = join(root, 'pids.txt')
  await writeFile(plugin, 'export function apply() {}\n')
  await writeFile(cli, `import { appendFileSync } from 'node:fs'
appendFileSync(process.env.THERMAL_FAKE_PID_FILE, process.pid + '\\n')
const port = process.argv[process.argv.indexOf('--port') + 1]
console.log('dsh web: http://127.0.0.1:' + port + '/?token=fake')
setInterval(() => {}, 1000)
`)
  const previousCli = process.env.THERMAL_AGENT_DSH_CLI
  const previousPid = process.env.THERMAL_FAKE_PID_FILE
  process.env.THERMAL_AGENT_DSH_CLI = cli
  process.env.THERMAL_FAKE_PID_FILE = pidFile
  const statuses = []
  const host = new DshHost(join(root, 'dsh'), workspace, { url: 'http://127.0.0.1:1', token: 'bridge' }, plugin, value => statuses.push(value))
  t.after(async () => {
    await host.shutdown()
    if (previousCli === undefined) delete process.env.THERMAL_AGENT_DSH_CLI
    else process.env.THERMAL_AGENT_DSH_CLI = previousCli
    if (previousPid === undefined) delete process.env.THERMAL_FAKE_PID_FILE
    else process.env.THERMAL_FAKE_PID_FILE = previousPid
    await rm(root, { recursive: true, force: true })
  })
  await host.start()
  await waitFor(() => statuses.some(status => status.phase === 'ready'), 'host did not become ready')
  const firstPid = Number((await readFile(pidFile, 'utf8')).trim())
  await host.restart()
  await waitFor(() => statuses.filter(status => status.phase === 'ready').length === 2, 'host did not restart')
  assert.throws(() => process.kill(firstPid, 0), { code: 'ESRCH' })
  await host.shutdown()
  assert.equal(host.getStatus().phase, 'stopped')
})

test('pinned DSH web Host reaches ready with its live profile', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Thermal Agent live host '))
  const plugin = resolve('plugins/dsh-thermal/dist/index.js')
  const statuses = []
  const database = new LocalDatabase(join(root, 'thermal.db'))
  const bridge = new ThermalToolsBridge(root, database, { probeEnvironment: unused }, 'node-test')
  const bridgeAddress = await bridge.start()
  let host = new DshHost(join(root, 'dsh'), join(root, 'workspace'),
    bridgeAddress, plugin, value => statuses.push(value))
  t.after(async () => { await host.shutdown(); await bridge.stop(); database.close(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  // This integration test loads the real dependency graph; allow cold/loaded machines to start.
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && !statuses.some(status => status.phase === 'ready' || status.phase === 'failed')) {
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  const latest = host.getStatus()
  assert.equal(latest.phase, 'ready', latest.detail ?? 'DSH web did not become ready')
  assert.equal(new URL(latest.url).hostname, '127.0.0.1')
  const exchange = await fetch(latest.url, { redirect: 'manual' })
  assert.equal(exchange.status, 303)
  const cookie = exchange.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie, 'DSH did not issue its browser session cookie')
  const response = await fetch(new URL('/', latest.url), { headers: { Cookie: cookie } })
  assert.equal(response.status, 200)
  const repair = await bridge.dshSessionRequest('create-repair')
  await assert.rejects(bridge.dshSessionRequest('repair-status', { sessionId: repair.sessionId }), /not admitted/)
  assert.deepEqual(await bridge.dshSessionRequest('stop-repair', { sessionId: repair.sessionId }), { stopped: true })
  assert.ok((await bridge.dshSessionRequest('list')).archivedSessionIds.includes(repair.sessionId))
  const ordinary = await bridge.dshSessionRequest('create')
  const workspaceBefore = JSON.parse(await readFile(join(root, 'dsh', 'storages', 'workspace.json'), 'utf8'))
  const workspaceIds = Object.keys(workspaceBefore.tables.workspaces)
  assert.equal(workspaceIds.length, 1, 'DSH service should register the App workspace')
  await host.shutdown()
  const runtimeStore = new DshRuntimeStore(root)
  await runtimeStore.backupBundledProfile('0.2.1-rc.2')
  const backup = join(runtimeStore.root, (await runtimeStore.status()).backup)
  await rename(join(root, 'dsh'), join(root, 'original-dsh'))
  await copyDshProfile(backup, join(root, 'dsh'))
  await assert.rejects(lstat(join(root, 'dsh', 'profiles', 'node_modules')), { code: 'ENOENT' })
  bridge.clearDshControl()
  host = new DshHost(join(root, 'dsh'), join(root, 'workspace'), bridgeAddress, plugin, value => statuses.push(value))
  await host.start()
  const restartDeadline = Date.now() + 30_000
  while (Date.now() < restartDeadline && host.getStatus().phase === 'starting') await new Promise(resolveWait => setTimeout(resolveWait, 100))
  assert.equal(host.getStatus().phase, 'ready', host.getStatus().detail)
  assert.ok((await bridge.dshSessionRequest('list')).items.some(item => item.sessionId === ordinary.sessionId), 'restoring a backup must preserve sessions')
  const workspaceAfter = JSON.parse(await readFile(join(root, 'dsh', 'storages', 'workspace.json'), 'utf8'))
  assert.deepEqual(Object.keys(workspaceAfter.tables.workspaces), workspaceIds, 'workspace identity must be reused')
  await assert.rejects(bridge.dshSessionRequest('stop-repair', { sessionId: ordinary.sessionId }), /Not an owned repair session/)
  await assert.rejects(bridge.dshSessionRequest('run-repair', { sessionId: repair.sessionId, deadline: 0 }), /Invalid repair admission/)
})

test('local Core DSH sessions can be created, listed and archived without losing workspace scope', async t => {
  const root = await mkdtemp(join(tmpdir(), 'thermal-dsh-sessions-'))
  const app = createCoreApp({ home: root, pluginClient: {
    probeEnvironment: async () => ({ status: 'NOT_INSTALLED', platform: process.platform, aedtVersions: [], capabilities: [], diagnostics: [] }),
  } })
  await new Promise(resolveListen => app.server.listen(0, '127.0.0.1', resolveListen))
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const address = app.server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const deadline = Date.now() + 30_000
  let ready = false
  while (Date.now() < deadline) {
    const status = (await (await fetch(`${base}/api/agent/status`)).json()).agent
    if (status.phase === 'failed') assert.fail(status.detail)
    if (status.phase === 'ready') { ready = true; break }
    await new Promise(resolveWait => setTimeout(resolveWait, 150))
  }
  assert.ok(ready, 'DSH did not become ready')
  const createdResponse = await fetch(`${base}/api/agent/sessions`, { method: 'POST' })
  assert.equal(createdResponse.status, 201)
  const { sessionId } = await createdResponse.json()
  assert.match(sessionId, /^session-[0-9a-f-]{36}$/iu)
  const selectedModel = await fetch(`${base}/api/agent/sessions/${sessionId}/model`)
  assert.equal(selectedModel.status, 200)
  assert.equal((await selectedModel.json()).sessionId, sessionId)
  const listed = await (await fetch(`${base}/api/agent/sessions`)).json()
  assert.ok(listed.sessions.some(item => item.sessionId === sessionId))
  const rejectedRepair = await fetch(`${base}/api/agent/repair-sessions`, { method: 'POST', headers: { Origin: 'https://untrusted.test' } })
  assert.equal(rejectedRepair.status, 403)
  const repairResponse = await fetch(`${base}/api/agent/repair-sessions`, { method: 'POST' })
  assert.equal(repairResponse.status, 201)
  const repair = await repairResponse.json()
  assert.equal(repair.agentPreset, 'thermal-plugin-repair')
  assert.notEqual(repair.sessionId, sessionId)
  assert.ok((await (await fetch(`${base}/api/agent/sessions`)).json()).sessions.some(item => item.sessionId === repair.sessionId))
  const archived = await fetch(`${base}/api/agent/sessions/${sessionId}/archive`, { method: 'POST' })
  assert.equal(archived.status, 200)
  const after = await (await fetch(`${base}/api/agent/sessions`)).json()
  assert.ok(!after.sessions.some(item => item.sessionId === sessionId))
})

test('DSH thermal bridge is token-protected and exposes only controlled Core operations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'thermal-dsh-bridge-'))
  const database = new LocalDatabase(join(root, 'thermal.db'))
  const calls = []
  const icepak = {
    async probeEnvironment() { return { pluginId: 'icepak-pyaedt', pluginVersion: '0.2.0', protocolVersion: '1.0.0', status: 'DETECTED', platform: 'test', aedtVersions: ['2024.2'], selectedVersion: '2024.2', pyaedtAvailable: true, licenseStatus: 'UNKNOWN', capabilities: [], diagnostics: [] } },
    async inspectProject(input) { calls.push(input); return { status: 'ok', mode: 'inspect', sourceProject: input.projectPath, workingProject: join(input.outputDir, 'Project1.aedt'), inputSha256: 'a'.repeat(64), project: { name: 'Project1', aedtVersion: '2024.2', activeDesign: 'IcepakDesign1', designs: [], setups: ['Setup1'], boundaries: [], nativeComponents: [], monitors: [], objects: [] }, validation: { verified: true, checks: [] } } },
    fanCheck: unused, solveProject: unused, fanSolve: unused,
  }
  const bridge = new ThermalToolsBridge(root, database, icepak, 'node-test')
  const address = await bridge.start()
  t.after(async () => {
    await bridge.stop()
    database.close()
    await rm(root, { recursive: true, force: true })
  })
  assert.equal(new URL(address.url).hostname, '127.0.0.1')
  assert.equal((await fetch(`${address.url}/v1/tasks`)).status, 401)
  assert.equal((await fetch(`${address.url}/v1/optimization/recommendations`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requirement: '风扇风量不足' }),
  })).status, 401)
  const headers = { Authorization: `Bearer ${address.token}`, 'Content-Type': 'application/json' }
  const recommendationsResponse = await fetch(`${address.url}/v1/optimization/recommendations`, {
    method: 'POST', headers, body: JSON.stringify({ requirement: '风扇风量不足，检查散热器' }),
  })
  assert.equal(recommendationsResponse.status, 200)
  const recommendations = (await recommendationsResponse.json()).recommendations
  assert.equal(recommendations.length, 6)
  assert.equal(recommendations.find(item => item.key === 'optimization-04-fan-selection').suggested, true)
  assert.ok(recommendations.every(item => item.evidenceStatus === 'UNVERIFIED'))
  const createSkillResponse = await fetch(`${address.url}/v1/optimization/skills/create`, {
    method: 'POST', headers,
    body: JSON.stringify({ name: '热风回流隔离', description: '检查回流', guidance: {
      ...recommendations[0].guidance, priority: 7, mechanism: '热风回流', diagnosticBasis: '入口温度异常',
      measure: '隔离风道', expectedTemperatureDrop: '待模型验证', constraints: '客户结构需确认', keywords: '热风回流,回流',
    } }),
  })
  assert.equal(createSkillResponse.status, 201)
  const newSkill = (await createSkillResponse.json()).skill
  assert.equal(newSkill.activeVersion, 1)
  const editSkillResponse = await fetch(`${address.url}/v1/optimization/skills/update`, {
    method: 'POST', headers,
    body: JSON.stringify({ skillId: newSkill.id, expectedVersion: 1, changeSummary: '完善描述', name: '系统热风回流隔离',
      description: '检查热风回流', guidance: newSkill.version.definition.optimization }),
  })
  assert.equal(editSkillResponse.status, 200)
  assert.equal((await editSkillResponse.json()).skill.activeVersion, 2)
  const agentRecommendations = await fetch(`${address.url}/v1/optimization/recommendations`, {
    method: 'POST', headers, body: JSON.stringify({ requirement: '需要解决热风回流' }),
  })
  assert.equal((await agentRecommendations.json()).recommendations.find(item => item.skillId === newSkill.id).suggested, true)
  const executableSkills = await fetch(`${address.url}/v1/skills`, { headers })
  assert.deepEqual((await executableSkills.json()).skills, [])
  const createdResponse = await fetch(`${address.url}/v1/tasks`, {
    method: 'POST', headers,
    body: JSON.stringify({ title: '自然语言散热任务', description: '检查 Project1 并建立基线', projectPath: 'C:\\models\\Project1.aedt', targetTmaxC: 85 }),
  })
  assert.equal(createdResponse.status, 201)
  const created = await createdResponse.json()
  assert.equal(created.task.executionStatus, 'DRAFT')
  assert.equal(created.task.requirementSnapshot.source, 'dsh-natural-language')
  assert.equal(created.task.requirementSnapshot.intakeVersion, 2)
  assert.equal(created.task.requirementSnapshot.planConfirmed, false)
  assert.deepEqual(created.task.requirementSnapshot.optimizationHypotheses, [
    { skillKey: 'optimization-01-tim', matchedSignals: [], evidenceStatus: 'UNVERIFIED' },
  ])
  assert.equal(created.task.requirementSnapshot.taskWorkspacePath, join(root, 'workspace', 'tasks', created.task.id))
  const modelBytes = Buffer.from('uploaded-cad-model')
  const attachmentSha = createHash('sha256').update(modelBytes).digest('hex')
  const attachmentDir = join(root, 'dsh', 'attachments', 'v1', 'files', attachmentSha.slice(0, 2), attachmentSha)
  await mkdir(attachmentDir, { recursive: true })
  await writeFile(join(attachmentDir, 'housing.step'), modelBytes)
  const uploadedResponse = await fetch(`${address.url}/v1/tasks`, {
    method: 'POST', headers,
    body: JSON.stringify({ title: '对话上传 CAD', description: '先整理几何与工况', sourceSessionId: 'session-1',
      uploadedFiles: [{ attachmentId: `sha256:${attachmentSha}`, name: 'housing.step', bytes: modelBytes.length }] }),
  })
  assert.equal(uploadedResponse.status, 201)
  const uploaded = (await uploadedResponse.json()).task
  assert.equal(uploaded.requirementSnapshot.modelKind, 'CAD')
  assert.equal(uploaded.requirementSnapshot.sourceSessionId, 'session-1')
  assert.equal(uploaded.requirementSnapshot.conversationAttachments.length, 1)
  assert.deepEqual(await readFile(uploaded.requirementSnapshot.cadSourcePath), modelBytes)
  assert.ok(uploaded.requirementSnapshot.cadSourcePath.startsWith(join(root, 'workspace', 'tasks', uploaded.id)))
  const badResponse = await fetch(`${address.url}/v1/tasks`, { method: 'POST', headers,
    body: JSON.stringify({ title: '错误附件', uploadedFiles: [{ attachmentId: `sha256:${'0'.repeat(64)}`, name: '../escape.step', bytes: 1 }] }) })
  assert.equal(badResponse.status, 409)
  assert.equal(database.listTasks(200).length, 2)
  const detail = await fetch(`${address.url}/v1/tasks/detail?id=${created.task.id}`, { headers })
  assert.equal((await detail.json()).task.title, '自然语言散热任务')
  const probe = await fetch(`${address.url}/v1/icepak/probe`, { headers })
  assert.equal((await probe.json()).probe.status, 'DETECTED')
  const inspected = await fetch(`${address.url}/v1/icepak/inspect`, {
    method: 'POST', headers,
    body: JSON.stringify({ projectPath: 'C:\\models\\Project1.aedt', version: '2024.2' }),
  })
  assert.equal(inspected.status, 200)
  assert.match(calls[0].outputDir, /runs[/\\]dsh-inspect[/\\][0-9a-f-]+$/u)
})

async function waitFor(predicate, message) {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 20))
  }
  throw new Error(message)
}
