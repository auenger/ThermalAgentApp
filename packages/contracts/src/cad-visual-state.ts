/** Display settings never change the physical model or its configuration digest. */
export interface CadVisualPreferences {
  explode: number
  explodeAxis: 'radial' | 'x' | 'y' | 'z'
  opacity: number
  clipAxis: 'off' | 'x' | 'y' | 'z'
  clipPosition: number
  colorMode: 'role' | 'material' | 'status'
  hiddenMeshIds: string[]
  camera?: { position: number[]; target: number[] }
}
export interface CadVisualBinding {
  meshId: string
  objectKey: string
  confirmation: 'USER_CONFIRMED' | 'AUTO_MATCHED'
  confirmedBy: string
  confirmedAt: string
}
export interface CadVisualGroup { id: string; name: string; objectKeys: string[] }
export interface CadVisualStateInput {
  schemaVersion: 1
  taskId: string
  inspectionId: string
  sourceSha256: string
  catalogSha256: string
  sceneDigest: string
  importerVersion: string
  displaySchemaVersion: number
  meshCatalog: Array<{ id: string; name: string; bounds: number[] }>
  bindings: CadVisualBinding[]
  groups: CadVisualGroup[]
  preferences: CadVisualPreferences
}
export interface CadVisualState extends CadVisualStateInput { version: number; updatedAt: string }

export function defaultCadVisualPreferences(): CadVisualPreferences {
  return { explode: 0, explodeAxis: 'radial', opacity: 1, clipAxis: 'off', clipPosition: 0.5,
    colorMode: 'role', hiddenMeshIds: [] }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function object(value: unknown, label: string): Record<string, unknown> {
  if (!record(value)) throw new Error(`${label} 必须为对象`)
  return value
}
function text(value: unknown, label: string, maximum = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || value.includes('\0')) throw new Error(`${label} 无效`)
  return value
}
function sha(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new Error(`${label} 无效`)
  return value
}
function list(value: unknown, label: string, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} 数量无效`)
  return value
}
function vector(value: unknown, length: number, label: string): number[] {
  if (!Array.isArray(value) || value.length !== length || value.some(n => typeof n !== 'number' || !Number.isFinite(n))) throw new Error(`${label} 无效`)
  return [...value]
}
function number(value: unknown, minimum: number, maximum: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`${label} 无效`)
  return value
}
function choice<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (!values.includes(value as T)) throw new Error(`${label} 无效`)
  return value as T
}
function unique(values: string[], label: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${label} 不能重复`)
}

/** Validates client-declared display metadata, not independent geometric correspondence. */
export function parseCadVisualStateInput(value: unknown): CadVisualStateInput {
  const v = object(value, '可视化配置')
  if (v.schemaVersion !== 1 || !Number.isInteger(v.displaySchemaVersion) || Number(v.displaySchemaVersion) < 1) throw new Error('可视化配置版本无效')
  const meshCatalog = list(v.meshCatalog, '显示部件', 2000).map(raw => {
    const m = object(raw, '显示部件'), bounds = vector(m.bounds, 6, '显示部件范围')
    if (bounds.slice(0, 3).some((n, i) => n > bounds[i + 3])) throw new Error('显示部件范围无效')
    return { id: text(m.id, '显示部件 ID', 1000), name: text(m.name, '显示部件名称'), bounds }
  })
  unique(meshCatalog.map(m => m.id), '显示部件 ID')
  const meshIds = new Set(meshCatalog.map(m => m.id))
  const bindings = list(v.bindings, '对应关系', 2000).map(raw => {
    const b = object(raw, '对应关系')
    const confirmedAt = text(b.confirmedAt, '确认时间', 40)
    if (!Number.isFinite(Date.parse(confirmedAt))) throw new Error('确认时间无效')
    const meshId = text(b.meshId, '显示部件 ID', 1000)
    if (!meshIds.has(meshId)) throw new Error('对应关系引用了不存在的显示部件')
    return { meshId, objectKey: text(b.objectKey, '工程对象键'),
      confirmation: choice(b.confirmation, ['USER_CONFIRMED', 'AUTO_MATCHED'] as const, '确认方式'),
      confirmedBy: text(b.confirmedBy, '确认人', 200), confirmedAt }
  })
  unique(bindings.map(b => b.meshId), '显示部件对应')
  unique(bindings.map(b => b.objectKey), '工程对象对应')
  let members = 0
  const groups = list(v.groups, '配置分组', 200).map(raw => {
    const g = object(raw, '配置分组')
    const objectKeys = list(g.objectKeys, '分组成员', 2000).map(key => text(key, '分组对象键'))
    members += objectKeys.length
    unique(objectKeys, '分组成员')
    return { id: text(g.id, '分组 ID'), name: text(g.name, '分组名称', 100), objectKeys }
  })
  if (members > 10000) throw new Error('分组成员总数过多')
  unique(groups.map(g => g.id), '分组 ID')
  const p = object(v.preferences, '显示偏好')
  const hiddenMeshIds = list(p.hiddenMeshIds, '隐藏部件', 2000).map(id => text(id, '隐藏部件 ID', 1000))
  unique(hiddenMeshIds, '隐藏部件')
  if (hiddenMeshIds.some(id => !meshIds.has(id))) throw new Error('隐藏列表引用了不存在的显示部件')
  let camera: CadVisualPreferences['camera']
  if (p.camera !== undefined) {
    const c = object(p.camera, '视角')
    camera = { position: vector(c.position, 3, '相机位置'), target: vector(c.target, 3, '相机目标') }
  }
  return { schemaVersion: 1, taskId: text(v.taskId, '任务 ID', 100), inspectionId: text(v.inspectionId, '导入 ID', 100),
    sourceSha256: sha(v.sourceSha256, '源文件摘要'), catalogSha256: sha(v.catalogSha256, '对象目录摘要'), sceneDigest: sha(v.sceneDigest, '显示目录摘要'),
    importerVersion: text(v.importerVersion, '显示导入器版本', 100), displaySchemaVersion: Number(v.displaySchemaVersion), meshCatalog, bindings, groups,
    preferences: { explode: number(p.explode, 0, 1, '展开比例'), explodeAxis: choice(p.explodeAxis, ['radial', 'x', 'y', 'z'] as const, '展开方向'),
      opacity: number(p.opacity, 0.15, 1, '透明度'), clipAxis: choice(p.clipAxis, ['off', 'x', 'y', 'z'] as const, '剖切方向'),
      clipPosition: number(p.clipPosition, 0, 1, '剖切位置'), colorMode: choice(p.colorMode, ['role', 'material', 'status'] as const, '着色方式'),
      hiddenMeshIds, ...(camera ? { camera } : {}) } }
}

/** Conservative display correspondence: reciprocal unique world-space bounds.
 * Names are not sufficient evidence; duplicate/overlapping bounds remain manual.
 */
export function uniqueCadDisplayMatches(meshes: CadVisualStateInput['meshCatalog'],
  objects: Array<{ key: string; type: string; boundingBox: number[] }>, units: string): Array<{ meshId: string; objectKey: string }> {
  if (units !== 'mm') return []
  const valid = (b: number[]) => b.length === 6 && b.every(Number.isFinite) && b.slice(0, 3).every((v, i) => v <= b[i + 3])
  const candidates = meshes.map(mesh => ({ mesh, objects: valid(mesh.bounds) ? objects.filter(object => object.type === 'Solid' && valid(object.boundingBox) && object.boundingBox.every((v, i) => Math.abs(v - mesh.bounds[i]) <= 0.05)) : [] }))
  const counts = new Map<string, number>()
  for (const c of candidates) for (const object of c.objects) counts.set(object.key, (counts.get(object.key) ?? 0) + 1)
  return candidates.filter(c => c.objects.length === 1 && counts.get(c.objects[0].key) === 1).map(c => ({ meshId: c.mesh.id, objectKey: c.objects[0].key }))
}
