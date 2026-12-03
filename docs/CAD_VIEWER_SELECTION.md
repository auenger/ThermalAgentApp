# CAD 可视化配置：M0 查看器决策

日期：2026-10-30。决策：首版扩展已有 **Three.js 0.186.1 + occt-import-js 0.0.23**。不向生产依赖添加 three-cad-viewer，不在产品中维护两套查看器。

本记录补充 [实现计划](CAD_VISUAL_CONFIGURATION_IMPLEMENTATION_PLAN.md) 的 M0。实验范围是同源 STEP、导入数据和基础查看能力的隔离验证，不代表全部 M0 性能门槛或 Windows 验收已经完成。用户要求优先完成可操作的配置界面，因此未扩展成全面候选库评测。

## 1. 为什么保留现有实现

本期核心是“点中实体就能配置、批量修改更方便、刷新后不丢失对应”。现有 Three.js 已有 React 入口、STEP Worker、选中高亮、实体对应和表格编辑链路，扩展这些能力能直接服务该目标。

`three-cad-viewer@5.1.3` 的两个样本确实渲染成功，透明、爆炸和剖切接口可调用，修正适配后重复件也能独立隐藏。它有适用价值，但不是可以直接替换现有组件的 STEP 查看器：仍需 OCCT 离散数据适配、名称与对象身份转换、宿主选择事件适配，以及内置 Tree / Clip / Material / Studio 工具界面的裁剪。发布包另含 Three.js 0.184.0，与本项目 0.186.1 不同。此次收益不足以抵消迁移与维护成本。

这不是“候选不支持重复件”或“现有查看器性能更好”的结论。前者通过正确适配可以实现，后者没有通过受控性能测量证明。

## 2. 样本与版本

| 项目 | 固定值 |
| --- | --- |
| 现有渲染依赖 | `three@0.186.1` |
| 共用 STEP 导入器 | `occt-import-js@0.0.23` |
| 候选 | npm 发布包 `three-cad-viewer@5.1.3`，MIT |
| 候选声明依赖 | `three@0.184.0`、`n8ao@1.10.1`、`postprocessing@6.39.0` |
| 候选压缩 ESM 文件 | 1,447,802 字节，包含库代码与打包依赖；不是网络压缩后传输体积 |
| 执行环境 | macOS / Chrome 156，浏览器完整 user-agent 见证据 JSON |
| 合成 STEP 生成工具 | Python 3.11，`cadquery-ocp==8.0.1.1.0`；仅实验工具依赖 |
| 离散参数 | `millimeter`、`bounding_box_ratio`、linearDeflection `0.001`、angularDeflection `0.5` |

| STEP | 字节 | 导入网格 | 三角形 | 输出包围盒 mm |
| --- | ---: | ---: | ---: | --- |
| 仓库 `assets/cad/reference-natural-convection.step` | 129,241 | 2 | 120 | `[0,0,0] → [30,30,20]` |
| 合成 `docs/validation/cad-visual/nested-repeated.step` | 34,530 | 3 | 36 | `[0,0,0] → [45,25,4]` |

源文件 SHA-256：

```text
reference-natural-convection.step
b3c9192d7e683951610ee6c1a9f0d827f0494e16c84726896939c41cc9dd6d29

nested-repeated.step
2db0d8eb803ab2c8c974a78f297ee60da21a7111d62a28f7b255ae030fe1ea3d
```

参考样本包含 CPU 与 HeatSink。合成样本包含 `ThermalAssembly → BasePlate / ChipModule`，ChipModule 中为同一芯片几何的两个实例。基板为 45 × 25 × 2 mm；两个 10 × 10 × 2 mm 芯片位于 `(5,5,2)` 和 `(25,5,2)`。

实际 OCCT 输出保留模块层级，两个芯片的网格名均为 `RepeatedChip`，实例名 `Chip_A/Chip_B` 未独立保留。位置已经体现在网格顶点中。宿主应保存显示出现位置身份，不能靠名称区分实例，也不能再次叠加原装配位移。样本生成器会在 STEP 头写入创建时间；重新生成的字节摘要可能变化，回归应使用本次已提交样本。

## 3. 实测结果与适配发现

实验只从 `127.0.0.1` 加载 JS、CSS 与样本，不使用 CDN。两种查看器获得同一份 OCCT 离散结果，原生基线是当前渲染依赖的最小场景，不是完整 React 配置工作台。

| 检查 | 结果与解释 |
| --- | --- |
| 两个 STEP 渲染 | 两种实现均显示成功，数量为 2 / 3 个网格；截图见下方 |
| 嵌套装配 / 重复件 | 候选需从 `root.children` 构造 Shapes 层级，并为重复件提供唯一引用 |
| 名称直接透传 | 候选树按名称构造路径，两个同名 RepeatedChip 只产生一个树状态 key；记录在 `naiveAdapter` |
| 修正名称与路径 | 将内部名称唯一化、路径与名称一致后产生 3 个独立状态 key；记录在 `correctedAdapter` |
| 独立隐藏与恢复 | 实际调用候选 `setState` 隐藏第二个芯片，其他状态不变，再恢复成功；见 `correctedAdapterInteractions` |
| 透明 / 爆炸 / 剖切 | 候选接口 smoke 通过；没有测量复杂装配爆炸合理性或剖切拾取正确性 |
| 场景销毁 | 每次切换后 canvas 数量回到 0；候选库 GPU tracker 的 geometry / material / texture 均回到 0 |
| 几何适配 | 顶点、法线、索引和 brep_faces 的每面三角形数量已传入；没有提供真实 B-rep 边曲线，不能据此承诺精确边测量 |
| 离线 | 原型所有展示资源经本机 HTTP 服务交付；未做生产安装包或 Windows 离线安装验收 |

候选适配还有一个实际约束：使用 `Name [index]` 作为内部名称时，爆炸动画的 Three.js PropertyBinding 解析失败；改成 `Name__index` 后通过。正式适配若采用该库，需要内部安全标识与用户显示名称分离，不应把原 CAD 名称直接当动画路径或持久化身份。

生命周期结果只证明该小样本的一次切换/销毁没有残留 canvas，且候选自身的资源计数归零；不代表浏览器进程或显卡内存不存在泄漏。原生实现的 GPU 资源不由候选 tracker 追踪，不应用该计数证明原生实现完全释放。

观察到的初始化时间（包含渲染与两次 requestAnimationFrame，不包含 STEP 导入）：

| 样本 | 原生基线 | 候选 |
| --- | ---: | ---: |
| CPU / HeatSink | 34.9 ms | 159.8 ms |
| 嵌套重复件 | 991.8 ms | 1047.1 ms |

这是单次顺序运行，浏览器调度、后台节流、JIT 和 GC 未控制。更小样本反而耗时更长，说明不能用于性能排名。JSON 中 `usedJSHeapSize` 是瞬时观测，不是峰值；本次没有测量资源峰值、FPS、接近 50 万三角形的模型或 WebView2 性能。保留原有模型限制，真实 Windows 大装配仍需交付前人工走查。

## 4. 实现边界

1. 正式代码继续使用一个 Three.js 查看器。优先完成真实对象映射、部件树、多选、右侧参数编辑、批量操作与持久化。
2. 保留 OCCT `root` 层级与 `brep_faces`，不得只保留平面 meshes。保留原始名称作为标签，采用绑定源文件与场景摘要的独立显示身份。
3. 爆炸、透明、剖切只改变显示；原始网格和求解位置不变。隐藏与排除计算保持不同动作。
4. 首版不复用候选代码或增加其生产依赖。若以后需要测量、精细拓扑工具等能力，再以本次原型为起点评估；不以截图替代真实 Icepak 对象对应验证。
5. 本次没有验证候选的 React 严格模式挂载、宿主多选回调、列表/模型完整双向选择、无 WebGL 降级和 Windows 端到端链路，不声称它已经通过完整集成门槛。

## 5. 复现与证据

在项目依赖已安装的环境中执行；候选包仅解压到临时目录：

```sh
mkdir -p /tmp/thermal-cad-viewer-m0
npm pack three-cad-viewer@5.1.3 --pack-destination /tmp/thermal-cad-viewer-m0
tar -xzf /tmp/thermal-cad-viewer-m0/three-cad-viewer-5.1.3.tgz -C /tmp/thermal-cad-viewer-m0
node scripts/cad-viewer-evaluation.mjs /tmp/thermal-cad-viewer-m0/package 43129 docs/validation/cad-visual/nested-repeated.step
```

打开 `http://127.0.0.1:43129`，选择样本并依次使用两个渲染按钮；Dispose 按钮用于清理场景。浏览器控制台还可调用：

```js
await evaluation.run('native', 1)
await evaluation.run('candidate', 1)        // 正确适配
evaluation.visibility()                   // 第二个芯片独立隐藏/恢复
evaluation.tools()                        // 透明、爆炸开关、剖切滑块
evaluation.dispose()
await evaluation.run('candidate', 1, false) // 展示直接透传重复名称的问题
```

若需要重新生成合成样本，写到临时文件，避免覆盖本次固定样本：

```sh
uv run --python 3.11 --with cadquery-ocp==8.0.1.1.0 python scripts/cad-viewer-evaluation-sample.py /tmp/nested-repeated.step
```

- [完整机器记录](validation/cad-visual/viewer-comparison.json)
- [候选查看器截图](validation/cad-visual/candidate-nested.png)
- [原生渲染基线截图](validation/cad-visual/existing-three-nested.png)
- [固定合成 STEP](validation/cad-visual/nested-repeated.step)
- [本地原型服务](../scripts/cad-viewer-evaluation.mjs) / [适配与展示代码](../scripts/cad-viewer-evaluation.html) / [样本生成器](../scripts/cad-viewer-evaluation-sample.py)

官方资料：[three-cad-viewer 仓库](https://github.com/bernhard-42/three-cad-viewer)、[Shapes 数据格式](https://github.com/bernhard-42/three-cad-viewer/blob/master/Data%20Format.md)、[occt-import-js 输出结构](https://github.com/kovacsv/occt-import-js#processing-the-result)。候选版本、依赖和树行为以本次下载的 5.1.3 发布包及实际运行结果为准，不把主分支未来变更算作本次验证。

## 6. 当前 React 工作台的生命周期补充核查

2026-10-30 12:15（北京时间），使用当前生产构建和真实 `reference-natural-convection.step`，在完整 React 工作台完成一次“关闭 3D 预览 → 从列表选择 CPU → 打开 3D 预览 → 再次关闭”。实体目录使用本地 `TEST_DOUBLE`，本次没有生成工程或启动求解。

| 稳定状态 | 活动画布／WebGL context | 活动 Worker | 待执行 RAF | CAD ResizeObserver 目标 | 画布事件监听器 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 配置工作台打开 | 1 / 1 | 0（解析后已终止） | 0 | 1 | 10 |
| 关闭预览并选择 CPU | 0 / 0 | 0 | 0 | 0 | 0 |
| 重新打开预览 | 1 / 1 | 0（重新解析后已终止） | 0 | 1 | 10 |
| 再次关闭 | 0 / 0 | 0 | 0 | 0 | 0 |

已销毁视图的 Buffer、Program、Shader 和 VertexArray 创建／删除计数平衡；所有旧 WebGL context 的 `isContextLost()` 为 true，画布均已移出 DOM。关闭预览后，CPU 名称、材料和监测控件仍在属性面板中可用。

源码清理路径同时核对：`CadStepViewer.tsx` 在关闭／卸载时清除解析超时、取消下载并终止 Worker；`CadViewport.tsx` 在 cleanup 中清除相机定时器、取消 RAF、断开 ResizeObserver、释放 OrbitControls 及其事件、移除自定义画布事件、dispose 几何和材料、dispose renderer 并 forceContextLoss，最后移除画布与标签层。

测量解释与限制：

- [观测脚本](validation/cad-visual/lifecycle-probe.js) 在页面加载前包装浏览器 API；不修改生产源码。它保留引用来记录计数，因此不能据此判断 JS 堆或显存的峰值、回收时间和长期泄漏。
- JSON 的资源 `active` 是 create/delete 方法余额。Three 内部 Texture / Framebuffer 未逐项调用 delete，但所属整个 WebGL context 已丢失；此余额不表示仍有活动 GPU 上下文，不能误写成所有 API 余额均为零。
- 关闭预览保留一份解析场景用于部件树和配置；重开可能短暂挂载旧场景再替换。本次最终活动资源恢复至相同数量，未将瞬时创建次数当作泄漏。
- 首次自动定位关闭按钮时被吸顶工具栏遮挡；读取当前位置后滚动同一按钮到中央，再正常点击完成。没有重启任务或扩展成全量 smoke。
- 本项只覆盖该小样本的一次正常关闭／重开，不证明 Windows GPU、资源压力、异常路径或实际工程验收完成。资源峰值、Windows 30 FPS 与 P95 选择延迟目标继续保留为未测。

证据：[当前工作台生命周期 JSON](validation/cad-visual/workbench-lifecycle.json)，包含四个状态、浏览器环境、加载资源、当前源码与构建文件 SHA-256。已有依赖／离线原型记录与 [安装包身份](validation/cad-visual/windows-preview-build.json) 共同完成本地核查归档，Windows Electron 的实际执行仍按 M5 验收。
