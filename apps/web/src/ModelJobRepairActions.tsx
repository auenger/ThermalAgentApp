import { useState } from 'react'
import { Button } from '@fluentui/react-components'
import { ArrowClockwise20Regular, ArrowDownload20Regular, CheckmarkCircle20Regular, Play20Regular } from '@fluentui/react-icons'

interface Readiness {
  canStart: boolean
  checks: Array<{ id: string; label: string; passed: boolean; detail: string }>
  warnings: string[]
}
export function ModelJobRepairActions({ taskId, jobId, disabled, hasRepair, onStarted }: {
  taskId: string; jobId: string; disabled: boolean; hasRepair: boolean; onStarted(): Promise<void>
}) {
  const [readiness, setReadiness] = useState<Readiness | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const base = `/api/tasks/${taskId}/model-job-repairs/${jobId}`
  async function request(start = false) {
    setBusy(true); setError('')
    try {
      const response = await fetch(`${base}/${start ? 'start' : 'preflight'}`, start ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } : undefined)
      const body = await response.json()
      if (!response.ok) throw new Error(body.error?.message ?? '修复请求未完成')
      if (start) { setReadiness(null); await onStarted() }
      else setReadiness(body)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  return <div className="model-job-repair-actions">
    <div className="cad-controls">
      <Button icon={<CheckmarkCircle20Regular />} disabled={disabled || busy} onClick={() => void request()}>{busy ? '处理中…' : '检查修复条件'}</Button>
      {hasRepair && <Button as="a" href={`${base}/evidence`} download={`model-repair-${jobId}.json`} icon={<ArrowDownload20Regular />}>导出闭环验收记录</Button>}
    </div>
    {readiness && <section className="repair-readiness" aria-label="修复前检查">
      <h4>修复前检查</h4>
      <p>DSH 将生成插件修复候选；通过工程样例验证后，只重试一次此建模操作。验证会使用已配置的求解预算与许可证。</p>
      <ul>{readiness.checks.map(check => <li key={check.id}><strong>{check.passed ? '已满足' : '待处理'} · {check.label}</strong>{!check.passed && <p>{check.detail}</p>}</li>)}</ul>
      {readiness.warnings.map(warning => <p className="cad-muted" key={warning}>{warning}</p>)}
      <div className="cad-controls">
        <Button icon={<ArrowClockwise20Regular />} disabled={busy || disabled} onClick={() => void request()}>重新检查</Button>
        <Button appearance="primary" icon={<Play20Regular />} disabled={busy || disabled || hasRepair || !readiness.canStart} onClick={() => void request(true)}>启动 DSH 修复与一次重试</Button>
      </div>
    </section>}
    {error && <p role="alert" className="cad-error">{error}</p>}
  </div>
}
