# @quality-center/contract

测试清单和项目报告的 v1 契约。校验器使用 Node.js 24 标准库，无第三方运行时依赖。其他语言可直接读取 JSON Schema 和示例，无需安装工作台、连接宿主或改用特定测试框架。

## 独立使用

从源码根目录进入 `packages/quality-contract`，无需安装依赖即可执行下列命令。

```sh
node cli.mjs validate --catalog examples/catalog.json --report examples/project-report.json
node cli.mjs --version
```

要把契约交给其他项目，在同一目录运行 `npm pack --pack-destination /tmp`。使用方从可信来源取得压缩包后执行下列命令。

```sh
npm install --save-dev --ignore-scripts /tmp/quality-center-contract-1.1.0.tgz
./node_modules/.bin/quality-contract validate --catalog quality.json --report project-report.json
```

`validate` 至少提供一个文件。成功退出 0，输入错误或契约不合法退出 2。合法报告可以有失败用例，CI 仍应保留测试运行器本身的退出状态。

| 输入 | 验证范围 |
| --- | --- |
| `--catalog` | 检查版本、路径、ID、选择器唯一性和跨表引用 |
| `--report` | 检查内嵌清单、轮次来源、结果状态及用例归属。`catalogMatched` 为 `false`，表示未提供外部清单 |
| 两者同时提供 | 另行比对原始清单字节的 SHA-256 和规范化后的登记映射，成功时 `catalogMatched` 为 `true` |

## 跨语言生产者

1. 从[完整清单](examples/catalog.json)开始，设置 `schemaVersion: 1`、`repository`（`owner/repo`）和参考提交 `sourceSha`。组件用 `id` 标识，行为通过 `componentIds` 关联组件，用例通过 `behaviorIds` 关联行为。用例的 `file` 是仓库相对路径，`name` 是可辨识的测试名。每个 `file + name` 唯一，稳定 ID 与名称分开维护。`level` 为 L0 至 L3。
2. 保存 UTF-8 JSON。直接对**文件原始字节**计算 SHA-256，输出 64 位小写十六进制 `catalogDigest`。空白、换行或编码变化都会影响摘要。不要解析后重新序列化再计算。
3. 按[项目报告](examples/project-report.json)嵌入清单，填入 `mode: "project-report"`、实际受测提交 `headSha`、本次唯一的 `runId`、UTC 毫秒时间 `startedAt`、`runtime`、`dirty` 和 `checkoutChanged`。两种提交字段均为 40 位小写十六进制。每个项目用独立的 `repository`，重跑应分配新的 `runId`。
4. 逐文件写入 `file`、进程是否成功的 `success` 和 `results`。每条结果必须引用该文件中登记的用例 ID，不能跨文件或重复。`status` 可用 `pass`、`fail`、`skip`、`todo`、`ambiguous`、`unobserved`、`incomplete`。没有回执的用例保持缺证。子项未全通过时，父项的 `pass` 会降为 `incomplete`。
5. 先成对校验，再把两份文件交给测试中心。不要在文件中写入令牌、原始日志或业务响应。`round.kind` 可填 `development`、`pr` 或 `experiment`。省略时按未分类读取。远程主线需要独立核对，单份报告不能更新主线指针。

项目可以用 `governance.observations` 附上与仓库、受测提交和已登记装配成员匹配的加载记录。可选的 `source` 使用 `local`、`host`、`ci` 区分本机临时装配、宿主和 CI。缺少记录时保留待验证状态。

### 运行覆盖率

可选的 `governance.scan.analysis` 记录静态扫描方式。`mode` 为 `full`、`incremental` 或 `unchanged`。`parsed` 和 `reused` 统计分析文件数，合计不超过盘点的源码和测试文件数。全量扫描 `reused` 为 0。增量和同一提交复扫须标明上次扫描的 `baseSha` 和变化文件数量 `changedFiles`。本机索引、文件内容、未登记测试名及影响明细留在生产端。

项目可从本轮覆盖率工具中提取文件级计数，写入可选的 `governance.coverage`。下列片段放在 `governance` 下，示例的仓库、完整提交和运行号需要与报告一致。

```json
{
  "coverage": {
    "repository": "team/service",
    "headSha": "1111111111111111111111111111111111111111",
    "runId": "run.42",
    "reports": [
      {
        "tool": "coverage.py",
        "files": [
          {"file": "src/service.py", "lines": {"covered": 18, "total": 24}, "branches": {"covered": 5, "total": 8}},
          {"file": "src/errors.py", "lines": {"covered": 0, "total": 6}}
        ]
      }
    ]
  }
}
```

`lines` 必填，`branches` 可选。计数为非负整数，命中数不能超过总数。每个工具名唯一，文件须在 `governance.scan.sources` 内且跨工具只能登记一次。先由生产端合并同一文件的多个分片。脏检出、执行期间检出改变和跨运行回执均拒绝。其他项目不提供该字段时，工作台显示未提交覆盖率。未测量文件不得填成零命中，分支缺测也不要填写零。

### 区分验收夹具和实际的服务提供方

从契约包 1.1.0 起，v1 清单的单个服务可以另列 `fixtureProviders`。它适用于被源码扫描识别为服务提供者的测试替身。先核对正式实现和夹具的装配边界，再用 `git rev-parse HEAD:scripts/fixtures/sample.mjs` 取得该文件的 Git 对象标识。下面的标识仅为格式示例。

```json
{
  "id": "sensor",
  "providerId": "driver",
  "consumers": [{"componentId": "panel"}],
  "fixtureProviders": [
    {"componentId": "tools", "file": "scripts/fixtures/sample.mjs", "blob": "1111111111111111111111111111111111111111"}
  ]
}
```

每个夹具必须指向与正式提供方不同的已登记组件，文件属于该组件的 `paths`，同一服务下的文件不能重复。核对依赖时仍使用 `providerId`。中心只在干净、稳定且源文件扫描完整的报告中，按该服务、组件、文件和 `architecture.nodes[].paths[].blob` 确认这一条替身关系。文件更新、入口消失或在其他文件提供同一服务时需重新核对。夹具不会补齐正式服务的装配或测试覆盖。双方需使用能保留该字段的校验器。

## JavaScript 接口

```js
import { readFile } from 'node:fs/promises';
import { catalogDigest, parseDocument, validateCatalog, validateReport } from '@quality-center/contract';

const catalogBytes = await readFile('quality.json');
const { cases } = validateCatalog(parseDocument(catalogBytes));
const report = validateReport(parseDocument(await readFile('project-report.json')), { catalogBytes });
console.log(catalogDigest(catalogBytes), cases.size, report.runId);
```

`validateCatalog` 返回按 ID 建立的索引和已规范化的扩展。`validateReport` 返回可导入的投影，剔除未声明的执行输出。清单声明的依赖可由运行器补充为报告顶层的实测版本。成对校验时，已登记依赖的使用方必须保留。未解析的声明放在 `unresolvedDependencies`，同一项不能同时出现在 `dependencies` 和 `unresolvedDependencies`。`normalizeSnapshot` 额外支持读取历史本地诊断记录，外部生产者应使用 `validateReport`。

## Schema 与版本

两份 Schema 使用 JSON Schema Draft 2020-12。先将[清单 Schema](schemas/v1/catalog.json)以其 `$id`（`urn:quality-center:catalog:v1`）登记到本地解析器，再加载[报告 Schema](schemas/v1/project-report.json)。两个文件均可从同名包子路径导入。报告通过 `$ref` 复用清单，解析时无需访问网络。

Schema 约束文件结构。跨表引用、重复选择器、时间顺序、摘要和 CI 完整性由校验器进一步核对。包版本和数据版本独立，当前只接受 `schemaVersion: 1`。新增可选字段应保持旧文件可读，破坏兼容性的变更应引入新数据版本。摘要相符只说明文件一致，交付证据另需可信 CI 来源。
