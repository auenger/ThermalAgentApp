import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { createTask } from '@thermal-agent/domain'
import { modelApp, waitModel } from './fixtures/model-preparation-app.mjs'

async function failedInspection(f) {
  f.controls.returnedVersion = '2025.1'
  const started = await f.request('/cad-inspections', { requestId: randomUUID(), version: '2024.2', healing: false })
  assert.equal(started.response.status, 202)
  const { job } = await waitModel(f, started.body.job.id)
  assert.equal(job.status, 'FAILED')
  return job
}

test('repair API inspects and exports a failed job without starting DSH or replaying engineering work', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const job = await failedInspection(f)
  const path = `/model-job-repairs/${job.id}`
  const preflight = await f.request(`${path}/preflight`)
  assert.equal(preflight.response.status, 200)
  assert.equal(preflight.body.canStart, false)
  assert.equal(preflight.body.existingRepair, null)
  assert.equal(preflight.body.checks.find(check => check.id === 'dsh-ready').passed, false)
  const evidence = await f.request(`${path}/evidence`)
  assert.equal(evidence.response.status, 200, JSON.stringify(evidence.body))
  assert.match(evidence.response.headers.get('content-disposition'), /attachment; filename="model-repair-/)
  assert.equal(evidence.response.headers.get('cache-control'), 'no-store')
  assert.equal(evidence.body.purpose, 'model-job-repair-evidence')
  assert.equal(evidence.body.original.job.id, job.id)
  assert.equal(evidence.body.repair, null)
  assert.equal(evidence.body.acceptance.evidenceKind, 'TEST_DOUBLE')
  assert.equal(evidence.body.acceptance.closedLoopVerified, false)
  assert.equal(evidence.body.acceptance.status, 'failed')
  assert.ok(evidence.body.artifactChecks.length > 0)
  assert.ok(evidence.body.artifactChecks.every(check => check.verified))
  assert.deepEqual(f.controls.calls.map(call => call.method), ['inspect'])
  assert.deepEqual((await f.request('/model-job-repairs')).body.repairs, [])
  assert.equal((await f.request(`${path}/start`, {})).response.status, 409)
})

test('repair preflight and evidence enforce task scope and same-origin local access', async t => {
  const f = await modelApp(); t.after(() => f.close())
  const job = await failedInspection(f)
  const other = f.app.database.createTask(createTask({ title: 'Other task', description: '', ownerNodeId: f.app.nodeIdentity.nodeId, requirementSnapshot: {} }))
  const remote = f.app.database.createTask(createTask({ title: 'Remote task', description: '', ownerNodeId: 'other-node', requirementSnapshot: {} }))
  for (const action of ['preflight', 'evidence']) {
    const url = `${f.base}${f.path}/model-job-repairs/${job.id}/${action}`
    assert.equal((await fetch(url, { headers: { Origin: 'http://unrelated.example' } })).status, 403)
    assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 405)
    const wrongTask = await fetch(`${f.base}/api/tasks/${other.id}/model-job-repairs/${job.id}/${action}`)
    assert.equal(wrongTask.status, 404)
    const wrongOwner = await fetch(`${f.base}/api/tasks/${remote.id}/model-job-repairs/${job.id}/${action}`)
    assert.equal(wrongOwner.status, 403)
  }
  assert.deepEqual(f.controls.calls.map(call => call.method), ['inspect'])
})
