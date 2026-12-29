# 测试中心 · Quality Center

测试中心通过两份 v1 JSON 接入项目。项目维护**测试清单**，声明组件、行为和用例的关系。项目自己的运行器或内置采集器生成**项目报告**，记录受测提交、运行环境和逐项结果。中心核对这两份文件，保存证据，分析变化和复测范围。

**日常监测只看远程默认分支的最新提交。** 用 `quality-center sync --config FILE` 核对 `origin/HEAD`。首次可直接按本轮证据判定，业务基线可选。同一提交重跑只更新当前结果。中心自动与同分支上一个已采集的不同提交核对用例增删、改绑和通过证据变化。远端发生变化或无法核实时，旧报告只供回查。详见[主线监测](docs/how-to/quality-sync.md#主线结果和变化检测)。

## 先导入一份报告

在本仓根目录使用 Node.js 24，安装锁定的依赖。下面的示例无需目标项目、Git 远端、宿主服务或数据库。

```sh
npm ci --ignore-scripts
sample=packages/quality-contract/examples
center=$(mktemp -d)
node bin/quality-center.mjs validate --catalog "$sample/catalog.json" --report "$sample/project-report.json"
node bin/quality-center.mjs publish --catalog "$sample/catalog.json" --report "$sample/project-report.json" --directory "$center" --offline
node bin/quality-center.mjs overview --directory "$center" --kind all
node bin/quality-center.mjs serve --directory "$center"
```

打开 `serve` 输出的本机地址，进入「历史记录」选择「全部轮次」，也可在地址末尾追加 `#kind=all`。示例 `demo/temperature` 有 1 条通过的用例，属于独立试验。默认总览只显示已核对的远程主线。按 Ctrl+C 关闭服务，仍可直接打开 `$center/index.html` 查看离线快照。

## 选择接入方式

| 使用场景 | 项目需要提供的内容 | 入口 |
| --- | --- | --- |
| 已有 Go、Java、Python 等测试流水线 | v1 清单、项目报告 | [契约包与跨语言示例](packages/quality-contract/README.md) |
| 接管已有项目，保留仓库原貌 | 干净 Git 检出、仓外清单和可选的本机索引 | [全量与增量扫描](docs/how-to/quality-onboarding.md#全量与增量扫描) |
| 希望直接采集 Node.js、Python 或两者混合的用例 | 可信 Git 检出、经复核的清单 | [发现、登记、采集和 CI](docs/how-to/quality-onboarding.md) |
| 管理多项目证据 | 为同一个中心目录逐份导入，或维护显式项目列表 | [工作台](docs/how-to/quality-center.md) · [持续巡检](docs/how-to/quality-sync.md) |
| 嵌入其他平台 | 按需提供 HTTP 挂载、名册、进度或整改能力 | [宿主接入](docs/how-to/quality-host.md) |

## 分发

契约可以单独安装。需要完整工具时把四个包一起交给使用方。本例直接安装本地压缩包，无需预先发布 npm 包。

```sh
dist=$(mktemp -d)
npm pack ./packages/quality-contract --pack-destination "$dist"
npm pack ./packages/quality-runtime ./packages/quality-center ./packages/quality-cli --pack-destination "$dist"
npm install --prefix "$dist/tool" --ignore-scripts "$dist"/*.tgz
"$dist/tool/node_modules/.bin/quality-center" --version
```

| 包 | 责任 |
| --- | --- |
| `@quality-center/contract` | 零第三方依赖。v1 Schema、校验器、示例和 `quality-contract` 命令 |
| `@quality-center/runtime` | 本地文件、巡检策略、任务记录和宿主接口 |
| `@quality-center/workbench` | 只读工作台、本地服务、离线页和查询逻辑 |
| `@quality-center/cli` | `quality-center` 命令、Node/Python 采集、CI、只读 MCP |
| `@quality-center/dsh` | 可选的 DSH/Cordis 挂载适配器，单独安装 |

## 迁移与验证

- 命令统一为 `quality-center <子命令>`。源码方式使用 `node bin/quality-center.mjs <子命令>`。清单默认位于目标仓的 `.quality-center/project.json`，报告默认位于调用目录的 `.quality-center/reports/`。
- 旧文件不自动迁移。可以继续用 `--catalog FILE` 和 `--directory DIR` 指向原位置。普通 v1 报告仍可单独导入。只有同时提供清单时才会核对原始清单摘要和映射。
- 需要专用来源校验的实包和断言证据由[项目示例入口](examples/quality/tunnel/README.md)显式加载校验器。普通导入不会执行清单或报告指定的代码。
- 在线工作台和离线页共用 [Workbench UI Kit](https://github.com/wuguoqiang0820/workbench-ui-kit/tree/00724b4d15815248072986f591577da896f7a2df)。只有工作台依赖套件，接入项目无需安装。主题与组件样式在本地加载。
- 运行 `npm run check:architecture` 检查包边界，`npm run lint:ui` 检查工作台样式。`npm test` 先执行样式检查，再验证契约、分发与各项治理功能。

[设计说明](docs/explanation/design/quality-center.md) · [验收要求](docs/reference/quality-center-spec.md) · [手动接入 Skill](skills/quality-center/SKILL.md)
