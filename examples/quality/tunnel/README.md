# 项目适配器示例

这个目录演示项目怎样在通用 v1 清单之外保留自己的 Git 对象、选择器和断言核验。所有命令在测试中心源码根目录运行。普通项目无需安装或加载这里的代码。

- [生成器](tunnel-sample.mjs)读取[已登记清单](pilots/tunnel.json)，在可信检出下按 Git 对象补充映射。[业务基线](pilots/tunnel-business.json)另行维护。
- [证据适配器](evidence.mjs)约束来源仓库、断言版本、选择器、试验输入和回执。由[专用入口](quality-center.mjs)显式传给 `withEvidenceAdapter`。
- 普通入口拒绝未获校验的 `packed` 报告和 `assertion-experiment`。在有专项证据的目录中，用同一专用入口执行导入、查询、生成离线页和启动只读工作台。独立工具遇到不支持的记录会列为未加载。

## 生成与核对清单

```sh
out=$(mktemp -d)
node examples/quality/tunnel/tunnel-sample.mjs > "$out/catalog.json"
node bin/quality-center.mjs validate --catalog "$out/catalog.json"
```

需要实测时先在独立的可信项目检出按项目要求安装依赖并构建，再从测试中心根目录运行。

```sh
node examples/quality/tunnel/tunnel-sample.mjs --root "$TUNNEL_ROOT" > "$out/current.json"
env -u TUNNEL_TEST_POSTGRES_URL node bin/quality-center.mjs collect \
  --root "$TUNNEL_ROOT" --catalog "$out/current.json" --output "$out/local.json"
node examples/quality/tunnel/quality-center.mjs publish --catalog "$out/current.json" \
  --report "$out/local.json" --directory "$out/center" --offline
```

## 实包与断言试验

项目在同一干净检出中独立运行浏览器实包测试。分别核实本地运行号和实包运行号，在 `LOCAL_RUN`、`PACKED_RUN` 中指定。缺少实包回执时保持缺证。

```sh
node examples/quality/tunnel/tunnel-packed.mjs --root "$TUNNEL_ROOT" \
  --local "$out/local.json" --local-run "$LOCAL_RUN" --packed-run "$PACKED_RUN" \
  --output "$out/merged.json"
node examples/quality/tunnel/quality-center.mjs publish --report "$out/merged.json" --directory "$out/center" --offline
node examples/quality/tunnel/quality-center.mjs serve --directory "$out/center"
```

[断言试验](assertion-experiment.mjs)通过 `--root DIR` 执行，[修复回放](replay-fix.mjs)和[业务试验](business-experiment.mjs)使用 `--tunnel-root DIR`。各工具只针对自己固定的项目版本和依赖环境。实际执行前核对历史提交、锁文件和授权。更换项目时，在自己的代码库实现验证逻辑，保留普通 `project-report` 接口。
