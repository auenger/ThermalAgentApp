import { spawn } from 'node:child_process'
import electron from 'electron'

// Development only. Packaged builds retain their bundled Node runtime selection.
// DSH's native dependencies require stock Node, not Electron's embedded Node.
const child = spawn(electron, ['apps/desktop'], {
  stdio: 'inherit',
  env: { ...process.env, THERMAL_AGENT_NODE_BIN: process.env.THERMAL_AGENT_NODE_BIN || process.execPath },
})
child.on('error', error => { console.error(error); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
