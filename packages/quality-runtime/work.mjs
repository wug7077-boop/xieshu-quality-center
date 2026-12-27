// Read-only projections for issue delivery tracking and trusted local mainline checkouts.
// Never expose credentials, absolute paths, raw prompts, or private session handles.
import {join} from 'node:path';
import {atomicFile,readSmallJson} from './files.mjs';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const id = value => typeof value === 'string' && /^[\w][\w.-]{0,511}$/.test(value);
const repoId = value => typeof value === 'string' && value.split('/').length === 2 &&
  value.split('/').every(s => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(s)) && !value.startsWith('local/');
const branchName = value => typeof value === 'string' && value.length > 0 && value.length <= 255 &&
  !value.startsWith('-') && !value.endsWith('.') && !value.includes('..') &&
  !value.includes('@{') && !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(value) &&
  value.split('/').every(s => s && !s.startsWith('.') && !s.endsWith('.lock'));
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const positive = value => Number.isSafeInteger(value) && value > 0;
const text = (value, max = 240) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const check = ok => { if (!ok) throw new Error('开发任务或本地检出投影格式无效'); };

export const workLimit = 300;
export const checkoutLimit = 200;
const workMaxBytes = 512 * 1024;
const checkoutMaxBytes = 256 * 1024;

const states = ['queued', 'running', 'waiting', 'cancelling', 'completed', 'failed', 'cancelled'];
// Preserve the vocabulary of stored v1 projections while allowing producers
// to omit their internal workflow type and step entirely.
const flowTypes = ['delivery', 'group', 'deployment', 'analysis', 'single-pr-delivery', 'parent-multi-agent', 'deploy-verify', 'clarification'];
const steps = [
  'approve_investigation', 'join_investigation', 'run_investigation', 'close_topic',
  'opening', 'coding', 'reviewing', 'publishing', 'checking_ci', 'awaiting_approval', 'rechecking', 'merging',
  'plan', 'fork_children', 'join_children', 'aggregate',
  'planning', 'forking', 'joining', 'summarizing',
  'deploy_staging', 'verify_staging', 'approve_prod', 'deploy_prod', 'verify_prod', 'rollback_staging', 'rollback_prod',
];
const waitKinds = ['approval', 'review_risk', 'user_input'];
const mergeStates = ['none', 'merged', 'unverified'];
const linkStatuses = ['verified', 'unverified'];
const checkoutRoles = ['mainline-checkout', 'task-worktree', 'other-branch', 'unavailable', 'unknown'];
const syncStatuses = ['synced', 'ahead', 'behind', 'diverged', 'unknown'];

function idList(rows, max = 64) {
  if (rows == null) return [];
  check(Array.isArray(rows) && rows.length <= max);
  const seen = new Set();
  const out = [];
  for (const item of rows) {
    check(id(item));
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function normalizeScope(value) {
  if (value == null) return null;
  check(value && typeof value === 'object' && !Array.isArray(value));
  const findingIds = idList(value.findingIds, 64);
  const caseIds = idList(value.caseIds, 128);
  const behaviorIds = idList(value.behaviorIds, 128);
  const componentIds = idList(value.componentIds, 64);
  const sourceRunId = value.sourceRunId ?? null;
  const baseSha = value.baseSha ?? null;
  check(sourceRunId === null || id(sourceRunId));
  check(baseSha === null || sha(baseSha));
  check(value.truncated == null || typeof value.truncated === 'boolean');
  if (!value.truncated && !findingIds.length && !caseIds.length && !behaviorIds.length && !componentIds.length && !sourceRunId && !baseSha) {
    return null;
  }
  return {
    ...(value.truncated === true && {truncated: true}),
    ...(findingIds.length && {findingIds}),
    ...(caseIds.length && {caseIds}),
    ...(behaviorIds.length && {behaviorIds}),
    ...(componentIds.length && {componentIds}),
    ...(sourceRunId && {sourceRunId}),
    ...(baseSha && {baseSha}),
  };
}

// Adapter error messages can contain secrets. Only persist stable public reason codes.
function publicRollbackReason(reason) {
  return ['prod-approval-rejected', 'verify_staging', 'verify_prod'].includes(reason) ? reason : null;
}

function normalizeDeploy(row) {
  check(row && typeof row === 'object' && !Array.isArray(row));
  const {
    runId, environment, targetSha, deployStatus, verifyStatus,
    restoredSha = null, priorVerifyStatus = null, rollbackReason = null, updatedAt,
  } = row;
  check(id(runId) && text(environment, 64) && sha(targetSha) &&
    ['pending', 'deployed', 'failed', 'rolled-back', 'rollback-unverified', 'unknown'].includes(deployStatus) &&
    ['pending', 'passed', 'failed', 'rolled-back', 'unknown'].includes(verifyStatus) &&
    (restoredSha === null || sha(restoredSha)) &&
    (priorVerifyStatus === null || ['pending', 'passed', 'failed'].includes(priorVerifyStatus)) &&
    (rollbackReason === null || text(rollbackReason, 160)) &&
    time(updatedAt));
  return {
    runId, environment, targetSha, deployStatus, verifyStatus,
    ...(restoredSha && {restoredSha}),
    ...(priorVerifyStatus && {priorVerifyStatus}),
    ...(publicRollbackReason(rollbackReason) && {rollbackReason}),
    updatedAt,
  };
}

function normalizeProject(row) {
  check(row && typeof row === 'object' && !Array.isArray(row));
  const {repository, baseBranch, state = 'active'} = row;
  check(repoId(repository) && (baseBranch == null || branchName(baseBranch)) &&
    ['active', 'paused', 'retired'].includes(state));
  return {repository, baseBranch: baseBranch ?? null, state};
}

// Keep the most recent environment receipts and make any older adverse outcomes
// visible even after the bounded projection is persisted and read again.
function deploymentHistory(row) {
  const {deploy = [], deployTruncated = false, omittedFailures = 0, omittedRollbacks = 0} = row;
  check(Array.isArray(deploy) && typeof deployTruncated === 'boolean' &&
    [omittedFailures, omittedRollbacks].every(n => Number.isSafeInteger(n) && n >= 0));
  const receipts = deploy.map(item => {
    check(item.targetSha === row.mergeSha && (item.pr == null || item.pr === row.pr));
    return normalizeDeploy(item);
  });
  const adverse = d => Number(['failed', 'rolled-back', 'rollback-unverified'].includes(d.deployStatus) ||
    d.verifyStatus === 'failed' || d.priorVerifyStatus === 'failed');
  if (receipts.length > 16) receipts.sort((a,b) =>
    b.updatedAt.localeCompare(a.updatedAt) || adverse(b) - adverse(a) || b.runId.localeCompare(a.runId));
  const omitted = receipts.slice(16);
  const failures = omittedFailures + omitted.filter(d =>
    d.deployStatus === 'failed' || d.verifyStatus === 'failed' || d.priorVerifyStatus === 'failed').length;
  const rollbacks = omittedRollbacks + omitted.filter(d =>
    ['rolled-back', 'rollback-unverified'].includes(d.deployStatus)).length;
  return {
    deploy: receipts.slice(0,16),
    ...((deployTruncated || omitted.length || failures || rollbacks) && {deployTruncated: true}),
    ...(failures && {omittedFailures: failures}),
    ...(rollbacks && {omittedRollbacks: rollbacks}),
  };
}

export function normalizeDeliveryWork(row) {
  check(row && typeof row === 'object' && !Array.isArray(row));
  const {
    runId, rootRunId = runId, parentRunId = null, repository, flowType = 'delivery', kind = 'delivery',
    status, step = null, issue = null, title = null, pr = null, prTitle = null,
    branch = null, baseBranch = null, sha: candidate = null, baseSha = null,
    ciRunId = null, ciAttempt = null, ciFailure = null, testedSha = null, testedBaseSha = null, ciPending = false,
    mergeSha = null, mergeState = 'none', linkStatus = 'verified', ancestorOf = null,
    deliveryWorkflowId = null, waitKind = null, remediationTaskId = null,
    scope = null, createdAt, updatedAt, finishedAt = null,
  } = row;
  check(id(runId) && id(rootRunId) && (parentRunId === null || id(parentRunId)) &&
    repoId(repository) && flowTypes.includes(flowType) && ['delivery', 'remediation'].includes(kind) &&
    states.includes(status) && (step === null || steps.includes(step)) &&
    (issue === null || positive(issue)) && (title === null || text(title, 240)) &&
    (pr === null || positive(pr)) && (prTitle === null || text(prTitle, 240)) &&
    (branch === null || branchName(branch)) && (baseBranch === null || branchName(baseBranch)) &&
    (candidate === null || sha(candidate)) && (baseSha === null || sha(baseSha)) &&
    (ciRunId === null || positive(ciRunId)) && (ciAttempt === null || positive(ciAttempt)) &&
    (testedSha === null || sha(testedSha)) && (testedBaseSha === null || sha(testedBaseSha)) && typeof ciPending === 'boolean' &&
    (ciFailure === null || ['ci-failed', 'rerun-failed'].includes(ciFailure)) &&
    mergeStates.includes(mergeState) && linkStatuses.includes(linkStatus) &&
    (mergeSha === null || (pr && candidate && sha(mergeSha) && mergeState === 'merged' && status === 'completed')) &&
    (mergeState !== 'merged' || (pr && candidate && sha(mergeSha) && status === 'completed')) &&
    (ancestorOf === null || (sha(mergeSha) && sha(ancestorOf))) &&
    (deliveryWorkflowId === null || id(deliveryWorkflowId)) &&
    (waitKind === null || waitKinds.includes(waitKind)) &&
    (remediationTaskId === null || /^qc-[a-f0-9]{64}$/.test(remediationTaskId)) &&
    time(createdAt) && time(updatedAt) && (finishedAt === null || time(finishedAt)));
  const cleanScope = normalizeScope(scope);
  return {
    runId, rootRunId, parentRunId, repository, flowType, kind, status, step,
    issue, title, pr, prTitle, branch, baseBranch, sha: candidate, baseSha,
    ciRunId, ciAttempt, ...(testedSha && {testedSha}), ...(testedBaseSha && {testedBaseSha}), ...(ciPending && {ciPending}), ...(ciFailure && {ciFailure}),
    mergeSha, mergeState, linkStatus, ancestorOf, deliveryWorkflowId, waitKind,
    remediationTaskId, ...(cleanScope && {scope: cleanScope}),
    ...deploymentHistory(row),
    createdAt, updatedAt, finishedAt,
  };
}

export function normalizeCheckoutState(row) {
  check(row && typeof row === 'object' && !Array.isArray(row));
  const {
    repository, defaultBranch = null, branch = null, headSha = null,
    dirty = null, dirtyCount = null, isLinkedWorktree = false,
    checkoutRole = 'unknown', syncStatus = 'unknown',
    ahead = null, behind = null, remoteHeadSha = null,
    reason = null, observedAt,
  } = row;
  check(repoId(repository) &&
    (defaultBranch === null || branchName(defaultBranch)) &&
    (branch === null || branchName(branch)) &&
    (headSha === null || sha(headSha)) &&
    (dirty === null || typeof dirty === 'boolean') &&
    (dirtyCount === null || (Number.isSafeInteger(dirtyCount) && dirtyCount >= 0)) &&
    typeof isLinkedWorktree === 'boolean' &&
    checkoutRoles.includes(checkoutRole) &&
    syncStatuses.includes(syncStatus) &&
    (ahead === null || (Number.isSafeInteger(ahead) && ahead >= 0)) &&
    (behind === null || (Number.isSafeInteger(behind) && behind >= 0)) &&
    (remoteHeadSha === null || sha(remoteHeadSha)) &&
    (reason === null || text(reason, 240)) &&
    time(observedAt));
  // Linked worktrees or non-default branches must never claim synced/ahead/behind/diverged mainline status.
  const complete = checkoutRole === 'mainline-checkout' && !isLinkedWorktree && defaultBranch && branch === defaultBranch &&
    headSha && remoteHeadSha && ahead !== null && behind !== null;
  const expected = !complete ? 'unknown' : headSha === remoteHeadSha
    ? (ahead === 0 && behind === 0 ? 'synced' : 'unknown')
    : ahead > 0 ? (behind > 0 ? 'diverged' : 'ahead') : behind > 0 ? 'behind' : 'unknown';
  const effectiveSync = expected === syncStatus ? syncStatus : 'unknown';
  return {
    repository, defaultBranch, branch, headSha, dirty, dirtyCount, isLinkedWorktree,
    checkoutRole, syncStatus: effectiveSync,
    ahead: effectiveSync === 'unknown' ? null : ahead,
    behind: effectiveSync === 'unknown' ? null : behind,
    remoteHeadSha, reason, observedAt,
  };
}

const workFile = directory => join(directory, '.quality-work');
const checkoutsFile = directory => join(directory, '.quality-checkouts');

function normalizeWorkFile({schemaVersion, checkedAt, invalidRepositories = [], projects = [], deliveries = [], truncated = false, invalid = false}) {
  check(schemaVersion === 1 && time(checkedAt) && typeof truncated === 'boolean' && typeof invalid === 'boolean' &&
    Array.isArray(projects) && projects.length <= checkoutLimit &&
    Array.isArray(deliveries) && deliveries.length <= workLimit);
  check(Array.isArray(invalidRepositories) && invalidRepositories.every(repoId));
  const affected = new Set(invalidRepositories.map(repo => repo.toLowerCase()));
  const reject = row => {
    if (repoId(row?.repository)) affected.add(row.repository.toLowerCase());
    else invalid = true;
  };
  const cleanProjects = [];
  const seenRepos = new Set();
  for (const row of projects) {
    try {
      const item = normalizeProject(row);
      const key = item.repository.toLowerCase();
      if (seenRepos.has(key)) { reject(row); continue; }
      seenRepos.add(key);
      cleanProjects.push(item);
    } catch { reject(row); }
  }
  const cleanDeliveries = [];
  for (const group of Map.groupBy(deliveries, d => d?.runId).values()) {
    if (group.length !== 1) { group.forEach(reject); continue; }
    try { cleanDeliveries.push(normalizeDeliveryWork(group[0])); }
    catch { reject(group[0]); }
  }
  return {
    schemaVersion: 1,
    checkedAt,
    truncated,
    ...(invalid && {invalid: true}),
    ...(affected.size && {invalidRepositories: [...affected]}),
    projects: cleanProjects,
    deliveries: cleanDeliveries,
  };
}

function normalizeCheckoutsFile({schemaVersion, checkedAt, checkouts = [], truncated = false, invalid = false, invalidRepositories = []}) {
  check(schemaVersion === 1 && time(checkedAt) && typeof truncated === 'boolean' && typeof invalid === 'boolean' &&
    Array.isArray(checkouts) && checkouts.length <= checkoutLimit);
  check(Array.isArray(invalidRepositories) && invalidRepositories.every(repoId));
  const affected = new Set(invalidRepositories.map(repo => repo.toLowerCase()));
  const valid = [];
  for (const [key, group] of Map.groupBy(checkouts, c => repoId(c?.repository) ? c.repository.toLowerCase() : null)) {
    if (!key) { invalid = true; continue; }
    if (group.length !== 1) { affected.add(key); continue; }
    try { valid.push(normalizeCheckoutState(group[0])); }
    catch { affected.add(key); }
  }
  return {
    schemaVersion: 1,
    checkedAt,
    truncated,
    ...(invalid && {invalid: true}),
    ...(affected.size && {invalidRepositories: [...affected]}),
    checkouts: valid,
  };
}

export async function readWork(directory) {
  try {
    const data = await readSmallJson(workFile(directory), {maxBytes: workMaxBytes});
    return data === undefined ? undefined : normalizeWorkFile(data);
  } catch { return {invalid: true, projects: [], deliveries: [], truncated: false}; }
}

export async function writeWork(directory, {invalidRepositories = [], projects = [], deliveries = [], invalid = false, truncated = false} = {}) {
  const projectRows = projects.slice(0, checkoutLimit);
  const deliveryRows = deliveries.slice(0, workLimit);
  let body;
  do {
    body = JSON.stringify(normalizeWorkFile({
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      invalidRepositories,
      projects: projectRows,
      deliveries: deliveryRows,
      invalid,
      truncated: Boolean(truncated) || deliveryRows.length < deliveries.length || projectRows.length < projects.length,
    }));
    if (Buffer.byteLength(body) <= workMaxBytes) break;
    deliveryRows.pop();
  } while (deliveryRows.length);
  check(Buffer.byteLength(body) <= workMaxBytes);
  await atomicFile(workFile(directory), body);
}

export async function readCheckouts(directory) {
  try {
    const data = await readSmallJson(checkoutsFile(directory), {maxBytes: checkoutMaxBytes});
    return data === undefined ? undefined : normalizeCheckoutsFile(data);
  } catch { return {invalid: true, checkouts: [], truncated: false}; }
}

export async function writeCheckouts(directory, checkouts = [], {invalid = false, invalidRepositories = [], truncated = false} = {}) {
  const rows = checkouts.slice(0, checkoutLimit);
  let body;
  do {
    body = JSON.stringify(normalizeCheckoutsFile({
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      checkouts: rows,
      invalid,
      invalidRepositories,
      truncated: truncated || rows.length < checkouts.length,
    }));
    if (Buffer.byteLength(body) <= checkoutMaxBytes) break;
    rows.pop();
  } while (rows.length);
  check(Buffer.byteLength(body) <= checkoutMaxBytes);
  await atomicFile(checkoutsFile(directory), body);
}
