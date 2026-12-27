import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getQualityHost,
  registerQualityHost,
  requireQualityHost,
  validateQualityHost,
  withQualityHost,
} from '@quality-center/runtime/host';
import { readQualityRecords } from '@quality-center/workbench/records';
import { targets } from '../packages/quality-cli/onboard.mjs';
import { refreshTasks } from '../packages/quality-cli/task-progress.mjs';

const genericCli = fileURLToPath(new URL('../packages/quality-cli/cli.mjs', import.meta.url));
const pythonExample = fileURLToPath(new URL('../examples/quality/python', import.meta.url));

test('独立测试中心 CLI 在无宿主适配器时可离线完成盘点、采集与汇总，宿主能力按契约拒绝', t => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-standalone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const run = (args, cwd = dir) => spawnSync(process.execPath, [genericCli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, LANG: process.env.LANG ?? 'C.UTF-8' },
  });

  const version = run(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(JSON.parse(version.stdout).tool, 'quality-center');

  const sampleRoot = join(dir, 'temperature');
  cpSync(pythonExample, sampleRoot, { recursive: true });
  const gitEnv = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '-q'], { cwd: sampleRoot, env: gitEnv });
  execFileSync('git', ['add', '.'], { cwd: sampleRoot, env: gitEnv });
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init'], {
    cwd: sampleRoot,
    env: gitEnv,
  });

  const discovered = join(dir, 'discover.json');
  const discoverRes = run(['discover', '--root', sampleRoot, '--adapter', 'python', '--output', discovered]);
  assert.equal(discoverRes.status, 0, discoverRes.stderr);
  const discoveredJson = JSON.parse(readFileSync(discovered, 'utf8'));
  assert.ok(discoveredJson.plan.tests.length > 0 && discoveredJson.plan.sources.length > 0);

  const report = join(dir, 'report.json');
  const collectRes = run([
    'collect',
    '--root', sampleRoot,
    '--catalog', join(sampleRoot, 'quality.json'),
    '--output', report,
  ]);
  assert.ok([0, 1].includes(collectRes.status), collectRes.stderr);
  assert.equal(JSON.parse(readFileSync(report, 'utf8')).catalog.repository, 'local/temperature');

  const center = join(dir, 'center');
  const checked = run(['validate', '--catalog', join(sampleRoot, 'quality.json'), '--report', report]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).catalogMatched, true);
  const publishRes = run(['publish', '--catalog', join(sampleRoot, 'quality.json'), '--report', report, '--directory', center, '--offline']);
  assert.equal(publishRes.status, 0, publishRes.stderr);
  const overviewRes = run(['overview', '--kind', 'all', '--directory', center]);
  assert.equal(overviewRes.status, 0, overviewRes.stderr);
  assert.equal(JSON.parse(overviewRes.stdout).projects[0].repository, 'local/temperature');

  // Host-dependent operations fail closed without a host adapter.
  const onboardRes = run(['onboard', '--registry', join(dir, 'missing.sqlite'), '--output', join(dir, 'draft.json')]);
  assert.equal(onboardRes.status, 2);
  assert.match(onboardRes.stderr, /宿主适配器/);

  const serviceRes = run(['service', 'status']);
  assert.equal(serviceRes.status, 2);
  assert.match(serviceRes.stderr, /宿主默认登记库|宿主适配器/);

  const selfRes = run(['self', '--output', join(dir, 'self.json')]);
  assert.equal(selfRes.status, 2);
  assert.match(selfRes.stderr, /自身采集适配器/);
});

test('宿主适配器契约校验能力签名，注入自定义宿主可驱动名册、进度与自采且恢复原状', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-host-contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.throws(() => validateQualityHost(null), /对象/);
  assert.throws(() => validateQualityHost({ listActiveProjects: 'not-a-fn' }), /须为函数/);
  assert.throws(() => validateQualityHost({ selfCollector: { id: 'x' } }), /缺少/);
  assert.throws(() => validateQualityHost({
    selfCollector: { id: 'x', repository: 'acme/x', root: dir, releaseManifest: () => ({}) },
  }), /缺少方法/);

  const prior = getQualityHost();
  t.after(() => registerQualityHost(prior));
  registerQualityHost(null);
  assert.equal(getQualityHost(), null);
  assert.throws(() => requireQualityHost(undefined, 'listActiveProjects'), /宿主适配器/);

  const repoRoot = join(dir, 'repo');
  mkdirSync(repoRoot);
  execFileSync('git', ['init', '-q'], { cwd: repoRoot });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], { cwd: repoRoot });
  const config = join(dir, 'projects.json');
  writeFileSync(config, JSON.stringify({
    schemaVersion: 1,
    projects: [
      { repository: 'acme/demo', root: repoRoot },
      { repository: 'acme/custom-self', collector: 'custom-release' },
    ],
  }));

  const customHost = validateQualityHost({
    name: 'custom-test-host',
    listActiveProjects: () => ['acme/demo', 'acme/unconfigured', 'acme/custom-self'],
    readWorkSnapshot: () => ({
      tasks: [],
      workProjects: [{ repository: 'acme/demo', baseBranch: 'main', state: 'active' }],
      deliveries: [],
      invalidTasks: new Set(),
      invalidRepositories: new Set(),
      workInvalid: false,
      workTruncated: false,
    }),
    selfCollector: {
      id: 'custom-release',
      repository: 'acme/custom-self',
      root: repoRoot,
      releaseManifest: () => ({}),
      selfReceipt: () => true,
      selfInputs: async () => ({}),
      collectSelf: async () => ({ files: [], runtime: 'Node.js' }),
    },
  });

  const center = join(dir, 'center');
  mkdirSync(center);

  await withQualityHost(customHost, async () => {
    const rows = await targets({ config, registry: join(dir, 'virtual-registry') });
    assert.deepEqual(rows.map(r => [r.repository, r.status ?? r.collector ?? 'local']), [
      ['acme/demo', 'local'],
      ['acme/unconfigured', 'unconfigured'],
      ['acme/custom-self', 'custom-release'],
    ]);
    await refreshTasks({ directory: center, registry: join(dir, 'virtual-registry') }, []);
    const records = await readQualityRecords(center);
    assert.deepEqual(records.work.projects, [{ repository: 'acme/demo', baseBranch: 'main', state: 'active' }]);
  });

  assert.equal(getQualityHost(), null);
  await assert.rejects(targets({ config, registry: join(dir, 'virtual-registry') }), /请配置不重复的 GitHub 项目/);
  const plainConfig = join(dir, 'plain-projects.json');
  writeFileSync(plainConfig, JSON.stringify({
    schemaVersion: 1,
    projects: [{ repository: 'acme/demo', root: repoRoot }],
  }));
  await assert.rejects(targets({ config: plainConfig, registry: join(dir, 'virtual-registry') }), /宿主适配器/);
});

test('同一进程并发接入两个宿主时，项目权限、主机身份和异常退出各自隔离', async () => {
  const prior = getQualityHost();
  const gate = Promise.withResolvers();
  const running = Promise.withResolvers();
  const one = withQualityHost({name:'one',listActiveProjects:()=>['org/first']}, async () => {
    await gate.promise;
    const name = getQualityHost().name;
    const projects = requireQualityHost(undefined,'listActiveProjects')();
    running.resolve();
    return {name, projects};
  });
  const two = withQualityHost({name:'two',listActiveProjects:()=>['org/second']}, async () => {
    gate.resolve();
    await running.promise;
    return getQualityHost()?.name;
  });
  const result = await Promise.all([one,two]);
  assert.deepEqual(result, [{name:'one',projects:['org/first']},'two']);
  await withQualityHost({name:'outer'},async () => {
    await withQualityHost(null, async () => assert.equal(getQualityHost(),null));
    await assert.rejects(withQualityHost({name:'temporary'}, async () => {throw new Error('test');}), /test/);
    assert.equal(getQualityHost().name,'outer');
  });
  assert.equal(getQualityHost(),prior);
});
