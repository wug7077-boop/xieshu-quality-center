# 在一个项目里试用

## 运行一个项目

没有目标仓库时先导入[契约示例](../../README.md#先导入一份报告)。要验证实际测试采集，按[Python 示例](quality-onboarding.md#先跑一个-python-例子)准备可信 Git 检出。项目已维护清单时，在测试中心根目录执行下列命令，报告路径放在目标仓以外。

```sh
work=$(mktemp -d)
node bin/quality-center.mjs doctor --root "$PROJECT" --catalog "$CATALOG"
node bin/quality-center.mjs collect --root "$PROJECT" --catalog "$CATALOG" --output "$work/report.json"
node bin/quality-center.mjs validate --catalog "$CATALOG" --report "$work/report.json"
node bin/quality-center.mjs publish --catalog "$CATALOG" --report "$work/report.json" --directory "$work/center" --offline
node bin/quality-center.mjs overview --kind all --directory "$work/center"
```

## 解读报告

先核对 `catalog.repository`、`headSha`、`runId`、清单摘要及检出状态，再看逐文件结果和子项。`collect` 返回 1 时保留有效报告并复核未通过、未映射或缺证项目。返回 2 时停止，避免复用旧文件。`validate` 成功表示数据满足契约，报告内容仍可能记录测试失败。

## 试一次用例消失

在临时项目副本中改名一个测试，保留原始清单。观察 `doctor` 的选择器提示和 `collect` 的缺证状态。用 `quality-center patrol --report NEW --previous OLD` 核对原用例是否失去有效证据，再按实际断言复核映射。请勿通过移除登记项消除告警。

## 增加一个样本

项目自行选择稳定的仓库名、组件、行为和用例 ID。先完成一条关键行为的端到端追溯，再扩大范围。多项目验证见[双项目验证](quality-onboarding.md#双项目验证)。历史 Node 诊断脚本 `packages/quality-cli/pilot.mjs` 仅用于[独立基线](quality-baseline.md)，常规接入使用 `project-report`。
