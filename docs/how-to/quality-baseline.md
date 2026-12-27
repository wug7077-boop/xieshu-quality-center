# 用独立基线核对测试保护

日常项目报告使用[通用 v1 契约](../../packages/quality-contract/README.md)。需要独立复核 Node 测试文件时，可以从单独保管的 Git 提交读取基线。业务功能和不可退化要求另见[业务基线](quality-onboarding.md#固定业务保护范围)。

## 准备两份独立检出

- `SOURCE` 需包含已核准的 `BASE_SHA` 和相对路径 `CATALOG_PATH` 的清单。`BASE_DIGEST` 来自独立核准的清单原始字节摘要。
- `CANDIDATE` 为同一 GitHub 仓库的另一份干净检出，HEAD 为 `HEAD_SHA`，不能共用同一个 Git 公共目录。`REPOSITORY` 为 `owner/repo`。运行工具的可信代码放在候选目录之外。
- 这项兼容工具限 `test/` 下的 Node.js L0/L1 精确选择器。它会在候选目录执行测试，先核实来源、依赖和运行权限。

## 核对另一份本地候选

```sh
work=$(mktemp -d)
node packages/quality-cli/baseline.mjs --whole-files \
  --repository "$REPOSITORY" --catalog "$CATALOG_PATH" \
  --source "$SOURCE" --base "$BASE_SHA" --digest "$BASE_DIGEST" \
  --candidate "$CANDIDATE" --head "$HEAD_SHA" > "$work/shadow.json"
```

可重复传入 `--watch FILE` 保护额外的仓库相对文件。复核报告中的 `expected`、`selected`、`discovered`、`executed` 和 `passed`。用例消失、漏选或断言失败都会留下证据。`observed` 退出 0，`review` 和 `gap` 退出 1，`unavailable` 退出 2。输入无效或取证失败时先排查原件。

## 保存回执

```sh
node bin/quality-center.mjs publish --shadow "$work/shadow.json" --directory "$CENTER" --offline
```

只有完整文件的真实回执可以作为 `--shadow` 导入。回执按仓库、候选和运行标识关联，独立保留，不增加日常用例通过数。测试文件或关注范围变化时，按[复核指南](quality-review.md)检查等价性。
