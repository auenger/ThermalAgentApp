# 可视化工作台日常流程记录

日期：2026-10-30。实际使用真实 STEP、OCCT WASM 与明确标识的 `TEST_DOUBLE` Icepak 服务。此记录不代表 Windows / Icepak 验收。

共运行两次，第二次是对首次浏览器自动滚动超时的合理重试。前半段通过：CAD 预览和导入、两个部件显式对应、CPU 材料/10 W/监测确认、散热器材料/监测确认、批量角色清理功率、批量材料不自动确认、撤销恢复，以及全部 10 项全局确认。

两次均在回到顶部点击“保存配置草稿”时遇到 ego-browser 自动可见性滚动失败。第二次已将动作超时从 3 秒调为 15 秒；实际 DOM 中按钮可用，位置为视口上方 `top=-415.5px`，全局确认框全部勾选，保存动作尚未触发。观察到自动滚动经过 CAD 画布会放大模型，因而没有据此判定保存业务或查看器几何错误。

脚本随后加入仅针对该可见性错误的 DOM `scrollIntoView` 回退，然后仍通过正常浏览器 `click` 操作按钮；新增代码只做语法检查，没有第三次重跑完整前半段。保存/刷新/生成/验证/激活/Baseline 由主代理在已有 p2 fixture 继续，不能将此处前半段结果当作完整链路通过。

续跑结果已完成：原有 p2 测试任务走通保存、刷新恢复、并发草稿冲突比较、生成、验证、激活和 Baseline，最终进入 `WAITING_FOR_APPROVAL`。这是分段浏览器走查通过，不是上述两次完整脚本通过。证据见 [生成与显示上下文](workbench-engineering-context.TEST_DOUBLE.json)、[Baseline 记录](workbench-baseline.TEST_DOUBLE.json) 和 [最终界面](workbench-final.png)。真实 Windows/Icepak 仍待用户验收。

脚本现在要求显式 `EGO_TASK_SPACE`，不会硬编码或自动新建任务空间；结束时只将自身 p1 导航空页以释放连接，再关闭隔离 Core，不操作 p2。

- [结构化结果与精确 locator](workbench-smoke-partial.json)
- [单件及批量配置截图](workbench-single-batch.png)
- [保存可见性阻碍截图](workbench-save-visibility.png)
- [失败时完整页面快照](workbench-save-visibility.txt)

本次实际构建的 `apps/web/dist/index.html` 修改时间为 `2026-10-30T03:20:47.990Z`，晚于对应 Workspace、CadStepViewer 与 useCadVisualState 源文件。后续安装包构建可能更新产物，本记录仅对应本次浏览器运行。
