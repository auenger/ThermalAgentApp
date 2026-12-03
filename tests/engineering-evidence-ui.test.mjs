import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'
const require = createRequire(new URL('../apps/web/package.json', import.meta.url))
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
async function component(name, action) {
  const file = new URL(`../apps/web/.ui-test-${name}-${process.pid}.mjs`, import.meta.url)
  const source = await readFile(new URL(`../apps/web/src/${name}.tsx`, import.meta.url), 'utf8')
  await writeFile(file, ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText)
  try { await action(await import(file.href)) } finally { await unlink(file) }
}
test('fan UI distinguishes missing evidence, disabled flow and property evidence from actual airflow', async () => {
  await component('EngineeringEvidence', ({ FanEvidence }) => {
    const missing = renderToStaticMarkup(React.createElement(FanEvidence, { value: undefined }))
    assert.match(missing, /尚无风扇属性证据/)
    const value = { beforeSolve: { includeFlow: false, fans: [], warnings: ['未识别风扇'] }, afterSolve: { includeFlow: true, fans: [{ name: 'Fan1', properties: { FlowType: 'Curve', X: [0, 1] } }] }, propertiesChanged: true }
    const html = renderToStaticMarkup(React.createElement(FanEvidence, { value }))
    for (const label of ['求解前', '求解后', '未启用', '已启用', 'Fan1', 'Curve', '属性有变化', '实际风量尚未验证']) assert.ok(html.includes(label), label)
  })
})
test('run results preserve zero temperature and keep absent convergence unknown', async () => {
  await component('RunResults', ({ RunResults }) => {
    const html = renderToStaticMarkup(React.createElement(RunResults, { temperatureLabel: '最高温度', target: 0, runs: [{ id: 'r', kind: 'BASELINE', sequence: 1, status: 'COMPLETED', attempts: [{ id: 'a', status: 'SUCCEEDED', executorNodeId: 'node', artifacts: [], resultSummary: { tmaxC: 0, converged: null } }] }] }))
    assert.match(html, /0 °C/); assert.match(html, /等于目标 0.00 °C/); assert.match(html, /尚未确认/)
    assert.doesNotMatch(html, /已收敛/)
  })
})
test('fan key parameters show curve units and zero RPM without claiming a stopped fan', async () => {
  await component('EngineeringEvidence', ({ FanParameters }) => {
    const html = renderToStaticMarkup(React.createElement(FanParameters, { fan: { name: 'Fan1', source: 'native_components', properties: { FlowType: 'Curve', OperatingRPM: '0', FlowDirChoice: 'NormalPositive', FailedFan: false, DimUnits: ['m3_per_s', 'n_per_meter_sq'], X: ['0', '0.01'], Y: ['3', '0'], CustomField: 'keep-me' } } }))
    for (const label of ['流量—压差曲线驱动', '0 rpm', '不能单独证明风扇停转', '法线正向', 'm³/s', 'Pa', 'keep-me', '不代表实际送风正常']) assert.ok(html.includes(label), label)
    assert.doesNotMatch(html, /风扇已启动|风扇已停止/)
  })
})
test('fan missing units, unequal curves, failed mode and unknown fields remain explicit', async () => {
  await component('EngineeringEvidence', ({ FanParameters }) => {
    const html = renderToStaticMarkup(React.createElement(FanParameters, { fan: { name: 'Fan2', properties: { FlowType: 'Curve', OperatingRPM: 'rpm_setting', FailedFan: true, X: [0, 1], Y: [0] } } }))
    for (const label of ['rpm_setting', '故障风扇模式', '点数不一致', '单位未读取', '未读取']) assert.ok(html.includes(label), label)
    assert.doesNotMatch(html, /rpm_setting rpm/)
  })
})
