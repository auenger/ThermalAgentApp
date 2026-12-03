import { useEffect, useState } from 'react'
import { Button, Field, Input, Select } from '@fluentui/react-components'
import type { CadInspection, ThermalModelObject, ThermalModelSpec, ThermalModelIssue } from '@thermal-agent/contracts'
import { THERMAL_MODEL_MATERIALS } from '@thermal-agent/contracts'

export const roleNames = { SOLID: '普通固体', HEAT_SOURCE: '发热器件', HEATSINK: '散热器', EXCLUDED: '排除计算' }
export const materialNames: Record<string, string> = { aluminum: '铝', copper: '铜', silicon: '硅', steel: '钢', FR4_epoxy: 'FR4 环氧板' }
const inputValue = <T,>(value: T) => ({ value, source: 'USER_INPUT' as const, reference: '可视化配置', confirmed: false })
const validPower = (value: number) => Number.isFinite(value) && value > 0 && value <= 1e7
export function withRole(object: ThermalModelObject, role: ThermalModelObject['role']): ThermalModelObject {
  return { ...object, role, included: role !== 'EXCLUDED', powerW: inputValue(0), monitor: role !== 'EXCLUDED' && object.monitor }
}
export function confirmObject(o: ThermalModelObject, materials: readonly string[] = THERMAL_MODEL_MATERIALS): ThermalModelObject {
  return { ...o, material: { ...o.material, confirmed: o.included && o.role !== 'EXCLUDED' && materials.includes(o.material.value) },
    powerW: { ...o.powerW, confirmed: o.included && o.role === 'HEAT_SOURCE' && validPower(o.powerW.value) } }
}

export function CadObjectProperties({ spec, inspection, keys, materials, editable, issues, onChange, onNext, onExport }: {
  spec: ThermalModelSpec; inspection: CadInspection; keys: string[]; materials: string[]; editable: boolean; issues: ThermalModelIssue[]
  onChange(objects: ThermalModelObject[]): void; onNext(): void; onExport(): void
}) {
  const objects = spec.objects.filter(o => keys.includes(o.objectKey))
  const [batchMaterial, setBatchMaterial] = useState('')
  const [batchRole, setBatchRole] = useState('')
  const [batchMonitor, setBatchMonitor] = useState('')
  const [batchPower, setBatchPower] = useState('')
  const [batchReason, setBatchReason] = useState('')
  const [batchNotice, setBatchNotice] = useState('')
  const selectionId = JSON.stringify([spec.inspectionId, spec.sourceSha256, objects.map(o => o.objectKey).sort()])
  useEffect(() => {
    setBatchMaterial(''); setBatchRole(''); setBatchMonitor(''); setBatchPower(''); setBatchReason(''); setBatchNotice('')
  }, [selectionId])
  const apply = (update: (o: ThermalModelObject) => ThermalModelObject) => onChange(spec.objects.map(o => keys.includes(o.objectKey) ? update(o) : o))
  const confirmSelected = () => apply(o => confirmObject(o, materials))
  const nameOf = (o: ThermalModelObject) => inspection.catalog?.objects.find(g => g.key === o.objectKey)?.name ?? o.objectKey
  if (!objects.length) return <aside className="cad-properties" aria-label="选中部件参数"><h3>部件参数</h3><p>从左侧列表或三维模型选择部件。</p><p className="cad-muted">可多选相同材料的部件，一次配置。未对应的显示部件需先确认其 Icepak 实体。</p></aside>
  if (objects.length > 1) {
    const sameMaterial = new Set(objects.map(o => o.material.value)).size === 1 ? materialNames[objects[0].material.value] ?? objects[0].material.value : '多个值'
    const effectiveRole = (o: ThermalModelObject) => batchRole || o.role
    const heatCount = objects.filter(o => effectiveRole(o) === 'HEAT_SOURCE').length
    const powerValid = batchPower.trim() === '' || validPower(Number(batchPower)) && heatCount === objects.length
    const powerPreview = batchPower.trim() !== '' && powerValid ? `将为 ${objects.length} 个热源分别设置 ${batchPower} W，合计 ${Number(batchPower) * objects.length} W` : '留空保持原值；仅在全部选择均为热源时可批量设置'
    const changed = !!(batchMaterial || batchRole || batchMonitor || batchPower)
    return <aside className="cad-properties" aria-label="选中部件参数"><h3>批量配置 · {objects.length} 个部件</h3>
      <p className="cad-muted">{objects.map(nameOf).join('、')}</p><p>当前材料：{sameMaterial || '未填写'}</p>
      <Field label="批量角色"><Select disabled={!editable} value={batchRole} onChange={(_,d) => {
        setBatchRole(d.value); setBatchNotice('')
        if (objects.some(o => (d.value || o.role) !== 'HEAT_SOURCE')) setBatchPower('')
        if (d.value !== 'EXCLUDED') setBatchReason('')
        else { setBatchMaterial(''); setBatchMonitor('') }
      }}><option value="">保持各自角色</option>{Object.entries(roleNames).map(([v,n]) => <option key={v} value={v}>{n}</option>)}</Select></Field>
      <Field label="批量材料"><Select disabled={!editable || batchRole === 'EXCLUDED'} value={batchMaterial} onChange={(_,d) => { setBatchMaterial(d.value); setBatchNotice('') }}><option value="">保持各自材料</option>{materials.map(m => <option key={m} value={m}>{materialNames[m] ?? m}</option>)}</Select></Field>
      <Field label="批量中心监测"><Select disabled={!editable || batchRole === 'EXCLUDED'} value={batchMonitor} onChange={(_,d) => { setBatchMonitor(d.value); setBatchNotice('') }}><option value="">保持各自设置</option><option value="on">开启</option><option value="off">关闭</option></Select></Field>
      <Field label="每个热源的功率 W" hint={powerPreview} validationState={powerValid ? 'none' : 'error'} validationMessage={powerValid ? undefined : '每个热源功率须大于 0 且不超过 10,000,000 W'}><Input disabled={!editable || heatCount !== objects.length} type="number" min="0" max="10000000" step="any" value={batchPower} onChange={(_,d) => { setBatchPower(d.value); setBatchNotice('') }} /></Field>
      {batchRole && <p className="cad-batch-warning">变更角色会清零所选部件原有功率，并取消功率确认。{batchRole === 'EXCLUDED' && '排除计算同时关闭监测。'}</p>}
      {batchRole === 'EXCLUDED' && <Field label="批量排除原因"><Input disabled={!editable} value={batchReason} onChange={(_,d) => { setBatchReason(d.value); setBatchNotice('') }} /></Field>}
      <Button appearance="primary" disabled={!editable || !changed || !powerValid || batchRole === 'EXCLUDED' && !batchReason.trim()} onClick={() => {
        apply(o => { let n = batchRole ? withRole(o, batchRole as ThermalModelObject['role']) : o
          if (batchMaterial && n.included) n = { ...n, material: inputValue(batchMaterial) }
          if (batchMonitor && n.included) n = { ...n, monitor: batchMonitor === 'on' }
          if (batchPower.trim() && n.role === 'HEAT_SOURCE') n = { ...n, powerW: inputValue(Number(batchPower)) }
          if (batchRole === 'EXCLUDED') n = { ...n, exclusionReason: batchReason }
          return n
        }); setBatchNotice(`已应用到 ${objects.length} 个部件，可在顶部撤销。请核对后确认配置。`)
        setBatchRole(''); setBatchMaterial(''); setBatchMonitor(''); setBatchPower(''); setBatchReason('')
      }}>应用到 {objects.length} 个部件</Button>
      <Button disabled={!editable || changed} onClick={() => { confirmSelected(); setBatchNotice('已确认所选部件的有效材料与热源功率；未填写或无效的值仍待完善。') }}>确认所选部件配置</Button>
      {changed && <p className="cad-muted">先应用待修改参数，再核对并确认配置。</p>}
      <Button onClick={onNext}>下一个待完善部件</Button>
      {batchNotice && <p role="status">{batchNotice}</p>}
    </aside>
  }
  const o = objects[0], name = nameOf(o), geometry = inspection.catalog?.objects.find(g => g.key === o.objectKey)
  const ownIssues = issues.filter(i => i.objectKey === o.objectKey)
  return <aside className="cad-properties" aria-label="选中部件参数"><div className="cad-properties-title"><span>部件参数</span><strong>{name}</strong></div>
    <p className="cad-muted">{geometry?.type} · {geometry?.boundingBox.slice(3).map((v,i) => (v - geometry.boundingBox[i]).toFixed(1)).join(' × ')} {spec.units}</p>
    <Field label="角色"><Select id="cad-field-role" aria-label={`${name} 角色`} disabled={!editable} value={o.role} onChange={(_,d) => apply(x => withRole(x, d.value as ThermalModelObject['role']))}>{Object.entries(roleNames).map(([v,n]) => <option key={v} value={v}>{n}</option>)}</Select></Field>
    {o.included ? <>
      <Field label="材料" hint={o.material.confirmed ? '已核对' : '待确认'}><Select id="cad-field-material" aria-label={`${name} 材料`} value={o.material.value} disabled={!editable} onChange={(_,d) => apply(x => ({ ...x, material: inputValue(d.value) }))}><option value="">请选择材料</option>{materials.map(m => <option key={m} value={m}>{materialNames[m] ?? m}</option>)}</Select></Field>
      {o.role === 'HEAT_SOURCE' && <Field label="总发热功率 W" hint={o.powerW.confirmed ? '已核对' : '填写此实体的总功率，大于 0 且不超过 10,000,000 W'}><Input id="cad-field-powerW" aria-label={`${name} 功率 W`} type="number" min="0" max="10000000" step="any" value={Number.isFinite(o.powerW.value) ? String(o.powerW.value) : ''} disabled={!editable} onChange={(_,d) => apply(x => ({ ...x, powerW: inputValue(d.value.trim() === '' ? NaN : Number(d.value)) }))} /></Field>}
      <label className="cad-monitor-toggle"><input aria-label={`${name} 中心监测`} type="checkbox" checked={o.monitor} disabled={!editable} onChange={e => apply(x => ({ ...x, monitor: e.target.checked }))} />监测实体中心温度</label>
      <p className="cad-muted">未开启监测仍参与传热。中心温度不代表整个部件最高温度。</p>
    </> : <Field label="排除计算原因"><Input id="cad-field-exclusionReason" value={o.exclusionReason} disabled={!editable} onChange={(_,d) => apply(x => ({ ...x, exclusionReason: d.value }))} /></Field>}
    {ownIssues.length > 0 && <ul className="cad-field-issues">{ownIssues.map(i => <li key={i.code}>{i.message}</li>)}</ul>}
    <Button appearance="primary" disabled={!editable || (o.included ? !materials.includes(o.material.value) || o.role === 'HEAT_SOURCE' && !validPower(o.powerW.value) : !o.exclusionReason.trim())} onClick={confirmSelected}>确认此部件配置</Button>
    <Button onClick={onNext}>下一个待完善部件</Button>
    <details><summary>对象记录</summary><p className="cad-muted">{o.objectKey}</p><Button onClick={onExport}>导出选中对象上下文</Button></details>
  </aside>
}
