import { evidenceAdapter } from './evidence.mjs';

// Only expose typed checks. Never copy provider payloads or test output into a snapshot.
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
const ids = list => Array.isArray(list) && list.every(id) && unique(list);
const kinds = ['boolean','string','number','null','array','object'];

function responseOf(data) {
  const {source, observedAt, providerVersion, contractVersion, contractDigest, receiptDigest, verdict} = data;
  requireValid(['fixture','recorded'].includes(source) && stamp(observedAt) &&
    version(providerVersion) && version(contractVersion) && digest(contractDigest) && digest(receiptDigest));
  const checks = data.checks.map(({field, expected, actual, status}) => {
    requireValid(matches(field, /^[\w-]+(?:\.[\w-]+)*$/) && field.length <= 256 &&
      !field.split('.').some(part => ['__proto__','prototype','constructor'].includes(part)) &&
      kinds.includes(expected) && (actual === undefined || kinds.includes(actual)));
    const result = actual === undefined ? 'missing' : actual === expected ? 'matched' : 'type-changed';
    requireValid(result === status);
    return {field, expected, ...(actual === undefined ? {} : {actual}), status};
  });
  requireValid(unique(checks.map(row => row.field)) &&
    verdict === (checks.every(row => row.status === 'matched') ? 'matched' : 'mismatch'));
  return {observedAt, providerVersion, contractVersion, contractDigest, receiptDigest, checks};
}

export function normalizeVerification(data) {
  const {schemaVersion, mode, repository, headSha, source, startedAt, runId, catalogDigest, interfaceId,
    componentIds, behaviorIds, retestIds, checks, verdict} = data;
  requireValid(schemaVersion === 1 && ['response-contract','assertion-experiment'].includes(mode) &&
    typeof repository === 'string' && repository.split('/').length === 2 && repository.split('/').every(id) &&
    matches(headSha, /^[a-f0-9]{40}$/) && stamp(startedAt) && id(runId) && digest(catalogDigest) &&
    matches(interfaceId, /^[\p{L}\p{N}_/@][\p{L}\p{N} _.@:/{}-]{0,179}$/u) && !interfaceId.includes('..') &&
    ids(componentIds) && componentIds.length && ids(behaviorIds) && behaviorIds.length && ids(retestIds) &&
    Array.isArray(checks) && checks.length);
  const details = mode === 'response-contract' ? responseOf(data) : evidenceAdapter()?.verifyAssertion?.(data);
  requireValid(details && Array.isArray(details.checks));
  return {schemaVersion, mode, repository, headSha, source, startedAt, runId, catalogDigest, interfaceId,
    componentIds, behaviorIds, retestIds, ...details, verdict};
}
