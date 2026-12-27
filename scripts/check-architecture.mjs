#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { cruise } from 'dependency-cruiser';
import config from '../.dependency-cruiser.cjs';

// Also guard unused manifest entries, which never appear in the import graph.
for (const entry of readdirSync('packages', {withFileTypes:true})) {
  if (!entry.isDirectory()) continue;
  const pkg = JSON.parse(readFileSync('packages/' + entry.name + '/package.json'));
  const dependencies = {...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies};
  for (const name of Object.keys(dependencies)) {
    if (entry.name === 'quality-contract' || (entry.name !== 'quality-dsh' &&
        /^(?:@deepseek-ai\/|@cordisjs\/|cordis$|@quality-center\/dsh$)/.test(name))) {
      throw new Error(pkg.name + ' 不应安装 ' + name);
    }
  }
}

const { output } = await cruise(['bin', 'packages'], {
  ...config.options,
  validate: true,
  ruleSet: { forbidden: config.forbidden },
  outputType: 'json',
});
const result = JSON.parse(output);
for (const v of result.summary.violations) {
  const chain = v.via?.map(s => s.name) ?? [v.to];
  console.error(`${v.from} [${v.rule.name}] → ${chain.join(' → ')}`);
}
if (result.summary.violations.length > 0) {
  process.exitCode = 1;
} else {
  const deps = result.modules.reduce((n, m) => n + m.dependencies.length, 0);
  console.log(`测试中心架构检查通过。已检查 ${result.modules.length} 个模块、${deps} 条依赖。`);
}
