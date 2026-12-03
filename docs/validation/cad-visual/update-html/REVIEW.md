# CAD 可视化更新 HTML：交付检查

2026-10-30。主文件：`docs/CAD_VISUAL_UPDATE_2026-10-30.html`。

页面为单个 HTML，CSS、JavaScript 和截图全部内嵌，不依赖网络字体或 CDN。实际通过 `file://` 在 Ego Browser 打开验证；没有启动 App 全量测试或重新执行 Icepak 求解。

## 内容与图示

- 原图来自已有本地证据 `workbench-final.png`、`workbench-exploded.png`、`workbench-verified.png`。只使用 CSS 调整取景，原始截图数据未编辑。
- 展示真实两部件 STEP 渲染、单件配置、多选入口、模块分组和工程流程；没有把单选截图称为批量面板实拍。
- 原图放大对话框保留完整图片。展开图明确标记为配置过程，未把暂存状态说成已保存。
- TEST_DOUBLE 与真实 Icepak 结果分开说明，不展示替身温度数值作为仿真成果。
- 批量功率文案按实际功能修正：所选对象全部是热源时统一填写每个热源的功率；不同值逐件编辑。
- 版本、包尺寸与 SHA-256 已对照现有构建记录。Windows 实机验收仍待用户执行。

## 页面验证

使用 Ego Browser 既有 API，并适配技能的 `probe`、`layout`、`judge`、`judgeLayout` 测量。未运行会独立启动浏览器的 `inspect.mjs`，不将此检查写成其完整原版执行。

| 宽度 | DOM 测量 FAIL | 图片加载 | 横向溢出 | 截图 |
| --- | --- | --- | --- | --- |
| 1440 | 0 | 7/7 | 0 | fold-1440.png / full-1440.png |
| 768 | 0 | 7/7 | 0 | fold-768.png / full-768.png |
| 390 | 0 | 7/7 | 0 | fold-390.png / full-390.png |

源码 lint 为 0 FAIL、0 WARN。桌面 DOM 测量仅保留“无视频”提示：本次已有真实界面截图，没有对应操作录像，用户请求也不要求视频。保留截图证据优于引入无关视频。最终六张宽度截图均已查看。

实际操作检查：三种图示切换、截图区域高亮及解释联动、原图放大与 Escape 关闭、方向键切换标签、八条 Windows 验收步骤展开。全部成功。相关样式最后修改后重新检查三种宽度，交互代码未变。

## 设计记录

方向：The well-kept board / dense-tiles，seed 1662862923，无重新抽取。沿用上一版更新说明的绿色与系统中文字体。具体截图资产优先于方向模板中的泛化配图建议。

概念：把 CPU／散热器的真实工作台截图拆成“模型、参数、分组、工程版本”几个观察窗口，用截图取景与区域高亮讲解从几何到热配置的操作。

页面论证：部件旁配置参数（真实工作台）→ 显示展开辅助定位（过程截图）→ 批量与保存提高操作便利性（实际入口和实现记录）→ 配置进入工程验证（明确标注测试替身）→ 用户 Windows 真实验收（包身份与步骤）。

ROUND 3

- Seen in one second：CAD 可视化热配置更新，旁边是 CPU／散热器实拍与参数面板。
- Idea：真实模型与其参数成为更新说明的主要内容。
- Live thing：切换实际截图、选择解释区域、放大原图。
- Layout words：hero=board / workbench=interactive comparison / features=split rows / workflow=sequence / delivery=evidence table。
- Scores（主观自评）：design 7.5 · usability 8 · creativity 7 · content 8.5 → overall 7.65。
- Caps applied：无未解决的测量 FAIL；无独立原版 inspector 全流程声明。
- 已解决的前三项：模块截图 grid 子项宽度为零（设明确宽度）；闭合 details 参与文字测量（闭合内容显式不显示）；长图注字号与宽度（增至 16px 并约束行长）。
- 保留局限：手机上的完整工作台文字较小，可点“放大原图”查看；这是一份界面与功能说明，不是可运行的 CAD 编辑器或实际热场结果。

所有图片均来自本项目已有运行截图；没有使用外部摄影、生成式模型图、虚构温度场或占位数据。
