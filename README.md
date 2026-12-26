# 协枢测试中心（xieshu-quality-center）

独立的跨项目工程质量与业务保护验证平台，包含：

- `@xieshu-v2/quality-runtime`：纯运行时契约、文件原语、宿主桥接端口（`./host`）、常驻巡检策略（`./policy`）与只读任务/检出投影协议（`./tasks`、`./work`、`./status`）。
- `@xieshu-v2/quality-center`：只读 DSH 工作台插件、离线单页渲染器（`./offline`）与浏览器/CLI/MCP 共享投影逻辑；内置独立外壳并通过共享 Cordis 宿主协议无缝拼装进统一工作台。
- `@xieshu-v2/quality-cli`：通用 CLI、只读 stdio MCP、Node/Python 采集适配器、静态扫描、批量登记、CI 分片汇总、远端主线核对与持续巡检引擎。

## 快速使用

```sh
npm ci --ignore-scripts
npm run check:architecture
npm test
node bin/quality-center.mjs --version
node bin/quality-center.mjs discover --root examples/quality/python --adapter python
```

## 宿主接入契约

外部编排平台（如 `xieshu-v2`）通过 `@xieshu-v2/quality-runtime/host` 的 `registerQualityHost()` 注入可选宿主能力（受管名册读取、工作进度投影、操作员整改委派与自身采集器），通用测试中心不反向依赖宿主源码。
