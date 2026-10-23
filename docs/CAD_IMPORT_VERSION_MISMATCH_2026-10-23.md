# CAD 导入后的 AEDT 版本校验失败

## 现场现象

用户反馈 Icepak 中 CAD 导入成功，但 App 的 INSPECT 作业失败。截图中的错误是 `ENVIRONMENT_MISMATCH：导入结果的 AEDT 版本不一致`，选择版本为 `2024.2`。几何导入成功与 App 对返回结果的最终验收是两个阶段。

## 已确认的代码缺陷

`cad.py` 的 `icepak_session()` 使用 `_normalize_aedt_version()` 校验实际版本，但 `environment()` 返回未经规范化的 `str(ipk.aedt_version_id)`。Core 在 `model-preparations.ts` 对返回的 `environment.aedtVersion` 与请求版本进行严格比较。因此，插件接受的等价版本格式（如 `2024 R2`）可能在返回 Core 后被误判为不一致。

截图未提供实际返回值，目前不能断定现场一定属于该格式差异；仍待失败作业记录或插件返回结果确认。

## 修复与验证

- `environment()` 统一使用既有版本规范化函数，同时覆盖 CAD 导入、模型生成和模型验证的返回值。
- 保留实际版本不一致时的拒绝逻辑。
- 8 项 CAD Python 测试通过，包含三种等价版本格式的导入、生成、验证全流程，以及真正错误版本仍被拒绝并释放 Desktop。
- 测试使用 Fake Icepak；Windows 真实 CAD 流程尚未验证。
- 已纳入 `release-cross/model-job-repair-20261023-r1/` 安装包；此前的启动修复 r2 不含此修复。旧失败记录不会自动变成成功，需要使用修复后的插件重新导入。
