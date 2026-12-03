# Task 工作流与失败诊断优化

本轮保留原有 Fluent 组件、CAD 配置草稿和验证约束。

- Task 页提供任务概览、模型与配置、仿真运行、结果与报告、记录与诊断五个入口。
- 首屏显示实际建模作业阶段与下一步入口；分区切换保留已挂载的编辑器状态。
- 工程脚本收纳到诊断分区的高级操作；运行记录可跳转证据下载。
- 热源、监测及局部网格绑定统一解析名称或整数实体 ID。未知 ID、布尔值及错误绑定仍拒绝。
- 插件在求解异常、关闭 AEDT 前尝试读取 Desktop 消息，保存 failure.json；采集异常不覆盖原始错误。
- 核心对 Baseline 和 Candidate 失败保存 execution-failure.json，并归档输出目录中的 json/log/out/err/txt/acf 文件，供现有证据下载接口使用。
- 归档不跟随符号链接，限制深度 5、文件数 100、总量 32 MiB；不打包大型二进制场数据。完整工作目录仍供实机诊断。

入口检查：直接 AEDT 导入在 READY 转换前已有能力与版本检查；CAD simulationInput 仍需不可变 VERIFIED 工程。本轮未放宽门禁，也未将能力检查描述为真实网格通过。

验证：69 项 Python 插件测试通过；21 项核心执行/模型准备测试通过；TypeScript 与 Web 生产构建通过。浏览器已逐一切换五个分区，并检查 390px 视口无横向溢出。浏览器测试使用模拟求解器的独立 CAD 任务，不代表 Windows AEDT 求解成功。

Windows 验收：用交接包 rev1 重新验证，确认通过 ID 读回后进入几何/网格阶段；求解失败时检查 LOG 下载包含 failure.json 与 Desktop 消息。若消息不可读取，检查 messageCaptureError。再完成真实网格与 Baseline 求解，记录温度和收敛证据。
