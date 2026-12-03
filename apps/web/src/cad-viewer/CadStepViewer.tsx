import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Select, Spinner } from '@fluentui/react-components'
import type { CadInspection, ThermalModelSpec, ThermalModelIssue } from '@thermal-agent/contracts'
import { defaultCadVisualPreferences } from '@thermal-agent/contracts'
import { CadViewport } from './CadViewport'
import { DISPLAY_RUNTIME, MAX_STEP_BYTES, type DisplayScene, type DisplayNode } from './types'
import { materialNames, roleNames } from './CadObjectProperties'
import { useCadVisualState } from './useCadVisualState'
import type { CadVisualSaveController } from './visual-state-draft'

export type { CadVisualSaveController } from './visual-state-draft'

export interface DisplayObjectReference { sourceSha256: string; inspectionId: string; catalogSha256: string; meshId: string; runtime: string; confirmation: 'USER_CONFIRMED' | 'AUTO_MATCHED' }
const roleColors: Record<string,string> = { SOLID: '#8c9cae', HEAT_SOURCE: '#dd7043', HEATSINK: '#4e9997', EXCLUDED: '#d5d9dc' }
const materialColors: Record<string,string> = { aluminum: '#a6b6c4', copper: '#c88e64', silicon: '#686b9b', steel: '#82979e', FR4_epoxy: '#59916b' }
export function CadStepViewer({ taskId, sourceSha256, inspection, selectedObjectKey, selectedObjectKeys, onObjectSelect, onObjectsSelect, onUnboundSelect, spec, issues = [], propertyPanel, editable = false, saveAllowed = editable, onSaveController }: {
  taskId: string; sourceSha256: string; inspection?: CadInspection; selectedObjectKey?: string; selectedObjectKeys?: string[]
  onObjectSelect(key: string, reference: DisplayObjectReference, additive?: boolean): void; onObjectsSelect?(keys: string[]): void; onUnboundSelect(): void
  spec?: ThermalModelSpec | null; issues?: ThermalModelIssue[]; propertyPanel?: ReactNode; editable?: boolean; saveAllowed?: boolean
  onSaveController?(controller: CadVisualSaveController | null): void
}) {
  const [open, setOpen] = useState(true)
  const [scene, setScene] = useState<DisplayScene | null>(null)
  const [error, setError] = useState('')
  const [selectedMesh, setSelectedMesh] = useState<string | null>(null)
  const [candidate, setCandidate] = useState('')
  const [filter, setFilter] = useState('')
  const [onlyIssues, setOnlyIssues] = useState(false)
  const [multi, setMulti] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [focus, setFocus] = useState({ id: null as string | null, token: 0 })
  const scope = `${taskId}:${sourceSha256}:${inspection?.id ?? ''}:${inspection?.catalogSha256 ?? ''}`
  const callbacks = useRef({ onObjectSelect, onUnboundSelect }); callbacks.current = { onObjectSelect, onUnboundSelect }
  const keys = selectedObjectKeys ?? (selectedObjectKey ? [selectedObjectKey] : [])
  const currentScene = scene?.sourceSha256 === sourceSha256 ? scene : null
  const persistence = useCadVisualState({ taskId, sourceSha256, inspection, scene: currentScene, editable, saveAllowed, onSaveController })
  const { visual, setVisual, initialCamera, status: persistStatus, error: persistError } = persistence
  const configurationEditable = editable && !persistence.recovery
  const currentVisual = visual?.inspectionId === inspection?.id && visual?.sceneDigest === currentScene?.sceneDigest ? visual : null
  const bindings = currentVisual?.bindings ?? []
  const preferences = currentVisual?.preferences ?? defaultCadVisualPreferences()
  const [previewPreferences, setPreviewPreferences] = useState(defaultCadVisualPreferences)
  const view = currentVisual ? preferences : previewPreferences
  const hidden = new Set(view.hiddenMeshIds)
  const mesh = currentScene?.meshes.find(m => m.id === selectedMesh)
  const selectedBinding = bindings.find(b => b.meshId === selectedMesh)
  const object = inspection?.catalog?.objects.find(o => o.key === candidate)
  const compatible = !!mesh && !!object && inspection?.sourceSha256 === sourceSha256 && inspection.catalog?.units === 'mm' && object.type === 'Solid' && object.boundingBox.every((v,n) => Math.abs(v - mesh.bounds[n]) <= 0.05)
  const activeMeshes = bindings.filter(b => keys.includes(b.objectKey)).map(b => b.meshId)
  const highlightedMeshes = !selectedBinding && selectedMesh ? [...new Set([...activeMeshes, selectedMesh])] : activeMeshes
  const objectIssues = new Set(issues.flatMap(i => i.objectKey ? [i.objectKey] : []))
  useEffect(() => { setSelectedMesh(null); setCandidate(''); setPreviewPreferences(defaultCadVisualPreferences()) }, [scope])
  useEffect(() => {
    if (selectedBinding && !keys.includes(selectedBinding.objectKey)) {
      const id = activeMeshes.at(-1) ?? null
      setSelectedMesh(id); setCandidate(bindings.find(b => b.meshId === id)?.objectKey ?? '')
    }
  }, [selectedBinding, selectedObjectKeys, selectedObjectKey, currentVisual])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const worker = new Worker(new URL('./step.worker.ts', import.meta.url))
    let live = true
    setScene(null); setError(''); setSelectedMesh(null)
    const timer = setTimeout(() => { if (live) { setError('3D 预览处理超时，可继续使用左侧实体列表。'); worker.terminate(); controller.abort() } }, 60_000)
    worker.onmessage = event => { if (!live) return; clearTimeout(timer); if (event.data.error) setError(event.data.error); else setScene(event.data.scene); worker.terminate() }
    worker.onerror = () => { if (live) { clearTimeout(timer); setError('几何运行时加载失败，可继续使用实体列表。'); worker.terminate(); controller.abort() } }
    void (async () => {
      try {
        const response = await fetch(`/api/tasks/${taskId}/cad-source/${sourceSha256}`, { signal: controller.signal })
        if (!response.ok) { const body = await response.json(); throw new Error(body.error?.message ?? '无法读取源 STEP') }
        if (Number(response.headers.get('Content-Length')) > MAX_STEP_BYTES) throw new Error('预览文件超过 32 MiB，可继续使用实体列表')
        const reader = response.body!.getReader(); const chunks: Uint8Array[] = []; let length = 0
        for (;;) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > MAX_STEP_BYTES) { await reader.cancel(); throw new Error('预览文件超过 32 MiB') } chunks.push(value) }
        if (!live) return
        const bytes = new Uint8Array(length); let offset = 0
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
        worker.postMessage({ bytes, sourceSha256 }, [bytes.buffer])
      } catch (e) { if (live && !controller.signal.aborted) { clearTimeout(timer); worker.terminate(); setError((e as Error).message) } }
    })()
    return () => { live = false; clearTimeout(timer); controller.abort(); worker.terminate() }
  }, [open, taskId, sourceSha256])

  function changeView(patch: Partial<typeof preferences>) {
    if (currentVisual) setVisual(v => ({ ...v, preferences: { ...v.preferences, ...patch } }))
    else setPreviewPreferences(v => ({ ...v, ...patch }))
  }
  function choose(id: string, additive = false) {
    setSelectedMesh(id)
    const binding = bindings.find(b => b.meshId === id)
    if (binding && inspection?.catalogSha256) {
      setCandidate(binding.objectKey)
      callbacks.current.onObjectSelect(binding.objectKey, { sourceSha256, inspectionId: inspection.id, catalogSha256: inspection.catalogSha256, meshId: id, runtime: DISPLAY_RUNTIME, confirmation: binding.confirmation }, additive || multi)
    } else {
      callbacks.current.onUnboundSelect()
      const chosen = currentScene?.meshes.find(m => m.id === id)
      const matches = inspection?.catalog?.objects.filter(o => chosen && o.type === 'Solid' && inspection.catalog?.units === 'mm' && o.boundingBox.every((v,n) => Math.abs(v - chosen.bounds[n]) <= 0.05)) ?? []
      setCandidate(matches.length === 1 ? matches[0].key : '')
    }
  }
  function chooseObjects(next: string[]) {
    onObjectsSelect?.(next)
    const primary = next.at(-1), bound = bindings.find(b => b.objectKey === primary)
    setSelectedMesh(bound?.meshId ?? null); setCandidate(primary ?? '')
    if (bound) setFocus(previous => ({ id: bound.meshId, token: previous.token + 1 }))
  }
  function confirmBinding() {
    if (!editable || persistence.recovery || !compatible || !currentVisual || !mesh || !object || !inspection?.catalogSha256) return
    const next = [...bindings.filter(b => b.meshId !== mesh.id && b.objectKey !== object.key), { meshId: mesh.id, objectKey: object.key, confirmation: 'USER_CONFIRMED' as const, confirmedBy: spec?.author.trim() || '本机工程师', confirmedAt: new Date().toISOString() }]
    setVisual(v => ({ ...v, bindings: next }))
    onObjectSelect(object.key, { sourceSha256, inspectionId: inspection.id, catalogSha256: inspection.catalogSha256, meshId: mesh.id, runtime: DISPLAY_RUNTIME, confirmation: 'USER_CONFIRMED' })
  }
  function exportVisualDraft() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(persistence.exportDraft(), null, 2)], { type: 'application/json' }))
    const link = document.createElement('a'); link.href = url; link.download = 'cad-visual-unsaved.json'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function tree(node: DisplayNode): ReactNode {
    return <li key={node.id}>{node.children.length ? <details open><summary>{node.name || '装配'}</summary><ul>{node.meshIds.map(id => meshRow(id))}{node.children.map(tree)}</ul></details> : <><span className="cad-tree-caption">{node.name}</span><ul>{node.meshIds.map(id => meshRow(id))}</ul></>}</li>
  }
  function meshRow(id: string) { const m = currentScene?.meshes.find(m => m.id === id); if (!m) return null; return <li key={id}><button type="button" className={`cad-part-row ${highlightedMeshes.includes(id) ? 'selected' : ''}`} onClick={e => choose(id,e.ctrlKey || e.metaKey)}><span>{m.name}</span><small>{bindings.find(b => b.meshId === id)?.confirmation === 'AUTO_MATCHED' ? '自动对应' : bindings.some(b => b.meshId === id) ? '已对应' : '待对应'}</small></button></li> }
  const appearance = Object.fromEntries((currentScene?.meshes ?? []).map(m => {
    const key = bindings.find(b => b.meshId === m.id)?.objectKey, config = spec?.objects.find(o => o.objectKey === key)
    const color = config ? view.colorMode === 'role' ? roleColors[config.role] : view.colorMode === 'material' ? materialColors[config.material.value] ?? '#bac3ca' : objectIssues.has(config.objectKey) ? '#daae59' : '#65a59a' : '#bec6ce'
    return [m.id, { color, label: config?.role === 'HEAT_SOURCE' ? `${m.name} · ${Number.isFinite(config.powerW.value) ? `${config.powerW.value} W` : '功率待填写'}` : undefined, monitor: config?.monitor }]
  }))
  return <div className={`cad-visual-layout ${propertyPanel ? '' : 'cad-visual-preview'}`}>
    <aside className="cad-part-sidebar" aria-label="部件列表"><div className="cad-pane-heading"><h3>部件</h3><span>{inspection?.catalog?.objects.length ?? currentScene?.meshes.length ?? 0}</span></div>
      <Input aria-label="搜索实体名称" placeholder="搜索部件" value={filter} onChange={(_,d) => setFilter(d.value)} />
      <div className="cad-list-options"><label><input type="checkbox" checked={multi} onChange={e => setMulti(e.target.checked)} />多选</label>{spec && <label><input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />只看待完善</label>}</div>
      {!!inspection?.catalog && <div className="cad-part-list">{inspection.catalog.objects.filter(o => o.name.toLowerCase().includes(filter.toLowerCase()) && (!onlyIssues || objectIssues.has(o.key))).map(o => {
        const config = spec?.objects.find(c => c.objectKey === o.key)
        return <div key={o.key} className="cad-part-list-row">{multi && <input type="checkbox" aria-label={`多选实体 ${o.name}`} checked={keys.includes(o.key)} onChange={e => chooseObjects(e.target.checked ? [...keys,o.key] : keys.filter(key => key !== o.key))} />}<button type="button" aria-label={`选择实体 ${o.name}`} aria-pressed={keys.includes(o.key)} className={`cad-part-row ${keys.includes(o.key) ? 'selected' : ''}`} onClick={e => {
          const additive = multi || e.ctrlKey || e.metaKey
          const next = additive ? keys.includes(o.key) ? keys.filter(k => k !== o.key) : [...keys,o.key] : [o.key]
          chooseObjects(next)
        }}><span>{o.name}</span><small>{config ? roleNames[config.role] : o.type} · {objectIssues.has(o.key) ? '待完善' : config ? '已配置' : '待配置'}</small></button></div>
      })}</div>}
      {currentScene && <details open={!inspection}><summary>CAD 装配树</summary><ul className="cad-assembly-tree">{currentScene.nodes.map(tree)}</ul></details>}
      {currentVisual && <details><summary>我的模块分组（{currentVisual.groups.length}）</summary>{currentVisual.groups.map(g => <div key={g.id} className="cad-group-row"><Button size="small" onClick={() => chooseObjects(g.objectKeys)}>{g.name} · {g.objectKeys.length}</Button>{configurationEditable && <button type="button" aria-label={`删除分组 ${g.name}`} onClick={() => setVisual(v => ({ ...v, groups: v.groups.filter(x => x.id !== g.id) }))}>×</button>}</div>)}{configurationEditable && <><Input aria-label="新模块名称" placeholder="模块名称，如外壳组件" value={groupName} onChange={(_,d) => setGroupName(d.value)} /><Button size="small" disabled={!groupName.trim() || !keys.length} onClick={() => { setVisual(v => ({ ...v, groups: [...v.groups,{ id: crypto.randomUUID(),name:groupName.trim(),objectKeys:[...new Set(keys)] }] })); setGroupName('') }}>将所选存为模块</Button></>}</details>}
    </aside>
    <section className="cad-viewer-main" aria-label="STEP 三维预览"><div className="cad-viewer-toolbar"><Button size="small" onClick={() => setOpen(v => !v)}>{open ? '关闭 3D 预览' : '打开 3D 预览'}</Button><Button size="small" onClick={() => {changeView({ hiddenMeshIds: [],explode:0,opacity:1,clipAxis:'off' });setFocus(previous => ({id:null,token:previous.token + 1}))}}>恢复装配</Button>
      <Select size="small" aria-label="模型着色" value={view.colorMode} onChange={(_,d) => changeView({ colorMode: d.value as typeof view.colorMode })}><option value="role">按角色着色</option><option value="material">按材料着色</option><option value="status">按完成度着色</option></Select></div>
      {open && (error ? <div className="cad-viewer-placeholder" role="status"><strong>三维预览暂不可用</strong><p>{error}</p><p>仍可从左侧选择实体、配置参数。</p></div> : !currentScene ? <div className="cad-viewer-placeholder"><Spinner label="正在读取 CAD 装配" /></div> : <CadViewport scene={currentScene} selectedId={selectedMesh} selectedIds={highlightedMeshes} hidden={hidden} onSelect={choose} appearance={appearance} explode={view.explode} explodeAxis={view.explodeAxis} opacity={view.opacity} clipAxis={view.clipAxis} clipPosition={view.clipPosition} focusId={focus.id} focusToken={focus.token} initialCamera={initialCamera} onCameraChange={camera => changeView({camera})} />)}
      {!open && <div className="cad-viewer-placeholder">预览已关闭，部件配置仍可继续。</div>}
      <div className="cad-color-legend">{view.colorMode === 'role' ? Object.entries(roleNames).map(([r,n]) => <span key={r}><i style={{background:roleColors[r]}} />{n}</span>) : view.colorMode === 'material' ? Object.entries(materialNames).map(([r,n]) => <span key={r}><i style={{background:materialColors[r]}} />{n}</span>) : <><span><i style={{background:'#daae59'}} />待完善</span><span><i style={{background:'#65a59a'}} />已配置</span></>}<span className="cad-muted">颜色表示配置，不是温度结果</span></div>
      <div className="cad-display-controls"><label>展开 <input aria-label="装配展开" type="range" min="0" max="1" step="0.01" value={view.explode} onChange={e => changeView({ explode:Number(e.target.value) })} /></label><Select size="small" aria-label="展开方向" value={view.explodeAxis} onChange={(_,d) => changeView({ explodeAxis:d.value as typeof view.explodeAxis })}><option value="radial">向外展开</option><option value="x">沿 X</option><option value="y">沿 Y</option><option value="z">沿 Z</option></Select>
        <label>透明度 <input aria-label="模型透明度" type="range" min="0.15" max="1" step="0.05" value={view.opacity} onChange={e => changeView({opacity:Number(e.target.value)})} /></label><Select size="small" aria-label="剖切方向" value={view.clipAxis} onChange={(_,d) => changeView({clipAxis:d.value as typeof view.clipAxis})}><option value="off">不剖切</option><option value="x">X 剖切</option><option value="y">Y 剖切</option><option value="z">Z 剖切</option></Select>{view.clipAxis !== 'off' && <input aria-label="剖切位置" type="range" min="0" max="1" step="0.01" value={view.clipPosition} onChange={e => changeView({clipPosition:Number(e.target.value)})} />}</div>
      <p className="cad-muted">拖动旋转 · 滚轮缩放 · 点击选择。展开、透明和隐藏仅用于查看，求解保持原装配位置。</p>
      {(activeMeshes.length > 0 || mesh) && <div className="cad-viewer-toolbar"><Button size="small" onClick={() => changeView({hiddenMeshIds:[...new Set([...view.hiddenMeshIds,...(activeMeshes.length ? activeMeshes : [mesh!.id])])]})}>隐藏所选</Button><Button size="small" onClick={() => changeView({hiddenMeshIds:currentScene!.meshes.filter(m => !(activeMeshes.length ? activeMeshes : [mesh!.id]).includes(m.id)).map(m => m.id)})}>仅看所选</Button><Button size="small" onClick={() => changeView({hiddenMeshIds:[]})}>显示全部</Button></div>}
      {inspection?.catalog && currentScene && <p className="cad-muted" role="status">自动对应 {bindings.filter(b => b.confirmation === 'AUTO_MATCHED').length} · 人工确认 {bindings.filter(b => b.confirmation === 'USER_CONFIRMED').length} · 待对应 {(currentScene?.meshes.length ?? 0) - bindings.length}。歧义部件需人工核对；对应关系不代表热参数已确认。</p>}
      {mesh && !selectedBinding && inspection?.catalog && <div className="cad-binding-card"><strong>确认“{mesh.name}”对应哪个实体</strong><p>请核对形状、位置和原工程。尺寸相符是提示，确认后才能在模型上编辑参数。</p><Select aria-label="显示部件对应实体" value={candidate} disabled={!configurationEditable} onChange={(_,d) => setCandidate(d.value)}><option value="">选择 Icepak 实体</option>{inspection.catalog.objects.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}</Select><Button appearance="primary" disabled={!configurationEditable || !compatible || !currentVisual} onClick={confirmBinding}>确认对应并配置</Button>{candidate && !compatible && <p role="alert">尺寸、单位或实体类型不一致，无法确认对应关系。</p>}</div>}
      {mesh && selectedBinding && <details><summary>{selectedBinding.confirmation === 'AUTO_MATCHED' ? '自动对应（位置与尺寸唯一）' : '人工确认对应'}：{inspection?.catalog?.objects.find(o => o.key === selectedBinding.objectKey)?.name}</summary><Button disabled={!configurationEditable} size="small" onClick={() => {setVisual(v => ({...v,bindings:v.bindings.filter(b => b.meshId !== mesh.id)}));onUnboundSelect()}}>重新对应此部件</Button></details>}
      {persistStatus && <p className="cad-muted" role="status">{persistStatus}</p>}{persistence.backupWarning && <p role="alert">{persistence.backupWarning}</p>}
      {persistError && <div role="alert"><p>{persistError}</p><div className="cad-viewer-toolbar">
        {!persistence.loaded ? <Button onClick={() => void persistence.retryLoad().catch(() => undefined)}>重试读取（保留本机暂存）</Button> : <>
          {!persistence.recovery && <Button disabled={!saveAllowed || persistence.saving} onClick={() => void persistence.retrySave().catch(() => undefined)}>保留本页修改并重试保存</Button>}
          <Button onClick={exportVisualDraft}>导出未保存设置副本</Button>
          <Button disabled={persistence.saving} onClick={() => void persistence.discardAndReload().then(() => {setSelectedMesh(null);setCandidate('');onUnboundSelect()}).catch(() => undefined)}>丢弃未保存设置并重新读取</Button>
        </>}
      </div></div>}
    </section>{propertyPanel}
  </div>
}
