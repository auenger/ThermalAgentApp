import { uniqueCadDisplayMatches, parseCadVisualStateInput, type CadVisualState } from '@thermal-agent/contracts'
import { CadVisualStateStore, CadVisualVersionConflict, type LocalDatabase, type ModelPreparationStore } from '@thermal-agent/sqlite-store'

export class CadVisualStateError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message) }
}

export class CadVisualStateService {
  readonly store: CadVisualStateStore
  constructor(private readonly database: LocalDatabase, private readonly models: ModelPreparationStore) {
    this.store = new CadVisualStateStore(database.path)
  }
  close(): void { this.store.close() }
  private inspection(taskId: string, inspectionId: string) {
    if (!this.database.getTask(taskId)) throw new CadVisualStateError('TASK_NOT_FOUND', '任务不存在', 404)
    const inspection = this.models.inspection(inspectionId)
    if (!inspection || inspection.taskId !== taskId) throw new CadVisualStateError('INSPECTION_NOT_FOUND', '当前任务中未找到此 CAD 导入', 404)
    if (inspection.status !== 'SUCCEEDED' || !inspection.catalog || !inspection.catalogSha256) throw new CadVisualStateError('INSPECTION_NOT_READY', '请先完成 CAD 导入')
    return inspection
  }
  get(taskId: string, inspectionId: string): CadVisualState | null {
    this.inspection(taskId, inspectionId)
    return this.store.current(taskId, inspectionId)
  }
  save(taskId: string, value: unknown, expectedVersion: unknown): CadVisualState {
    let state: ReturnType<typeof parseCadVisualStateInput>
    try { state = parseCadVisualStateInput(value) }
    catch (error) { throw new CadVisualStateError('INVALID_VISUAL_STATE', (error as Error).message, 400) }
    if (!Number.isInteger(expectedVersion) || Number(expectedVersion) < 0) throw new CadVisualStateError('INVALID_VISUAL_VERSION', '显示配置版本无效', 400)
    if (state.taskId !== taskId) throw new CadVisualStateError('VISUAL_IDENTITY_MISMATCH', '显示配置不属于当前任务')
    const inspection = this.inspection(taskId, state.inspectionId)
    if (this.database.getTask(taskId)!.executionStatus !== 'DRAFT') throw new CadVisualStateError('DRAFT_REQUIRED', '部件对应和配置保存仅允许在任务草稿阶段进行')
    if (this.models.jobs(taskId).some(job => ['QUEUED', 'RUNNING'].includes(job.status))) throw new CadVisualStateError('MODEL_JOB_RUNNING', '请等待当前建模作业结束后保存部件对应')
    if (state.sourceSha256 !== inspection.sourceSha256 || state.catalogSha256 !== inspection.catalogSha256) throw new CadVisualStateError('VISUAL_IDENTITY_MISMATCH', 'CAD 或实体目录已变化，请重新核对部件对应')
    const objects = new Map(inspection.catalog!.objects.map(o => [o.key, o]))
    const meshes = new Map(state.meshCatalog.map(m => [m.id, m]))
    const automatic = new Map(uniqueCadDisplayMatches(state.meshCatalog, inspection.catalog!.objects, inspection.catalog!.units).map(b => [b.meshId, b.objectKey]))
    for (const binding of state.bindings) {
      if (binding.confirmation === 'AUTO_MATCHED' && automatic.get(binding.meshId) !== binding.objectKey) throw new CadVisualStateError('AMBIGUOUS_AUTO_BINDING', '自动对应必须在完整显示目录和实体目录中双向唯一')
      const object = objects.get(binding.objectKey), mesh = meshes.get(binding.meshId)!
      if (!object || object.type !== 'Solid' || inspection.catalog!.units !== 'mm' || object.boundingBox.some((value, i) => Math.abs(value - mesh.bounds[i]) > 0.05)) {
        throw new CadVisualStateError('VISUAL_BINDING_MISMATCH', '显示部件与工程实体的类型、单位或范围不一致，请重新核对')
      }
    }
    if (state.groups.some(group => group.objectKeys.some(key => !objects.has(key)))) throw new CadVisualStateError('VISUAL_GROUP_MISMATCH', '配置分组包含已失效的工程实体')
    try { return this.store.save(state, Number(expectedVersion)) }
    catch (error) {
      if (error instanceof CadVisualVersionConflict) throw new CadVisualStateError('VISUAL_VERSION_CONFLICT', error.message)
      throw error
    }
  }
}
