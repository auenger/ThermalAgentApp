export const DISPLAY_RUNTIME = 'occt-import-js/0.0.23'
export const DISPLAY_SCHEMA_VERSION = 2
export const MAX_STEP_BYTES = 32 * 1024 * 1024
export const TESSELLATION_OPTIONS = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 } as const
export interface DisplayFace { first: number; last: number; color?: number[] }
export interface DisplayMesh {
  id: string
  occurrenceId: string
  geometryDigest: string
  name: string
  positions: number[]
  normals?: number[]
  indices: number[]
  bounds: number[]
  color?: number[]
  faces: DisplayFace[]
}
export interface DisplayNode { id: string; name: string; meshIds: string[]; children: DisplayNode[] }
export interface DisplayScene {
  sourceSha256: string
  runtime: string
  importerVersion: string
  displaySchemaVersion: number
  tessellationOptions: typeof TESSELLATION_OPTIONS
  sceneDigest: string
  units: 'mm'
  nodes: DisplayNode[]
  meshes: DisplayMesh[]
}
export interface DisplayCamera { position: number[]; target: number[] }
export interface DisplayAppearance { color?: string; label?: string; monitor?: boolean }
export interface DisplayBinding {
  meshId: string
  objectKey: string
  confirmation: 'USER_CONFIRMED'
}
