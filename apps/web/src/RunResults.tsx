import type { AttemptArtifactRecord, AttemptRecord, RunRecord } from '@thermal-agent/contracts'

type Run = RunRecord & { attempts: Array<AttemptRecord & { artifacts: AttemptArtifactRecord[]; resultSummary: { tmaxC: number | null; converged: boolean | null } | null }> }
const names: Record<string, string> = { BASELINE: '基准求解', CANDIDATE: '候选求解', QUEUED: '排队中', RUNNING: '运行中', COMPLETED: '已完成', FAILED: '失败', CANCELLED: '已取消', SUCCEEDED: '成功', CREATED: '已创建' }
export function RunResults({ runs, temperatureLabel, target }: { runs: Run[]; temperatureLabel: string; target: unknown }) {
  if (!runs.length) return <p className="engineering-muted">尚无求解记录。任务确认后可启动 Baseline；求解完成后结果会回写到本任务。</p>
  return <div className="engineering-runs">{runs.map(run => <article key={run.id} className="engineering-run"><div className="engineering-heading"><h3>{names[run.kind] ?? run.kind} #{run.sequence}</h3><span>{names[run.status] ?? run.status}</span></div>
    {run.attempts.map(attempt => {
      const temperature = attempt.resultSummary?.tmaxC
      const delta = typeof temperature === 'number' && typeof target === 'number' ? temperature - target : null
      return <div className="engineering-attempt" key={attempt.id}><p>尝试 {attempt.id.slice(0, 8)} · {names[attempt.status] ?? attempt.status}</p>
        <dl className="engineering-checks"><div><dt>{temperatureLabel}</dt><dd className="engineering-temperature">{temperature == null ? '尚无结果' : `${temperature} °C`}</dd></div><div><dt>与目标温度相比</dt><dd>{delta == null ? '待计算' : `${delta > 0 ? '高于' : delta < 0 ? '低于' : '等于'}目标 ${Math.abs(delta).toFixed(2)} °C`}</dd></div><div><dt>收敛状态</dt><dd>{attempt.resultSummary?.converged == null ? '尚未确认' : attempt.resultSummary.converged ? '已收敛' : '未收敛，结果需排查'}</dd></div></dl>
        {attempt.errorMessage && <p role="alert" className="engineering-warning">{attempt.errorMessage}</p>}
        <details><summary>运行追溯与证据清单</summary><dl className="engineering-properties"><div><dt>输入工程</dt><dd>{attempt.inputArtifactSha256 || '未知'}</dd></div><div><dt>执行节点</dt><dd>{attempt.executorNodeId}</dd></div><div><dt>已归档证据</dt><dd>{attempt.artifacts.map(a => a.role).join('、') || '待生成'}</dd></div></dl></details>
      </div>
    })}
  </article>)}</div>
}
