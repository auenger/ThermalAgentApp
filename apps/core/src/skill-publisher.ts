import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { SkillDetail } from '@thermal-agent/contracts'

export class SkillPublisher {
  private readonly root: string

  constructor(workspace: string) {
    this.root = resolve(workspace, '.agents', 'skills')
  }

  publish(skill: SkillDetail): string {
    if (skill.kind === 'OPTIMIZATION') throw new Error('built-in optimization guidance cannot be published as a solved workflow')
    const directory = resolve(this.root, `thermal-${skill.key}`)
    if (!directory.startsWith(`${this.root}${sep}`)) throw new Error('skill publish path is invalid')
    const target = join(directory, 'SKILL.md')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temporary = `${target}.tmp`
    writeFileSync(temporary, renderSkill(skill), { mode: 0o600 })
    renameSync(temporary, target)
    return target
  }

  unpublish(path: string | null): void {
    if (!path) return
    const target = resolve(path)
    if (!target.startsWith(`${this.root}${sep}`) || target !== join(dirname(target), 'SKILL.md')) {
      throw new Error('skill publish path is outside the managed directory')
    }
    rmSync(target, { force: true })
  }
}

function currentExecutionContract(text: string): string {
  // Only migrate exact App-generated legacy instructions, leaving engineering constraints intact.
  return text.replaceAll('人工确认求解输入', '核对求解输入与任务计划')
    .replaceAll('展示需求快照与检查结果，等待用户在 App 中确认。', '依据已有需求与真实工程检查结果，由 App 或内置 Agent 确认计划并继续执行。')
    .replaceAll('昂贵求解必须由用户在 App 中明确启动', '在用户目标与预算范围内，通过 App 统一操作接口启动求解')
    .replaceAll('不得绕过人工确认或在源工程上重试。', '依据实际失败证据决定修复或重试，不在源工程上重试。')
}

function renderSkill(skill: SkillDetail): string {
  const definition = skill.version.definition
  const parameters = definition.parameters.map(item =>
    `- \`${item.key}\`${item.required ? '（必填）' : '（可选）'}：${item.description}`,
  ).join('\n')
  const steps = definition.steps.map((step, index) =>
    `${index + 1}. ${step.title}：${step.description}\n   验证：${step.verification}`,
  ).join('\n')
  return currentExecutionContract(`---
name: ${JSON.stringify(`thermal-${skill.key}`)}
description: ${JSON.stringify(skill.description)}
---

# ${skill.name}

<!-- thermal-agent-workflow-contract:2 -->

这是 Thermal Agent 已审核的散热流程。通过 App 统一操作接口执行任务并读取真实 Icepak 证据。

## 参数

${parameters}

## 步骤

${steps}

## 权限边界

${definition.permissions.map(item => `- ${item}`).join('\n')}

用户给出目标与调整范围后，使用 thermal_app_operations 发现操作，通过 thermal_app_execute 自主确认任务计划、导入或更换模型、修改参数、启动 Baseline、验证修复及发布 Skill，无须用户逐步点击 App。工程操作在托管副本上执行；保留版本、对象、参数范围与真实结果校验。长作业返回 watch 后等待宿主自动续跑，不能把命令受理当作工程成功。缺少不可推断的关键工程输入时再询问用户。

## 成功标准

${definition.successCriteria.map(item => `- ${item}`).join('\n')}

## 失败策略

${definition.failureStrategy}

无论执行结果如何，始终分别陈述执行状态、热设计判定和结果审批状态。缺少证据时标记未知。
`)
}
