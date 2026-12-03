import { DISPLAY_RUNTIME, DISPLAY_SCHEMA_VERSION, TESSELLATION_OPTIONS, type DisplayFace, type DisplayMesh, type DisplayNode, type DisplayScene } from './types'

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('')
}

function color(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) ? value : undefined
}

/** OCCT supplies world-space vertices. Retain its tree, without applying another transform. */
export async function createDisplayScene(result: any, sourceSha256: string): Promise<DisplayScene> {
  if (!result.success || !Array.isArray(result.meshes) || !result.meshes.length) throw new Error('STEP 无法生成显示网格')
  if (result.meshes.length > 2000) throw new Error('显示网格超过首版复杂度上限')
  let triangles = 0
  const geometries: Omit<DisplayMesh, 'id' | 'occurrenceId'>[] = []
  for (const [index, mesh] of result.meshes.entries()) {
    const positions = mesh.attributes?.position?.array, indices = mesh.index?.array
    if (!Array.isArray(positions) || !positions.length || positions.length % 3 || !positions.every(Number.isFinite) ||
      !Array.isArray(indices) || !indices.length || indices.length % 3 || !indices.every(n => Number.isInteger(n) && n >= 0 && n < positions.length / 3)) throw new Error('显示网格数据无效')
    triangles += indices.length / 3
    if (triangles > 500_000) throw new Error('显示网格超过首版复杂度上限')
    const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let n = 0; n < positions.length; n++) { const axis = n % 3; bounds[axis] = Math.min(bounds[axis], positions[n]); bounds[axis + 3] = Math.max(bounds[axis + 3], positions[n]) }
    const rawNormals = mesh.attributes?.normal?.array
    const normals = Array.isArray(rawNormals) && rawNormals.length === positions.length && rawNormals.every(Number.isFinite) ? rawNormals : undefined
    const faces: DisplayFace[] = Array.isArray(mesh.brep_faces) ? mesh.brep_faces.flatMap((face: any) =>
      Number.isInteger(face.first) && Number.isInteger(face.last) && face.first >= 0 && face.last >= face.first && face.last < indices.length / 3
        ? [{ first: face.first, last: face.last, ...(color(face.color) ? { color: color(face.color) } : {}) }] : []) : []
    const geometryDigest = await digest({ positions, indices, normals: normals ?? null, faces })
    geometries.push({ name: String(mesh.name || `部件 ${index + 1}`), positions, indices, bounds, geometryDigest, faces,
      ...(normals ? { normals } : {}), ...(color(mesh.color) ? { color: color(mesh.color) } : {}) })
  }
  const meshes: DisplayMesh[] = [], referenced = new Set<number>()
  let nodeCount = 0, occurrenceTriangles = 0
  function occurrence(index: number, path: string): string {
    const geometry = geometries[index]
    if (!geometry) throw new Error('装配树引用了不存在的部件')
    occurrenceTriangles += geometry.indices.length / 3
    if (meshes.length >= 2000 || occurrenceTriangles > 500_000) throw new Error('显示装配超过首版复杂度上限')
    const id = `${path}:${geometry.geometryDigest}`
    meshes.push({ ...geometry, id, occurrenceId: id })
    referenced.add(index)
    return id
  }
  function visit(raw: any, path: string, depth: number): DisplayNode {
    if (++nodeCount > 10000 || depth > 64) throw new Error('装配层级过于复杂，请使用实体表')
    const meshIndices = Array.isArray(raw?.meshes) ? raw.meshes : []
    const meshIds = meshIndices.map((index: unknown, n: number) => {
      if (!Number.isInteger(index) || Number(index) < 0) throw new Error('装配树部件引用无效')
      return occurrence(Number(index), `${path}/mesh-${n}`)
    })
    return { id: path, name: String(raw?.name || (depth ? '装配组' : 'CAD 装配')), meshIds,
      children: Array.isArray(raw?.children) ? raw.children.map((child: any, index: number) => visit(child, `${path}/${index}`, depth + 1)) : [] }
  }
  const root = visit(result.root, 'root', 0)
  // Some exporters provide no hierarchy, or omit loose solids from it.
  for (let i = 0; i < geometries.length; i++) if (!referenced.has(i)) root.meshIds.push(occurrence(i, `root/unattached-${i}`))
  const nodes = [root]
  const identity = { sourceSha256, importerVersion: DISPLAY_RUNTIME, displaySchemaVersion: DISPLAY_SCHEMA_VERSION, tessellationOptions: TESSELLATION_OPTIONS,
    nodes, meshes: meshes.map(({ id, name, geometryDigest, bounds, color }) => ({ id, name, geometryDigest, bounds, color: color ?? null })) }
  return { ...identity, runtime: DISPLAY_RUNTIME, units: 'mm', sceneDigest: await digest(identity), meshes }
}
