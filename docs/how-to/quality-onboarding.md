# 将不同技术栈的项目接入测试中心

已有测试流水线的项目可直接使用[独立契约](../../packages/quality-contract/README.md)，按下面的命令接入，无需安装内置采集器或提供 Git 检出。`CATALOG` 指向项目维护的原始清单，`REPORT` 指向当次的 v1 报告，`CENTER` 指向本机共享的报告目录。

```sh
node bin/quality-center.mjs validate --catalog "$CATALOG" --report "$REPORT"
node bin/quality-center.mjs publish --catalog "$CATALOG" --report "$REPORT" --directory "$CENTER" --offline
node bin/quality-center.mjs overview --directory "$CENTER" --kind all
```

本文的源码命令在测试中心根目录运行，先执行 `npm ci --ignore-scripts`。安装发行包后可以用 `quality-center` 代替 `node bin/quality-center.mjs`。需要运行现有 Node.js 或 Python 用例时参阅[本地采集示例](#先跑一个-python-例子)。只对可信检出执行 `collect`，测试文件的初始化和外部调用由项目控制。

## 项目和测试中心各自维护什么

双方交换两份 UTF-8 JSON。文件名可以自定，以下用项目根目录的 `quality.json` 和运行产物 `project-report.json` 举例。

| 交接项 | 项目负责 | 测试中心负责 |
| --- | --- | --- |
| [v1 测试清单](../../packages/quality-contract/examples/catalog.json) | 填写 `repository`、参考提交 `sourceSha`，按组件、行为、用例分配稳定 ID。用仓库内的相对路径和完整测试名定位用例 | 校验版本、引用和选择器唯一性。有可信检出时再用 `doctor` 核对路径和静态登记范围 |
| [v1 项目报告](../../packages/quality-contract/examples/project-report.json) | 每轮生成 `mode: "project-report"`，记录实际受测的 `headSha`、`runId`、时间、环境和工作区状态。嵌入清单，按文件和用例 ID 回传结果 | 用原始清单字节复算 `catalogDigest`，核对内嵌映射、结果归属和重复项。以仓库和运行号区分历史记录 |
| 主线和证据 | 保留原始测试日志。动态用例提供整文件回执，浏览器和专项结果由项目运行器提供。未运行或跳过的项目保留原状态 | 另行核对远端默认分支及提交。区分项目自报、独立核验的交付证据和业务验收，缺少证据时保留待核对项 |

重命名测试时保留原 ID 并更新选择器。行为要求改变时递增行为版本。移除用例前核对对应的代码变更，保留原清单和报告以供对照。清单即使只改了换行符也要重新计算摘要。报告合法与测试通过是两项独立结论。

只交付文件时按页首命令导入即可。需要本机核对主线时，在中心的 `.quality-center/projects.json` 按[本机配置格式](quality-sync.md#多项目持续核对)登记 `repository`、`root` 和可选的 `catalog`。这个文件只描述本机检出和访问范围，不能写入执行命令。可将交接原件按仓库和运行号保存在 `.quality-center/inbox/`，由 `publish` 显式导入。两个路径均已忽略，不随中心源码分发。

## 轮次接入规则

1. 用 `quality-center mainline --root DIR` 显式核对本机项目的 GitHub origin。保存远端默认分支、完整提交、仓库及观测时间。默认分支可为 trunk 等任意合法分支。读不到远端时写入不可用状态并返回 1。不会切分支、拉取代码或更新 Git 跟踪引用。
2. `quality-center collect` 默认采集开发轮次。可指定 `--round development|pr|experiment|mainline`。主线采集前后都核对远端提交和检出状态。CI 分片用原计划，不接受手工分类，汇总归入 PR 验证。外部 v1 报告可携带 `round`，如 `{"kind":"mainline","branch":"trunk","observedAt":"2026-12-01T10:00:00.000Z"}`，核对时间须不早于采集开始。操作者负责核实外部来源，报告不能更新主线指针。无来源的旧报告保留原运行号，归入未分类。
3. 发布后按[主线采集与核对示例](quality-center.md#远程主线与轮次分类)更新指针。`quality-center overview` 默认仅汇总匹配主线的项目，`missing` 单列缺证项目与原因。用 `--kind mainline|development|pr|experiment|legacy|all` 改变本次查询范围。总览、只读 MCP 和页面不联网核对。旧报告可用 `--kind legacy` 查阅。
4. 主线只与同仓同分支上一个已采集的不同提交自动核对，重跑不会覆盖用例增删提示。没有历史时直接按本轮证据判断。业务基线和 `quality.baseline` 均可选。详见[主线结果和变化检测](quality-sync.md#主线结果和变化检测)。带 `--kind` 的其他类别只供查询，`--previous FILE` 只影响显式报告分析。

## 多项目持续核对

按[持续巡检指南](quality-sync.md#多项目持续核对)维护本机项目列表。`quality-center sync --config FILE` 默认只核对远程主线。只有明确授权的可信检出才启用采集。也可直接把多个项目的报告导入同一目录。

## 交付尝试与质量轮次

项目 CI 可在完成原有测试后单独归档报告和清单。使用[GitHub Actions 观察入口](../../packages/quality-cli/ci-observe.mjs)时，提供可信控制端生成的 `RECEIPT_JSON` 与事件环境。默认从目标仓 `.quality-center/project.json` 读取清单，可显式选择 `--catalog FILE`，或通过 `--catalog-generator FILE` 指定由控制端信任的 Node 脚本。后者会执行脚本并传入 `--local-only`，不要让候选分支提供该脚本。

也可以在 `ci-plan` 追加 `--delivery "$RECEIPT" --pr "$PR"`。验证原件包含 `repository,event,runId,attempt,headSha,baseSha,testedSha`，其中 `runId` 是 CI 运行号字符串，`attempt` 是从 1 开始的整数。质量计划的 `--head` 是实测提交，`--run` 是独立的质量轮次。普通 PR 的 `event` 是 `pull_request`，重跑沿用该事件并将计划触发方式设为 `approved_retest`。合并队列使用 `merge_group`，不传 PR 编号。控制端必须检查触发来源及权限，重跑次数本身不能证明人工批准。

从可信托管端核对仓库、工作流、候选、目标基点、实际检出、尝试次数及运行环境后，取得该次报告文件的独立 SHA-256。核对所用工作流和摘要来源也必须可信。对候选可同时控制的报告和摘要，保留项目自报状态。不能把从下载文件自行计算的值当作独立依据，也不能使用压缩包摘要替代文件摘要。

```sh
node bin/quality-center.mjs publish --report "$REPORT" --delivery-digest "$EXPECTED_SHA256" --directory "$CENTER" --offline
node bin/quality-center.mjs overview --kind pr --directory "$CENTER"
```

核对过的原件在本机另存绑定，回读时再次检查规范化回执摘要。普通导入只标项目自报。展开轮次详情可核对 CI 运行号和尝试，CLI 与 MCP 的 `delivery.source` 用 `project` 或 `pinned` 区分。报告即使已核对也可能包含失败，不产生审批、合并或部署结论。

## 发布治理规则与工单关联

先在同一目录发布业务基线和正式报告。由项目维护者从已核对的治理模板及其修订中选择规则，从业务基线选择对应版本的要求。下面是结构示例，提交号、运行号、版本和摘要要换成该项目原件。每个项目、轮次和业务基线只接受一份完整映射。

```json
{
  "schemaVersion":1,"mode":"governance-links","repository":"team/app",
  "headSha":"<受测完整 SHA>","catalogDigest":"<清单摘要>","runId":"r-2",
  "baseline":{"version":3,"digest":"<业务基线摘要>"},
  "binding":{"template":"node-js-ts@1","revision":3},
  "rules":[{"id":"gate:test","requirements":[
    {"featureId":"auto-wake","behaviorId":"sender.pending","version":1}
  ]}],
  "tickets":[{"number":329,"ruleIds":["gate:test"],"originalRunId":"r-1","waiverId":"waiver-01"}]
}
```

```sh
node bin/quality-center.mjs publish --links "$LINKS" --directory "$CENTER" --offline
```

`tickets` 可以省略。工单的 `originalRunId` 指同仓较早的原始轮次，缺少时不声称已复测。`waiverId` 只引用治理原件。若有独立保护的等价复核，可在工单的 `review` 提供[复核策略](../../packages/quality-cli/protection-policy.mjs)的 `policy,report,author,head,review` 输入。须通过独立回执校验，保护范围限于所关联的用例，等价决定有期限。只保存必要摘要，拒绝模拟回执和手填结论。治理豁免由治理侧查验，复测从原件计算。详见[双向核对](quality-center.md#两个中心互查)。

## 先跑一个 Python 例子

需要 Node.js 24、Git 和 Python 3。以下命令在临时目录创建演示仓库，不需要 Git 远程地址。可选的加速器依赖无需安装。

```sh
QUALITY_ROOT="$PWD"
quality_center_demo() { node "$QUALITY_ROOT/bin/quality-center.mjs" "$@"; }
sample=$(mktemp -d)
cp -R examples/quality/python "$sample/temperature"
cd "$sample/temperature"
git init -q
printf '.quality-center/reports/\n.quality-center/project.json\n__pycache__/\n' > .gitignore
git add .
git -c user.name=Trial -c user.email=trial@example.invalid commit -qm original
quality_center_demo discover --adapter python
quality_center_demo init --template quality.json
quality_center_demo doctor
quality_center_demo collect --output "$sample/before.json"
quality_center_demo publish --catalog .quality-center/project.json --report "$sample/before.json" --directory "$sample/center" --offline
```

打开 `$sample/center/index.html`，进入「历史记录」选择「全部轮次」。在组件树选择「传感器报文解析」，查看协议、单位、源码和上游「超温检测」。下一轮只修改依赖声明，无需安装新包。

```sh
printf 'ujson==5.11.0\n' > requirements.txt
git add requirements.txt
git -c user.name=Trial -c user.email=trial@example.invalid commit -qm declaration
quality_center_demo collect --output "$sample/after.json"
quality_center_demo impact --report "$sample/after.json" --previous "$sample/before.json"
quality_center_demo publish --catalog .quality-center/project.json --report "$sample/after.json" --directory "$sample/center" --offline
cd "$QUALITY_ROOT"
```

对照应包含 `decoder`、`alarms` 和去重后的 `negative`、`invalid`、`threshold` 三例。没有安装 ujson 时示例使用标准库 json。这里验证的是依赖声明变化后的范围推算，不能据此确认新版本兼容。若声明被移除而项目仍保留消费关系，报告单列失效映射。

## 全量与增量扫描

在测试中心目录执行。`ROOT` 指向目标仓的根目录。`PRIVATE` 是由接管方维护的仓外目录，保留本机清单和静态索引。首次盘点不需要目标仓提交任何文件，也不需要安装架构中心。

```sh
mkdir -p "$PRIVATE"
node bin/quality-center.mjs discover --root "$ROOT" --index "$PRIVATE/index" --full
node bin/quality-center.mjs init --root "$ROOT" --from-scan --index "$PRIVATE/index" --catalog "$PRIVATE/quality.json"
node bin/quality-center.mjs doctor --root "$ROOT" --catalog "$PRIVATE/quality.json" --index "$PRIVATE/index"
```

初稿的用例和行为为空，首次 `doctor` 返回 1 属于预期。先补职责、依赖使用方和行为预期，再用[登记草案](#自动登记已有测试)逐条核对断言。`init --from-scan` 和 `--template` 二选一。初稿不覆盖已有清单。

| 需要核实的内容 | 查看 `discover` 输出 |
| --- | --- |
| Git 跟踪范围 | `plan.scope` 列出跟踪数、排除数、非常规文件数、其他代码、没有本地解析器的测试文件和读取问题。`plan.sources` 与 `plan.tests` 是本次纳入的路径 |
| 组件边界 | 同一提交有 `architecture.center.json` 时，读取 v1 模块的 ID、标题、短职责和源码路径，剔除单独列出的测试文件。`plan.architecture` 标明来源、版本和失效路径，`plan.ownership` 列出唯一归属、重叠、未归属和空模块。工作树与提交不符、模块无效、空模块、路径失效或多重归属时，停止自动建稿 |
| 普通仓库 | 无架构声明时，`plan.suggestions` 按源码目录给出组件建议。建议写入初稿前仍按未归属统计。后续 `doctor` 以测试清单为依据，`moduleSource.drift` 列出同版架构与清单之间的文件归属差异，保留人工登记 |
| 关系候选 | `plan.relations` 根据 Python 导入与 JS/TS 相对导入，列出可能的组件依赖和测试直接引用。别名、运行时加载、跨进程调用等需要另行核实。候选不自动生成行为断言或依赖消费者 |
| 测试和依赖 | `mixed` 同时盘点 Python unittest 和 Node.js node:test。支持根 `requirements.txt` 的简单版本范围、npm 工作区和无根包时的一级独立包及其锁文件。带私有地址的安装声明不会原样输出 |

更新可信检出后，继续用原索引目录运行 `discover`、`doctor`、`enroll` 或 `collect`。这些命令不会拉取或切换分支。每轮都重读 Git 文件清单并核对内容摘要，复用未变的语法事实，重新计算归属和用例匹配。导入的契约常量或解析目标变化会使相关解析失效。新增与删除的同一内容只在一一对应时标为改名。

```sh
node bin/quality-center.mjs discover --root "$ROOT" --catalog "$PRIVATE/quality.json" --index "$PRIVATE/index"
node bin/quality-center.mjs doctor --root "$ROOT" --catalog "$PRIVATE/quality.json" --index "$PRIVATE/index"
```

带上已有清单时，`plan.registration` 下的 `unregistered` 和 `candidates` 分别给出未登记测试的数量和明细。`unmatched` 列出本次静态扫描没找到的 L0/L1 用例，`ambiguous` 列出重名候选，`dynamicFiles` 列出需要通过实际运行确认的测试文件。即使用例总数不变，也能核对改名和替换。先排除解析不完整、动态生成等情况，复核断言后再更新清单。

`index.mode` 为 `full`、`incremental` 或 `unchanged`。`parsed`、`reused` 统计静态分析的文件数。`index.changes` 标注变动路径。带清单的扫描还提供 `index.affected`，按当前路径、依赖、接口和用例映射计算建议复测范围。`unknown` 标明仍需判断的路径。扫描索引不保存执行结果，不按影响建议自动跳过测试。增量是相对上次成功索引的变化，监测结论始终由经核对的远程主线回执决定。

省略 `--index` 时只做全扫。显式 `--full`、初次使用、适配器或解析版本变化、历史分叉及索引损坏都会全扫。脏检出不复用索引，扫描不完整或工作树不干净时不更新索引。索引含本地测试名称，保存在可信的仓外目录，勿作为项目报告发布。删除索引后首次运行会重新构建。

**复核完整回执**。可信检出使用 `collect --whole-files` 逐文件核对本地执行事件。项目另有 L2/L3 时，由项目运行器补齐同一版本同一轮的真实回执，再运行下列命令。`doctor --report` 会核对清单原始字节、当前检出和静态盘点事实，允许本轮重新分析与复用数量不同。跨语言报告没有本地盘点时可直接使用 `validate`。

```sh
node bin/quality-center.mjs doctor --root "$ROOT" --catalog "$PRIVATE/quality.json" --index "$PRIVATE/index" --report "$REPORT"
node bin/quality-center.mjs validate --catalog "$PRIVATE/quality.json" --report "$REPORT"
node bin/quality-center.mjs publish --catalog "$PRIVATE/quality.json" --report "$REPORT" --directory "$CENTER" --offline
```

在「质量巡检 → 巡检分类与扫描范围」分别查看源码归属、选择器盘点和[运行覆盖率](../../packages/quality-contract/README.md#运行覆盖率)。进入「组件质量 → 项目全景」按组件查看实测结果和未测量文件。组件关联完整只能说明已登记代码的责任边界。行覆盖率和分支覆盖率以实测文件为分母。

## 接入自己的仓库

- `--root DIR` 指向目标 Git 根目录，默认调用目录。仓库须有提交。GitHub 仓库从本地 origin 读取 owner/repo。无 origin 的样例以 `local/<目录名>` 区分，跨目录同名项目请隔离快照目录，避免混入同一项目。其他托管端可通过独立生成的项目报告导入。
- `discover` 仅做静态分析，输出供人核对的建议。Node 读取根包、直接依赖、部分包目录、顶层和一层具名套件的字面量测试。Python 扫描根和 src 中的模块、测试方法及根 requirements.txt 的简单声明。动态生成的测试可能遗漏，名称相同也不能证明行为一致。
- `init` 默认按已跟踪的项目文件和测试路径识别适配器。也可以显式指定 `--adapter node`、`--adapter python` 或 `--adapter mixed`。可追加 `--template FILE` 复制已核对的同仓清单，全零参考 SHA 会替换为当前提交。默认路径 `.quality-center/project.json` 可提交到项目版本库。团队共享时建议通过 `--catalog quality.json` 明确指定可跟踪的位置，后续 doctor 和 collect 使用相同参数。显式文件路径相对调用目录。初始化和输出文件均不覆盖已有文件。
- `doctor` 核对仓库、选择器、文件位置与引用，列出未关联组件、未映射行为等问题。`collect` 才实际执行用例。可追加 `--interfaces FILE` 附上同仓接口观测。启动前后核对提交、清单字节和工作树清洁状态，不能识别所有未提交改动或忽略产物的变化。使用干净检出和项目原有构建步骤。
- `impact --report FILE` 按[轮次接入规则](#轮次接入规则)查找对照，指定 `--previous FILE` 固定对照。可加 `--contract ID`、`--component ID` 或 `--dependency npm/@deepseek-ai/cordis` 追问特定对象。变化、异常执行、明确依赖和历史使用方共同决定建议范围。未知关联单列，不据此跳过全量检查。
- `publish --catalog FILE --report FILE --offline` 导入调用目录下的 `.quality-center/reports/`。可传 `--directory DIR` 隔离项目数据，用 `--shadow FILE` 导入独立完整文件核对回执，或用 `--experiment FILE` 导入基线试验。省略 `--offline` 时只写报告。相同仓库、运行号及内容重复导入不重算，冲突保留原件。没有网络上传。详见[工作台与离线页](quality-center.md)。
- `doctor` 和 `collect` 的退出码 1 表示存在待复核项，仍能取得 JSON。退出码 2 表示输入、来源或操作错误。`collect` 未指定 `--output` 时输出报告本身，指定时输出摘要。不要把未取证、脏检出或缺映射视作全仓通过。

## 组合模板、分类巡检和整改

从发现到办理见[巡检整改与 Agent 任务编排](quality-remediation.md)。可直接补证、申请调查，或将明确的修复关联同仓工单。

[设计说明](../explanation/design/quality-center.md)定义十类资料和七个管理维度。先看 `discover` 输出的 `plan`。它列出候选模板、逐项建议、源码和测试文件、插件的 `provides` 与 `consumes` 以及装配文件。维护者确认后用 `init --adapter node --templates node,module,cli,plugin` 创建清单。可选值有 `node`、`python`、`module`、`cli`、`web`、`api`、`plugin`、`workflow` 和 `driver`。模板可组合，执行适配器由 `--adapter` 独立选择。没有模板文件时，省略 `--templates` 会写入扫描建议，业务映射保持空白。已有同仓清单可配合 `--template FILE` 保留原字段，显式列表会替换其模板选择。

扫描只读 Git 跟踪的 JS、TS、Python 源码和 Cordis 补丁。插件候选支持入口注入、作用域注入、提供服务、Cordis Service 子类与直接相对导入的字符串常量。计算生成的名字、多层转导、同名变量和条件分支需要人工核实。最多盘点 2048 个路径，单份解析内容上限 512 KiB，源码及补丁、测试选择器分别受 16 MiB 总量限制。遇到截断、路径异常或损坏配置时查看 `truncated` 和 `scope.issues`。测试辅助文件也可能进入候选。

在 v1 清单上按需组合下列可选项，详见[清单 Schema](../../packages/quality-contract/schemas/v1/catalog.json)。

| 字段 | 填写方式 |
|---|---|
| `title`、`behaviors[].title`、`contracts[].title` | 可选的项目名、场景短标题和服务名。分别回退到仓库名、行为预期和接口 ID。每项限 180 字符，不能全空白或含控制字符。项目与用例仍按原有标识关联 |
| `quality` | `templates` 为非空去重列表。登记 `framework`、所需 `runtime`、规则文件列表 `rules` 和基线入口文件 `baseline`。后两者只定位仓内依据 |
| `components[]` | 用 `responsibility` 写职责，`architectureLayer` 写项目自定义架构层。驱动与工作流在相应模板下分别用 `type: "driver"` 和 `type: "workflow"`，检查各自恢复用例。核对 Cordis 补丁时可用 `attributes.plugin` 写包名 |
| `contracts[]` | 稳定 `id`、可选 `paths` 和 `version`、本仓 `providerId` 或 `external: true`、`consumers` 列表。每个消费者有 `componentId`，可写 `optional` 和 `version`。必需关系缺少提供方会进入巡检。行为的 `interfaces` 应包含对应 ID，原命令名可并列保留 |
| `sharedKey` | 每个接口可登记一个带命名空间的共享标识，例如 `dsh/webServer`。同仓唯一，两仓明确登记相同值才汇总 |
| `assemblies[]` | 每项包含 `id,host,profile,componentIds`，用 `paths` 指向配置或测试装配代码。同一插件可以在多个组合中分别登记 |
| `quality.tracking[]` | 从巡检复制问题 ID，登记如 `{"id":"responsibility.decoder","owner":"设备组","ticket":"Q-51"}`。跟踪状态由下次采集更新，工单须另行办理 |

`doctor` 做静态核对，`collect` 增加实际用例结果。两者的 `audit` 都给出分类、未关联路径、问题 ID、负责人和建议。启用 `quality` 后有巡检发现会返回 1。旧清单保留原退出语义。发布导入会校验原始字段，页面与 `overview` 按每轮快照重新计算。勿用摘要覆盖原始回执。

对已经登记的测试文件，继续检查文件内有没有漏登的测试。对照 `doctor` 返回的 `scan.testSelectors` 和采集报告的 `governance.scan.testSelectors`。每个文件记录可静态识别的不同选择器数、唯一匹配的登记 ID 和同名歧义 ID。未登记的名称留在项目内，`audit.uncovered.selectors` 只列文件和数量，按 `discover` 的本地结果补查。动态名称和不支持的语法可能无法识别，看到截断、扫描范围缩小或旧报告缺少明细时，先补证据再判断旧问题是否解决。

如需验证所有文件内用例，参阅[整改整文件复测](quality-remediation.md)。可信 Node 检出可用 `quality-center collect --jobs 4` 并行运行独立测试文件，范围 1 至 8，默认串行。共享端口或计时敏感的测试应串行执行。输出沿用清单顺序。大报告先移除 JSON 缩进，快照仍受单份 1 MiB 与目录 16 MiB 限制。

### 自动登记已有测试

以下操作从项目现有基础清单 `BASE` 开始，`ROOT` 指向项目 Git 根目录。在测试中心检出执行。输出路径指向尚不存在的本地文件，保存在项目私有目录。静态扫描只读取 Git 索引中的候选，跳过软链接，不运行项目测试。只接受 `test/` 或 `tests/` 下适配器支持的路径。Node 盘点顶层调用和静态标题，Python 盘点类下的测试方法。其他框架、辅助文件、动态生成的名称和外部执行层需要单独核对。

**一次性补登记**

```sh
node bin/quality-center.mjs enroll --root "$ROOT" --catalog "$BASE" --output "$DRAFT"
```

在本地阅读 `DRAFT` 的 `candidates`。同一文件同一名称只出现一行，`occurrences` 大于 1 时先消除歧义。`relatedBehaviorIds` 仅列同文件已登记用例的关联。逐项核对源文件断言和行为预期，经项目确认后将要登记的条目标为 `"selected": true`，填写非空 `behaviorIds` 并核对层级 L0 或 L1。可以保留自动生成的 ID 或使用项目约定的稳定 ID。已登记用例改名时应更新原绑定并保留原 ID。没有合适行为时先在基础清单补充预期，重新生成草案。

```sh
node bin/quality-center.mjs enroll --root "$ROOT" --catalog "$BASE" --review "$DRAFT" --output "$NEXT"
node bin/quality-center.mjs doctor --root "$ROOT" --catalog "$NEXT"
```

核对新清单 `NEXT` 与 `BASE` 的差异，再由项目决定是否纳入版本库。草案绑定仓库、适配器、当前提交、基础清单和选中测试文件的字节摘要，过期需重做。草案含未登记测试名称，勿提交给测试中心或作为公共 CI 产物。摘要只用于核实输入，无法认证审核人身份。登记成功后仍须在可信检出执行 `collect`。

**按版本化规则反复重建**

项目可在仓库维护一份精确规则，按同一份基础清单生成本次采集输入。下例假定温度项目已经定义 `alarm.threshold` 行为，基础清单尚未关联该测试。完整温度样例已包含这条关联，重复登记会被拒绝。

```json
{
  "schemaVersion": 1,
  "mode": "registration-rules",
  "repository": "local/temperature",
  "adapter": "python",
  "entries": [{
    "file": "tests/test_temperature.py",
    "name": "TemperatureTests.test_threshold",
    "id": "threshold",
    "level": "L1",
    "behaviorIds": ["alarm.threshold"]
  }]
}
```

```sh
node bin/quality-center.mjs enroll --root "$ROOT" --catalog "$BASE" --rules "$RULES" --output "$NEXT"
```

`--rules` 和 `--review` 二选一。规则允许跨提交使用。每次均用基础清单重建，选择器缺失、歧义、重复或引用未知时整批拒绝。项目也可用自己的生成器维护映射。输出摘要分别列出候选测试文件数、实际盘点文件数与未盘点文件数。未盘点可能源于辅助文件或不支持的语法。范围截断时退出 1，先核对实际范围。输入错误或输出文件已存在时退出 2。

### 按轮次生成登记规划

`discover` 向本地维护者列出源码与候选测试名称。需要补登记时，可以用本轮正式报告 `RUN` 和快照目录 `CENTER` 生成规划。`PLAN` 指向尚不存在的文件。

```sh
node bin/quality-center.mjs plan --report "$RUN" --directory "$CENTER" --output "$PLAN"
```

核对 `groups.mapping` 中的业务预期，按 `groups.tests` 的文件和稳定 ID 查漏登、同名与未通过证据。未登记的测试名称不会进入规划。按 `groups.source` 核实源码与插件归属，再按 `groups.dependencies` 补充依赖的消费组件。动态测试若在干净检出的同轮整文件中唯一通过，单列在 `scope.runtimeSelectorIds`。缺少扫描明细时计数可以为 `null`。选择器盘点不完整时，`scope.missingSelectors` 为 `null`，`scope.knownMissingSelectors` 只列已盘点文件中的已知缺口。结合 `scope.warnings` 复核范围，避免误认问题已关闭。输出可供 Agent 辅助整理，需由项目评审清单变更。

### 在每次采集后持续巡检

日常监测使用 [`sync`](quality-sync.md#主线结果和变化检测)。若要在原有采集或 CI 汇总后单独分析报告，可运行以下只读命令，首次使用无需历史。

```sh
node bin/quality-center.mjs patrol --report "$RUN" --directory "$CENTER" --output "$RESULT"
```

`patrol` 针对传入的报告，不能据此认定它是远程最新主线。自动选择遵循[轮次接入规则](#轮次接入规则)。需要离线复查原结论时可用 `--previous FILE` 替换 `--directory`，指定同仓更早的另一份报告。目录中的同运行号与本轮内容冲突时拒绝比较。

| `patrol.status` | 如何处理 |
|---|---|
| `initial` | 首次盘点。核对本次通过数和待处理项，不将存量算作新增 |
| `incomplete` | 检出不稳定、旧报告缺摘要或范围不完整。先看 `warnings`，同时处理已知变化 |
| `attention` | 展开选择器变化、移除登记、退步用例、改绑及新增问题，复查断言和回执 |
| `steady` | 可比范围内未发现新增风险。存量缺口、未纳入的框架与独立保护仍需分别核实 |

目录读取无异常时，`steady` 或首次有登记用例、全部通过且无巡检发现的 `initial` 退出 0。`passed`、`total` 和 `findings` 分别给出通过数、登记数和待处理数。其他有效巡检结果退出 1，输入错误退出 2。采集与巡检要分别保留退出状态，即使巡检退出 0 也不能覆盖原测试或采集失败。每轮仍由项目按原流程决定何时发布快照。页面、`quality-center overview`、MCP 的 `quality_projects` 和 `quality_plan` 可读取相应结果。选择器摘要保留重复次数，等量变化可能来自改名、替换或新增同名定义。核对具体名称需回到项目本地。

### 区分装配与运行

装配清单描述要检查的组合。由项目在实际宿主内读取运行状态，逐一核对包入口和组件。一个宿主可同时包含多组成员。只对同一作用域、同一时点实际激活的组合出具加载记录。默认装配应在动态启用之前检查。若本地验收使用模拟的服务提供方，可按[测试夹具约定](../../packages/quality-contract/README.md#区分验收夹具和实际的服务提供方)单独登记其文件版本，保留正式提供方和消费者。

`--observations FILE` 接收宿主输出的 JSON 数组，每个装配成员只保留该次观测的最终状态。以下为格式示例，仓库、完整提交、组合、时间和证据相对路径应替换为实际值。

```json
[{
  "repository": "example/project",
  "headSha": "0123456789abcdef0123456789abcdef01234567",
  "assemblyId": "quality", "host": "DSH", "profile": "quality",
  "componentId": "qualityCenter", "status": "loaded",
  "observedAt": "2026-12-12T01:00:00.000Z",
  "evidence": "reports/quality-host.json"
}]
```

`status` 可填 `loaded`、`unloaded`、`failed`。可选的 `source` 分别用 `local`、`host`、`ci` 标记本机临时装配、宿主和 CI 观测。无记录时为待验证。采集会拒绝仓库、提交、宿主、组合、成员不符的记录。工具只核对字段和关联，证据文件由项目保存，观测时间用于追溯，不能证明服务此刻在线。外部运行器可在报告的 `governance.observations` 放入同一数组，`governance.tracked` 放入合同与装配等文件的 `{path,blob}` 数组。与 CLI 帮助采集的 `--interfaces` 分开使用。

### 可以直接交给项目 Agent 的任务

> 请使用测试中心接入 Skill 盘点当前仓库。保留已有目录、测试框架和稳定 ID。如果已有清单，请保留其入口并列出差异。先给出扫描范围、模板建议、组件和服务关系，再从关键功能逐项追到测试断言。把有来源的事实、推断的映射和待负责人确认的预期分开列出。对缺少保护的行为，说明风险、建议补测内容和验收方式。未经确认的预期保留为待确认项。

### 双项目验证

已完成 Python 例子后，把 [Go 格式示例](../../packages/quality-contract/examples/project-report.json) 导入同一目录。

```sh
source_dir=packages/quality-contract/examples
node bin/quality-center.mjs publish --catalog "$source_dir/catalog.json" --report "$source_dir/project-report.json" --directory "$sample/center" --offline
node bin/quality-center.mjs overview --directory "$sample/center" --kind all
```

应能同时看到 `local/temperature` 和 `demo/temperature`。每个项目按自己的用例 ID 和运行号保存记录。需要实包核验时参阅[独立适配示例](../../examples/quality/tunnel/README.md)。
## 固定业务保护范围

项目可按需启用业务保护。缺少业务基线不会阻止主线监测就绪。启用后，业务基线与项目清单分开版本管理。项目负责人确认哪些功能关键、哪些行为不可退化、业务影响和缺陷来源，Agent 对照清单整理组件、接口和测试定位。参见[业务基线示例](../../examples/quality/tunnel/pilots/tunnel-business.json)。

- 顶层固定 `schemaVersion: 1`、`mode: business-baseline`、`repository`、正整数 `version` 和确认资料所依据的完整提交 `sourceSha`。
- `features` 每项保留稳定 ID、标题、影响、`critical` 或 `important` 级别和非空 `requirements`。每条要求固定行为 ID、行为版本、预期原文、组件、接口和用例 ID。可选 `defect` 对应原缺陷号。无用例时显式给出空数组。
- 可选顶层 `defects` 列出每个被引用的缺陷。每项提供 `id`、`title`、`beforeSha`、`fixSha`。两个提交须为不同的完整 SHA。若提供此表，要求中的每个缺陷须恰好有一项详情。缺少工单号时可使用已核实的修复提交标识。
- `cases` 按 ID 去重，固定相对路径、精确测试名称和测试层级。每个 ID 都须被引用。同一条用例可保护多个场景。自动发现或新登记的测试不能替代原用例。

将 `REPORT` 设为项目报告，`BUSINESS` 设为同仓业务基线，`CENTER` 设为本机快照目录。

```sh
node bin/quality-center.mjs publish --report "$REPORT" --business "$BUSINESS" --directory "$CENTER"
node bin/quality-center.mjs business --report "$REPORT" --directory "$CENTER"
node bin/quality-center.mjs overview --directory "$CENTER" --kind all
```

`publish --business FILE` 可独立使用。同仓同版不同内容拒绝覆盖。复核变更后递增版本再导入。中心默认按最高有效版本评估，若最新版本已损坏或冲突，先恢复原始资料或核验更高版本。基线摘要可识别内容差异，负责人和基线文件来源由项目在中心外核实。

`business` 按[轮次接入规则](#轮次接入规则)选择对照。时间相同按运行号升序定位，不能互作对照。可用 `--previous FILE` 指定更早的同仓记录，或用 `--baseline FILE` 仅在本次查询使用指定版本。可按 `--component`、`--contract`、`--dependency` 指定复测范围，`--output FILE` 只写新文件。同仓、同完整提交的独立复跑单列在 `independent`，需核实的记录会提示复核，不计入功能分母。退出 0 表示基线内未发现已知风险，1 表示高风险、需复核、证据不足或有记录被隔离，2 表示输入或操作错误。按示例仅指定采集接口时，核验后的 v2 样例有两项功能受影响、五条去重复测用例。指定复测范围会提示复核并返回 1。检查 `summary` 中的缺口和失败数，再从 `defects` 读取每项缺陷的关联功能、行为、用例和本轮状态。只读 MCP 的 `quality_business` 使用相同结果。

需留存某次业务评估时，先发布原始回执和基线，再独立运行 `node bin/quality-center.mjs publish --assessment "$ASSESSMENT"`。输入使用该次未指定组件、接口或依赖筛选的业务查询输出，详见[如何保留原评估](quality-center.md#如何保留原评估)。

## 供其他技术栈使用的 v1 契约

[独立契约包](../../packages/quality-contract/README.md)提供机器可读的 Schema、语义校验和可直接运行的示例。清单固定 `schemaVersion: 1`、`repository`、`sourceSha`、`components`、`behaviors`、`cases`，本地采集可在 `adapter` 指定 node 或 python。`sourceSha` 是编制清单时的参考提交，实际受测提交单独记录。以[Python 样例](../../examples/quality/python/quality.json)和[校验逻辑](../../packages/quality-contract/catalog.mjs)为准。

| 对象 | 项目维护的内容 |
|---|---|
| 项目 | 可选短标题 `title`、产品版本 `version`。不确定时省略，实际受测提交始终独立保留 |
| 组件 | 稳定 `id`、`title`。可选 `type`、`version`、字符串字典 `attributes`、仓库相对文件或目录 `paths`、内部被依赖方 ID 列表 `dependsOn`。允许相互依赖，分析会去重 |
| 可观察行为 | `id`、`feature`、正整数 `version`、`expect`、`variant`、`componentIds`、`interfaces`。可选短标题 `title`、缺陷来源短标签 `defect`。此处的版本表示行为修订号。类型可取 normal、error、boundary、recovery。项目负责定义预期，无法证实的保护保留为未映射 |
| 用例 | `id`、`behaviorIds`、`level`、`file`、`name`。执行适配器只接受 test 或 tests 目录内的 L0/L1。Node 精确匹配顶层 `*.test.js`、`*.test.cjs` 或 `*.test.mjs` 标题。Python 使用 `test*.py` 或 `*_test.py` 中的 `ClassName.test_method` |
| 外部依赖 | 可选 `dependencies`。每条包含 `ecosystem`（默认 npm）、`name`、`version`、`declared`、`source`、`kind`、`componentIds`。版本未知填 null。来源指向仓库内的声明文件。生态、名称、位置和依赖类型组成唯一键。非内置生态由项目提供声明，使用已登记的组件 ID |

使用 Java、硬件或其他运行器时，项目可直接构造 `mode: project-report` 的 JSON。顶层带 `schemaVersion: 1`、`catalog`、`catalogDigest`（原清单字节的 SHA-256）、`headSha`（完整 40 位）、唯一 `runId`、UTC 毫秒 ISO 格式 `startedAt`、布尔值 `dirty` 与 `checkoutChanged`、`runtime`（旧报告可用 `node`）及 `files`。同仓每轮单独保存。每个文件含 `file,success,results`，每条结果含 `id,status`，可加 `line,durationMs,children`。状态支持 pass、fail、skip、todo、ambiguous、unobserved 和 incomplete。L2 实包、L3 专项只导入已采集证据。文件失败单独提示，缺少用例事件保持未取证。未知主版本拒绝，未知非展示字段丢弃。参考[报告读端](../../packages/quality-center/src/records.mjs)。

新增可执行适配器时，复用[发现与采集入口](../../packages/quality-cli/adapters/index.mjs)，为选择器和隔离输出增加正反例。可用[接入 Skill](../../skills/quality-center/SKILL.md)整理待确认的映射。

## 持续采集与 CI 分片

此处的 CI 分片只接受本地可完整执行的 L0/L1 清单。存在外部运行器专属用例时，交由项目按层采集并提交完整报告。规划、执行和汇总使用同一份清单。选择可信的测试中心工具和干净的项目检出，输出放在检出之外。由项目 CI 独立给出预期仓库、实际应测的完整 SHA、触发来源、唯一运行号和运行时。普通 PR 用 `pull_request`，批准后重测用 `approved_retest`，合并队列用 `merge_group`。重跑须换运行号，批准后重测须核对实际合成的受测版本。不要从待核对的分片反推这些值。

下面用本页 Python 样例演练。单个测试文件取一个分片。较大的项目可按文件分成 1 到 64 片，不得超过文件数。操作员可用 CI 作业矩阵并行执行各片。每个作业独立保存自己编号的 JSON，汇总目录只放这些文件。

```sh
cd "$sample/temperature"
trial=$(mktemp -d)
mkdir "$trial/receipts"
quality_center_demo ci-plan --catalog quality.json --repository local/temperature \
  --head "$(git rev-parse HEAD)" --trigger pull_request --run "local-$(date +%s)" \
  --runtime "Python $(python3 -c 'import platform; print(platform.python_version())')" \
  --shards 1 --output "$trial/plan.json"
quality_center_demo collect --catalog quality.json --ci-plan "$trial/plan.json" --shard 1 \
  --output "$trial/receipts/1.json"
quality_center_demo ci-merge --plan "$trial/plan.json" --catalog quality.json \
  --receipts "$trial/receipts" --output "$trial/run.json"
quality_center_demo publish --catalog quality.json --report "$trial/run.json" --directory "$sample/center" --offline
cd "$QUALITY_ROOT"
```

单片仅核对该片执行结果，不能直接当作项目报告导入。汇总核对计划摘要、仓库、SHA、环境、清单、完整文件和用例集合，并对整份报告重新巡检。执行失败或有待复核项时保留有效报告，退出 1。拒绝的输入退出 2，不能把旧文件当作新结果。流水线须保留失败分片，单独处理检查结果和归档，不要用无条件成功掩盖错误。

计划、生成的分片和汇总结果需由项目的受信运行器保管。校验能发现不一致，不能认证托管身份或阻止一并伪造全部输入。项目可以只在自己的归档中保存汇总 JSON，按授权转入测试中心。撤回接入时删除附加的上报步骤，保留原有测试与交付检查。

## 只读 MCP 查询

将客户端的可执行程序设为 `node`，参数依次为 `bin/quality-center.mjs` 的绝对路径、`mcp`、`--directory` 和本地报告目录绝对路径。避免使用会在标准输出添加前缀的包装器。

```sh
node "$QUALITY_ROOT/bin/quality-center.mjs" mcp --directory "$sample/center"
```

查询可用 `kind` 选择与总览相同的分类。单仓查询可传 `runId` 固定历史轮次，同时给出分类与运行号时两者必须相符。无远端的示例可用 `{"kind":"development"}` 查总览。

| 查询工具 | 输入与结果 |
|---|---|
| `quality_projects` | 空对象只查远程最新主线，返回 `projects[].monitoring` 的测试结论、通过数与变化摘要，单列缺证项目。其他分类按需查询历史 |
| `quality_plan` | `repository`，按同仓对照轮次比较登记增减与持续巡检结果，可选 `group` 为 mapping、tests、source 或 dependencies |
| `quality_component` | `repository` 和 `component`，返回职责、功能、依赖、接口、装配和用例 |
| `quality_dependencies` | `repository`，可传 `dependency` 如 `pypi/ujson`，列同一依赖的各项目版本与使用方 |
| `quality_business` | `repository`，可按组件、依赖、接口查业务预期、退化、风险及复测建议 |
| `quality_protection` | `repository`，按完整提交查独立保护，专项结果另需清单摘要匹配。空列表表示没有匹配证据 |
| `quality_impact` | `repository`，可按 `component`、`contract` 或 `dependency` 追踪复测范围 |

除项目列表外均可用 `runId` 定位同仓旧轮次。工具每次重新读取指定目录，不接受测试命令、路径或报告写入。向 Agent 提供目录访问权前，确认目录内的项目都可供该 Agent 查看。映射编制、采集和显式导入仍由经授权的项目方通过 CLI 完成。

## 首次接入的交付物

另一位维护者应能定位版本化清单并复现采集，或用原有框架生成可校验报告。至少选一项关键功能，追到组件、适用的依赖和接口、断言及执行结果。在总览核对主线提交和轮次、未映射行为、未验证环境和后续责任人。正式要求见[测试中心实施 Spec](../reference/quality-center-spec.md)。
