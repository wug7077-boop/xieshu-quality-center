import {repositoryId} from './catalog.mjs';

const iso = text => typeof text === 'string' && Number.isFinite(Date.parse(text)) &&
  new Date(text).toISOString() === text;

export function validBranch(branch) {
  return typeof branch === 'string' && branch.length > 0 && branch.length <= 255 &&
    !branch.startsWith('-') && !branch.endsWith('.') && !branch.includes('..') &&
    !branch.includes('@{') && !/[\u0000-\u0020\u007f~^:?*\[\\]/u.test(branch) &&
    branch.split('/').every(s=>s && !s.startsWith('.') && !s.endsWith('.lock'));
}

export function normalizeRound(round, report) {
  const {kind,branch,observedAt} = round ?? {};
  if (!['mainline','development','pr','experiment'].includes(kind) ||
      (branch !== undefined && !validBranch(branch)) || (report.ci && kind !== 'pr') ||
      (kind !== 'mainline' && observedAt !== undefined)) throw new Error('轮次类型、分支或 CI 来源冲突');
  if (kind === 'mainline' && (!branch || !iso(observedAt) || observedAt < report.startedAt || report.dirty || report.checkoutChanged ||
      report.catalog.repository.startsWith('local/') || report.mode !== 'project-report' || report.packed)) {
    throw new Error('主线轮次需要稳定检出和远程分支核对记录');
  }
  return {kind,...(branch && {branch}),...(observedAt && {observedAt})};
}

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;
function check(ok) {
  if (!ok) throw new Error('交付事件、仓库、候选、基点、实测提交、重跑次数或回执摘要不符');
}

// Keep the controller's event identity in the shard plan. A project-supplied
// identity alone cannot establish who produced or approved a delivery.
export function deliveryOrigin(value, trigger) {
  const {repository,event,pr,runId,attempt,headSha,baseSha,testedSha} = value ?? {};
  const queue = trigger === 'merge_group';
  check(repositoryId(repository) && !repository.startsWith('local/') &&
    typeof runId === 'string' && /^[1-9]\d{0,24}$/.test(runId) && positive(attempt) &&
    [headSha,baseSha,testedSha].every(sha) && baseSha !== testedSha && baseSha !== headSha);
  if (queue) {
    check(event === 'merge_group' && pr === undefined && headSha === testedSha);
  } else {
    check(event === 'pull_request' && positive(pr) && testedSha !== headSha &&
      trigger === (attempt === 1 ? 'pull_request' : 'approved_retest'));
  }
  return {repository,event,...(!queue && {pr}),runId,attempt,headSha,baseSha,testedSha};
}
