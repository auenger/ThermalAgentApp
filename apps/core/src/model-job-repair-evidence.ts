import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parsePluginExecutionIdentity } from '@thermal-agent/contracts'
import type { ArtifactStore } from '@thermal-agent/artifact-store'
import type { ModelJobRepairs } from './model-job-repairs.js'
import type { ModelPreparationManager } from './model-preparations.js'
import type { PluginHost } from './plugin-host.js'

type Diagnosis = Awaited<ReturnType<ModelPreparationManager['diagnosis']>>
type Dependencies = {
  repairs: Pick<ModelJobRepairs, 'list' | 'readAudit'>
  manager: Pick<ModelPreparationManager, 'diagnosis'>
  plugins: Pick<PluginHost, 'status'>
  artifacts: ArtifactStore
}
type ArtifactCheck = { sha256: string; references: string[]; bytes?: number; verified: boolean; error?: string }
const digest = /^[a-f0-9]{64}$/u
const jsonRoles = new Set(['PLUGIN_RUNTIME', 'PLUGIN_RESULT', 'FAILURE_EVIDENCE', 'OBJECT_CATALOG', 'MODEL_SPEC', 'PREPARATION_EVIDENCE', 'VALIDATION_EVIDENCE'])
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function containsTestDouble(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsTestDouble)
  const item = object(value)
  if (item.evidenceKind === 'TEST_DOUBLE' || item.kind === 'test-double' || item.executionKind === 'test-double' || item.testDouble === true) return true
  return Object.values(item).some(child => child !== null && typeof child === 'object' && containsTestDouble(child))
}

/** Read-only export: never dispatches DSH, applies a candidate, runs a solver, or reads paths in plugin output.
 * A host ledger associates a session with a candidate; it does not prove who authored that candidate.
 */
export async function collectModelJobRepairEvidence(taskId: string, jobId: string, { repairs, manager, plugins, artifacts }: Dependencies) {
  // Check ownership before reading plugin state or any artifact, including when no repair was started.
  const repair = repairs.list(taskId).find(item => item.jobId === jobId) ?? null
  const collectionErrors: string[] = []
  const diagnose = async (id: string, fallback?: Diagnosis): Promise<Diagnosis | null> => {
    try { return await manager.diagnosis(taskId, id) }
    catch (error) {
      if (!fallback && id === jobId) throw error
      collectionErrors.push(`Diagnosis ${id}: ${message(error)}`)
      return fallback ?? null
    }
  }
  const original = await diagnose(jobId, repair?.diagnosis)
  const retry = repair?.retryJobId ? await diagnose(repair.retryJobId, repair.verification) : null
  const audit = repair ? repairs.readAudit(taskId, jobId) : { jobs: [] }
  if (audit.error) collectionErrors.push(`Repair session ledger: ${audit.error}`)
  const status = plugins.status()
  const candidate = status.repairCandidates.candidates.find(item => item.id === repair?.candidateId) ?? null
  const application = status.repairApplications.find(item => item.candidateId === repair?.candidateId) ?? null
  const refs = new Map<string, { json: boolean; references: string[] }>()
  const referenceErrors: ArtifactCheck[] = []
  const add = (sha256: unknown, reference: string, json = false) => {
    if (typeof sha256 !== 'string' || !digest.test(sha256)) {
      referenceErrors.push({ sha256: typeof sha256 === 'string' ? sha256 : '', references: [reference], verified: false, error: 'Invalid artifact SHA256 reference' })
      return
    }
    const previous = refs.get(sha256)
    refs.set(sha256, { json: json || previous?.json === true, references: [...(previous?.references ?? []), reference] })
  }
  for (const [label, diagnosis] of [['original', original], ['retry', retry]] as const) {
    for (const artifact of diagnosis?.job.artifacts ?? []) add(artifact.sha256, `${label}.${artifact.role}`, jsonRoles.has(artifact.role))
    if (diagnosis?.job.kind === 'INSPECT') add(diagnosis.job.input.sourceSha256, `${label}.sourceSha256`)
    if (diagnosis?.inputIdentity?.inputSha256 !== undefined) add(diagnosis.inputIdentity.inputSha256, `${label}.inputIdentity.inputSha256`)
    if (diagnosis?.inputIdentity?.specSha256 !== undefined) add(diagnosis.inputIdentity.specSha256, `${label}.inputIdentity.specSha256`, true)
  }
  const receipts: Record<string, unknown> = {}
  const artifactChecks: ArtifactCheck[] = [...referenceErrors]
  let receiptBytes = 0, artifactBytes = 0
  let canonicalRoot: string | undefined
  for (const [sha256, ref] of refs) {
    if (artifactChecks.length >= 1024) throw new Error('Repair evidence exceeds 1024 artifacts')
    const check: ArtifactCheck = { sha256, references: ref.references, verified: false }
    artifactChecks.push(check)
    try {
      canonicalRoot ??= await realpath(artifacts.root)
      const path = artifacts.resolveArtifact(sha256), stat = await lstat(path)
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Artifact must be a regular file')
      if (await realpath(path) !== join(canonicalRoot, 'sha256', sha256.slice(0, 2), sha256)) throw new Error('Artifact path leaves its content-addressed location')
      check.bytes = stat.size; artifactBytes += stat.size
      if (stat.size <= 0 || stat.size > 2 * 1024 ** 3 || artifactBytes > 16 * 1024 ** 3) throw new Error('Artifact collection exceeds size limit or contains an empty file')
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      if (hash.digest('hex') !== sha256) throw new Error('Artifact SHA256 mismatch')
      if (ref.json) {
        receiptBytes += stat.size
        if (stat.size > 8 * 1024 ** 2 || receiptBytes > 64 * 1024 ** 2) throw new Error('JSON receipt collection exceeds size limit')
        const bytes = await readFile(path)
        if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Receipt changed during collection')
        const receipt: unknown = JSON.parse(bytes.toString('utf8'))
        receipts[sha256] = receipt
        // Whitelisted Core result identities only. Never follow receipt paths, source code, or URLs.
        if (ref.references.some(value => value.endsWith('.PLUGIN_RESULT'))) {
          const result = object(receipt)
          if (result.inputSha256 !== undefined) add(result.inputSha256, `${sha256}.inputSha256`)
          if (result.specSha256 !== undefined) add(result.specSha256, `${sha256}.specSha256`, true)
        }
      }
      check.verified = true
    } catch (error) { check.error = message(error); delete receipts[sha256] }
  }
  // Invalid nested references may be discovered while reading result receipts.
  artifactChecks.push(...referenceErrors.filter(item => !artifactChecks.includes(item)))
  const receiptFor = (diagnosis: Diagnosis | null, role: string) => {
    const links = diagnosis?.job.artifacts.filter(item => item.role === role) ?? []
    return links.length === 1 && artifactChecks.some(item => item.sha256 === links[0].sha256 && item.verified) ? receipts[links[0].sha256] : undefined
  }
  const originalIdentity = parsePluginExecutionIdentity(receiptFor(original, 'PLUGIN_RUNTIME'))
  const retryIdentity = parsePluginExecutionIdentity(receiptFor(retry, 'PLUGIN_RUNTIME'))
  const originalResult = object(receiptFor(original, 'PLUGIN_RESULT'))
  const originalFailure = object(receiptFor(original, 'FAILURE_EVIDENCE'))
  const retryResult = object(receiptFor(retry, 'PLUGIN_RESULT'))
  const retryEnvironment = object(retryResult.environment)
  const testDouble = Object.values(receipts).some(containsTestDouble)
  const native = !testDouble && retryEnvironment.evidenceKind === 'REAL_ICEPAK' && retryEnvironment.platform === 'Windows'
  const evidenceKind = testDouble ? 'TEST_DOUBLE' : native ? 'NATIVE' : 'UNVERIFIED'
  const requiredRoles = retry?.job.kind === 'INSPECT' ? ['IMPORTED_PROJECT', 'OBJECT_CATALOG'] : retry?.job.kind === 'PREPARE' ? ['GENERATED_PROJECT', 'PREPARATION_EVIDENCE', 'MODEL_SPEC'] : ['VALIDATION_EVIDENCE', 'MESH_STATS']
  const verifiedRole = (diagnosis: Diagnosis | null, role: string) => {
    const links = diagnosis?.job.artifacts.filter(item => item.role === role) ?? []
    return links.length === 1 && artifactChecks.some(item => item.sha256 === links[0].sha256 && item.verified)
  }
  const verifiedDigest = (value: unknown) => typeof value === 'string' && artifactChecks.some(item => item.sha256 === value && item.verified)
  const boundInput = (diagnosis: Diagnosis | null) => {
    if (diagnosis?.job.kind === 'INSPECT' && verifiedDigest(diagnosis.job.input.sourceSha256)) return { inputSha256: diagnosis.job.input.sourceSha256, specSha256: undefined }
    const binding = diagnosis?.inputIdentity
    if (!binding?.spec || !verifiedDigest(binding.inputSha256) || !verifiedDigest(binding.specSha256) ||
      binding.preparationId !== diagnosis?.job.preparationId || binding.inspectionId !== diagnosis?.job.inspectionId ||
      createHash('sha256').update(JSON.stringify(binding.spec)).digest('hex') !== binding.specSha256 ||
      !isDeepStrictEqual(receipts[binding.specSha256!], binding.spec)) return undefined
    return { inputSha256: binding.inputSha256, specSha256: binding.specSha256 }
  }
  const originalInput = boundInput(original), retryInput = boundInput(retry)
  const matchingReceipts = application?.receipts.filter(item => item.packageDigest === candidate?.packageDigest && item.environmentDigest === candidate?.environmentDigest) ?? []
  const latestReceipt = [...matchingReceipts].sort((a, b) => a.validatedAt.localeCompare(b.validatedAt)).at(-1)
  const applicationVerified = !!application?.admitted && !!latestReceipt?.passed && ['engineering-discovery', 'engineering-readback', 'engineering-solve-comparison', 'engineering-evidence']
    .every(name => latestReceipt.checks.some(check => check.name === name && check.passed)) && latestReceipt.checks.every(check => check.passed)
  const linkedAgentJobs = audit.jobs.filter(item => item.basePackageDigest === originalIdentity?.packageDigest && item.environmentDigest === originalIdentity?.environmentDigest && item.candidateId === candidate?.id && item.state === 'candidate-ready')
  const checks = [
    { name: 'original-failed-job', passed: original?.job.id === jobId && original.job.taskId === taskId && original.job.status === 'FAILED' && verifiedRole(original, 'FAILURE_EVIDENCE') && originalFailure.jobId === jobId && originalFailure.status === 'FAILED' && isDeepStrictEqual(originalFailure.input, original.job.input) && isDeepStrictEqual(originalFailure.error, original.job.error) },
    { name: 'original-managed-runtime', passed: !!originalIdentity?.packageDigest && !!originalIdentity.environmentDigest },
    { name: 'candidate-lineage', passed: !!candidate && !!repair?.candidateDigest && candidate.packageDigest === repair.candidateDigest && candidate.basePackageDigest === originalIdentity?.packageDigest && candidate.environmentDigest === originalIdentity?.environmentDigest && candidate.pluginId === originalIdentity?.pluginId },
    { name: 'candidate-application-receipts', passed: applicationVerified },
    { name: 'same-operation-retry', passed: !!retry && retry.job.taskId === taskId && retry.job.id === repair?.retryJobId && retry.job.status === 'SUCCEEDED' && retry.job.kind === original?.job.kind && isDeepStrictEqual(retry.job.input, original?.job.input) && retry.job.requestId === `repair-${jobId}` },
    { name: 'retry-runtime-identity', passed: !!candidate && retryIdentity?.packageDigest === candidate.packageDigest && retryIdentity?.environmentDigest === candidate.environmentDigest && retryIdentity?.pluginId === candidate.pluginId },
    { name: 'retry-result-identity', passed: !!originalInput && !!retryInput && isDeepStrictEqual(originalInput, retryInput) && retryResult.status === 'ok' && retryResult.operation === ({ INSPECT: 'inspect_cad', PREPARE: 'prepare_model', VALIDATE: 'validate_model' } as const)[retry?.job.kind ?? 'INSPECT'] && retryResult.inputSha256 === originalInput.inputSha256 && retryResult.specSha256 === originalInput.specSha256 },
    { name: 'retry-native-windows-evidence', passed: native },
    { name: 'retry-required-artifacts', passed: !!retry && requiredRoles.every(role => verifiedRole(retry, role)) },
    { name: 'artifact-integrity', passed: artifactChecks.length > 0 && artifactChecks.every(item => item.verified) },
    { name: 'repair-succeeded', passed: repair?.state === 'succeeded' },
    { name: 'agent-session-candidate-association', passed: !audit.error && linkedAgentJobs.length === 1 },
    { name: 'diagnosis-and-ledger-readable', passed: collectionErrors.length === 0 },
  ]
  const reasons = checks.filter(check => !check.passed).map(check => `Unverified: ${check.name}`)
  if (testDouble) reasons.unshift('Test-double evidence is not eligible for real Windows acceptance')
  if (process.platform !== 'win32' || process.arch !== 'x64') reasons.push('Collector is not running on Windows x64')
  reasons.push('Model session transcripts and tool submissions are not bound to candidate contents; model generation needs manual review')
  reasons.push('Application engineering receipts are exported, but their native files and package source bytes are not rehashed by this collector')
  const failed = testDouble || artifactChecks.some(item => !item.verified) || repair?.state === 'failed'
  return {
    schemaVersion: 1, purpose: 'model-job-repair-evidence', taskId, jobId, collectedAt: new Date().toISOString(),
    collector: { platform: process.platform, architecture: process.arch, nodeVersion: process.version },
    status: artifactChecks.some(item => !item.verified) ? 'artifact-errors' : collectionErrors.length ? 'incomplete' : 'collected',
    acceptance: { status: failed ? 'failed' : 'incomplete', evidenceKind, reasons, modelGeneration: 'unproven', closedLoopVerified: false,
      engineeringReplayVerified: checks.every(check => check.passed) },
    scope: 'Read-only host evidence. NATIVE denotes archived REAL_ICEPAK Windows result markers, not independent operating-system attestation. Matching session IDs prove ledger association only. Fixture validation is not a user-task engineering verdict; no automatic full-loop pass is issued.',
    checks, collectionErrors, repair, original, retry, candidate, application,
    agentRepairJobs: audit.jobs, linkedAgentJobs,
    environment: { originalIdentity, retryIdentity, original: originalResult.environment ?? null, retry: retryResult.environment ?? null,
      currentRuntimes: status.runtimes.filter(item => item.id === 'icepak-pyaedt'), active: status.active['icepak-pyaedt'] ?? null },
    artifactChecks, receipts,
  }
}
