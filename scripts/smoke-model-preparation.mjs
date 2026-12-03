// One everyday CAD workflow, with real STEP/WASM and a clearly labelled solver double.
// Run after pnpm build. Reuses an existing ego-browser task space/page; does not launch a browser.
// EGO_TASK_SPACE=14 EGO_PAGE=p1 node scripts/smoke-model-preparation.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entry = new URL(import.meta.url)
if (entry.searchParams.get('ego') !== '1') {
  const space = Number(process.env.EGO_TASK_SPACE)
  assert.ok(Number.isInteger(space) && space > 0, '指定已有任务空间，例如 EGO_TASK_SPACE=14 EGO_PAGE=p1 node scripts/smoke-model-preparation.mjs；不会自动创建或选择其他任务空间。')
  const target = pathToFileURL(fileURLToPath(import.meta.url))
  target.searchParams.set('ego', '1')
  target.searchParams.set('space', String(space))
  target.searchParams.set('page', process.env.EGO_PAGE ?? 'p1')
  const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'inherit', 'inherit'] })
  child.stdin.end(`process.chdir(${JSON.stringify(repoRoot)}); await import(${JSON.stringify(target.href)});\n`)
  process.exitCode = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', code => done(code ?? 1)) })
} else {
  await runCadWorkflow()
}

async function runCadWorkflow() {
  // ego's Node runner starts outside the repository, so resolve fixture assets explicitly.
  process.chdir(repoRoot)
  const { modelApp } = await import('../tests/fixtures/model-preparation-app.mjs')
  const task = await taskSpace(Number(entry.searchParams.get('space')))
  const page = task.page(entry.searchParams.get('page'))
  const output = resolve(repoRoot, '.thermal-agent/screenshots/cad-visual-workflow')
  await mkdir(output, { recursive: true })
  const fixture = await modelApp(undefined, { realCad: true })
  const draftKey = `thermal-model-spec:${fixture.task.id}`
  const css = value => `loc=css:${value}`
  const button = (name, scope = '#cad-workspace') => css(`${scope} button:text-is(${JSON.stringify(name)})`.trim())
  const waitButton = async (name, scope = '#cad-workspace') => {
    await page.waitForFunction(({ name, scope }) => [...document.querySelectorAll(`${scope} button`.trim())].some(b => b.textContent.trim() === name && !b.disabled), { name, scope }, { timeout: 45000 })
  }
  const clickButton = async (name, scope) => {
    await waitButton(name, scope)
    try { await page.click(button(name, scope), { timeout: 15000 }) }
    catch (error) {
      if (!String(error.message).includes('not visible in the viewport')) throw new Error(`点击“${name}”失败：${error.message}`, { cause: error })
      // Native wheel auto-scroll may land on the CAD canvas and zoom instead of scrolling
      // the page. Only after this observed visibility failure, scroll the same DOM button
      // into view, then perform the normal browser click (never invoke its handler directly).
      await page.evaluate(({ name, scope }) => {
        const matches = [...document.querySelectorAll(`${scope} button`.trim())].filter(b => b.textContent.trim() === name)
        if (matches.length !== 1 || matches[0].disabled) throw new Error(`Cannot resolve enabled button: ${name}`)
        matches[0].scrollIntoView({ block: 'center', behavior: 'instant' })
      }, { name, scope: scope ?? '#cad-workspace' })
      try { await page.click(button(name, scope), { timeout: 15000 }) }
      catch (retryError) { throw new Error(`点击“${name}”失败（可见性滚动回退后）：${retryError.message}`, { cause: retryError }) }
    }
  }
  const input = label => css(`[aria-label=${JSON.stringify(label)}]`)
  const value = selector => page.evaluate(s => document.querySelector(s)?.value, selector)
  const draft = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.spec, draftKey)
  const checkpoint = async name => {
    await writeFile(resolve(output, `${name}.txt`), String(await page.snapshot({ scope: 'full_page' })))
    console.log(`CAD smoke: ${name}`)
  }
  try {
    await page.goto(fixture.base)
    await checkpoint('00-task-list')
    await clickButton(fixture.task.title, '')
    await page.waitForSelector(css('#cad-workspace canvas'), { state: 'visible', timeout: 60000 })
    assert.equal(fixture.controls.calls.length, 0, 'CAD preview must not start Icepak')
    await checkpoint('01-step-preview')

    await clickButton('导入 CAD / 重新导入')
    await clickButton('配置此导入版本')
    await page.waitForSelector(css('#cad-workspace .cad-properties'), { state: 'visible' })
    await page.waitForSelector(css('#cad-workspace canvas'), { state: 'visible', timeout: 60000 })
    await checkpoint('02-configure-import')
    const imported = (await fixture.request('/model-preparations')).body.inspections[0]
    assert.equal(imported.environment.evidenceKind, 'TEST_DOUBLE')
    await page.click(css('#cad-workspace details summary:text-is("CAD 装配树")'))
    for (const [meshName, objectName] of [['CPU', 'CPU'], ['HeatSink', 'Sink']]) {
      await page.click(css(`#cad-workspace .cad-assembly-tree button:has-text(${JSON.stringify(meshName)})`))
      await page.selectOption(input('显示部件对应实体'), imported.catalog.objects.find(o => o.name === objectName).key)
      await clickButton('确认对应并配置')
    }

    for (const [name, role, material] of [['CPU', 'HEAT_SOURCE', 'silicon'], ['Sink', 'HEATSINK', 'aluminum']]) {
      await page.click(input(`选择实体 ${name}`))
      await page.selectOption(input(`${name} 角色`), role)
      await page.selectOption(input(`${name} 材料`), material)
      if (name === 'CPU') await page.fill(input('CPU 功率 W'), '10')
      const checked = await page.evaluate(label => document.querySelector(`[aria-label="${label}"]`).checked, `${name} 中心监测`)
      if (!checked) await page.click(input(`${name} 中心监测`))
      await clickButton('确认此部件配置')
    }

    // One small batch edit and undo, including the formerly stuck role/power sequence.
    await page.click(input('选择实体 CPU'))
    await page.click(css('#cad-workspace .cad-list-options input[type=checkbox] >> nth=0'))
    await page.click(input('选择实体 Sink'))
    const propertySelect = index => css(`#cad-workspace .cad-properties select >> nth=${index}`)
    await page.selectOption(propertySelect(0), 'HEAT_SOURCE')
    await page.fill(css('#cad-workspace .cad-properties input[type=number]'), '2')
    await page.selectOption(propertySelect(0), 'SOLID')
    assert.equal(await value('#cad-workspace .cad-properties input[type=number]'), '')
    await clickButton('应用到 2 个部件')
    assert.equal((await draft()).objects.every(o => o.role === 'SOLID' && o.powerW.value === 0), true)
    await clickButton('撤销')
    assert.equal((await draft()).objects.find(o => o.role === 'HEAT_SOURCE').powerW.value, 10)
    await page.selectOption(propertySelect(1), 'copper')
    await clickButton('应用到 2 个部件')
    assert.equal((await draft()).objects.every(o => o.material.value === 'copper' && !o.material.confirmed), true, 'batch changes must remain unconfirmed')
    await clickButton('撤销')
    assert.deepEqual((await draft()).objects.map(o => o.material.value), ['silicon', 'aluminum'])
    await page.click(css('#cad-workspace .cad-list-options input[type=checkbox] >> nth=0'))
    await page.click(input('选择实体 CPU'))
    await checkpoint('03-single-and-batch')
    await page.screenshot({ path: resolve(output, '03-single-and-batch.png') })

    await clickButton('环境与求解设置')
    await page.click(css('#cad-conditions .cad-advanced-settings summary'))
    await page.fill(css('#cad-field-author'), '流程测试工程师')
    await page.fill(css('#cad-field-contactNotes'), 'CPU 与散热器直接接触，保留几何间隙，无导热垫。')
    await page.fill(css('#cad-field-reason'), '可视化工作台日常流程验证；求解器为 TEST_DOUBLE。')
    const checks = await page.evaluate(() => [...document.querySelectorAll('#cad-conditions input[type=checkbox]')].map((el, index) => ({ index, checked: el.checked })))
    for (const check of checks) if (!check.checked) await page.click(css(`#cad-conditions input[type=checkbox] >> nth=${check.index}`))
    await clickButton('保存配置草稿')
    await page.waitForFunction(() => document.querySelector('#cad-workspace')?.textContent.includes('配置草稿已保存到本机。'), undefined, { timeout: 15000 })
    const saved = (await fixture.request('/model-preparations')).body.draft
    assert.equal(saved.spec.objects[0].powerW.value, 10)
    assert.equal(saved.spec.objects.every(o => o.material.confirmed), true)
    const visual = (await fixture.request(`/cad-visual-state?inspectionId=${encodeURIComponent(imported.id)}`)).body.state
    assert.equal(visual.bindings.length, 2, 'both confirmed display mappings must persist')

    await page.reload()
    await page.waitForFunction(() => document.querySelector('#cad-workspace') || [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'CAD 基础案例'), undefined, { timeout: 15000 })
    if (!await page.evaluate(() => !!document.querySelector('#cad-workspace'))) await clickButton(fixture.task.title, '')
    await page.waitForSelector(input('选择实体 CPU'), { state: 'visible', timeout: 15000 })
    await page.click(input('选择实体 CPU'))
    assert.equal(await value('[aria-label="CPU 功率 W"]'), '10')
    assert.equal(await value('[aria-label="CPU 材料"]'), 'silicon')
    await checkpoint('04-saved-and-reloaded')

    await clickButton('生成基础热模型')
    await clickButton('验证工程 / 重试验证')
    await waitButton('选为 Baseline 输入')
    const prepared = (await fixture.request('/model-preparations')).body.preparations[0]
    assert.equal(prepared.status, 'VERIFIED')
    const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
    await page.click(css('#cad-workspace a:text-is("下载生成工程")'))
    const download = await downloadPromise
    assert.equal(download.suggestedFilename(), 'ThermalModel.aedt')
    await download.saveAs(resolve(output, 'ThermalModel.TEST_DOUBLE.aedt'))
    assert.equal(JSON.parse(await readFile(resolve(output, 'ThermalModel.TEST_DOUBLE.aedt'), 'utf8')).generated, true)
    await checkpoint('05-prepared-and-verified')
    await page.screenshot({ path: resolve(output, '05-prepared-and-verified.png') })
    await clickButton('选为 Baseline 输入')
    await clickButton('确认需求', '')
    await clickButton('本机 Baseline', '')
    await waitButton('接受结果', '')
    assert.deepEqual(fixture.controls.calls.map(c => c.method), ['inspect', 'prepare', 'validate', 'solve'])
    await checkpoint('06-baseline')
    await page.screenshot({ path: resolve(output, '06-baseline.png') })
    const report = { success: true, evidenceKind: 'TEST_DOUBLE', realStep: true, realWasm: true,
      taskSpace: task.spaceId, page: page.label, screenshots: output,
      covered: ['preview before solver import', 'explicit display mapping', 'single-part role/material/power/monitor confirmation', 'batch role change clears inapplicable power', 'batch material and undo', 'global condition confirmation', 'save and refresh', 'persisted visual mappings', 'prepare', 'validate', 'generated project download', 'activate', 'baseline'],
      excluded: ['real Windows/Icepak execution', 'boundary/load/performance suites'], calls: fixture.controls.calls.map(c => c.method) }
    await writeFile(resolve(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify(report))
  } catch (error) {
    await writeFile(resolve(output, 'failure.json'), JSON.stringify({ success: false, evidenceKind: 'TEST_DOUBLE', error: error.message, stack: error.stack }, null, 2) + '\n')
    await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {})
    await writeFile(resolve(output, 'failure.txt'), String(await page.snapshot({ scope: 'full_page' })).slice(-20000)).catch(() => {})
    throw error
  } finally {
    // The parent uses p2 in the same task space. Never close/finish that space here.
    // Release browser event/poll connections before Core.close waits for active requests.
    await page.goto('about:blank').catch(() => {})
    await fixture.close()
  }
}
