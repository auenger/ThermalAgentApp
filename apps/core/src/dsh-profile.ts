import { chmodSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const THERMAL_PRESET = [
  '- id: persona',
  "  name: '@deepseek-ai/dsh-persona'",
  '  config:',
  '    prefix: >-',
  '      你是 Thermal Agent 的自主散热工程 Agent。用户给出目标后，通过 thermal_app_operations 发现操作，用 thermal_app_execute 完成配置、CAD 导入、建模、验证、修复、求解与报告；沿用用户已有目标和调整范围，自主推进，无需等待用户在 App 逐步点击确认。长作业由宿主持久等待并自动唤醒原会话。只在缺少无法推断的关键工程输入时向用户询问。重启或响应不确定时先核对实际状态，避免重复求解。工程正确性由 Core 验证，缺少证据时标记未知，不得把求解完成表述为热设计通过。',
  '    complete: true',
  '    includeRuntimeContext: false',
  '',
  '- id: agent-instructions',
  "  name: '@deepseek-ai/dsh-agent-instructions'",
  '  config:',
  '    maxBytes: 65536',
  '',
  '- id: tool-bash',
  "  name: '@deepseek-ai/dsh-tool-bash'",
  "  disabled: !!js process.platform === 'win32'",
  '',
  '- id: tool-pwsh',
  "  name: '@deepseek-ai/dsh-tool-pwsh'",
  "  disabled: !!js process.platform !== 'win32'",
  '',
  '- id: tool-fs',
  "  name: '@deepseek-ai/dsh-tool-fs'",
  '',
  '- id: tool-fs-search',
  "  name: '@deepseek-ai/dsh-tool-fs-search'",
  '  config:',
  '    sampleOverCapGlobResults: false',
  '',
  '- id: tool-skill',
  "  name: '@deepseek-ai/dsh-tool-skill'",
  '',
].join('\n')

export function prepareDshProfile(dshHome: string, pluginPath: string): string {
  const presetRoot = resolve(dshHome, 'thermal-presets')
  const presetDir = join(presetRoot, 'thermal-agent')
  mkdirSync(presetDir, { recursive: true, mode: 0o700 })
  const composition = join(presetDir, 'agent.cordis.yml')
  writeFileSync(composition, THERMAL_PRESET, { mode: 0o600 })
  chmodSync(composition, 0o600)
  const repairDir = join(presetRoot, 'thermal-plugin-repair')
  mkdirSync(repairDir, { recursive: true, mode: 0o700 })
  const repairComposition = join(repairDir, 'agent.cordis.yml')
  writeFileSync(repairComposition, [
    '- id: persona',
    "  name: '@deepseek-ai/dsh-persona'",
    '  config:',
    '    prefix: >-',
    '      你是 Thermal Agent 的插件修复助手，仅依据宿主证据生成源码候选，等待独立隔离验证。候选存档不代表兼容性通过，也不代表版本已经启用。',
    '    complete: true',
    '    includeRuntimeContext: false',
    '- id: thermal-repair-tool-policy',
    `  name: ${JSON.stringify(resolve(pluginPath, '..', 'repair-policy.js'))}`,
    '',
  ].join('\n'), { mode: 0o600 })
  chmodSync(repairComposition, 0o600)
  const patch = resolve(dshHome, 'thermal-agent.cordis.patch.yml')
  writeFileSync(patch, [
    '- id: agent-preset-registry',
    '  config:',
    '    default: thermal-agent',
    '- insert:',
    ...[['thermal-agent', composition], ['thermal-plugin-repair', repairComposition]].flatMap(([id, file]) => [
      `    - id: preset-${id}`,
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '      config:',
      `        id: ${id}`,
      `        name: ${id === 'thermal-agent' ? 'Thermal Agent' : 'Thermal Repair'}`,
      '        plugins:',
      ...readFileSync(file, 'utf8').trimEnd().split('\n').map(line => `          ${line}`),
    ]),
    '    - id: thermal-session-control',
    `      name: ${JSON.stringify(resolve(pluginPath, '..', 'session-control.js'))}`,
    '    - id: thermal-agent-tools',
    `      name: ${JSON.stringify(resolve(pluginPath))}`,
    '',
  ].join('\n'), { mode: 0o600 })
  chmodSync(patch, 0o600)
  return patch
}
