# 从巡检发现到 Agent 整改与主线复核

先在测试中心选择项目，进入「巡检整改 → 整改任务」。**巡检无需 Agent。** 只缺少宿主回执时，先补采。缺口的原因或影响尚未明确时，可申请只读调查。已经明确的修复可直接核对工单并申请实施。两种委派分别确认。

本文以 `demo/sensor` 为例。`CENTER` 是本机记录目录，`CONFIG` 是项目列表。只读查看、导出草稿和分析预览可以独立使用。带 `REGISTRY` 的命令和实施预览需要[宿主入口](quality-host.md)，将该入口路径设为 `HOST_ENTRY`。宿主负责身份校验、授权和实际委派。

## 先看当前主线

1. 在「质量巡检」筛选负责人、工单或类别。单条发现可选「准备整改」核对登记、来源和已有跟踪。通过「查看所属问题组」进入对应组。
2. 在「待处理分组」核对范围。相同宿主的多条缺证、同一接口的多个使用方可以一起查。不同责任人或工单分开。每组最多 64 项，切换组可查原问题 ID。再次出现的同仓历史问题带有标记。
3. 展开「查看办理范围与验收条件」。可导出本地草案或工单正文。导出、只读 MCP 和页面刷新都不会派工。浏览历史、开发、PR、试验轮次时回到当前主线才能准备委派。页面的对照选择不改变任务范围。
4. 「Agent 进度」按编排运行号显示调查建议、待批准事项和 PR。与编排看板同宿主时可选「在编排看板核对」直达原任务，跳转不会提交裁决。单独装配或离线时展开编排记录查看查询命令。到「主线验收」看合入后的验证结果。离线页的时间只代表该次发布。

```sh
node bin/quality-center.mjs remediate list --directory "$CENTER" --repository demo/sensor
```

本机控制端使用登记库旁的私有预留，独立回读可信配置、工单、主线与证据来重建命令。原操作键缺失、超时或请求内容变化均拒绝受理。

取 `groups[].id` 作为后续 `--group`，不要把任意成员 ID 当成组号。Agent 可以调用本地只读 MCP 的 `quality_remediation`，仅传 `repository`。当前主线缺证时先按[轮次选择](quality-center.md#远程主线与轮次分类)取得同仓干净报告并核对远端。

## 先处理无需改码的发现

| 发现 | 办理 |
|---|---|
| 宿主未取证 | 按下文接入实际加载回执。缺证不能判定插件加载失败 |
| 用例缺回执 | 核实运行环境、选择器和用例层级，使用项目授权的测试方式取证。单凭登记不能通过 |
| 责任、基线或关键业务预期待确认 | 由负责人核对，保留决策和版本。调查可提供依据 |
| 运行失败、缺断言、缺接口覆盖或登记缺口 | 逐项查证。有明确修复范围时复用原工单，避免重复派工 |

### 接入宿主观测

在本机项目配置中给已授权的项目增加 `observations`，与 `catalog` 一样相对配置文件定位。只接收普通 JSON 数组文件，最大 64 KiB。由可信宿主或采集器在实际验证后原子更新。项目报告不能提供执行命令。

```json
{
  "schemaVersion": 1,
  "projects": [
    {"repository":"demo/sensor","root":"../sensor","catalog":"./sensor.json","observations":"./sensor-host.json"}
  ]
}
```

每条回执包含 `repository`、`headSha`、`assemblyId`、`profile`、`host`、`componentId`、`status`、`observedAt`、`evidence`。使用清单中的组合和成员标识、实际完整提交、UTC 观测时间与可追溯来源。只填真实观测。具体格式见[装配和加载证据](quality-onboarding.md#组合模板分类巡检和整改)。

```sh
node bin/quality-center.mjs sync --config "$CONFIG" --directory "$CENTER" --mode collect --offline
```

这会执行配置中已授权项目的测试。新回执在同一提交也能触发补采，内容未变化时按原复用与到期策略执行。提交不匹配、同版遗漏原成员、时间倒退、未来时间或同刻冲突时先排查回执。旧报告保留。默认 `refresh` 仅核对，`retest` 明确要求重跑。[常驻巡检](quality-sync.md#配置常驻巡检)使用同一规则。

## 预览并核对范围

下列命令只生成预览。分析仅使用本地记录。实施预览会读取 GitHub 当前开放工单及引用的方案，不创建工单。

```sh
node bin/quality-center.mjs remediate preview --directory "$CENTER" \
  --repository demo/sensor --group unmapped.alarm_dthreshold --action analyze
node "$HOST_ENTRY" remediate preview --directory "$CENTER" \
  --repository demo/sensor --group unmapped.alarm_dthreshold --action deliver --issue 51
```

- 对照 `draft.items`、`draft.issueBody`、`scope` 和实施时的 `card`。核实仓库、主线分支、完整 SHA、质量运行号、清单摘要、问题集合、操作、工单与修订。确认值是本次预览的 `confirmation`，不能跨组、跨操作或换工单使用。
- 实施工单必须与问题所属仓库、已跟踪的编号或链接一致。尚未跟踪的组需在工单的范围中逐项列出原问题 ID。项目负责人审核可执行范围。
- 调查、补采和关键预期确认互不替代。需要调整登记的负责人、工单或归并范围时，更新项目清单，重采后重新预览。
- 行为缺少用例时，核实功能、所属组件和预期。若原清单只有笼统的输入校验，而待保护的是异常时释放资源，可登记独立行为，保留原有映射。只有新增的行为获得直接用例和实际通过回执后，才能核销相应缺口。
- 实施前按宿主的审批流程核准 `card.revision`。中心只向宿主查询批准状态，不能自行批准工单。

## 操作员确认委派

**下列命令会向已配置的宿主提交真实任务。** 核实主线和清单，先预览并确认摘要。只有处于活跃状态且提供所需能力的受管项目可以委派。宿主实现传输和身份认证，中心不读取宿主内部工作流或凭据。

只读分析使用分析预览中的确认值。实施必须另行预览并确认同仓工单和版本。

```sh
node "$HOST_ENTRY" remediate dispatch --directory "$CENTER" --registry "$REGISTRY" --config "$CONFIG" \
  --repository demo/sensor --group unmapped.alarm_dthreshold --action analyze --confirm "$ANALYSIS_CONFIRM"
```

在宿主中按 `taskId` 回读原任务。分析请求的 `readOnly` 为 `true`。宿主应将项目资料和发现文本作为数据处理，保持调查只读。分析建议不自动发起实施。

经确认的实施任务按下列方式提交。

```sh
node "$HOST_ENTRY" remediate dispatch --directory "$CENTER" --registry "$REGISTRY" --config "$CONFIG" \
  --repository demo/sensor --group unmapped.alarm_dthreshold --action deliver --issue 51 --confirm "$DELIVERY_CONFIRM"
```

实施请求携带 `requireReview: true`。宿主负责工单准入、独立审查、CI、人工合并批准和批准后复测。候选变化必须重新核对。回执的含义见下表。

独立审查按开工时固定的范围和验收条件逐项核对。已编号的验收项须逐条回报。审查会话的提交偏离、工作树改动或回执缺项都会阻止直接发布。仅授权到 PR 时保留当前候选和 CI 证据，等待维护者核对实际 PR 与完整候选 SHA。

| 回执 | 操作 |
|---|---|
| `submitted` / `recorded` | 已从登记库确认本次受理或读到原任务。用 `taskId` 查原编排，勿另开普通交付 |
| `unknown` | 操作键已保留，暂未核实受理。使用原命令与同一确认值只回读，核对守护进程和原登记库。禁止删除标记、换摘要重发或把请求当作已派工 |
| `refreshRequired` | 受理状态已明确，公开进度未刷新，按下文重建 |
| 拒绝或冲突 | 核对授权、主线、清单、工单修订和在途任务。先处理原任务，再按当前主线重新预览 |

## 回读进度并验收

```sh
node "$HOST_ENTRY" remediate refresh --directory "$CENTER" --registry "$REGISTRY" --config "$CONFIG" --offline
```

此操作从登记库重建本目录已收录项目的进度，不执行测试。带登记库的巡检也会刷新。公开进度只保留最近最多 200 个任务，合计不超过 512 KiB。任务回执不包含凭据、私有工作树、原始简报或会话正文。损坏时单独提示，按上面命令重建。报告中的任务数据没有授权效力。

合入后，先按项目流程更新可信检出与清单，再用 `quality-center sync` 的 `collect` 或 `retest` 取得新主线报告。补登用例或接口时还需整文件证据。确认选中文件里的全部测试都可以在本机运行后，用下列命令采集并发布。包含已登记 L2 或 L3 用例的混合文件须先拆开。部分执行、跳过和旧格式回执不能证明整文件通过。

```sh
node bin/quality-center.mjs collect --round mainline --whole-files --root "$ROOT" --catalog "$CATALOG" --directory "$CENTER" --output "$REPORT"
node bin/quality-center.mjs publish --catalog "$CATALOG" --directory "$CENTER" --report "$REPORT" --offline
```

已向前推进的主线需要本机 Git 历史证明包含合入提交。历史不全时补齐可信检出后带 `--config` 刷新进度。程序不自行拉取仓库。

“复核通过”仅表示原问题在当前已核实主线的证据范围内逐条通过。检查范围缩小、原断言登记变化、用例移除、保护退化或缺少必要回执时保留人工核对。同一问题重现会再次列出。工单关闭、发布和部署验收各自留证。完整要求见[整改实施 Spec](../reference/quality-remediation-spec.md)。
