# Windows 安装版：失败建模作业修复与证据采集

本工具连接**已经运行的 Windows x64 App**，检查并观察一个真实失败作业的修复流程。默认只读；只有明确加上 `--start` 才申请一次修复。工具随安装包放在 `resources/runtime-checks/accept-model-job-repair.mjs`，使用同一安装包的 `resources/node/node.exe` 执行，无需安装开发工具。

适用作业为任务草稿中的 CAD 导入检查（INSPECT）、热模型生成（PREPARE）或模型验证（VALIDATE）。它不接受 Baseline Run/Attempt，不自动制造故障，也不会修改插件升级策略、工程验证配置、安装目录或系统环境。

## 执行前

1. 使用本次源码重新生成并安装 Windows 包。旧安装包可能不包含本工具及其证据 API。
2. App 能正常启动，DSH 显示 READY；模型已配置且可用。本工具不发送探测提示词，READY 本身不证明模型账号、额度或网络可用。
3. 在 App 中找到真实失败的建模作业，记下 Task ID 和失败 Job ID。保留原工程和失败证据；不要为了验收注入代码错误或破坏安装文件。
4. 管理员已在插件设置开启更新，并配置经过审阅的 Windows 工程验证样例、允许参数修改范围和求解预算。工具只检查这些条件，不代为启用。原失败作业的插件版本、环境身份应仍匹配当前版本。
5. 从 App 的“设置 → 通用 → 本机服务地址”取得本次启动的 loopback 地址。端口每次启动可能变化；不要使用局域网地址。

## 从 App 到 CLI 的最短操作路径

1. 打开 **任务 → 目标任务详情 → CAD 转换与基础热模型 → 作业记录**，展开失败作业。
2. 点击 **检查修复条件**，先处理列出的未满足项。此按钮只读，不调用模型或求解器。
3. 点击 **查看诊断**，从展开的 JSON 中复制 `job.taskId` 和 `job.id`，分别作为 CLI 的 `--task-id` 和 `--job-id`。这里必须使用失败的原作业 ID，不是修复后新作业 ID。
4. 从 **设置 → 通用 → 本机服务地址** 复制 origin，按下一节执行只读 CLI，将前置状态保存到新文件。
5. 条件满足且预算已核对后，选择一种启动入口：在 App 点击 **启动 DSH 修复与一次重试**，或执行本文带 `--start` 的 CLI。无需两个入口都点。随后 CLI 不带 `--start` 观察同一原作业。
6. App 有修复记录后可直接点击 **导出闭环验收记录** 保存证据 API 输出；CLI 则额外保存前置条件、请求摘要、采集器身份、观察超时/中断情况。两种导出都保留“尚未独立证明模型生成”的限制。

当前没有真实 Windows 环境时，先完成构建与测试即可。不要在 macOS 上伪造 Windows 标记获得通过；将安装包带到工程机后再按此流程手动验收。

## 先只读检查

将下面路径和 UUID 替换为当前安装目录、真实作业信息。PowerShell 示例：

```powershell
$resources = 'C:\Users\YOUR_NAME\AppData\Local\Programs\Thermal Agent\resources'
$origin = 'http://127.0.0.1:60430'
$taskId = '11111111-1111-4111-8111-111111111111'
$jobId = '22222222-2222-4222-8222-222222222222'

& "$resources\node\node.exe" "$resources\runtime-checks\accept-model-job-repair.mjs" `
  --origin $origin --task-id $taskId --job-id $jobId `
  --output 'C:\ThermalEvidence\preflight-01.json'
```

没有已有修复时，报告为 `ready-to-start` 或 `blocked`；两者都不表示修复通过。报告保留前置条件、警告、证据 API 内容和 SHA-256。若已有运行中的修复，默认会只读轮询至完成或观察超时。

输出文件必须是新路径；工具拒绝覆盖历史报告。只接受 `http://127.0.0.1:<port>`、`http://[::1]:<port>` 或 `http://localhost:<port>`，不接受用户名、密码、额外路径、查询参数；请求拒绝重定向。

## 明确授权后启动一次

先确认上一步报告中的前置条件。`--start` 表示用户授权：调用已配置模型生成修复候选、按现有预算运行工程验证（可能占用许可证）、验证通过后应用候选，并重放这一个失败作业一次。

```powershell
& "$resources\node\node.exe" "$resources\runtime-checks\accept-model-job-repair.mjs" `
  --origin $origin --task-id $taskId --job-id $jobId `
  --output 'C:\ThermalEvidence\repair-01.json' --start --timeout-minutes 60
```

本工具每次调用最多发出一次 `POST .../start`。如果该作业已有修复记录，即便带 `--start` 也只观察已有记录。工具不会反复启动、自动重试工程或更改策略。HTTP 请求失败可能发生在服务已受理之后，所以网络错误也不重发启动请求。

## 超时、退出和重启后

`--timeout-minutes` 只限制工具的观察时间，不会停止 App 内的模型任务、验证或求解。关闭 CLI 也不等于取消后台任务。工具把当前修复记录及 retry Job ID 留在报告中。

使用相同 Task ID、失败 Job ID、**新的输出文件**继续只读观察，不加 `--start`：

```powershell
& "$resources\node\node.exe" "$resources\runtime-checks\accept-model-job-repair.mjs" `
  --origin $origin --task-id $taskId --job-id $jobId `
  --output 'C:\ThermalEvidence\observe-02.json' --timeout-minutes 120
```

如果 App 已重启，先重新取得本机服务地址。`interrupted` 记录不会自动重放；报告用于核对当时的候选、重试作业、当前插件和回退结果。工程师应先在 App 检查实际状态，不要重复执行原工程来“补齐”报告。

## 如何判读结果

| status | 含义 |
| --- | --- |
| `ready-to-start` | 前置条件可用，尚未申请修复 |
| `blocked` | 条件缺失；没有启动 |
| `manual-review-required` | 修复流程记录为成功，但完整闭环证据仍待人工审核 |
| `failed` | 修复失败或证据审计失败；查看 error/acceptance.reasons |
| `interrupted` | App/DSH 中断后的保留记录；未自动重放 |
| `observation-timeout` | 仅观察超时；App 操作可能仍在进行 |
| `admission-or-observation-error` | 启动/观察请求结果不确定；先只读确认，不重复启动 |
| `unsupported` | 不是 Windows x64 执行环境 |
| `error` | API、身份或报告采集出错 |

`engineeringReplayVerified: true` 仅表示证据 API 已确认原生 Windows 工程重放及相关身份/产物链，不代表候选代码确由模型生成。当前模型供应商响应与候选源码来源尚未形成独立完整证明，证据 API 保守记录 `modelGeneration: "unproven"`、`closedLoopVerified: false`，因此**当前工具不会仅凭 succeeded 或真实工程重放就给出全闭环 passed**。

测试替身、注入测试依赖、缺失证据、哈希身份不一致均不能计为原生闭环通过。报告中的 `execution` 描述采集器是否使用测试依赖；实际工程性质还必须看 `evidence.acceptance.evidenceKind`。两者不能混为一谈。

退出码：`0` 仅留给未来证据完整的 `passed`；`1` 表示失败或采集错误；`2` 表示未完成、待审核、条件不足、中断、观察超时或不支持。自动化流程不得将退出码 `2` 当作验收通过。

## 导出内容及边界

报告包含 preflight、原失败作业、修复记录、候选、验证回执、重试作业、产物校验、插件包/环境摘要以及整份证据的 SHA-256。SHA-256 用于后续对比，不是数字签名或发布者证明；报告可包含本机路径、工程信息和错误日志，应存放在团队批准的证据目录。

本轮交付的是可随包执行的真实流程入口和证据采集器。只有在真实 Windows 工程机上按上述流程运行、复核输出并记录安装包 SHA 后，才有本次包的实际验收结果。本地测试替身通过不代替 Windows、AEDT 或模型调用验收。
