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

本次安装包由 macOS 交叉构建；Windows 原生启动、覆盖安装与 Icepak 模拟仍需在 Windows 上验证。

## Windows 诊断

在 PowerShell 中替换实际安装目录后执行：

```powershell
$r = "$env:LOCALAPPDATA\Programs\Thermal Agent\resources"
& "$r\node\node.exe" "$r\runtime-checks\diagnose-dsh-startup.mjs" --resources "$r" --output "$HOME\Desktop\dsh-startup-report.json"
```

诊断只检查全新 Profile 的启动与 Thermal 会话接口，不代表已有配置迁移、模型请求或 Icepak 验证通过。
