// Local historical fixtures only. Each comparison uses the *same* test from the fix.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { checkout } from '@quality-center/cli/checkout';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const unavailable = new Set(['environment-error', 'unobserved', 'ambiguous', 'incomplete', 'source-unavailable']);
const absent = {type: 'undefined'};
const assertion = (line, actual, expected, operator = 'deepStrictEqual') =>
  ({code: 'ERR_ASSERTION', line, operator, actual, expected});

// The original regression was later split into device-runtime-opcua-control.
// Replay the historical test, never a current selector against old sources.
export const tunnelComparison = {
  id:'opcua-feedback',defect:'5ba3141',file:'test/device-runtime.test.js',
  base:'c7f71d527aa3be333e36ee0c1219e8890246d7db',fix:'5ba31418577c127dba9047e6bad72686634b522e',
  testDigest:'a301e02da1587edb07c4fc72982df5bc7a8aa37fd5c012a6b86b8c0ddcd34851',
  cases:[{id:'opcua.feedback-command',name:'仿真控制：多路反馈按动作同步回采，未选动作的同构自定义设备保持只读',
    failure:{...assertion(3932,false,true,'strictEqual'),command:'F / stop'}}],
};

function reason(error) {
  const cause = error?.cause ?? error;
  if (cause?.code === 'ERR_ASSERTION') {
    const device = cause.stack?.match(/\/test\/device-runtime\.test\.js:(\d+):/);
    if (device) {
      const boolean = value => typeof value === 'boolean' ? value : null;
      return {...assertion(Number(device[1]),boolean(cause.actual),boolean(cause.expected),cause.operator),
        command:cause.message?.split(/\r?\n/,1)[0] === 'F / stop' ? 'F / stop' : 'other'};
    }
    const line = cause.stack?.match(/\/test\/[\w.-]+:(\d+):/);
    const preserve = value => value === undefined ? absent : Array.isArray(value) ? value.map(preserve) : value;
    return assertion(Number(line?.[1]), preserve(cause.actual), preserve(cause.expected), cause.operator ?? null);
  }
  return {code: cause?.code ?? error?.failureType ?? 'unknown'};
}

// Node invokes this module as its reporter in the archived project's child process.
// Only structured test outcomes are returned. Project stdout, stderr and stacks stay local.
export default async function* reporter(events) {
  const receipt = {events: []};
  for await (const {type, data} of events) {
    if (type === 'test:summary' && !data.file) receipt.summary = {success: data.success, counts: data.counts};
    if (type === 'test:stderr') {
      const code = data.message?.match(/\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|SyntaxError|EADDRINUSE)\b/);
      if (code) receipt.environmentError = code[0];
    }
    if (!['test:pass', 'test:fail'].includes(type)) continue;
    const status = data.skip !== undefined ? 'skip' : data.todo !== undefined ? 'todo'
      : type === 'test:pass' ? 'pass' : 'fail';
    receipt.events.push({name: data.name, file: path.relative(process.cwd(), data.file ?? ''), line: data.line,
      status, nesting: data.nesting, kind: data.details.type,
      ...(status === 'fail' ? {reason: reason(data.details.error)} : {})});
  }
  yield JSON.stringify(receipt);
}

function outcome(run, file, name) {
  if (run.environmentError || !run.summary || ![0, 1].includes(run.exitCode) ||
      run.summary.success !== (run.exitCode === 0)) return {status: 'environment-error'};
  const matches = run.events.filter(row => row.file === file && row.name === name && row.kind === 'test' && row.nesting === 0);
  if (matches.length !== 1) return {status: matches.length ? 'ambiguous' : 'unobserved'};
  const row = matches[0];
  if (!['pass', 'fail'].includes(row.status)) return {status: 'incomplete'};
  if (['ENOENT', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED', 'EADDRINUSE',
    'testTimeoutFailure', 'cancelledByParent'].includes(row.reason?.code)) return {status: 'environment-error'};
  return row;
}

export function evaluateComparison(group, before, after) {
  const {file, cases} = group;
  return cases.map(({id, name, failure}) => {
    const old = outcome(before, file, name), current = outcome(after, file, name);
    let verdict;
    if (unavailable.has(old.status)) verdict = old.status;
    else if (unavailable.has(current.status)) verdict = current.status;
    else if (before.revision !== group.base || after.revision !== group.fix || before.runId === after.runId ||
        [before, after].some(run => run.testSource !== group.fix || run.testDigest !== group.testDigest)) {
      verdict = 'source-unavailable';
    } else if (!before.installedLockDigest || before.installedLockDigest !== after.installedLockDigest) {
      verdict = 'environment-error';
    } else if (current.status !== 'pass') verdict = 'fix-failed';
    else if (!failure) verdict = old.status === 'pass' ? 'preserved' : 'neighbor-failed';
    else if (old.status !== 'fail') verdict = 'not-reproduced';
    else verdict = isDeepStrictEqual(old.reason, failure) ? 'reproduced' : 'wrong-reason';
    return {id, name, expected: failure ?? 'pass', before: old.status, after: current.status, verdict};
  });
}

function replay(group, revision, testBytes, temp, env, git, modules) {
  const dir = mkdtempSync(path.join(temp, 'checkout-'));
  const tar = dir + '.tar';
  git('archive', '--format=tar', '--output=' + tar, revision);
  execFileSync('tar', ['-xf', tar, '-C', dir], {env, stdio: 'pipe'});
  symlinkSync(modules,path.join(dir,'node_modules'),'dir');
  execFileSync('npm',['run','build','--ignore-scripts'],{cwd:dir,env,stdio:'pipe',timeout:180_000});
  const test = path.join(dir, group.file);
  const originalDigest = sha256(readFileSync(test));
  if (revision === group.base) writeFileSync(test, testBytes);
  const testDigest = sha256(readFileSync(test));
  if (testDigest !== group.testDigest || testDigest !== sha256(testBytes)) throw new Error('test-source-mismatch');
  const startedAt = new Date().toISOString();
  const installedLockDigest = sha256(readFileSync(path.join(modules, '.package-lock.json')));
  const pattern = '^(?:' + group.cases.map(row => RegExp.escape(row.name)).join('|') + ')$';
  const result = spawnSync(process.execPath, [
    '--test', '--test-reporter=' + import.meta.url, '--test-name-pattern=' + pattern, group.file,
  ], {cwd: dir, env, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL'});
  const row = {runId: randomUUID(), startedAt, revision, installedLockDigest, testSource: group.fix, originalDigest, testDigest,
    overlaid: revision === group.base, lockDigest: sha256(readFileSync(path.join(dir, 'package-lock.json'))),
    exitCode: result.status, signal: result.signal};
  try {
    const receipt = JSON.parse(result.stdout);
    const unexpected = receipt.events.some(event => event.nesting !== 0 || event.file !== group.file ||
      !group.cases.some(item => item.name === event.name) || event.kind !== 'test');
    if (unexpected || !receipt.summary || receipt.events.length !== receipt.summary.counts.tests ||
        receipt.events.filter(event => event.status === 'fail').length !== receipt.summary.counts.failed) {
      receipt.environmentError ??= 'unexpected-runner-events';
    }
    return {...row, ...receipt};
  } catch {
    return {...row, environmentError: result.error?.code ?? 'invalid-runner-receipt'};
  }
}

function main() {
  const {values} = parseArgs({options:{'tunnel-root':{type:'string'}}});
  if (!values['tunnel-root']) throw new Error('请指定可信的隧道仓库 --tunnel-root DIR');
  const source = path.resolve(values['tunnel-root']);
  const repository = 'wug7077-boop/dsh-tunnel-view';
  if (checkout(source).repository !== repository) throw new Error('历史回放与目标仓库不符');
  const modules = path.join(source,'node_modules');
  const report = {schemaVersion: 1, mode: 'historical-fix-replay', repository,
    runId: randomUUID(), startedAt: new Date().toISOString(),
    environment: {node: process.version, platform: process.platform, arch: process.arch, sqlite: process.versions.sqlite,
      timezone: 'UTC', dependencies: 'local-node-modules', externalServices: 'local-opcua-simulation'},
    groups: []};
  const temp = mkdtempSync(path.join(tmpdir(), 'quality-fix-replay-'));
  try {
    const env = {PATH: process.env.PATH, HOME: temp, TMPDIR: temp, TZ: 'UTC',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1'};
    const git = (...args) => execFileSync('git', args, {cwd: source, env, stdio: 'pipe'});
    for (const group of [tunnelComparison]) {
      const {id, defect, file, base, fix, testDigest} = group;
      const trial = {id, defect, file, base, fix, testDigest};
      report.groups.push(trial);
      try {
        const testBytes = git('cat-file', 'blob', fix + ':' + file);
        trial.before = replay(group, base, testBytes, temp, env, git, modules);
        trial.after = replay(group, fix, testBytes, temp, env, git, modules);
        trial.checks = evaluateComparison(group, trial.before, trial.after);
      } catch (error) {
        trial.environmentError = typeof error.code === 'string' ? error.code : 'archive-or-prerequisite-unavailable';
      }
    }
  } finally {
    rmSync(temp, {recursive: true, force: true});
  }
  const statuses = report.groups.flatMap(trial => trial.checks?.map(row => row.verdict) ?? ['environment-error']);
  report.summary = Object.fromEntries([...Map.groupBy(statuses, item => item)].map(([key, items]) => [key, items.length]));
  process.exitCode = statuses.some(item => unavailable.has(item)) ? 2
    : statuses.every(item => ['reproduced', 'preserved'].includes(item)) ? 0 : 1;
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode=2; }
}
