import { EngineeringEvidence } from './EngineeringEvidence'
import { ModelJobRepairActions } from './ModelJobRepairActions'
import * as ActionIcons from '@fluentui/react-icons'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Badge, Button, Field, Input, Select, Spinner, Textarea } from '@fluentui/react-components'
import { validateThermalModelSpecIssues } from '@thermal-agent/contracts'
import type { ModelPreparationContext, TaskRecord, ThermalModelSpec } from '@thermal-agent/contracts'

import { useThermalDraft } from './cad-viewer/useThermalDraft'
import { CadObjectProperties, materialNames, roleNames } from './cad-viewer/CadObjectProperties'
import type { ThermalModelIssue } from '@thermal-agent/contracts'
import type { DisplayObjectReference } from './cad-viewer/CadStepViewer'
const CadStepViewer = lazy(() => import('./cad-viewer/CadStepViewer').then(m => ({ default: m.CadStepViewer })))

async function api<T>(path: string, value?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(path, value === undefined ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
  const body = await response.json()
  if (!response.ok) throw Object.assign(new Error(body.error?.message ?? '建模操作失败'), { code: body.error?.code, status: response.status })
  return body as T
}
const statusNames: Record<string, string> = { QUEUED: '排队中', RUNNING: '执行中', SUCCEEDED: '成功', FAILED: '失败', CANCELLED: '已取消', INTERRUPTED: '已中断', PREPARING: '生成中', PREPARED: '已生成 · 待验证', VALIDATING: '验证与网格检查中', VERIFIED: '工程与网格检查通过' }
const sourceNames: Record<string, string> = { USER_INPUT: '用户填写', TEMPLATE_DEFAULT: '模板默认值', CAD_METADATA: 'CAD 元数据', AGENT_PROPOSAL: 'Agent 建议' }

export function ModelPreparationWorkspace(props: { task: TaskRecord; onChanged(): Promise<void>; onStageChanged?(stage: string): void }) {
  return <ModelPreparationWorkspaceInner key={props.task.id} {...props} />
}

function ModelPreparationWorkspaceInner({ task, onChanged, onStageChanged }: { task: TaskRecord; onChanged(): Promise<void>; onStageChanged?(stage: string): void }) {
  const path = `/api/tasks/${task.id}`
  const localKey = `thermal-model-spec:${task.id}`
  const [context, setContext] = useState<ModelPreparationContext | null>(null)
  const draft = useThermalDraft()
  const { spec } = draft
  const setSpec = (value: ThermalModelSpec) => draft.load(value, null)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [tableMode, setTableMode] = useState(false)
  const [conditionsOpen, setConditionsOpen] = useState(false)
  const [version, setVersion] = useState('2024.2')
  const [healing, setHealing] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [repairs, setRepairs] = useState<Array<{ jobId: string; state: string; retryJobId?: string; error?: string; rolledBack?: boolean }>>([])
  const [diagnosis, setDiagnosis] = useState<unknown>(null)
  const [filter, setFilter] = useState('')
  const [selection, setSelection] = useState<{ taskId: string; inspectionId: string; sourceSha256: string; catalogSha256: string; objectKey: string } | null>(null)
  const [displayReference, setDisplayReference] = useState<DisplayObjectReference | null>(null)
  const [draftVersion, setDraftVersion] = useState(0)
  const [conflict, setConflict] = useState<ModelPreparationContext['draft'] | null>(null)
  const visualSave = useRef<{ flush(): Promise<void> } | null>(null)
  const loaded = useRef(false)
  const localApp = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
  const running = context?.jobs.some(j => ['QUEUED', 'RUNNING'].includes(j.status)) ?? false
  const allowed = task.executionStatus === 'DRAFT' && localApp
  const saveAllowed = allowed && !running
  const editable = saveAllowed && !busy
  const inspection = context?.inspections.find(i => i.id === spec?.inspectionId)
  const selectionCurrent = !!selection && selection.taskId === task.id && selection.inspectionId === inspection?.id &&
    selection.sourceSha256 === inspection.sourceSha256 && selection.catalogSha256 === inspection.catalogSha256 &&
    spec?.sourceSha256 === inspection.sourceSha256 && spec.catalogSha256 === inspection.catalogSha256
  useEffect(() => {
    if (selection && !selectionCurrent) {
      setSelection(null); setSelectedKeys([]); setDisplayReference(null)
      setNotice('导入或目录身份已变化，请重新选择对象。')
    }
  }, [selection, selectionCurrent])
  const selectedGeometry = selectionCurrent ? inspection?.catalog?.objects.find(o => o.key === selection!.objectKey) : undefined
  const selectedConfiguration = selectedGeometry ? spec?.objects.find(o => o.objectKey === selectedGeometry.key) : undefined
  const issues = spec && inspection ? validateThermalModelSpecIssues(spec, inspection) : []
  const differences: Array<{ label: string; local: string; remote: string }> = []
  if (conflict && spec) {
    const compare = (label: string, local: unknown, remote: unknown) => {
      if (JSON.stringify(local) !== JSON.stringify(remote)) differences.push({ label, local: String(local ?? '未填写'), remote: String(remote ?? '未填写') })
    }
    for (const item of spec.objects) {
      const other = conflict.spec.objects.find(o => o.objectKey === item.objectKey)
      const name = inspection?.catalog?.objects.find(o => o.key === item.objectKey)?.name ?? item.objectKey
      if (!other) { compare(name, '当前导入实体', '其他导入版本'); continue }
      compare(`${name} · 角色`, roleNames[item.role], roleNames[other.role])
      compare(`${name} · 材料`, materialNames[item.material.value] ?? item.material.value, materialNames[other.material.value] ?? other.material.value)
      compare(`${name} · 功率 W`, item.powerW.value, other.powerW.value)
      compare(`${name} · 中心监测`, item.monitor ? '开启' : '关闭', other.monitor ? '开启' : '关闭')
      compare(`${name} · 材料确认`, item.material.confirmed ? '已核对' : '待确认', other.material.confirmed ? '已核对' : '待确认')
      compare(`${name} · 功率确认`, item.powerW.confirmed ? '已核对' : '待确认', other.powerW.confirmed ? '已核对' : '待确认')
      compare(`${name} · 排除原因`, item.exclusionReason, other.exclusionReason)
    }
    for (const [key, label] of Object.entries({ ambientTemperatureC: '环境温度', gravity: '重力方向', regionPaddingPercent: '计算域余量', regionMinPaddingMm: '最小余量', meshLevel: '网格等级', maxIterations: '最大迭代数', flowConvergence: '流动收敛阈值', energyConvergence: '能量收敛阈值' })) {
      const field = key as 'ambientTemperatureC'
      compare(label, spec[field].value, conflict.spec[field].value)
      compare(`${label}确认`, spec[field].confirmed ? '已核对' : '待确认', conflict.spec[field].confirmed ? '已核对' : '待确认')
    }
    for (const [key, label] of Object.entries({ author: '记录人', reason: '建模依据', contactNotes: '接触说明', targetTmaxC: '温度目标', dimensionsConfirmed: '尺寸确认', assumptionsConfirmed: '假设确认' })) compare(label, spec[key as 'author'], conflict.spec[key as 'author'])
  }
  const refresh = async () => {
    const next = await api<ModelPreparationContext>(`${path}/model-preparations`)
    setContext(next)
    const latest = [...next.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    if (latest) onStageChanged?.(`${({ INSPECT: '几何导入', PREPARE: '模型生成', VALIDATE: '模型验证' } as Record<string, string>)[latest.kind] ?? latest.kind}：${statusNames[latest.status] ?? latest.status}${latest.error?.message ? ' · ' + latest.error.message : ''}`)
    if (localApp) { const result = await api<{ repairs: typeof repairs }>(`${path}/model-job-repairs`); setRepairs(result.repairs) }
    if (!loaded.current) {
      let local: { spec?: ThermalModelSpec; draftVersion?: number } | null = null
      try { local = JSON.parse(localStorage.getItem(localKey) ?? 'null') } catch { /* use persisted draft */ }
      const matching = local?.spec && next.inspections.some(i => i.id === local!.spec!.inspectionId && i.status === 'SUCCEEDED' && i.sourceSha256 === local!.spec!.sourceSha256 && i.catalogSha256 === local!.spec!.catalogSha256)
      draft.load(matching ? local!.spec! : next.draft?.spec ?? null, next.draft?.spec ?? null)
      const baseVersion = matching && Number.isInteger(local?.draftVersion) ? local!.draftVersion! : next.draft?.version ?? 0
      setDraftVersion(baseVersion)
      if (matching && baseVersion !== (next.draft?.version ?? 0) && next.draft) setConflict(next.draft)
      loaded.current = true
    }
  }
  useEffect(() => {
    let live = true
    let pending = false
    const poll = async () => {
      if (pending) return
      pending = true
      try { if (live) await refresh() } catch (e) { if (live) setError((e as Error).message) }
      finally { pending = false }
    }
    void poll()
    const timer = setInterval(() => void poll(), 2500)
    return () => { live = false; clearInterval(timer) }
  }, [task.id])
  useEffect(() => { if (spec) { try {
    const value = JSON.stringify({ spec, draftVersion })
    localStorage.setItem(localKey, value)
    localStorage.setItem(`${localKey}:${spec.inspectionId}`, value)
  } catch { /* server save remains available */ } } }, [spec, draftVersion, localKey])
  const edit = (patch: Partial<ThermalModelSpec>) => { draft.edit(patch); setNotice('') }
  async function act(label: string, action: () => Promise<void>) {
    setBusy(label); setError(''); setNotice('')
    try { await action(); await refresh(); await onChanged() }
    catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }
  function selectObjects(keys: string[], reference?: DisplayObjectReference) {
    if (!inspection?.catalogSha256) return
    const next = [...new Set(keys)].filter(key => inspection.catalog?.objects.some(o => o.key === key))
    const objectKey = next.at(-1)
    setSelectedKeys(next)
    setDisplayReference(objectKey ? reference ?? null : null)
    setSelection(objectKey ? { taskId: task.id, inspectionId: inspection.id, sourceSha256: inspection.sourceSha256, catalogSha256: inspection.catalogSha256, objectKey } : null)
  }
  function selectObject(objectKey: string, additive = false, reference?: DisplayObjectReference) {
    const next = additive ? selectedKeys.includes(objectKey) ? selectedKeys.filter(key => key !== objectKey) : [...selectedKeys, objectKey] : [objectKey]
    selectObjects(next, next.at(-1) === objectKey ? reference : undefined)
  }
  function exportSelection() {
    if (!selectedGeometry || !selectedConfiguration || !selectionCurrent) return
    const payload = { schemaVersion: 1, contextKind: 'CAD_OBJECT_DRAFT', ...selection,
      displaySelection: displayReference, units: inspection!.catalog!.units, geometry: selectedGeometry, configuration: selectedConfiguration,
      configurationState: 'EDITABLE_DRAFT', persistedDraftVersion: draftVersion,
      evidenceKind: inspection!.environment?.evidenceKind ?? 'ICEPAK_IMPORT',
      note: '选中对象与当前可编辑配置；不是求解证据或已批准修改。使用前须重新核对任务、导入和目录身份。' }
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a'); link.href = url; link.download = 'cad-object-context.json'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function save() {
    try {
      const result = await api<{ draft: { version: number } }>(`${path}/model-spec`, { spec, expectedVersion: draftVersion }, 'PUT')
      setDraftVersion(result.draft.version); setConflict(null)
      if (spec) draft.markSaved(spec)
      return result.draft.version
    } catch (e) {
      if ((e as Error & { code?: string }).code === 'DRAFT_CONFLICT') {
        const latest = await api<ModelPreparationContext>(`${path}/model-preparations`)
        setConflict(latest.draft ?? null)
      }
      throw e
    }
  }
  async function configureImport(inspectionId: string) {
    await visualSave.current?.flush()
    const result = await api<{ spec: ThermalModelSpec }>(`${path}/cad-inspections/${inspectionId}/initial-spec`)
    let local: { spec?: ThermalModelSpec; draftVersion?: number } | null = null
    try { local = JSON.parse(localStorage.getItem(`${localKey}:${inspectionId}`) ?? 'null') } catch { /* start from the imported geometry */ }
    const matching = local?.spec?.inspectionId === inspectionId && local.spec.sourceSha256 === result.spec.sourceSha256 && local.spec.catalogSha256 === result.spec.catalogSha256
    const saved = context?.draft?.spec.inspectionId === inspectionId ? context.draft : null
    draft.load(matching ? local!.spec! : saved?.spec ?? result.spec, saved?.spec ?? null)
    setConflict(matching && saved && local?.draftVersion !== saved.version ? saved : null)
    setDraftVersion(matching && saved && Number.isInteger(local?.draftVersion) ? local!.draftVersion! : context?.draft?.version ?? 0)
    setSelectedKeys([]); setSelection(null); setDisplayReference(null)
    setNotice(matching ? '已恢复此导入版本的本机草稿。' : '选择部件补齐参数；相同材料可多选批量配置。')
  }
  function numeric(key: 'ambientTemperatureC' | 'regionPaddingPercent' | 'regionMinPaddingMm' | 'meshLevel' | 'maxIterations' | 'flowConvergence' | 'energyConvergence', label: string, hint: string) {
    if (!spec) return null
    const field = spec[key]
    return <Field key={key} label={label} hint={`${hint} · ${sourceNames[field.source]}`}><Input id={`cad-field-${key}`} type="number" value={Number.isFinite(field.value) ? String(field.value) : ''} disabled={!editable} onChange={(_, data) => edit({ [key]: { value: data.value === '' ? NaN : Number(data.value), source: 'USER_INPUT', reference: 'App 表单', confirmed: false } })} /><label className="cad-confirm"><input type="checkbox" checked={field.confirmed} disabled={!editable} onChange={e => edit({ [key]: { ...field, confirmed: e.target.checked } })} />已核对此值</label></Field>
  }
  function focusIssue(issue: ThermalModelIssue) {
    if (issue.objectKey) { selectObject(issue.objectKey); setTableMode(false) }
    else if (issue.fieldPath !== 'objects') setConditionsOpen(true)
    requestAnimationFrame(() => {
      const field = document.getElementById(`cad-field-${issue.fieldPath}`)
      if (field) { const advanced = field.closest('details'); if (advanced) advanced.open = true; field.scrollIntoView({block:'center',behavior:'smooth'}); field.focus() }
    })
  }
  const original = task.requirementSnapshot.sourceModel as { sha256?: string } | undefined
  const source = inspection?.sourceSha256 ?? original?.sha256 ?? (task.requirementSnapshot.modelKind === 'CAD' ? task.requirementSnapshot.modelSha256 : undefined)
  const historical = inspection?.environment?.evidenceKind === 'HISTORICAL_IMPORT'
  const panel = !tableMode && spec && inspection ? <CadObjectProperties key={selectedKeys.join(':')} spec={spec} inspection={inspection} keys={selectionCurrent ? selectedKeys : []} materials={context?.materials ?? []} editable={editable} issues={issues} onChange={objects => edit({objects})} onNext={() => {
    const pending = [...new Set(issues.flatMap(i => i.objectKey ? [i.objectKey] : []))]
    if (pending.length) selectObject(pending[(pending.indexOf(selectedKeys[0]) + 1) % pending.length])
    else { setConditionsOpen(true); setNotice('部件配置已齐全，请核对环境与求解设置。') }
  }} onExport={exportSelection} /> : !spec || !inspection ? <aside className="cad-properties" aria-label="部件参数不可用"><h3>部件参数</h3><p>当前仅有几何预览，尚未关联对象清单与配置草稿。</p><p>因此暂不能编辑材料、功率和监测参数。可恢复已有交接配置，或在 Icepak 环境完成 CAD 导入后配置。</p></aside> : undefined
  const viewer = typeof source === 'string' ? <Suspense fallback={<Spinner label="读取可视化工作台" />}><CadStepViewer key={`${task.id}:${inspection?.id ?? 'preview'}`} taskId={task.id} sourceSha256={source} inspection={inspection} selectedObjectKey={selectedGeometry?.key} selectedObjectKeys={selectionCurrent ? selectedKeys : []} spec={spec} issues={issues} editable={editable} saveAllowed={saveAllowed} onSaveController={controller => { visualSave.current = controller }} propertyPanel={panel} onObjectsSelect={keys => selectObjects(keys)} onObjectSelect={(key,reference,additive) => selectObject(key,additive,reference)} onUnboundSelect={() => {setSelection(null);setSelectedKeys([]);setDisplayReference(null)}} /></Suspense> : panel
  return <section className="task-detail-section cad-workspace" id="cad-workspace">
    <div className="engineering-heading"><div><h2>模型准备工作台</h2><p className="cad-muted">从 CAD 配置到可求解工程，分步核对每一份输入。</p></div><a href="#engineering-versions">查看工程版本与检查</a></div>
    <ol className="engineering-stages" aria-label="建模阶段"><li><span>CAD 导入</span><strong>{inspection?.status === 'SUCCEEDED' ? '已导入' : '待导入'}</strong></li><li><span>材料与工况</span><strong>{!spec ? '待配置' : issues.length ? `待完善 ${issues.length} 项` : '配置齐全'}</strong></li><li><span>工程生成</span><strong>{context?.preparations.some(p => p.projectSha256) ? '已有工程版本' : '待生成'}</strong></li><li><span>求解输入</span><strong>{task.requirementSnapshot.simulationInput ? '已选择版本' : '待检查与选择'}</strong></li></ol>
    <div className="engineering-notice"><strong>当前模板：自然对流</strong><span>不会自动创建风扇驱动。CAD 中的风扇外形不代表已配置强制送风。</span></div>
    <p className="cad-muted">选择模型中的部件填写热参数，相同材料可多选配置。支持 STEP/STP、稳态自然对流。</p>
    {!localApp && <p className="cad-muted">当前为内网只读访问；导入、建模、恢复和取消操作请在任务所属的本机 App 执行。</p>}
    {context?.template && <details><summary>当前建模模板与假设</summary><ul className="cad-muted">{context.template.assumptions.map(a => <li key={a}>{a}</li>)}</ul></details>}
    {allowed && <div className="cad-controls"><Field label="AEDT 版本"><Input value={version} disabled={!editable} onChange={(_, d) => setVersion(d.value)} /></Field><label><input type="checkbox" checked={healing} disabled={!editable} onChange={e => setHealing(e.target.checked)} />使用导入修复（记录选项，请核对薄层和间隙）</label><Button icon={<ActionIcons.ArrowUpload20Regular />} disabled={!editable} onClick={() => void act('导入', async () => { await visualSave.current?.flush(); await api(`${path}/cad-inspections`, { requestId: crypto.randomUUID(), version, healing }); setNotice('导入已提交，可离开页面。') })}>导入 CAD / 重新导入</Button></div>}
    {historical && <p role="status">历史交接配置 · 待本机验证。可以选择部件查看和编辑材料、功率；这些配置不代表本机导入、网格或求解已通过。估算功率和占位材料需重新核对。</p>}
    {!spec && viewer}
    {!context && <Spinner label="读取建模记录" />}
    {context?.recovery && <p role="alert" className="cad-error">{context.recovery.message}</p>}
    {context?.inspections.map(i => <details key={i.id} open={!spec && i.id === context.inspections.at(-1)?.id}><summary>CAD 导入 {i.id.slice(0, 8)} · {statusNames[i.status]} · {i.version}</summary>
      <p className="cad-muted">{i.environment?.evidenceKind === 'HISTORICAL_IMPORT' ? '历史对象清单恢复 · 待本机验证' : i.environment?.evidenceKind === 'TEST_DOUBLE' ? '流程测试替身' : 'Icepak 导入记录'} · 源 SHA：{i.sourceSha256}</p>
      {i.catalog && <><p>单位：{i.catalog.units} · 总包围盒：{i.catalog.boundingBox.join(', ')} · 对象 {i.catalog.objects.length} 个</p>{i.catalog.diagnostics.map((d, n) => <p key={n}>{d.severity}：{d.message}</p>)}</>}
      {i.previewSha256 && <img className="cad-preview" src={`${path}/model-artifacts/${i.previewSha256}`} alt="导入 CAD 几何预览" />}
      {i.projectSha256 && <a href={`${path}/model-artifacts/${i.projectSha256}`} download>下载几何工程</a>}
      {allowed && i.status === 'SUCCEEDED' && <Button icon={<ActionIcons.ArrowUpload20Regular />} disabled={!editable || spec?.inspectionId === i.id} onClick={() => void act('载入配置', () => configureImport(i.id))}>{spec?.inspectionId === i.id ? '当前正在配置' : '配置此导入版本'}</Button>}
    </details>)}
    {spec && inspection?.catalog && <div className="cad-spec"><h3>材料、热源与监测映射</h3><p className="cad-muted">草稿尚未作为求解输入。材料和功率须逐项确认；实体中心监测用于所选位置温度。</p>
      <div className="cad-workbench-bar"><div><strong>配置工作台</strong><span role="status" className="cad-save-status">{draft.dirty ? '有未保存的热参数' : `热参数已保存 · v${draftVersion}`}</span></div><div className="cad-viewer-toolbar">
        {allowed && <Button icon={<ActionIcons.Save20Regular />} disabled={!editable} onClick={() => void act('保存', async () => { await visualSave.current?.flush(); await save(); setNotice('配置草稿已保存到本机。') })}>保存配置草稿</Button>}
        <Button disabled={!editable || !draft.canUndo} onClick={draft.undo}>撤销</Button><Button disabled={!editable || !draft.canRedo} onClick={draft.redo}>重做</Button>
        <Button onClick={() => setTableMode(v => !v)}>{tableMode ? '返回可视化配置' : '表格核对'}</Button><Button onClick={() => {setConditionsOpen(true);requestAnimationFrame(() => document.getElementById('cad-conditions')?.scrollIntoView({block:'start',behavior:'smooth'}))}}>环境与求解设置</Button>
      </div></div>
      {conflict && <div className="cad-draft-conflict" role="alert"><strong>已有更新的热参数 v{conflict.version}，本页编辑仍保留。</strong>
        <details open><summary>比较本页与已保存配置（{differences.length} 项差异）</summary><div className="cad-table-scroll"><table className="cad-table"><thead><tr><th>参数</th><th>本页</th><th>已保存</th></tr></thead><tbody>{differences.map((d,i) => <tr key={i}><td>{d.label}</td><td>{d.local}</td><td>{d.remote}</td></tr>)}</tbody></table></div></details>
        <Button disabled={!editable} onClick={() => { draft.load(conflict.spec); setDraftVersion(conflict.version); setConflict(null); setSelection(null); setSelectedKeys([]); setDisplayReference(null); setError(''); setNotice('已采用最新保存版本。') }}>采用已保存版本，替换本页</Button>
        <Button disabled={!editable} onClick={() => { setDraftVersion(conflict.version); setConflict(null); setError(''); setNotice('保留了本页配置；再次保存将更新为这些内容，请先核对差异。') }}>保留本页配置，重新核对后保存</Button>
      </div>}
      {viewer}
      {tableMode && <>
      <Input placeholder="搜索实体名称" aria-label="搜索实体名称" value={filter} onChange={(_, d) => setFilter(d.value)} />
      <div className="cad-table-scroll"><table className="cad-table"><thead><tr><th>实体 / 尺寸</th><th>角色</th><th>材料</th><th>功率 W</th><th>中心温度监测</th></tr></thead><tbody>{spec.objects.map((o, index) => {
        const c = inspection.catalog!.objects.find(c => c.key === o.objectKey)
        if (!c || !c.name.toLowerCase().includes(filter.toLowerCase())) return null
        const update = (patch: Partial<typeof o>) => edit({ objects: spec.objects.map((item, n) => n === index ? { ...item, ...patch } : item) })
        return <tr key={o.objectKey} id={selectedGeometry?.key === o.objectKey ? 'cad-selected-object' : undefined} className={selectedGeometry?.key === o.objectKey ? 'cad-object-selected' : undefined}><td><Button icon={<ActionIcons.ChevronRight20Regular />} size="small" aria-label={`选择实体 ${c.name}`} aria-pressed={selectedGeometry?.key === o.objectKey} onClick={() => selectObject(o.objectKey)}>{c.name}</Button><small>{c.type} · {c.boundingBox.map(n => Number(n.toFixed(3))).join(', ')} {spec.units}</small></td>
          <td><Select aria-label={`${c.name} 角色`} value={o.role} disabled={!editable} onChange={(_, d) => update({ role: d.value as typeof o.role, included: d.value !== 'EXCLUDED', powerW: { ...o.powerW, value: 0, confirmed: false }, monitor: d.value !== 'EXCLUDED' && o.monitor })}><option value="SOLID">固体部件</option><option value="HEAT_SOURCE">发热器件</option><option value="HEATSINK">散热器</option><option value="EXCLUDED">排除</option></Select>{!o.included && <Input placeholder="排除原因" aria-label={`${c.name} 排除原因`} value={o.exclusionReason} onChange={(_, d) => update({ exclusionReason: d.value })} disabled={!editable} />}</td>
          <td><Select aria-label={`${c.name} 材料`} value={o.material.value} disabled={!editable || !o.included} onChange={(_, d) => update({ material: { value: d.value, source: 'USER_INPUT', reference: 'App 表单', confirmed: false } })}><option value="">请选择</option>{context!.materials.map(m => <option key={m} value={m}>{m}</option>)}</Select><small>{sourceNames[o.material.source]}{o.material.source === 'CAD_METADATA' ? `：${o.material.value}（需匹配）` : ''}</small><label><input type="checkbox" disabled={!editable || !o.included} checked={o.material.confirmed} onChange={e => update({ material: { ...o.material, confirmed: e.target.checked } })} />已核对材料</label></td>
          <td><Input type="number" aria-label={`${c.name} 功率 W`} value={Number.isFinite(o.powerW.value) ? String(o.powerW.value) : ''} disabled={!editable || o.role !== 'HEAT_SOURCE'} onChange={(_, d) => update({ powerW: { value: d.value === '' ? NaN : Number(d.value), source: 'USER_INPUT', reference: 'App 表单', confirmed: false } })} /><label><input type="checkbox" disabled={!editable || o.role !== 'HEAT_SOURCE'} checked={o.powerW.confirmed} onChange={e => update({ powerW: { ...o.powerW, confirmed: e.target.checked } })} />已核对功率</label></td>
          <td><input aria-label={`${c.name} 中心监测`} type="checkbox" checked={o.monitor} disabled={!editable || !o.included} onChange={e => update({ monitor: e.target.checked })} /></td></tr>
      })}</tbody></table></div>
      </>}
      <details id="cad-conditions" open={conditionsOpen}><summary onClick={e => {e.preventDefault();setConditionsOpen(v => !v)}}>环境与求解配置</summary><div className="cad-fields">
        {numeric('ambientTemperatureC', '环境温度 °C', '工况输入')}
        <Field label="重力方向" hint={sourceNames[spec.gravity.source]}><Select id="cad-field-gravity" value={spec.gravity.value} disabled={!editable} onChange={(_, d) => edit({ gravity: { value: d.value as ThermalModelSpec['gravity']['value'], source: 'USER_INPUT', reference: 'App 表单', confirmed: false } })}>{['-X', '+X', '-Y', '+Y', '-Z', '+Z'].map(v => <option key={v}>{v}</option>)}</Select><label><input type="checkbox" checked={spec.gravity.confirmed} disabled={!editable} onChange={e => edit({ gravity: { ...spec.gravity, confirmed: e.target.checked } })} />已核对安装方向</label></Field>
        </div><details className="cad-advanced-settings"><summary>高级设置：空气域、网格与收敛</summary><div className="cad-fields">{numeric('regionPaddingPercent', '计算域各侧余量 %', '按模型尺寸计算')}{numeric('regionMinPaddingMm', '各侧最小余量 mm', '与比例余量取较大值')}
        {numeric('meshLevel', '网格等级 1–5', '初始网格，结果需检查敏感性')}{numeric('maxIterations', '最大迭代数', '模板参数')}{numeric('flowConvergence', '流动收敛阈值', '模板参数')}{numeric('energyConvergence', '能量收敛阈值', '模板参数')}
</div><Button disabled={!editable} onClick={() => {
          const patch: Partial<ThermalModelSpec> = {}
          for (const key of ['regionPaddingPercent','regionMinPaddingMm','meshLevel','maxIterations','flowConvergence','energyConvergence'] as const) patch[key] = { ...spec[key], confirmed: true }
          edit(patch)
        }}>已核对以上高级设置</Button></details><div className="cad-fields">
        <Field label="所选监测位置温度目标 °C"><Input id="cad-field-targetTmaxC" type="number" value={Number.isFinite(spec.targetTmaxC) ? String(spec.targetTmaxC) : ''} disabled={!editable} onChange={(_, d) => edit({ targetTmaxC: d.value === '' ? NaN : Number(d.value) })} /></Field>
        <Field label="记录人"><Input id="cad-field-author" value={spec.author} disabled={!editable} onChange={(_, d) => edit({ author: d.value })} /></Field>
      </div>
      <Field label="接触与间隙说明"><Textarea id="cad-field-contactNotes" value={spec.contactNotes} disabled={!editable} onChange={(_, d) => edit({ contactNotes: d.value })} placeholder="哪些实体直接接触，是否有间隙或导热垫；确认模板适用" /></Field>
      <Field label="建模依据 / 说明"><Textarea id="cad-field-reason" value={spec.reason} disabled={!editable} onChange={(_, d) => edit({ reason: d.value })} /></Field>
      <label className="cad-confirm"><input type="checkbox" id="cad-field-dimensionsConfirmed" checked={spec.dimensionsConfirmed} disabled={!editable} onChange={e => edit({ dimensionsConfirmed: e.target.checked })} />已核对单位和实际尺寸</label>
      <label className="cad-confirm"><input type="checkbox" id="cad-field-assumptionsConfirmed" checked={spec.assumptionsConfirmed} disabled={!editable} onChange={e => edit({ assumptionsConfirmed: e.target.checked })} />已核对接触与间隙，接受当前稳态自然对流、理想接触、不启用辐射的假设</label>
      </details>
      <p>参与计算 {spec.objects.filter(o => o.included).length} 个实体 · 已填功率合计 {spec.objects.reduce((sum, o) => sum + (o.included && Number.isFinite(o.powerW.value) ? o.powerW.value : 0), 0)} W · 监测 {spec.objects.filter(o => o.monitor).length} 个位置</p>
      {issues.length > 0 && <details><summary>仍需完善 {issues.length} 项</summary><ul>{issues.map((issue, n) => <li key={`${issue.objectKey ?? "global"}:${issue.code}:${n}`}><button type="button" className="cad-issue-link" onClick={() => focusIssue(issue)}>{issue.message}</button></li>)}</ul></details>}
      {allowed && <div className="cad-controls"><Button icon={<ActionIcons.ChevronRight20Regular />} appearance="primary" disabled={!editable || historical || !!issues.length || !!conflict} onClick={() => void act('生成', async () => { await visualSave.current?.flush(); const savedVersion = await save(); await api(`${path}/model-preparations`, { requestId: crypto.randomUUID(), draftVersion: savedVersion }); setNotice('已冻结配置并提交工程生成。') })}>生成基础热模型</Button>{busy && <span role="status">{busy}中…</span>}</div>}
    </div>}
    <div id="engineering-versions" className="engineering-heading"><h3>工程版本与验证</h3><span>原配置保留，重新生成建立新版本</span></div><p className="cad-muted">回读异常仅提醒，不阻断求解；仍须通过 Icepak 工程与网格检查。</p>{context?.preparations.length === 0 && <p>尚未生成热模型。</p>}
    {context?.preparations.map(p => <details className="engineering-version" key={p.id} open><summary><span>模型 v{p.revision}</span><span>{p.status === 'FAILED' && p.projectSha256 ? '工程已生成 · 检查未通过' : statusNames[p.status]}</span><span className="cad-muted">{p.spec.author}</span></summary><p>{p.spec.reason}</p><details className="engineering-technical"><summary>版本来源与追溯</summary><p className="cad-muted">源 CAD：{p.spec.sourceSha256} · 配置：{p.specSha256}</p></details>
      {p.validationSha256 && <EngineeringEvidence kind="validation" url={`${path}/model-artifacts/${p.validationSha256}`} />}{p.projectSha256 && <a href={`${path}/model-artifacts/${p.projectSha256}`} download>下载生成工程</a>}{p.validationSha256 && <a href={`${path}/model-artifacts/${p.validationSha256}`} download>下载验证证据</a>}
      {allowed && p.projectSha256 && !['PREPARING', 'VALIDATING'].includes(p.status) && <Button icon={<ActionIcons.ArrowClockwise20Regular />} disabled={!!busy || running} onClick={() => void act('验证', async () => { await api(`${path}/model-preparations/${p.id}/validate`, { requestId: crypto.randomUUID() }); setNotice('已提交持久化读回与网格检查。') })}>验证工程 / 重试验证</Button>}
      {allowed && p.status === 'VERIFIED' && <Button icon={<ActionIcons.ChevronRight20Regular />} disabled={!!busy || running} appearance="primary" onClick={() => void act('激活', async () => { await api(`${path}/model-preparations/${p.id}/activate`, { expectedVersion: task.version }); setNotice('此版本已设为 Baseline 输入，可确认任务并求解。') })}>选为 Baseline 输入</Button>}
      {spec && allowed && <Button icon={<ActionIcons.Settings20Regular />} disabled={!!busy || running} onClick={() => { setSpec(p.spec); setNotice('已载入历史配置草稿；修改后生成新版本。') }}>载入此版本配置 / 重新填写</Button>}
    </details>)}
    <div className="engineering-heading"><h3>作业记录</h3><span>诊断、修复与历史证据</span></div>{diagnosis !== null && <details open><summary>作业诊断证据</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(diagnosis, null, 2)}</pre></details>}{repairs.map(r => <p key={r.jobId}>DSH 修复 {r.jobId.slice(0, 8)}：{({ generating: '分析与生成修复', applying: '验证并应用修复', replaying: '重试原操作', succeeded: '修复后作业通过', failed: '修复未通过', interrupted: '已中断，未自动重放' } as Record<string, string>)[r.state] ?? r.state}{r.retryJobId && ` · 新作业 ${r.retryJobId.slice(0, 8)}`}{r.rolledBack && ' · 已回退插件'}{r.error && ` · ${r.error}`}</p>)}{context?.jobs.slice().reverse().map(j => <details key={j.id} open={['FAILED', 'RUNNING', 'INTERRUPTED'].includes(j.status)}><summary><Badge appearance="tint" color={j.status === 'SUCCEEDED' ? 'success' : j.status === 'FAILED' ? 'danger' : 'informative'}>{statusNames[j.status]}</Badge> {({ INSPECT: 'CAD 导入', PREPARE: '工程生成', VALIDATE: '工程检查' } as Record<string, string>)[j.kind]} · {j.stage} · {new Date(j.createdAt).toLocaleString('zh-CN')}</summary>{j.error && <p role="alert">{j.error.code}：{j.error.message}</p>}{localApp && j.status === 'FAILED' && <><Button icon={<ActionIcons.ChevronRight20Regular />} disabled={!!busy} onClick={() => void act('诊断', async () => { setDiagnosis(await api(`${path}/model-job-repairs/${j.id}/diagnosis`)) })}>查看诊断</Button><ModelJobRepairActions taskId={task.id} jobId={j.id} disabled={!!busy || running || repairs.some(r => ['generating', 'applying', 'replaying'].includes(r.state))} hasRepair={repairs.some(r => r.jobId === j.id)} onStarted={async () => { setNotice('DSH 修复已登记；可在作业记录查看进度与导出验收记录。'); await refresh(); await onChanged() }} /></>}{j.artifacts.map(a => <a key={a.role} href={`${path}/model-artifacts/${a.sha256}`} download>{a.role} / {a.originalName}</a>)}{localApp && ['QUEUED', 'RUNNING'].includes(j.status) && <Button icon={<ActionIcons.Dismiss20Regular />} disabled={!!busy || j.stage === 'cancelling'} onClick={() => void act('取消', async () => { await api(`${path}/model-preparation-jobs/${j.id}/cancel`, {}) })}>取消作业</Button>}</details>)}
    {busy && <Spinner label={busy} />}{notice && <p role="status">{notice}</p>}{error && <p role="alert" className="cad-error">{error}</p>}
  </section>
}
