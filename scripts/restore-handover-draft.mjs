// Offline metadata recovery only: never launches a plugin or creates solver jobs.
// node scripts/restore-handover-draft.mjs <app-home> <handover-directory> <task-id>...
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { LocalDatabase, ModelPreparationStore } from '@thermal-agent/sqlite-store'
import { ArtifactStore } from '@thermal-agent/artifact-store'
import { parseThermalModelSpec } from '../packages/contracts/dist/index.js'
const [homeArg, bundleArg, ...ids] = process.argv.slice(2)
if (!homeArg || !bundleArg || !ids.length) throw Error('Expected app-home, handover-directory and task IDs')
const home = resolve(homeArg), bundle = resolve(bundleArg)
const read = async name => JSON.parse(await readFile(join(bundle, name), 'utf8'))
const original = await read('spec/model-spec-rev2.json')
const sourceCatalog = await read('cad/objects.json')
const digest = data => createHash('sha256').update(data).digest('hex')
const cadSha = digest(await readFile(join(bundle, 'cad/Chasis_20260901.stp')))
if (cadSha !== sourceCatalog.sourceSha256 || cadSha !== original.sourceSha256) throw Error('Source CAD hash mismatch')
if (digest(await readFile(join(bundle, 'cad/objects.json'))) !== original.catalogSha256) throw Error('Catalog hash mismatch')
const keys = new Set(sourceCatalog.objects.map(o => o.key))
if (keys.size !== sourceCatalog.objects.length || original.objects.length !== keys.size || original.objects.some(o => !keys.has(o.objectKey))) throw Error('Object mapping mismatch')
const db = new LocalDatabase(join(home, 'data/thermal.db'))
const store = new ModelPreparationStore(db.path)
const artifacts = new ArtifactStore(join(home, 'artifacts'))
try {
  for (const id of ids) {
    const task = db.getTask(id)
    if (!task || task.executionStatus !== 'DRAFT') throw Error('Target must be an existing draft: ' + id)
    if ((task.requirementSnapshot.sourceModel?.sha256 ?? task.requirementSnapshot.modelSha256) !== cadSha) throw Error('Task source mismatch')
    if (store.draft(id) || store.inspections(id).length) throw Error('Refusing to overwrite existing configuration: ' + id)
  }
  for (const taskId of ids) {
    const inspectionId = randomUUID(), now = new Date().toISOString()
    const catalog = { ...sourceCatalog, inspectionId }
    const artifact = await artifacts.putBytes(Buffer.from(JSON.stringify(catalog)), 'historical-objects.json', 'application/json')
    db.upsertArtifact(artifact)
    const draft = structuredClone(original)
    Object.assign(draft, { inspectionId, catalogSha256: artifact.sha256, dimensionsConfirmed: false, assumptionsConfirmed: false })
    for (const object of draft.objects) { object.material.confirmed = false; object.powerW.confirmed = false }
    for (const value of Object.values(draft)) if (value && typeof value === 'object' && 'confirmed' in value) value.confirmed = false
    const spec = parseThermalModelSpec(draft)
    // SUCCEEDED describes historical catalog recovery, not a local Icepak operation.
    // No project/preparation/validation is restored; Core rejects generating from this record.
    store.createInspection({ id: inspectionId, taskId, sourceSha256: cadSha, version: original.aedtVersion,
      healing: false, status: 'SUCCEEDED', catalog, catalogSha256: artifact.sha256,
      projectSha256: null, previewSha256: null, createdAt: now,
      environment: { evidenceKind: 'HISTORICAL_IMPORT', localValidation: false,
        originalInspectionId: original.inspectionId, originalCatalogSha256: original.catalogSha256, importedAt: now } })
    store.saveDraft(taskId, spec, 0)
    console.log(JSON.stringify({ taskId, inspectionId, objects: spec.objects.length, evidenceKind: 'HISTORICAL_IMPORT' }))
  }
} finally { store.close(); db.close() }
