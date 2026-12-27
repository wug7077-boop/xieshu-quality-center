// The reviewed Git blob contains the two-page update, HTTP 409 and read-back
// assertions as well as the helper that verifies the response status. A title
// alone (or a working-tree edit) cannot establish that the assertions remain.
export const packedFile = 'e2e/specs/03-environment-presets.spec.mjs';
export const reviewed = '2e93d6c7b17e27d842785c7fa794d0af844f6bd0';
export function packedCase(blob) {
  if (blob === reviewed) return {
    id:'preset.late-update.packed', behaviorIds:['preset.late-update'], level:'L2', file:packedFile,
    name:'另一页先保存时，旧修订返回 409 并保留浏览器草稿 @packed @cross-page',
  };
}

export const repository = 'wug7077-boop/dsh-tunnel-view';

function verifyPacked(data, item) {
  const target = packedCase(reviewed);
  return data.packed.repository === repository && item.id === target.id && item.file === target.file &&
    item.name === target.name && item.behaviorIds.length === 1 && item.behaviorIds[0] === target.behaviorIds[0] &&
    data.catalog.adapter === 'node' && /^v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(data.node) &&
    data.runtime === 'Node.js ' + data.node && /^\d{8}T\d{6}Z-packed$/.test(data.packed.packedRunId) &&
    data.catalog.cases.every(c => c.id === target.id || /^tests?\/(?:[\w-]+\/)*[\w.-]+\.test\.[cm]?js$/.test(c.file));
}

function requireValid(condition) {
  if (!condition) throw new Error('验证记录的来源、检查项或结论不一致');
}

const unique = items => new Set(items).size === items.length;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const digest = value => matches(value, /^[a-f0-9]{64}$/);
const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const version = value => matches(value, /^[\w.+-]{1,128}$/);
const id = value => matches(value, /^[a-zA-Z0-9][\w.-]{0,179}$/);

// The only archive experiment implemented today has six fixed inputs. A test
// change must be reviewed here independently of the runner printing a verdict.
const original = 'caf8e53cca0d0fb7231590a706d5505a98f184abcd2a8b15d7db2e396ffc5862';
const weak = '7c52d0bdcbf1cd1d99441ab13b7782f6d4d4f7f47a9a33ef041a1e3b20e2c396';
const late = '38aa5f4341d7152ecf019d6bbead58869a5dcdabecd260259c32e266fa9207d6';
const store = 'dist/environment-store.js', service = 'dist/scene-environment-plugin.js';
const trials = [
  ['control',null,'passed',original],
  ['store-exact',store,'detected',original],
  ['store-weak',store,'survived',weak],
  ['service-existing',service,'not-reached',original],
  ['service-late',service,'detected',late],
  ['service-restored',null,'passed',late],
];

export function verifyAssertion(data) {
  const {node, compiler, mutation, testDigest, lockDigest, installedLockDigest} = data;
  requireValid(data.source === 'local-git-archive' && data.repository === 'wug7077-boop/dsh-tunnel-view' &&
    data.headSha === 'fac7ad459803293836efb859b9d10aae13e57f3e' &&
    data.catalogDigest === '0f877817bc2dc4641a60e69d64240ee1749672c6636b8f83adc38aa8080f4de0' &&
    data.interfaceId === 'saveOriginal' && data.componentIds.join() === 'environment' &&
    data.behaviorIds.join() === 'preset.concurrent,preset.late-update' &&
    data.retestIds.join() === 'preset.concurrent-save' && version(node) && version(compiler) &&
    testDigest === original && digest(lockDigest) && digest(installedLockDigest) &&
    mutation?.from === 409 && mutation.to === 400 && data.checks.length === trials.length);
  const labels = {control:'原样对照','store-exact':'存储层 · 精确断言','store-weak':'存储层 · 宽松断言',
    'service-existing':'服务层 · 原有断言','service-late':'服务层 · 补充旧修订断言','service-restored':'恢复实现'};
  const checks = data.checks.map((row, index) => {
    const [key, target, expected, hash] = trials[index];
    const {runId, startedAt, exitCode, hits, implementationDigest, difference} = row;
    requireValid(row.id === key && row.target === target && row.expected === expected &&
      id(runId) && stamp(startedAt) && startedAt >= data.startedAt && [0,1].includes(exitCode) &&
      Number.isSafeInteger(hits) && hits >= 0 && (target || hits === 0) &&
      row.testDigest === hash && digest(implementationDigest));
    const status = exitCode === 1 ? 'detected' : !target ? 'passed' : hits ? 'survived' : 'not-reached';
    requireValid(row.status === status && (status === 'detected'
      ? hits > 0 && difference?.actual === 400 && difference.expected === 409 : difference === undefined));
    return {id:key, label:labels[key], target, expected, status, hits, runId, startedAt, exitCode, testDigest:hash,
      implementationDigest, ...(difference ? {difference:{actual:400,expected:409}} : {})};
  });
  const [base, exact, relaxed, existing, added, restored] = checks.map(row => row.implementationDigest);
  requireValid(unique([data.runId,...checks.map(row => row.runId)]) &&
    unique([base,exact,existing]) && base === restored && exact === relaxed && existing === added &&
    data.verdict === (checks.every(row => row.expected === row.status) ? 'reproduced' : 'mismatch'));
  return {node, compiler, testDigest, lockDigest, installedLockDigest, mutation:{from:409,to:400}, checks};
}

export const tunnelEvidence = Object.freeze({verifyPacked, verifyAssertion});
