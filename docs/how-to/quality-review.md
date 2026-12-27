# 复核测试是否仍能保护原行为

## 对照历史缺陷

记录项目、缺陷编号、修复前后完整提交、原始失败依据、回归测试和当次实际运行环境。用独立副本验证已知故障能被断言捕获，确认恢复实现后用例能通过。分别标注历史复现、故障注入、模拟和当前版本实测。已有项目可参考[专项适配器示例](../../examples/quality/tunnel/README.md)。

## 独立核对保护文件

按[独立基线核对](quality-baseline.md)取得完整文件回执。检查测试文件、关注文件、预期清单、已发现选择器和执行结果。整组成功仍需核实单项是否命中、是否跳过和子测试是否完整。

## 演练保护范围

在可信副本演练删除或替换已登记测试、修改映射、放宽断言和遗漏分片。查看 `findings` 和 `retestIds`。重新建立定位或补足证据后再复核，不能用人工复核覆盖已知执行失败或缺证。相关反例见[基线测试](../../test/quality-baseline.test.mjs)。

## 限定等价复核的期限

```sh
node packages/quality-cli/protection-policy.mjs --policy "$POLICY" --report "$SHADOW" \
  --author "$AUTHOR" --head "$HEAD_SHA" --review "$REVIEW"
```

首次计算可省略 `--review`。策略包含基线提交、摘要、保护用例、关注文件、允许复核的人员和观察或强制模式。开发者与复核者必须不同，决定绑定本次运行、提交和证据摘要。要求期限时设置 `requireExpiry`，提供 UTC 毫秒格式的 `expiresAt`。具体字段和拒绝条件见[策略计算](../../packages/quality-cli/protection-policy.mjs)及[策略测试](../../test/quality-protection-policy.test.mjs)。

## 验证断言和响应约定

下面的演示只读取本地模拟响应，检查 `ShouldAlarm` 的必需字段。固定摘要对应仓库中的[响应约定](../../examples/quality/responses/temperature-contract.json)。使用真实项目时，从独立核准的原件取得自己的摘要。

```sh
sample=packages/quality-contract/examples
fixtures=examples/quality/responses
work=$(mktemp -d)
node packages/quality-cli/verify-response.mjs --catalog "$sample/catalog.json" \
  --contract "$fixtures/temperature-contract.json" \
  --digest 9306e196da0d4824ef3bd8357958538501abc1b9307a081143e0314c9c91035d \
  --receipt "$fixtures/temperature-fixture.json" > "$work/check.json"
node bin/quality-center.mjs publish --catalog "$sample/catalog.json" --report "$sample/project-report.json" --directory "$work/center"
node bin/quality-center.mjs publish --verification "$work/check.json" --directory "$work/center" --offline
```

改用 `temperature-changed.json` 时应退出 1，报告 `result.alarm` 类型变化且缺少 `result.celsius`。摘要不符或输入不可用退出 2。回执只保留字段检查结果和追溯信息。导入后的验证独立于普通测试计数，模拟响应无法证明真实服务当前可用。
