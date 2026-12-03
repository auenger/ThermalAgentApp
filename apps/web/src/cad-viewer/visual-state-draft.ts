import { defaultCadVisualPreferences, parseCadVisualStateInput } from '@thermal-agent/contracts'
import type { CadVisualState, CadVisualStateInput } from '@thermal-agent/contracts'

export interface CadVisualSaveController { flush(): Promise<void> }
export interface CadVisualIdentity { taskId: string; inspectionId: string; sourceSha256: string; catalogSha256: string }
export type VisualStateRequest = (body?: { state: CadVisualStateInput; expectedVersion: number }) => Promise<CadVisualState | null>
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
interface LocalDraft { schemaVersion: 1; scope: string; sceneDigest: string; baseVersion: number; state: CadVisualStateInput }
interface Snapshot {
  visual: CadVisualStateInput | null
  saved: CadVisualState | null
  loaded: boolean
  saving: boolean
  status: string
  error: string
  backupWarning: string
  recovery: LocalDraft | null
  initialCamera: CadVisualStateInput['preferences']['camera']
}

export const visualScope = (identity: CadVisualIdentity) => `${identity.taskId}:${identity.sourceSha256}:${identity.inspectionId}:${identity.catalogSha256}`
export const visualDraftKey = (identity: CadVisualIdentity) => `cad-visual-draft:${visualScope(identity)}`
const comparable = (value: CadVisualStateInput | CadVisualState | null) => value ? JSON.stringify({ ...value, version: undefined, updatedAt: undefined }) : ''
const message = (error: unknown) => error instanceof Error ? error.message : '无法保存显示对应关系'

/** A scoped save session outlives an in-flight request, so leaving the page cannot lose its acknowledgement. */
export class CadVisualDraftSession {
  saveAllowed = false
  readonly scope: string
  private snapshot: Snapshot = { visual: null, saved: null, loaded: false, saving: false, status: '', error: '', backupWarning: '', recovery: null, initialCamera: undefined }
  private listeners = new Set<() => void>()
  private template: CadVisualStateInput | null = null
  private loading: Promise<void> | null = null
  private saving: Promise<void> | null = null
  private attempted: CadVisualStateInput | null = null

  constructor(readonly identity: CadVisualIdentity, private request: VisualStateRequest, private storage: DraftStorage | null) {
    this.scope = visualScope(identity)
  }
  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  get canRelease() { return !this.listeners.size && !this.loading && !this.saving && (!this.dirty || !this.snapshot.backupWarning) }
  private publish(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach(listener => listener())
  }
  get dirty() {
    const { visual, saved } = this.snapshot
    if (!visual || comparable(visual) === comparable(saved)) return false
    return !!saved || !!visual.bindings.length || !!visual.groups.length || JSON.stringify(visual.preferences) !== JSON.stringify(defaultCadVisualPreferences())
  }
  private readBackup(): LocalDraft | null {
    try {
      const entry = JSON.parse(this.storage?.getItem(visualDraftKey(this.identity)) ?? 'null') as LocalDraft | null
      if (!entry || entry.schemaVersion !== 1 || entry.scope !== this.scope || !Number.isInteger(entry.baseVersion) || entry.baseVersion < 0) return null
      const state = parseCadVisualStateInput(entry.state)
      if (visualScope(state) !== this.scope || entry.sceneDigest !== state.sceneDigest) return null
      return { ...entry, state }
    } catch { return null }
  }
  private removeBackup() {
    try { this.storage?.removeItem(visualDraftKey(this.identity)) } catch { /* An acknowledged server save remains available. */ }
  }
  private backup() {
    if (this.snapshot.recovery || !this.snapshot.visual) return
    if (!this.dirty) { this.removeBackup(); return }
    try {
      if (!this.storage) throw new Error('本机暂存不可用')
      const entry: LocalDraft = { schemaVersion: 1, scope: this.scope, sceneDigest: this.snapshot.visual.sceneDigest,
        baseVersion: this.snapshot.saved?.version ?? 0, state: this.snapshot.visual }
      this.storage.setItem(visualDraftKey(this.identity), JSON.stringify(entry))
      if (this.snapshot.backupWarning) this.publish({ backupWarning: '' })
    } catch { this.publish({ backupWarning: '本机暂存不可用，请等待保存成功后再离开此页。' }) }
  }
  setTemplate(template: CadVisualStateInput) {
    this.template = template
    if (this.snapshot.visual?.sceneDigest === template.sceneDigest) {
      // Reopening the viewport restores the latest local camera, never a save acknowledgement.
      this.publish({ initialCamera: this.snapshot.visual.preferences.camera })
    } else if (this.snapshot.loaded) this.restore()
  }
  private restore() {
    if (!this.template) return
    const { saved } = this.snapshot
    const same = saved && visualScope(saved) === this.scope && saved.sceneDigest === this.template.sceneDigest
    let visual: CadVisualStateInput = same ? saved : this.template
    let status = same ? '已恢复对应关系与显示设置' : saved ? '显示目录已变化，请重新确认部件对应；历史记录仍保留' : '确认部件对应后自动保存'
    let recovery: LocalDraft | null = null
    const local = this.readBackup()
    if (local?.sceneDigest === this.template.sceneDigest) {
      if (local.baseVersion === (saved?.version ?? 0)) {
        visual = local.state; status = '已恢复本机未保存设置，将继续保存'
      } else if (comparable(local.state) === comparable(saved)) this.removeBackup()
      else recovery = local
    }
    this.publish({ visual, status, recovery, initialCamera: visual.preferences.camera,
      error: recovery ? '本机未保存设置基于较早的保存版本，未自动覆盖当前配置。可先导出本机副本，再选择丢弃并重新读取。' : '' })
  }
  load = (): Promise<void> => {
    if (this.loading) return this.loading
    if (this.snapshot.loaded) return Promise.resolve()
    this.loading = (async () => {
      try {
        const saved = await this.request()
        this.publish({ saved, loaded: true, error: '' })
        this.restore()
      } catch (error) { this.publish({ error: message(error), status: '读取未完成，本机未保存设置仍保留' }); throw error }
    })().finally(() => { this.loading = null })
    return this.loading
  }
  update = (change: (current: CadVisualStateInput) => CadVisualStateInput) => {
    if (!this.snapshot.visual || this.snapshot.recovery) return
    const next = change(this.snapshot.visual)
    if (comparable(next) === comparable(this.snapshot.visual)) return
    this.publish({ visual: next, status: this.saveAllowed ? '设置已在本机暂存，等待保存' : this.snapshot.status })
    // Write during the user action, before React can unmount this task or cancel its debounce.
    if (this.saveAllowed) this.backup()
  }
  private async reconcileAfterFailure() {
    const remote = await this.request()
    if ((remote?.version ?? 0) !== (this.snapshot.saved?.version ?? 0) && comparable(remote) !== comparable(this.attempted) && comparable(remote) !== comparable(this.snapshot.visual)) {
      throw new Error('已保存设置被另一处更新；本页修改仍保留。请先导出副本，或明确丢弃本页修改并重新读取。')
    }
    this.publish({ saved: remote, error: '' })
    this.backup()
  }
  flush = (): Promise<void> => {
    if (this.saving) return this.saving
    this.saving = (async () => {
      if (!this.saveAllowed) throw new Error('当前任务阶段不能保存显示配置。')
      if (!this.snapshot.loaded) await this.load()
      if (this.snapshot.recovery) throw new Error(this.snapshot.error)
      if (!this.snapshot.visual && this.readBackup()) throw new Error('本机有未保存的显示设置，请等待三维预览恢复后再生成。')
      try {
        if (this.snapshot.error) await this.reconcileAfterFailure()
        while (this.dirty) {
          if (!this.saveAllowed) throw new Error('当前任务阶段不能保存显示配置；未保存内容已留在本机。')
          const input = this.snapshot.visual!
          this.attempted = input
          this.publish({ saving: true, error: '', status: '正在保存对应关系与显示设置…' })
          const saved = await this.request({ state: input, expectedVersion: this.snapshot.saved?.version ?? 0 })
          if (!saved) throw new Error('保存未返回有效的显示配置')
          this.publish({ saved, status: '对应关系与显示设置已保存', backupWarning: '' })
          // If an edit arrived during this request, retain it with the acknowledged base version.
          this.backup()
        }
      } catch (error) {
        this.publish({ error: message(error), status: '保存未完成，本页设置仍保留' })
        throw error
      } finally { this.publish({ saving: false }) }
    })().finally(() => { this.saving = null })
    return this.saving
  }
  discardAndReload = async () => {
    // Wait for an existing acknowledgement before choosing which saved revision to reload.
    if (this.saving) await this.saving.catch(() => undefined)
    try {
      const saved = await this.request()
      this.removeBackup()
      this.attempted = null
      this.publish({ saved, loaded: true, visual: null, recovery: null, error: '', backupWarning: '' })
      this.restore()
    } catch (error) { this.publish({ error: message(error), status: '重新读取失败，本页设置仍保留' }); throw error }
  }
  exportDraft = () => this.snapshot.recovery ?? { schemaVersion: 1, scope: this.scope, baseVersion: this.snapshot.saved?.version ?? 0, state: this.snapshot.visual }
}

// Rapid task switches reuse the same in-flight writer. Idle sessions can be reconstructed from their backup.
const sessions = new Map<string, CadVisualDraftSession>()
export function getCadVisualDraftSession(identity: CadVisualIdentity, request: VisualStateRequest, storage: DraftStorage | null) {
  const scope = visualScope(identity), cached = sessions.get(scope)
  if (cached) { sessions.delete(scope); sessions.set(scope, cached); return cached }
  for (const [key, session] of sessions) {
    if (sessions.size < 12) break
    if (session.canRelease) sessions.delete(key)
  }
  const session = new CadVisualDraftSession(identity, request, storage)
  sessions.set(scope, session)
  return session
}
