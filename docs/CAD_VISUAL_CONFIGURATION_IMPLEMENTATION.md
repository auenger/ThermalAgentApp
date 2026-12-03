# CAD 可视化配置：实现与交付记录

日期：2026-10-30。依据 [实施方案](CAD_VISUAL_CONFIGURATION_IMPLEMENTATION_PLAN.md)。本地实现、定向检查与 Windows 实机结果分开记录；Windows 工程验收由用户运行试包后回传，目前仍待执行。

## 已实现的使用流程

导入 STEP 后进入部件列表、三维模型与属性面板。用户可以从 Icepak 实体列表直接配置，也可以先人工确认显示部件对应，再从模型选中实体填写材料、功率和中心监测。未对应的显示部件不会继承上一个实体的编辑目标。

- 单选、多选复选框、批量角色／材料／监测、每个热源的明确功率及合计。
- 待完善筛选、下一待完善部件、问题定位、参数撤销／重做；表格与属性面板共用草稿。
- 环境与求解设置单独展开，高级设置保留显式核对，不自动确认默认值。
- CAD 文件层级与用户模块分组；展开、轴向展开、透明、剖切、隐藏、隔离和恢复装配。
- 按角色、材料、配置状态着色，显示功率与中心监测示意。
- 保存状态、热参数版本冲突比较、保留本页修改或明确采用已保存版本。
- 工具栏在配置过程中保持可见；每个导入版本保留独立草稿，当前版本不能被重复载入重置。热参数按内容比较，刷新后不会因 JSON 字段顺序不同误报未保存。
- 对应、分组和视角独立保存；切换任务前同步暂存未保存设置，返回时按身份恢复；失败可保留编辑重试。
- 生成前等待所需视觉状态保存，再保存热参数并冻结工程输入。显示上下文作为辅助追溯产物，不改变物理配置摘要。

显示展开只修改场景物体的显示位移，原始 CAD、网格顶点及求解装配位置保持原值。隐藏不代表排除计算；中心监测示意不是全模型最高温度或求解结果。

## 主要源码入口

| 范围 | 文件 |
| --- | --- |
| 工作台、工况、选择与生成编排 | `apps/web/src/ModelPreparationWorkspace.tsx` |
| 单件／批量编辑与统一草稿 | `apps/web/src/cad-viewer/CadObjectProperties.tsx`、`useThermalDraft.ts` |
| 显示加载、部件导航与人工对应 | `apps/web/src/cad-viewer/CadStepViewer.tsx` |
| 显示效果、相机、拾取与资源释放 | `apps/web/src/cad-viewer/CadViewport.tsx`、`display-geometry.ts` |
| 层级、实例身份与场景摘要 | `apps/web/src/cad-viewer/display-scene.ts`、`step.worker.ts`、`types.ts` |
| 视觉草稿保存队列与恢复 | `apps/web/src/cad-viewer/useCadVisualState.ts`、`visual-state-draft.ts` |
| 契约与问题定位 | `packages/contracts/src/cad-visual-state.ts`、`model-preparation.ts` |
| 保存、历史版本与 API | `packages/sqlite-store/src/cad-visual-state.ts`、`apps/core/src/cad-visual-state.ts`、`server.ts` |
| 生成记录的辅助显示上下文 | `apps/core/src/model-preparations.ts`，产物角色 `CAD_VISUAL_CONTEXT` |

SQLite 记录独立视觉状态历史，迁移编号为 17。没有视觉记录的旧任务继续使用既有热参数流程。部件对应仍为人工确认的一对一关系；同源、Solid、mm 和范围检查是拒绝错误对应的条件，不是独立几何证明。

## 本地验证

没有运行全量测试或扩展无关边界场景。

| 检查 | 结果与覆盖 |
| --- | --- |
| `pnpm build` | 通过；Core 与 Web 类型检查、生产构建；现有大 JS chunk 提示仍存在 |
| `node --test tests/cad-display-scene.test.mjs tests/cad-visual-state.test.mjs` | 5 项通过：真实 STEP／重复实例、保存恢复、冲突／失效、生成时显示快照 |
| `node --test tests/cad-visual-draft.test.mjs` | 4 项通过：离页暂存、直接 flush、失败重试、快速切回共用保存队列、相机不被回执覆盖、旧基础版本恢复处理 |
| `node --test --test-name-pattern='missing confirmations\|incomplete engineering drafts' tests/model-preparations.test.mjs` | 2 项通过：同名实体问题按 objectKey 定位、未填数值及工程确认校验 |
| 浏览器正常操作 | 分段走通：真实 STEP、双部件对应、单件与批量编辑／撤销、分组切换恢复、多选取消导出、显示变换不改热参数、保存刷新、冲突比较恢复、生成／验证／激活／Baseline；求解器为 `TEST_DOUBLE` |
| 当前工作台关闭／重开 | 一次正常循环通过：关闭后无活动画布、Worker、待执行 RAF、CAD ResizeObserver 或画布监听器，所有已创建 WebGL context 均已丢失；重开恢复一个活动视图。关闭预览后仍可选择 CPU 编辑参数；资源 API 余额和测量范围见 M0 记录第 6 节 |
| Windows 交叉安装包 | 构建通过，资源检查通过；9 个 Web 文件及关键 Core／契约／存储编译文件逐一与包内字节核对一致；Windows 执行未验证 |

浏览器证据：[最终配置界面](validation/cad-visual/workbench-final.png)、[显示与恢复检查](validation/cad-visual/workbench-display-checks.json)、[生成时辅助上下文](validation/cad-visual/workbench-engineering-context.TEST_DOUBLE.json)、[Baseline 记录](validation/cad-visual/workbench-baseline.TEST_DOUBLE.json)。Baseline 进入 `WAITING_FOR_APPROVAL`，没有自动代替用户接受结果。替身返回的温度仅用于流程验证。

原 smoke 脚本的自动滚动经过 CAD 画布时两次未能定位保存按钮，前半记录见 [浏览器检查说明](validation/cad-visual/WORKBENCH_SMOKE.md)。随后在现有测试任务中继续完成保存及工程流程，使用明确滚动再点击；脚本也补了仅针对可见性失败的回退。没有将这两次原脚本运行写成完整自动化通过，也没有重跑无关测试。

查看器选型实验见 [M0 决策记录](CAD_VIEWER_SELECTION.md)。本次保留 Three.js 0.186.1 + OCCT 0.0.23，不引入第二套生产查看器；小样本实验不作为性能排名。

当前 React 工作台的关闭／重开记录已补充为 [生命周期观测](validation/cad-visual/workbench-lifecycle.json)，与选型原型分开归档。仅增加定向资源观测，没有更改生产代码、重跑工程流程或重新构建安装包。

面向使用者的 [HTML 更新说明](CAD_VISUAL_UPDATE_2026-10-30.html) 内嵌实际 CAD 截图，支持功能图示切换、区域高亮和原图放大；文件可离线打开，副本位于 Windows 试包目录。它说明功能与验收范围，不作为真实 Icepak 结果证据。

## Windows 交付与待完成项

用户已确认自行在 Windows 运行试包。按 [Windows 实机验收指南](CAD_VISUAL_WINDOWS_ACCEPTANCE.md) 完成真实 STEP 部件对应核对、工程生成、保存重开读回、网格验证与 Baseline，并记录实际环境和本次包身份。

安装包：`release-cross/cad-preview/Thermal-Agent-0.1.0-CAD-Preview-Windows-x64.exe`，274,619,609 字节（约 262 MiB）。App 为 0.1.0 CAD Preview，随包 Icepak 插件为 0.3.8。构建自当前未提交工作区；基准提交不是完整源码身份，实际交付以包摘要为准。完整身份见 [构建记录](validation/cad-visual/windows-preview-build.json)。

```text
SHA-256 2829d5f406651e04818814bb22f4649154e1481d9ad46144ec9d1f34d93a1d6a
```

仍待实机确认：Windows 安装启动、实际 GPU 交互与性能、原客户 17 Solid STEP 的对应关系、0.3.8 插件写入读回与真实求解结果。macOS 的浏览器使用真实 STEP 与明确标记的求解器替身，不能证明这些工程验收项通过。
