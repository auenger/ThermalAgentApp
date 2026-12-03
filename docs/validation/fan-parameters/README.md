# 风扇关键参数展示

求解前后属性卡片使用中文重点字段：驱动方式、故障风扇模式、设置的运行转速、送风方向、所在平面、入口温度、旋流设置。字段对应 FlowType、FailedFan、OperatingRPM、FlowDirChoice、MovePlane、IntakeTemp、SwirlType、Swirl。

曲线驱动使用 X、Y 与 DimUnits 展示流量—压差配置表。单位仅翻译显示名称，不进行换算。单位缺失、曲线长度不同明确提示；保留零值和变量表达式。OperatingRPM 为零不直接判定停转，FailedFan=false 不证明实际风量正常。未知驱动方式不猜测字段，保留原始属性。

验证：4 项界面语义测试、TypeScript 与 Web 生产构建通过。浏览器查看桌面及 390px 组件预览，无横向溢出。截图为明确标注的展示测试数据，非真实求解证据。没有改变采集、求解、审批或参数写入逻辑；真实 Windows/AEDT 字段仍需验收。

字段依据：本机 PyAEDT 源码 create_fan 的原生属性定义；官方说明参考 https://aedt.docs.pyansys.com/version/dev/API/_autosummary/ansys.aedt.core.icepak.Icepak.create_fan.html 。
