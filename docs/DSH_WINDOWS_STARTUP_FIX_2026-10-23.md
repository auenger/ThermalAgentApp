# Windows DSH 启动修复（2026-10-23）

Windows 日志显示 DSH 因 `ERR_MODULE_NOT_FOUND` 退出，42 个插件导入失败，35 个插件等待服务。旧打包产物中可复现依赖缺失；日志没有证明安装目录中的空格是本次故障原因。

## 修复

- 将 `@deepseek-ai/dsh-scope`、`dsh-deepseek-account`、`dsh-ptc-runtime`、`dsh-llm-deepseek`（均为 0.2.1-rc.2）以及 `@szmarczak/http-timer` 4.0.6 显式纳入生产依赖。
- 打包后扫描实际产物的 dependencies 与必需 peerDependencies，禁止借用产物外的项目依赖。可选依赖及纯类型声明不作为运行时缺失处理。
- Windows 原生打包验收增加真实 Web Profile 启动与 Thermal 会话接口探测。
- 安装目录 `resources/runtime-checks/diagnose-dsh-startup.mjs` 提供启动诊断，使用临时 Profile，不修改现有用户配置。
- 继续排除 macOS 和语音依赖。

## 验证

构建通过；14 项相关回归测试通过，包括真实本机 DSH Profile 启动及会话操作。新的依赖检查能拒绝旧版缺失依赖的产物。新版实际产物扫描 564 个包，未发现必需运行依赖缺失；5 个修复模块的入口文件均存在。

安装包由 macOS 交叉构建。2026-10-23，用户确认 r2 在 Windows 实机已正确启动，原启动阻断已解决。Icepak 模拟及完整升级回归不在本次启动确认范围内。

## Windows 诊断

在 PowerShell 中替换实际安装目录后执行：

```powershell
$r = "$env:LOCALAPPDATA\Programs\Thermal Agent\resources"
& "$r\node\node.exe" "$r\runtime-checks\diagnose-dsh-startup.mjs" --resources "$r" --output "$HOME\Desktop\dsh-startup-report.json"
```

诊断只检查全新 Profile 的启动与 Thermal 会话接口，不代表已有配置迁移、模型请求或 Icepak 验证通过。

## r2：旧配置 Junction 备份修复

用户提供的更新日志显示，r1 在 Windows 的全新 Profile 启动和 Thermal 会话接口探测已通过。但 App 启动旧配置时，`backupBundledProfile()` 复制 `profiles/node_modules/@agentclientprotocol/sdk` Junction，触发 EPERM 并阻断启动。这是另一处故障，不能通过补依赖或重装 r1 解决。

r2 的备份与升级配置复制共用过滤规则：跳过共享的 `profiles/node_modules` 自动生成层，不遍历、不重新创建其中的 Junction。保留 Profile 配置、用户安装在各 Profile 下的插件、环境配置、存储和会话文件。失败时清理本次未完成的复制，备份完成前不记录版本成功。

测试覆盖目录链接（Windows 上使用 Junction）、备份内容、恢复内容、候选版本配置复制；真实 DSH 集成测试从备份恢复后重新启动并检查原会话与工作区标识仍在。上述自动化测试运行环境为 macOS；r2 的 Windows 实机启动结果已由用户确认，见下方验收记录。

新 Windows 日志还包含可选 otel/遥测插件告警，但整体启动探测为 passed；该告警不属于本次 EPERM 阻断，r2 未修改遥测实现。


## Windows 实机验收记录（2026-10-23）

**状态：启动故障已修复，用户实机确认通过。** 用户反馈：“OK 了 正确修复启动了”。

- 验证版本：`release-cross/dsh-startup-fix-20261023-r2/Thermal-Agent-0.1.0-Windows-x64.exe`。
- Junction 修复提交：`a45c8e40e23ec9a517b4ee2703d305561fcd9527`。
- 前置依赖补齐提交：`c3e13ec36722262efd73d424f2a44ab9b453765d`。
- 安装包 SHA256：`9836e30309971deb40b4ad52272085a8413d9b094ca42eba90162eaeef5006ca`。
- 确认范围：本轮 Windows App / DSH 启动故障修复成功。历史会话完整性、Icepak 模拟、完整升级/回滚流程和遥测告警消除未获本轮实机反馈确认。

后续 DSH 升级应同时保留产物依赖完整性检查与旧 Profile 备份/恢复回归；全新 Profile 启动成功不能替代旧配置启动验证。共享生成目录 `profiles/node_modules` 不作为需要备份的用户数据。
