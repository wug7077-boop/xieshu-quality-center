# 将测试中心接入其他项目或宿主

普通项目只需遵守[测试契约](../../packages/quality-contract/README.md)。把经过审核的清单和 CI 产生的报告交给同一目录的 `quality-center publish --catalog FILE --report FILE --directory DIR` 即可。项目可使用自己的语言和测试框架。中心不会从清单加载代码。

平台要嵌入页面、提供受管名册或承接整改时，再按需要实现下列接口。安装包的方法见[分发说明](../../README.md#分发)。

## 只挂载页面

```js
import { resolve } from 'node:path';
import { startQualityServer } from '@quality-center/workbench';

const service = await startQualityServer({directory: resolve('.quality-center/reports')});
console.log(service.url);
process.once('SIGINT', () => service.close());
```

已有本机 HTTP 服务可以调用 `createQualityHandler({origin, directory, links})`，将返回的 Node 请求处理函数挂载到 `/quality` 及其子路径，保留完整路径。`origin` 必须是回环源，包含实际端口，`directory` 是绝对路径。工作台仅提供读取，绑定的主机名、端口必须和请求一致。`links` 可按需提供 `governance`、`issues`、`orchestration`、`approvals`、`deliveries` 等站内路径，例如 `{issues:'/tools/issues/'}`。省略时不生成对应导航。

使用 DSH/Cordis 的宿主可单独安装 [@quality-center/dsh](../../packages/quality-dsh/package.json) 并按[示例配置](../../profiles/dsh/quality.json)注册。普通项目不依赖该适配器。

## 按调用注入可选能力

```js
import { runQualityCli } from '@quality-center/cli';
import { withQualityHost } from '@quality-center/runtime/host';

const host = {
  name: 'local-registry',
  listActiveProjects: registry => ['demo/temperature'],
};
await withQualityHost(host, () => runQualityCli(process.argv.slice(2)));
```

将上述代码保存为平台自己的 `entry.mjs`，执行 `node entry.mjs onboard --registry ./registry --output projects.review.json`。示例使用固定名册，没有提供可信检出时会输出 `unconfigured`、生成待复核草案并返回 1。实际实现可读取平台自己的存储。只需一次调用时也可直接传入 `runQualityCli(args, {host})`。`withQualityHost` 在异步调用之间隔离配置，显式传入 `null` 可屏蔽进程默认宿主。`registerQualityHost` 设置进程默认值，返回先前的宿主。

| 功能 | 宿主提供的能力 |
| --- | --- |
| 不带名册的 `sync --config`、只读查询、导入、采集 | 无 |
| 接管名册 | `listActiveProjects(registry)` 返回项目名数组。`getProject(registry, repository)` 提供项目状态和主线。可选 `defaultRegistryPath()`、`readRegisteredBranches(registry)` |
| 任务与交付进度 | `readWorkSnapshot(registry, bounds)` 提供 `tasks`、`workProjects`、`deliveries` 数组，`invalidTasks`、`invalidRepositories` 集合及 `workInvalid`、`workTruncated` 标志 |
| 宿主自采 | `selfCollector` 提供 `id`、`repository`、`root` 和 `releaseManifest`、`selfReceipt`、`selfInputs`、`collectSelf`。需要子进程时，令 `cliPath` 指向已注册宿主的入口 |
| 整改委派 | `readRemediationRun`、`dispatchRemediation`。实施还需 `readIssue`、`assertIssueApproved`。须同时具备名册、检出和受信清单 |

宿主先将本平台的数据映射为[交付记录](../../packages/quality-runtime/work.mjs)和[整改回执](../../packages/quality-runtime/tasks.mjs)。`normalizeDeliveryWork` 支持仅提供 `runId`、`repository`、`status`、`createdAt`、`updatedAt`。`normalizeTaskReceipt` 按已确认的整改范围核对回执。不要传递平台内部上下文、提示词或凭据。

## 委派与回读

`dispatchRemediation({registry, request, signal})` 由宿主负责传输和鉴权。`request` 只包含 `schemaVersion`、`taskId`、`scope`、`title`、`items`、`readOnly`、`requireReview`。分析任务限只读，实施任务要求审查。`title` 和 `items` 作为不可信报告数据处理。适配器应响应取消信号。

接收端在受理前通过 `verifyPendingDispatch(registry, request.taskId, {host})` 重建请求摘要并与 `taskDigest(request)` 核对。受理事务还应检查授权和幂等性。返回 `{state:'accepted'}` 后，中心用 `readRemediationRun(registry, taskId)` 回读已登记记录。仅当确定未受理时才返回 `rejected`、`conflict` 或 `unsupported`。网络中断或缺少回执会保留待核对状态，重试只按原键回读。可运行[模拟宿主验收](../../test/quality-host-remediation.test.mjs)检查接入流程。

## 项目专用证据

特殊实包或断言试验需要由调用方显式设置 `withEvidenceAdapter`。示例见[项目适配器](../../examples/quality/tunnel/README.md)。只在受信入口安装校验器，报告不能声明可执行模块。普通项目无需实现此能力。
