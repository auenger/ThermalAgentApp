# Thermal Agent App

面向 Windows Icepak 工程师的桌面优先散热 Agent 应用。项目正在从原有的 FastAPI、PostgreSQL、MinIO、Temporal B/S 架构迁移为 Electron、SQLite、DSH、插件化 Icepak 和局域网计算节点架构。

完整目标设计见 [散热 Agent 桌面应用重构架构分析](./散热Agent桌面应用重构架构分析.md)。

Windows / AEDT 2024.2 的 0.3.7 测试交接、源码插件 0.3.8 修复范围及可复用合成验证工装见 [Icepak Windows 交接回收](./docs/ICEPAK_WINDOWS_HANDOFF_2026-10-30.md)。历史回执仅覆盖 0.3.7，新版与客户模型完整求解仍需在 Windows 验收。

CAD 配置界面向“部件树 + 三维装配 + 属性面板”升级的技术选型、身份映射、接口和里程碑见 [CAD 可视化配置实现方案与计划](./docs/CAD_VISUAL_CONFIGURATION_IMPLEMENTATION_PLAN.md)。该文档为待实施计划。

当前交接结论、已验证范围与本地手动回归步骤见 [阶段总结与本地手动回归](./docs/MIGRATION_HANDOFF_2026-09-21.md)。Windows 构建机准备、打包命令与验收门槛见 [Windows 打包说明](./docs/WINDOWS_PACKAGING.md)。已生成跨平台 Windows 试包，但尚未完成 Windows 安装与运行验收。

功能实现进度、Windows 操作步骤及可填写的测试清单见 [HTML 操作说明](./docs/Thermal-Agent-功能进度与操作说明.html)。这是独立离线文件，包含演示截图，可复制到 Windows 浏览器直接打开。

CAD 首版目标是从 STEP 和用户填写的工程信息生成可验证的热模型，再运行 Baseline；首次建模无需 Agent。设计与后续推进顺序见 [CAD 建模计划](./docs/CAD_MODEL_PREPARATION_PLAN.md)，参数修改与版本追溯见 [参数操作说明](./docs/PARAMETER_EDITING.md)。当前已接入可视化配置工作台，Windows 真实案例验收待完成；后续再推进几何预检查、参数化散热器模板和 Agent 辅助。

CAD 可视化配置已提供部件列表、三维装配和属性面板，支持单选／批量参数配置、撤销、模块分组、展开／透明／剖切，以及带身份和版本校验的对应关系保存。显示操作不改变求解几何；真实 Windows 部件对应与工程结果仍需验收。见 [实现与交付记录](./docs/CAD_VISUAL_CONFIGURATION_IMPLEMENTATION.md)、[实施计划](./docs/CAD_VISUAL_CONFIGURATION_IMPLEMENTATION_PLAN.md) 和 [Windows 试包验收](./docs/CAD_VISUAL_WINDOWS_ACCEPTANCE.md)。此前实验基线见 [CAD 对象交互实验](./docs/CAD_OBJECT_INTERACTION_EXPERIMENT.md)。

## 当前迁移状态

已经建立第一批可执行基础：

- Task、审批、热判定和插件能力契约。
- 可验证的 Task 状态机。
- SQLite 本地持久化及状态事件审计。
- 基于 SHA-256 的本地 Artifact Store。
- 内置 Local Core HTTP API。
- Electron 与浏览器共用的 Fluent UI 工程工作台。
- 桌面端隐藏原始标题栏，保留原生最小化、最大化和关闭按钮；主导航使用填充图标标识当前页面。DSH 对话归档在侧栏内联确认，不再使用系统确认弹窗。
- Core SSE 状态流，桌面与 Web 可自动更新 Task 和活跃 Attempt 状态。
- 默认关闭的独立 LAN Listener；本机显式开启后，远端浏览器必须用 8 位短时码换取 HttpOnly、SameSite 会话。
- Desktop 为每次 App 会话分配独占 loopback 端口，并区分开发目录与 `app.asar`/unpacked 运行资源。
- Desktop 单实例与托盘后台：关闭工作台窗口不会终止 Core，托盘可重新打开；Core 异常退出会有限次退避重启。真实 Windows 长任务不中断与恢复仍待验收。
- Icepak 插件 Manifest、stdio JSON 协议、轻量安装识别与显式独立会话启动探测（`LAUNCHABLE` 不等于求解许可证可用）。
- 从旧 Windows Worker 抽取的 AEDT 工程检查、能力配置校验、Baseline/风扇求解、温度指标和收敛证据逻辑。
- Run/Attempt 后台执行、输入快照、heartbeat、取消以及结果 Artifact 关联。
- Windows `taskkill /T /F` 进程树回收边界，用于取消 PyAEDT/AEDT、停止 DSH 和退出 Desktop。
- 失败/取消 Run 的显式重试：复用不可变输入 Artifact，每个 Run 最多保留 3 次 Attempt。
- 基于校验、收敛、最高温度目标的确定性热判定，以及独立的结果审批记录。
- 完整建单入口：人工填写或载入 DSH Agent 整理的 Task 草稿，填写散热需求、客户/项目、工况、监测点、最高温度目标和调优边界；可上传单个 `.aedt`，也可在仅有 CAD 时先归档 STEP、IGES、Parasolid 或 ACIS 中性几何。上传文件限 2 GiB，原件保留在本地 Artifact Store；当前不处理独立 `.aedb`、CAD 装配依赖文件，STEP/STP 已新增 App 内导入、材料/热源/工况配置、稳态自然对流建模、读回与网格验证及 Baseline 接入；当前本地替身和界面测试已通过，真实 Windows Icepak 验收待完成。其他 CAD 格式仍仅归档。详见 [CAD 建模实现与验收](./docs/CAD_MODEL_PREPARATION_IMPLEMENTATION.md)。
- 新建任务位于独立页面，不在首页内嵌表单。任务列表进入 Task 详情：结构化展示需求、模型能力、保存时的优化策略初筛、人工选定方案和补充约束、每轮 Icepak 求解的最高温度与证据、状态事件。专家可在任务时间线追加署名记录，记录不会自动触发求解；可通过参数计划与动态脚本持续修改，后续方案以关联任务保留版本与证据。
- App 默认工作空间为数据根目录下的 `workspace/`，DSH Agent 会话以此为工作目录；每个 Task 独占 `workspace/tasks/<Task ID>/`，输入模型、对话附件、求解过程和报告在其子目录中。DSH 对话建单会自动归档最近一条用户消息上传的文件；唯一可识别的 `.aedt` / CAD 文件会绑定任务，继续进行真实能力检查；可由 Agent 基于已有需求确认计划并推进。工作目录详情见 [Task 工作台设计](./docs/TASK_WORKSPACE_DESIGN.md)。
- `.aedt` 上传后需显式运行模型能力检查：在独立副本中检查设计与 Setup，并只读导出模型可操作参数清单（变量、对象材料、边界、风扇和 Setup），可在建单、任务详情及插件设置页查看并下载 JSON。清单中的发现项不代表已验证可修改。发现曲线型原生 Fan 时，再实际执行不求解的 +10% 风扇写入／读回验证，并显示全部目标风扇。只有检查通过才能确认求解；未验证的风扇不得预授权自动候选。其余优化 Skill 仍显示为需对象映射、不可用或仅客户建议。
- 由用户批准的单次风扇候选求解：复用 Baseline 已求解工程和指标，完成逐 Monitor 对比后再次复核。建单时可明确预授权“Baseline FAIL 时自动尝试风扇 +10%”，最多一轮候选；未授权时仍需运行后人工批准。
- Baseline 参数目录、结构/工况分类、不可变修改版本、保存重开读回验证、版本比较和求解回链已接入；首次 FAIL 结构候选保留 Candidate 对比；后续结构修改、PASS/已完成任务与工况变更创建关联新基准，参数目录默认基于最新成功求解工程。导入 CAD 的自动参数化尚未实现。
- 随 App 提供的本地 DSH Agent Host、持久会话工作区和散热专用 preset。
- “设置 → Icepak 插件”进入时自动依次识别本机 AEDT/PyAEDT、验证独立会话可启动、用安装包内置 `Project1.aedt` 的副本检查工程；可手动重新探测。该自检不求解、不证明许可证可用；指定客户工程检查与真实求解是独立操作，可由 App 或 Agent 发起。
- Token 保护的 Thermal Tools Bridge，以及任务、Icepak 探测和工程检查工具。
- 六条初始散热优化策略 Skill（导热贴、鳍片、热管/VC、风扇、系统风口、铝改铜）；可在“技能”页新建、修改并保留版本，也可明确要求 DSH Agent 通过对话创建或修改。新建任务与 Agent 均可按需求预筛候选，匹配依据和未验证状态保存到任务快照。系统风口仅为客户建议，所有预期降温幅度均为经验估计。
- 以完成任务证据为来源的可执行流程 Skill 草稿、审核记录、版本记录和 DSH `SKILL.md` 发布/撤回；内置策略不能直接发起 Skill Run 或跳过求解确认。
- Skill Run、步骤证据与失败统计；启用 Skill 可先完成环境/工程检查再创建 Task，连续 3 次失败自动撤回并进入 `NEEDS_REPAIR`。
- 独立 ReportLab PDF 插件：仅对已完成且结果已接受的任务生成双语审计报告，并把报告作为 `REPORT` Artifact 关联到选中的 Attempt。App 和已配对的内网 Web 均可查看。
- 每台 App 的持久 Ed25519 节点身份；Core 强制绑定新任务 Owner 并迁移旧 `local-node` 任务。“节点”页可在线下核对公钥后手动登记或撤销信任。SQLite 使用带 epoch 的单活租约和过期栅栏；远程接单默认关闭，用户可显式派单或授权持久自动队列。模拟双/三 App 已验证加密输入传输、真实插件端口上的受管远程 Baseline、结果同步、人工审批 Gate 与租约撤销后改派；真实 Windows 双机仍未验收。
- 用户显式开启 LAN 发布时启动签名 UDP 组播发现（`239.255.43.12:43112`）；未知节点只显示候选，匹配本机信任公钥的节点才更新能力心跳。轻量 Icepak 探测保持保守；显式授权的真实求解成功后才能短时发布按 AEDT 版本限定的 `READY`，磁盘余量也随签名心跳发布。
- 已登记的两台 App 可通过签名挑战应答相互验证公钥身份；该 HTTP 握手只交换身份元数据，不构成加密任务通道，也不会触发自动派单。
- 在此基础上，双方可建立签名临时密钥的短时应用层加密会话；加密通道承载租约续期、Offer、分块输入/结果和状态回执，Artifact 均校验 SHA。浏览器 LAN Web 仍是 HTTP，只宜用于可信内网。

节点私钥保存在 App 数据目录 `identity/node-key.json`（非 Windows 系统权限为 `0600`），公钥指纹同时锚定在 SQLite。备份 App 数据时必须连同私钥一起备份；若密钥丢失或与数据库不一致，Core 会拒绝以新身份接管旧任务。

当前还没有完成 Windows 真实 AEDT 与双机回归验收、基于仿真证据的通用候选策略排序、可执行流程 Skill 的对话式修订和安装包验收。当前策略 Skill 的关键词预筛不是物理诊断结论。自动派单需要用户单独授权，且仅选择已信任、近期 `READY`、版本/容量匹配的节点；模拟通过不等于生产可用。

Windows 安装包构建配置和隔离资源预检已加入；正式构建仍需在 Windows x64 主机准备内置 Node `22.22.x` 或兼容更新版，以及带 PyAEDT、ReportLab、pypdf 的 Python 运行时。预检和插件启动均不依赖用户的 `PYTHONPATH`；Desktop 打包后若缺少内置运行时会拒绝启动。当前已有 macOS 跨平台试包可供 Windows 手动安装测试，但尚未通过 Windows 运行验收。用户已确认 `assets/icepak/Project1.aedt` 可作为公开测试工程随源码提交，并会打入 App 安装包用于环境自检；客户任务仍须上传并检查自己的模型。

## 本地运行

要求 Node.js `^22.19.0` 或 `>=24`、pnpm 11、Python 3 和 uv（安装报告插件依赖及执行其测试）。DSH CLI 使用 `import.meta.main`，Node 22.13 会静默跳过入口，因此不能作为运行环境。

```sh
pnpm install
uv sync --project plugins/report-reportlab
pnpm test
pnpm dev:core
```

桌面开发使用 `pnpm dev:desktop`。启动脚本会将当前独立 Node 路径传给 DSH，避免其原生依赖运行在 Electron 内嵌 Node 中；需要覆盖时可设置 `THERMAL_AGENT_NODE_BIN`。此脚本仅用于开发，Windows 安装包仍使用随包分发的 `node/node.exe`。

Core 默认只监听 `127.0.0.1:43110`，数据默认保存在当前目录的 `.thermal-agent/`。可通过以下环境变量覆盖：

```text
THERMAL_AGENT_HOME
THERMAL_AGENT_HOST
THERMAL_AGENT_PORT
THERMAL_AGENT_DSH_CLI
THERMAL_AGENT_NODE_BIN
THERMAL_AGENT_DSH_PLUGIN
THERMAL_REPORT_PLUGIN_ROOT
THERMAL_REPORT_PYTHON
REPORT_FONT_PATH
```

局域网绑定不会默认开启。在本机“设置 → 局域网发布”显式开启后，配对页可访问，但浏览器 API 与 SSE 必须先完成短时码配对；管理 Listener 和查看配对码仍只允许本机。签名发现只发送公开身份与能力元数据，不传工程或任务。可信节点可在授权后接收自动队列，受租约保护地求解并同步结果；当前 Web 仍为受信任内网 HTTP 模式，不应暴露到公网或不可信 Wi-Fi。

在 Windows Icepak 开发机上，可进入“设置 → Icepak 插件”，填写本机 `.aedt` 路径执行工程检查或风扇动作验证。正式建单请从“任务 → 新建任务”填写需求并上传模型：CAD 先形成草稿，STEP/STP 可从任务详情进入“CAD 转换与基础热模型”，完成配置、生成、验证后选择 Baseline 输入；`.aedt` 需先检查工程能力，显示每条策略的可执行性与风扇目标，再由用户选择方案并确认。可选择立即启动本机 Baseline，或稍后从任务列表启动。模型以 SHA-256 保存，求解始终在副本上进行。若明确勾选自动风扇二次仿真，且 Baseline 收敛但未达目标，Core 只会自动尝试一次 +10% 风扇参数候选；其他策略目前仅建议，不能自动改模。最终结果仍进入人工复核，用户接受证据后才会完成，拒绝则升级人工处理。

“Agent”页面嵌入本机 DSH 对话。用户给出目标与工程输入后，DSH 自主完成任务整理、模型检查、配置、CAD 导入、工程生成与验证、插件修复、计划确认、Baseline、参数迭代及报告；无需逐个页面按钮确认。缺少无法推断的材料、功率、工况、目标或边界时才询问。App 保留手动操作、状态和工程证据展示，Core 保留工程身份、版本、所有权、进程锁、参数范围和真实验收检查。DSH 可通过 agent.models、agent.model、agent.select-model 读取和切换已配置的大模型及推理强度，下次请求生效；新供应商账号、API 密钥和预设由“DSH 原生设置”配置；局域网 Web 不开放 DSH 对话或操作桥。

DSH 的统一入口为 `thermal_app_operations`（查询操作与参数）、`thermal_app_execute`（执行）、`thermal_app_state`（读取持久化结果）、`thermal_app_watch`（等待已有作业）及 `thermal_app_cancel_watch`（停止续跑等待）。操作目录由 `apps/core/src/app-operation-catalog.ts` 定义，调用现有 App API 业务处理器，覆盖任务、CAD、建模、修复、求解、参数、脚本、迭代、插件设置、报告、Skill、节点、调度和 DSH 运行时管理。例如：

```json
{"operation":"model.inspect","requestId":"cad-import-20261124-01","params":{"taskId":"任务 UUID"},"body":{"version":"2024.2","healing":false},"objective":"按已有材料和工况建立热模型并完成 Baseline"}
```

操作请求 ID 与输入摘要会先落盘；同会话同请求重复调用返回原记录，不重复执行，修改输入必须换请求 ID。长命令及返回的工程作业会自动登记等待，Core 在本机等待其终态，结束后以稳定事件 ID 唤醒原 DSH 会话，等待期间不反复请求模型。`state=succeeded` 表示 API 命令完成，不等同于工程验证或求解通过；DSH 仍须读取实际作业与产物。App 重启时不重放结果不确定的命令，而是通知 Agent 核对现场状态；已登记的作业等待会恢复。任务取消会撤销关联等待，已归档会话不会自动恢复。停止等待本身不终止 AEDT，停止工程需调用对应取消操作。

工程文件换模使用 `task.replace-model`：传入已上传模型的 SHA-256 与当前任务版本；草稿替换绑定，已开始的任务派生关联新草稿。旧工程、作业与证据保留，旧模型的验证、配置绑定和计划确认不再应用到新模型。CAD 换模后必须重新导入、生成和验证；`.aedt` 换模后重新检查能力。已有任务取消会中止关联求解、参数验证、脚本和迭代，并撤销自动续跑。

发布的工作流 Skill 采用自主执行约定；升级启动时重新生成已启用 Skill 的指令文件，迁移 App 旧版要求逐步人工点击的固定文案，原审核定义与工程证据保持不变。`tests/app-operation-coverage.test.mjs` 从真实 Core 和动态脚本路由核对公开业务路径及动作是否可由 DSH 发现；DSH 原生模型选择与完整工具执行链另有独立检查。节点私有通信协议与 SSE 状态流由宿主提供，不作为业务命令直接调用。

操作与等待记录保存在数据目录 `agent-operations/operations.json`；下载产物写入 `workspace/agent-downloads/`。本机可通过 `GET /api/app-operations` 查询目录，通过 `GET /api/agent/operations` 查看执行摘要。旧失败作业环境不一致时，`repair.preflight` 返回新旧身份、差异和恢复操作路径；Agent 应按 repair.preflight.resolution 的依赖顺序恢复策略和环境，再重新导入；通过 model.rebase-spec 从原作业冻结配置恢复材料、功率与工况，生成并验证。迁移只保留唯一且几何一致的实体对应，遇到变化由 Agent 检查；已有输入不重复询问。不能仅反复重试沿用旧身份的验证，也不能删除几何或版本检查。本地测试覆盖公共业务入口的完整建模到求解链路、幂等、取消、重启与续跑传输；这些测试中的工程执行使用替身，真实 Windows AEDT 自主闭环仍需实机验收。

完成任务只有在存在成功 Attempt，且输入工程、求解工程和结构化结果 Artifact 齐全时，才能沉淀为 Skill 草稿。草稿不会自动进入 DSH；通过 App 或 Agent 审核启用后才发布到本机工作区，停用会撤回发布文件。

已完成且结果已接受的任务可从“任务”页面生成/查看 PDF。报告分开呈现执行状态、热判定与审批状态，列出 Run/Attempt、温度与收敛证据、任务事件及 Artifact SHA-256；报告本身也会进入 Artifact Store。报告是证据归档，不是工程签字。Windows 运行时需附带 ReportLab/PyPDF 与可嵌入的 CJK 字体（可用 `REPORT_FONT_PATH` 指定）。

## 目录

```text
apps/core/                 本地业务 API 与后台协调入口
apps/desktop/              Electron 桌面进程
apps/web/                  App 与局域网 Web 共用界面
packages/contracts/        跨进程和跨节点契约
packages/domain/           Task 状态机和领域规则
packages/sqlite-store/     SQLite migration 与 Repository
packages/artifact-store/   本地内容寻址文件存储
plugins/icepak-pyaedt/     独立 Python Icepak 插件
plugins/report-reportlab/  独立 Python PDF 报告插件
plugins/dsh-thermal/       DSH 散热工具插件
docs/adr/                  架构决策记录
tests/                     跨包集成测试
```
