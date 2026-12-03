import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { defaultCadVisualPreferences, uniqueCadDisplayMatches } from '@thermal-agent/contracts'
import type { CadInspection, CadVisualState } from '@thermal-agent/contracts'
import type { DisplayScene } from './types'
import { getCadVisualDraftSession, type CadVisualSaveController, type VisualStateRequest } from './visual-state-draft'

export function useCadVisualState({ taskId, sourceSha256, inspection, scene, editable, saveAllowed, onSaveController }: {
  taskId: string; sourceSha256: string; inspection?: CadInspection; scene: DisplayScene | null
  editable: boolean; saveAllowed: boolean; onSaveController?(controller: CadVisualSaveController | null): void
}) {
  const inspectionId = inspection?.id ?? '', catalogSha256 = inspection?.catalogSha256 ?? ''
  const session = useMemo(() => {
    let storage: Storage | null = null
    try { storage = window.localStorage } catch { /* Server persistence still works. */ }
    const request: VisualStateRequest = async body => {
      const path = `/api/tasks/${taskId}/cad-visual-state`
      const response = await fetch(body ? path : `${path}?inspectionId=${encodeURIComponent(inspectionId)}`,
        body ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
      const result = await response.json()
      if (!response.ok) throw new Error(result.error?.message ?? '无法读取或保存显示对应关系')
      return result.state as CadVisualState | null
    }
    return getCadVisualDraftSession({ taskId, inspectionId, sourceSha256, catalogSha256 }, request, storage)
  }, [taskId, inspectionId, sourceSha256, catalogSha256])
  const autoProcessed = useRef('')
  session.saveAllowed = saveAllowed
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  useEffect(() => {
    if (inspectionId && catalogSha256) void session.load().catch(() => undefined)
  }, [session, inspectionId, catalogSha256])
  useEffect(() => {
    if (!scene || !inspectionId || !catalogSha256) return
    session.setTemplate({ schemaVersion: 1, taskId, inspectionId, sourceSha256, catalogSha256,
      sceneDigest: scene.sceneDigest, importerVersion: scene.importerVersion, displaySchemaVersion: scene.displaySchemaVersion,
      meshCatalog: scene.meshes.map(m => ({ id: m.id, name: m.name, bounds: m.bounds })), bindings: [], groups: [], preferences: defaultCadVisualPreferences() })
  }, [session, scene, taskId, inspectionId, sourceSha256, catalogSha256])
  useEffect(() => {
    if (!editable || !snapshot.loaded || snapshot.error || snapshot.recovery || !snapshot.visual || !scene || !inspection?.catalog || snapshot.visual.sceneDigest !== scene.sceneDigest) return
    const identity = `${session.scope}:${scene.sceneDigest}`
    if (autoProcessed.current === identity) return
    autoProcessed.current = identity
    const matches = uniqueCadDisplayMatches(snapshot.visual.meshCatalog, inspection.catalog.objects, inspection.catalog.units)
    session.update(current => {
      const additions = matches.filter(m => !current.bindings.some(b => b.meshId === m.meshId || b.objectKey === m.objectKey))
      if (!additions.length) return current
      return { ...current, bindings: [...current.bindings, ...additions.map(m => ({ ...m, confirmation: 'AUTO_MATCHED' as const, confirmedBy: '自动映射 · 唯一空间范围', confirmedAt: new Date().toISOString() }))] }
    })
  }, [session, editable, snapshot.loaded, snapshot.error, snapshot.recovery, snapshot.visual, scene, inspection])
  useEffect(() => {
    if (!editable || !snapshot.loaded || snapshot.error || !session.dirty) return
    const timer = setTimeout(() => { void session.flush().catch(() => undefined) }, 700)
    return () => clearTimeout(timer)
  }, [session, editable, snapshot.loaded, snapshot.visual, snapshot.saved, snapshot.error])
  useEffect(() => {
    if (!inspectionId || !catalogSha256) return
    onSaveController?.({ flush: session.flush })
    return () => onSaveController?.(null)
  }, [session, onSaveController, inspectionId, catalogSha256])
  return { ...snapshot, setVisual: session.update, retrySave: session.flush, retryLoad: session.load,
    discardAndReload: session.discardAndReload, exportDraft: session.exportDraft }
}
