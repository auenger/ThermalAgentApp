# Windows 独立开发工程包（2026-11-18）

此包是当前工作目录的完整开发快照，包含未提交改动；不只是核心模块。包括 Desktop、Web、Core、共享包、插件、测试、锁文件、构建脚本、示例资源，以及 Windows x64 Node、Python 和 pnpm。可解压到新目录继续开发，不依赖原 macOS 路径。

## 从新目录运行

推荐解压到较短的本地路径，例如 C:\dev\ThermalAgentApp。使用 Windows x64 PowerShell：

```powershell
cd C:\dev\ThermalAgentApp
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-development.ps1 Install
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-development.ps1 Test
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-development.ps1 Dev
# 退出开发窗口后生成正式 Windows 安装包
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows-development.ps1 Package
```

脚本只为当前进程设置内置 Node/Python 路径。Install 使用内置 pnpm 和锁文件安装 Windows 依赖；首次安装和 Electron/NSIS 构建工具下载需要网络。这不是完全离线的构建包。若某个原生模块需要从源码编译，按安装报错安装 Visual Studio Build Tools C++ 工具链。

Package 调用 pnpm package:win，执行 Windows Node/Python 隔离预检和打包后完整性检查。输出位于 release\Thermal-Agent-0.1.1-Windows-x64.exe。先执行 Install，不能直接复制 macOS node_modules。修改代码后可使用 Build、Test、Dev、Package。

## 资源与边界

- 自带 Python 的 PyAEDT、ReportLab、pypdf 依赖与 venv/ensurepip 资源；仍须在 Windows 验证导入与原生模块。
- 实际热仿真需要在该 Windows 机器安装兼容 AEDT/Icepak，并配置可用许可证；工程包不包含 AEDT。
- 不包含原开发机 node_modules、.git、构建缓存、用户任务数据库、登录令牌和客户工作目录。应用首次启动的数据与设置需重新配置。
- 打包版本仍为 0.1.1，以归档日期、文件清单及 SHA256 区分本轮；不是自动更新版本发布。
- 安装包是 macOS 交叉构建测试包，资源校验与 Windows 实机验收是两件事。尚未在独立 Windows 上执行此交接流程。
- 源码文件清单和 SHA256 位于 SOURCE-MANIFEST.json；文件内容来自当前工作区，而非仅来自 HEAD 提交。
