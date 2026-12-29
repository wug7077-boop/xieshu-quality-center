# 跨项目巡检与可选名册接入

独立模式使用[本机项目列表](#多项目持续核对)，只涉及远程主线核对和显式授权的采集。其他语言的报告可直接[成对导入](quality-onboarding.md)。后文所有 `HOST_ENTRY` 命令都使用注册了相应能力的[宿主入口](quality-host.md)。

## 从受管名册生成接入配置

仅接入名册的宿主需要这一步。`REGISTRY` 指向该宿主的登记库，`WORKSPACE` 指向可信 Git 检出的父目录，`CENTER` 指向测试中心报告目录。

```sh
node "$HOST_ENTRY" onboard --registry "$REGISTRY" --workspace "$WORKSPACE" --output projects.review.json
node "$HOST_ENTRY" sync --registry "$REGISTRY" --config projects.review.json --directory "$CENTER" --offline
```

1. `onboard` 只读名册和工作区的一级子目录，按 GitHub origin 匹配活跃仓库。只创建指定的新配置文件。用 `--config projects.json` 保留已选定的检出和清单，输出改用绝对路径。现有路径优先，身份不符要核对，工具不会私自改选。多份检出显示 `ambiguous`，缺检出显示 `unconfigured`，均需指定唯一可信位置。已停管的项目不写入新配置。
2. 自动发现的检出只填 `root`。`catalogCandidate` 仅提示默认位置存在普通文件。对照下方配置格式和项目测试命令，核实测试副作用。需要执行的项目由维护者明确填写 `catalog`。没有内置适配器的项目可保持只读，按原框架导入回执。配置含本机路径，应留在本机。
3. 首次运行可只给 `sync --registry "$REGISTRY"` 盘点缺口。指定名册后，每轮只核对活跃且已配置的仓库。停管或不在名册中的配置显示 `inactive`。新增仓库即使还没有回执也可在「接入与持续巡检」看到。名册读取失败时不退回旧名单执行。仅提供 `--config` 时按本机清单独立管理，无法判断名册遗漏或停管。
4. 接入和同步命令的退出码 1 表示存在待确认项，生成的草案和已完成的巡检仍可使用。退出码 2 表示操作未完成，检查配置、登记库或存储。名册最多 100 个活跃项目，本机清单最多 100 项。

## 多项目持续核对

需要补采加载状态时，为已指定清单的项目增加本机 [observations 数据文件](quality-remediation.md#接入宿主观测)。带名册的巡检同时刷新本目录的关联任务进度。委派须由操作员在[整改流程](quality-remediation.md)中另行确认。

用本机配置列出明确允许的仓库和检出。相对路径按配置所在目录解析。以下示例中第二个项目只核对远端。即使要求强制复测，只提供 `root` 的项目也不会执行测试。

```json
{
  "schemaVersion": 1,
  "projects": [
    {"repository":"team/app","root":"../app","catalog":"./app.json"},
    {"repository":"team/service","root":"../service"},
    {"repository":"team/mixed","root":"../mixed","catalog":"./mixed/quality.json","report":"./mixed/project-report.json"}
  ]
}
```

```sh
node bin/quality-center.mjs sync --config projects.json --directory "$CENTER" --offline
node bin/quality-center.mjs sync --config projects.json --directory "$CENTER" --mode collect --interval 30 --offline
```

首条只核对一次。第二条在前台持续运行，每次结束后等待 30 分钟。省略 `--interval` 仅执行一轮。可用 1 至 1440 分钟的间隔，停止前台命令即可停用。每轮重读配置，不安装服务。只对已授权且已准备好依赖的可信检出使用采集模式，测试初始化代码会执行。配置文件不接受命令。

- `refresh` 通过检出目录确认远程仓库身份，核对远程默认分支和最新提交。结果采用已入库回执的清单，本地开发清单和未提交改动不会影响主线判定。页面的「刷新记录」只读本机快照。
- `collect` 在仓库、远端默认分支、完整 SHA 和清单摘要匹配时复用现有回执，失败回执也保留。缺少匹配时，先确认检出干净且版本一致，再采集并发布。需主动复测或环境发生变化时用 `retest`。
- `checkout-required` 表示该检出需要更新或清理。程序不会切换工作树、拉取代码、安装依赖或改写项目清单。某仓失败后继续核对其他项目。核对失败、缺证、测试失败或有待复核项时单次运行返回 1。输入配置错误返回 2。
- 手动 `collect --round mainline` 的前后观测也会更新主线指针，指定 `--directory "$CENTER"` 可避免写到默认目录。只读查询不刷新指针。目录接近 200 份或 16 MiB 时先另存完整归档，保留原运行、对照、关联及当时的基线。单份文件最多 1 MiB。发布前按整批新增量核对容量。若进程意外终止后出现写锁超时，先确认目录没有写入中的进程，再核查遗留的 `.quality-write.lock`。新记录带仓库摘要，能确认归属的损坏只隔离该仓。无法定位的损坏仍需核对整个目录。

### 两种采集来源

只配置 `root` 和 `catalog` 时，`sync --mode collect` 在需要新回执时启动本地适配器。加 `--index "$PRIVATE/index"` 可以在不同轮次间复用各仓的静态解析。`--full` 会跳过整轮复用并重建索引，`--mode retest` 会重新执行测试，同时允许复用静态解析。`refresh` 始终只核对主线。

示例第三个项目显式指定了 `report`。适合有构建、架构检查或专项运行器的项目。由项目运行器把当前完整 v1 报告原子更新到指定位置，中心只读取数据文件，配置不接收执行命令。`report` 必须配套 `catalog`，装配观测包含在报告内，不能另配 `observations`。

- `collect` 重新核对远程默认分支、提交、清单内容和各项执行回执。只接收工作树干净、覆盖全部登记 ID、来源与版本匹配的主线报告。失败回执同样入库并标示失败。新运行显示 `imported`，同一原件显示 `reused`。
- `retest` 需要新的运行号和更晚的启动时间。`--full` 还要求报告声明本轮采用全量静态扫描。缺少新报告、内容冲突、版本过期、报告不完整时返回 `report-required`，保留已入库证据并提示检查数据源。不会改用本地采集替代外部检查。
- 报告文件上限为 1 MiB。请用受信任的控制端管理路径和清单。运行覆盖率可通过[报告扩展](../../packages/quality-contract/README.md#运行覆盖率)传递。

### 主线结果和变化检测

每次核对都从远端 `origin` 读取 `HEAD` 的分支及完整 SHA。远端不可达、分支改名或提交前移时，旧报告不能补位。新提交没有匹配报告时列为缺证。有多次执行时只取最新的稳定主线回执，失败也如实显示。

监测范围包括已核对过远端、已有主线回执或明确纳入巡检的远程仓库。活跃名册中的未配置项目仍列为缺证。已停管项目及只有开发、PR、独立试验或本地样例报告的未纳管项目仅供回查。

- **首次采集**时 `patrol.status` 为 `initial`，`patrol.caseChanges` 为 `null`。登记用例非空、全部有完整通过证据且无待处理问题时就绪。无需补做上一次测试。
- **后续核对**自动取同仓、同分支、采集时间更早且提交不同的最近主线回执。跳过同一提交的重跑、开发分支、PR、试验和不稳定检出。比较范围由已采集的主线记录决定，可能跨越多次 Git 提交。
- **用例变化**按稳定 ID 计算。仅新增且已通过的用例不告警。删除、改绑、原本通过的用例失去通过证据会提示复核，显式执行失败显示 `failed`。例如删除一条同时新增一条，总量不变也会提示删除。删除旧失败用例不算修复。
- **业务基线可选**。未登记 `quality.baseline` 或未导入业务基线不会单独触发 `review`。主动登记的文件如果丢失，或已导入的业务要求缺失、改绑、未验证，仍按实际风险处理。纯契约报告可仅按登记用例检测变化，已有扫描范围缩小、证据丢失或扫描截断仍需核实。

`sync` 的 `projects[].patrol.caseChanges` 和 `overview` 中同名字段列出 `fromSha`（参照提交）、`added`（新增）、`removed`（删除）、`reassigned`（名称、文件、级别或行为集合改变）、`regressions`（仍在登记但不再有完整通过证据）。同一个 ID 可同时改绑和失去通过证据。工作台的「历史记录」可回看原件，不支持手选比较批次。

### 接入方如何读取结果

`overview`、MCP `quality_projects` 和 `GET /quality/api/projects` 的 `projects[].monitoring` 以及 `GET /quality/api/summary?repository=org%2Frepo` 的 `monitoring` 使用同一结构。只有当前主线有匹配回执时才返回。宿主可以直接展示 `passed / total`、`findings` 和 `caseChanges`。

| 字段 | 含义 |
|---|---|
| HTTP `status` | 主线回执可用性。`ready` 表示已匹配报告，该报告可能有失败 |
| `monitoring.status` | 当前测试结论。`ready` 为就绪，`review` 为待复核，`failed` 为执行或业务验证失败 |
| HTTP 摘要 `available` | 业务基线评估是否可用。未启用的项目仍可有完整的主线监测结论 |
| `monitor` | 最近巡检的运行记录。单独刷新远程指针或导入新报告后，优先读取当前 `monitoring` |

### 可选的宿主自采

若宿主提供 `selfCollector`，可使用 `node "$HOST_ENTRY" self --output "$REPORT"`。在配置中使用 `{"repository":"team/platform","collector":"platform"}`，仓库与采集器 ID 必须匹配宿主注册值。自采器自行负责项目专用的生成和观测。
### 让巡检随项目变化持续运行

```sh
node bin/quality-center.mjs sync --config projects.json \
  --directory "$CENTER" --mode collect --interval 30 --retest-after 1440 --offline
```

示例每轮完成后等待 30 分钟。只有 `collect` 允许指定 `--retest-after`，按回执开始时间计 1 至 525600 分钟。例中满一天后即使提交和清单未变也重新采集。省略时继续复用匹配回执。测试环境改动可单次显式复测。只读模式会报告配置清单变化或失效，不执行测试。

每个快照目录只使用一组巡检配置。同目录并发进入时后到者退出。首轮配置不可用时立即报错，已启动的循环在后续轮次遇到整轮错误时输出错误并按原间隔重试，保留上次完成时间。页面提示到期只表示尚无新摘要，不能据此确定进程是否在运行。停止前台循环可在两轮之间按 Ctrl+C。异常中断后的锁处理见[恢复说明](#核实在线状态与恢复)。

快照目录内的 `.quality-monitor` 保存最近逐仓状态、用例变化计数和最多 20 条汇总，原子替换，不占用测试轮次。`previousStatus` 只描述相邻两次同步的状态变化。CLI `overview`、只读 MCP `quality_projects` 和测试中心的 `api/records` 读取同一份校验后的摘要。

`sync` 和 `mainline` 不刷新开发任务或本地分支状态。需要宿主任务、部署验收或本地检出记录时，可显式使用 [`remediate refresh`](quality-remediation.md) 更新 `.quality-work` 和 `.quality-checkouts`。前台同步不会启用常驻巡检或写入远端。

## 配置常驻巡检

仅需要定期采集时可直接使用上文的前台循环。常驻服务需要宿主提供监督进程，`service` 命令只管理该进程读取的本机策略。独立 CLI 不会安装、启动或注册操作系统服务。以下命令适用于已实现监督能力的宿主。

先用一次同步检查项目范围，再执行以下命令。默认每轮结束 30 分钟后只读核对，整轮超时 60 分钟。省略 `--config` 时只盘点名册。启用与配置分开，配置后先核对返回的模式和时间。

```sh
node "$HOST_ENTRY" service configure --registry "$REGISTRY" \
  --config projects.review.json --directory "$CENTER" --interval 30 --timeout 60 --offline
node "$HOST_ENTRY" service start --registry "$REGISTRY"
node "$HOST_ENTRY" service status --registry "$REGISTRY"
```

- `start` 登记启用意图，重复调用不加轮。出现 `pending` 表示请求待接管。若一直等待，核对宿主进程、登记库和策略位置。
- `running` 表示正在巡检，`waiting` 表示等待下轮。若要提前核对，执行 `node "$HOST_ENTRY" service run-now --registry "$REGISTRY"`。已有巡检时合并请求。服务控制命令成功只说明本机操作已受理。巡检结果查 `attempts`，各仓明细查 `quality-center overview --directory "$CENTER"`。
- 确认允许执行项目测试后，先停用，在配置命令追加 `--mode collect --retest-after 1440` 再启用。仅允许指定有清单的可信检出，配置应放在维护者控制的位置。每轮重新读取配置，修改配置会影响执行范围。常驻模式不接受 `retest`、任意命令或其他执行器。超时和间隔分别允许 1 至 1440 分钟。
- 在本机用 `node "$HOST_ENTRY" service stop --registry "$REGISTRY"` 停用。运行中的任务进入 `stopping`，等到 `stopped` 再重新配置。更换快照目录前执行 `node "$HOST_ENTRY" service remove --registry "$REGISTRY"`。移除只清理服务策略与对应状态，保留巡检摘要和测试原件。重新配置重置最近执行列表。
- 不传 `--registry` 使用控制端默认登记库。Git 工作树可能共享同一登记库。隔离试验请另用测试库、独立快照目录和空闲端口，不对真实控制库执行试验命令。

## 核实在线状态与恢复

| 现象 | 核对和处理 |
|---|---|
| `offline` 或 `stale` | 核对宿主进程、心跳时间和登记库。旧报告仍可查看，不能据此判断当前状态 |
| `retrying` | 检查执行失败原因和宿主记录的下一次尝试时间 |
| `busy`、`timeout`、`interrupted` | 核对是否还有前台巡检、单轮耗时或异常退出。新式锁用本机进程号和唯一标记辨别失主。存活或身份不明的锁不抢占，旧文件锁需人工确认无人使用后处理 |
| 巡检过程中守护进程退出 | 重启守护进程或直接执行 `stop` 都会保留一次中断。若退出前已申请停用，则记为 `cancelled`。重复停用不会增加记录。最近完整巡检时间保持不变 |
| `config`、`error`、`storage` | 分别检查名册和配置、逐仓访问与采集环境、存档容量和写入权限。修复后可立即核对。文件数量或总字节达到八成时总览提示归档，不自动删除历史 |
| 已停用但快照目录掉线 | 以本机 `service status` 回读为准。恢复原目录后可再次停用以同步公开状态，再按需移除。目录暂不可用时先保留策略，避免留下旧目录绑定 |

私有策略保存在登记库旁的 `<登记库文件>.quality-patrol`，只允许所属用户读写。勿提交或放入报告目录。公开的 `.quality-service` 只供展示，不授予任何执行权。CLI 总览、MCP 和浏览器返回脱敏后的 `service`。在线入口 `api/patrol` 只返回服务状态和最新摘要时间，最近十次执行与二十轮逐仓巡检摘要分开计数。离线文件记录导出时的快照，不跟踪心跳。
