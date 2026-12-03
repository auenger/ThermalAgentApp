import { useEffect, useState } from 'react'
import { Button, Spinner } from '@fluentui/react-components'

type ObjectValue = Record<string, unknown>
const record = (v: unknown): ObjectValue => v && typeof v === 'object' && !Array.isArray(v) ? v as ObjectValue : {}
const text = (v: unknown) => v == null ? '未读取' : typeof v === 'object' ? JSON.stringify(v) : String(v)

const unitNames: Record<string, string> = { m3_per_s: 'm³/s', n_per_meter_sq: 'Pa', m_per_sec: 'm/s', kg_per_s: 'kg/s', rpm: 'rpm' }
const unitLabel = (v: unknown) => typeof v === 'string' && v.trim() ? unitNames[v] ?? v : '单位未读取'
const flag = (v: unknown) => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true' ? true : v === false || v === 0 || v === '0' || String(v).toLowerCase() === 'false' ? false : null
const flowTypes: Record<string, string> = { Curve: '流量—压差曲线驱动', 'Fixed Volumetric': '固定体积流量', 'Fixed Mass Flow': '固定质量流量' }

export function FanParameters({ fan }: { fan: ObjectValue }) {
  const props = record(fan.properties)
  const curve = props.FlowType === 'Curve'
  const xs = Array.isArray(props.X) ? props.X : []
  const ys = Array.isArray(props.Y) ? props.Y : []
  const units = Array.isArray(props.DimUnits) ? props.DimUnits : []
  const failed = flag(props.FailedFan)
  const direction = props.FlowDirChoice === 'NormalPositive' ? '沿风扇面法线正向' : props.FlowDirChoice === 'NormalNegative' ? '沿风扇面法线反向' : text(props.FlowDirChoice)
  const rows: Array<[string, unknown, string]> = [
    ['驱动方式', flowTypes[String(props.FlowType)] ?? text(props.FlowType), 'FlowType'],
    ['故障风扇模式', failed === true ? '已启用（按故障风扇配置）' : failed === false ? '未启用（不代表实际送风正常）' : '未读取', 'FailedFan'],
    ['设置的运行转速', props.OperatingRPM == null ? '未读取' : `${text(props.OperatingRPM)}${/^[-+]?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(String(props.OperatingRPM).trim()) ? ' rpm' : ''}`, 'OperatingRPM'],
    ['送风方向', direction, 'FlowDirChoice'],
    ['风扇所在平面', props.MovePlane, 'MovePlane'],
    ['入口温度设置', props.IntakeTemp, 'IntakeTemp'],
    ['旋流设置方式', props.SwirlType === 'Magnitude' ? '幅值设置' : props.SwirlType, 'SwirlType'],
    ['旋流设置值', props.Swirl, 'Swirl'],
  ]
  return <section className="fan-parameters" aria-label={`${text(fan.name)} 关键参数`}>
    <h5>{text(fan.name)} <span>{fan.source === 'native_components' ? '原生风扇组件' : fan.source === 'boundaries' ? '风扇边界' : text(fan.source)}</span></h5>
    <dl className="engineering-properties">{rows.map(([label, value, field]) => <div key={field}><dt title={`原始字段：${field}`}>{label}</dt><dd>{text(value)}</dd></div>)}</dl>
    {failed === true && <p className="engineering-warning">工程配置启用了故障风扇模式，请核对是否符合工况。</p>}
    {curve && <><p className="engineering-muted">曲线驱动以流量—压差数据定义风扇。运行转速为 0 或未读取，不能单独证明风扇停转。下表是配置曲线，不是求解后的实际工作点。</p>
      <div className="fan-curve-header"><strong>风扇性能曲线</strong><span>{Math.max(xs.length, ys.length)} 个配置点</span></div>
      {(!xs.length || xs.length !== ys.length) && <p className="engineering-warning">曲线数据缺失或流量与压差点数不一致；空缺按“未读取”展示。</p>}
      {units.length < 2 && <p className="engineering-muted">曲线单位未完整读取，保留原值，不做换算。</p>}
      {Math.max(xs.length, ys.length) > 0 && <div className="fan-curve-scroll" role="region" aria-label={`${text(fan.name)} 曲线数据`} tabIndex={0}><table className="fan-curve-table"><caption>流量—压差配置数据</caption><thead><tr><th scope="col">点</th><th scope="col">流量（{unitLabel(units[0])}）</th><th scope="col">压差（{unitLabel(units[1])}）</th></tr></thead><tbody>{Array.from({ length: Math.max(xs.length, ys.length) }, (_, i) => <tr key={i}><td>{i + 1}</td><td>{text(xs[i])}</td><td>{text(ys[i])}</td></tr>)}</tbody></table></div>}
    </>}
    {!curve && <p className="engineering-muted">此驱动方式的流量与压差字段尚未统一映射，请展开原始属性核对；未读取不代表数值为零。</p>}
    <p className="engineering-muted">方向相对风扇面定义，不代表机箱中的全局进风或出风方向。变量表达式按原样显示。</p>
    <details><summary>全部原始属性（含未映射字段）</summary><dl className="engineering-properties">{Object.entries(props).map(([name, v]) => <div key={name}><dt>{name}</dt><dd>{text(v)}</dd></div>)}</dl></details>
  </section>
}

export function FanEvidence({ value }: { value: unknown }) {
  const evidence = record(value)
  const phases = [['inspection', '工程检查'], ['beforeSolve', '求解前'], ['afterSolve', '求解后']].filter(([key]) => evidence[key])
  return <section className="engineering-evidence" aria-label="风扇属性检查">
    <div className="engineering-heading"><h3>风扇属性检查</h3><span>实际风量尚未验证</span></div>
    <p className="engineering-muted">属性快照用于核对配置，不代表风扇已产生有效风量。</p>
    {!phases.length && <p>此运行尚无风扇属性证据。旧版结果不会自动补齐，请在下次求解后查看。</p>}
    <div className="fan-phase-grid">{phases.map(([key, label]) => {
      const phase = record(evidence[key]); const fans = Array.isArray(phase.fans) ? phase.fans.map(record) : []
      const flow = phase.includeFlow
      const flowLabel = flow === true || String(flow).toLowerCase() === 'true' || flow === 1 ? '已启用' : flow === false || String(flow).toLowerCase() === 'false' || flow === 0 ? '未启用' : text(flow)
      return <div className="fan-phase" key={key}><h4>{label}</h4><dl className="engineering-facts"><div><dt>识别到的风扇</dt><dd>{fans.length} 个</dd></div><div><dt>流动求解</dt><dd>{flowLabel}</dd></div><div><dt>读取时间</dt><dd>{typeof phase.capturedAt === 'string' ? new Date(phase.capturedAt).toLocaleString('zh-CN') : '未记录'}</dd></div></dl>
        {fans.map((fan, index) => <FanParameters key={index} fan={fan} />)}
        {Array.isArray(phase.warnings) && phase.warnings.map((warning, i) => <p className="engineering-warning" key={i}>{text(warning)}</p>)}
      </div>
    })}</div>
    {typeof evidence.propertiesChanged === 'boolean' && <p>{evidence.propertiesChanged ? '求解前后风扇属性有变化，请展开核对。' : '求解前后识别到的风扇属性一致。'}</p>}
    {!!phases.length && <details className="engineering-technical"><summary>原始风扇证据</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>}
  </section>
}

export function EngineeringEvidence({ url, kind }: { url: string; kind: 'validation' | 'solver' }) {
  const [data, setData] = useState<ObjectValue | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setData(null); setError('')
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('检查证据读取失败，请重试或下载原始证据。')
      const value = await response.json(); if (!controller.signal.aborted) setData(record(value))
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '检查证据读取失败') })
    return () => controller.abort()
  }, [url, retry])
  if (error) return <div className="engineering-warning" role="status">{error} <Button size="small" onClick={() => setRetry(v => v + 1)}>重新读取证据</Button></div>
  if (!data) return <Spinner size="tiny" label="读取检查证据" />
  if (kind === 'solver') return <FanEvidence value={data.fanDiagnostics} />
  const validation = record(data.validation)
  const warnings = Array.isArray(validation.warnings) ? validation.warnings.map(record) : []
  const checks = Array.isArray(validation.checks) ? validation.checks : []
  const readback = validation.readbackVerified === true || (validation.readbackVerified !== false && !warnings.length && checks.includes('persistedModelSpec'))
  return <div className="engineering-evidence">
    <dl className="engineering-checks"><div><dt>参数回读 · 仅提醒</dt><dd>{warnings.length ? '有提醒' : readback ? '已核对' : '未完整确认'}</dd></div><div><dt>几何检查</dt><dd>{checks.includes('geometryValidation') ? '已通过' : '未记录'}</dd></div><div><dt>网格生成</dt><dd>{validation.meshGenerated === true ? '已通过' : '未确认'}</dd></div></dl>
    {warnings.length > 0 && <div className="engineering-warning" role="status"><strong>回读提醒，不阻断求解</strong><ul>{warnings.map((w, i) => <li key={i}>{text(w.message)}</li>)}</ul><p>检查未完整完成。可重试验证，或载入此版本配置重新填写、生成新版本。</p></div>}
  </div>
}
