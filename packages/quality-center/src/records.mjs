import { deliveryKey, readDelivery } from './delivery.mjs';
export { bindDelivery, deliveryKey } from './delivery.mjs';
import { normalizeVerification } from './verification.mjs';
import { assessmentKey, bindAssessment } from './assessment.mjs';
import { resolveRuleLinks, ruleLinksKey } from './rule-links.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { businessBaselineIndex } from './business-baseline.mjs';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { relativeFile, repositoryId, normalizeSnapshot as normalizeReport } from '@quality-center/contract';
export { governanceOf, reportCatalog, ciOrigin } from '@quality-center/contract';
import { evidenceAdapter } from './evidence.mjs';
import { compareRuns, repositoryKey } from '../client/projection.js';
import { readMainline } from './rounds.mjs';
import {readServiceStatus} from '@quality-center/runtime/status';
import {readTasks} from '@quality-center/runtime/tasks';
import {readCheckouts,readWork} from '@quality-center/runtime/work';
import {readMonitor} from './monitor.mjs';
export {saveMonitor,readMonitor} from './monitor.mjs';
import { recordLimits } from './storage.mjs';
export { archiveMessage, recordLimits, withRecordWriter } from './storage.mjs';

export { assessmentDigests } from './assessment.mjs';
export { normalizeVerification, assessmentKey, bindAssessment };
export { ruleLinksKey };
export { writeMainline, validBranch } from './rounds.mjs';
export { normalizeBusinessBaseline, businessBaselineFile } from './business-baseline.mjs';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[\w][\w.-]*$/.test(value);
const unique = entries => new Set(entries).size === entries.length;
const ids = entries => Array.isArray(entries) && entries.every(id) && unique(entries);
function requireRecord(condition) {
  if (!condition) throw new Error('测试记录的版本、来源或内容无效');
}

export function normalizeSnapshot(data) {
  return normalizeReport(data, {verifyPacked: evidenceAdapter()?.verifyPacked});
}

export function normalizeExperiment(data) {
  const {repository, baselineSha} = data;
  requireRecord(data.schemaVersion === 1 && data.mode === 'baseline-experiment' && sha(baselineSha) &&
    typeof repository === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repository) &&
    data.checks.length > 0 && ids(data.checks.map(row => row.scenario)));
  const checks = data.checks.map(({scenario, verdict, expected, passed, findings, headSha, runId, retestIds, discovered, selected, executed}) => {
    if (retestIds !== undefined) requireRecord(ids(retestIds));
    const extended = [discovered, selected, executed].some(value => value !== undefined);
    if (extended) {
      requireRecord((ids(discovered) || (verdict === 'unavailable' && discovered === null)) &&
        ids(selected) && ids(executed) && executed.every(key => selected.includes(key)) &&
        ids(passed) && passed.every(key => executed.includes(key)));
    }
    requireRecord(['observed', 'review', 'gap', 'unavailable'].includes(verdict) && ids(expected) && ids(passed) &&
      (verdict === 'unavailable' || (sha(headSha) && id(runId))));
    return {scenario, verdict, expected, passed, ...(extended ? {discovered, selected, executed} : {}),
      ...(retestIds ? {retestIds} : {}), headSha: sha(headSha) ? headSha : null, runId: id(runId) ? runId : null,
      findings: findings.map(row => {
        requireRecord(id(row.code));
        if (row.file != null) requireRecord(typeof row.file === 'string' &&
          /^test\/(?:[\w-]+\/)*[\w.-]+\.test\.[cm]?js$/.test(row.file));
        return {code: row.code, ...(id(row.id) ? {id: row.id} : {}), ...(row.file ? {file: row.file} : {})};
      })};
  });
  return {schemaVersion: 1, mode: data.mode, repository, baselineSha, checks};
}

// Accept only full-file checks via the explicit shadow import. Never merge their
// results with the project's own test run, or return full runner transcripts.
export function normalizeShadow(data) {
  const {schemaVersion, mode, repository, baselineSha, baselineDigest, runId, headSha, startedAt, wholeFiles} = data;
  requireRecord(mode === 'baseline-shadow' && wholeFiles === true && !data.simulation &&
    sha(headSha) && id(runId) && digest(baselineDigest) && new Date(startedAt).toISOString() === startedAt &&
    ids(data.selected) && ids(data.retestIds));
  const [{scenario, ...check}] = normalizeExperiment({schemaVersion, mode:'baseline-experiment',
    repository, baselineSha, checks:[{...data, scenario:'candidate'}]}).checks;
  const watched = (data.watched ?? []).map(({file, baselineDigest, candidateDigest}) => {
    requireRecord(relativeFile(file) && digest(baselineDigest) && (digest(candidateDigest) || candidateDigest === null));
    return {file, baselineDigest, candidateDigest};
  });
  requireRecord(unique(watched.map(item => item.file)));
  if (check.verdict === 'observed' || check.verdict === 'review') {
    requireRecord(check.expected.length && check.expected.every(key =>
      [check.discovered, check.selected, check.executed, check.passed].every(rows => rows.includes(key))));
  }
  if (check.verdict === 'observed') requireRecord(!check.findings.length &&
    watched.every(item => item.baselineDigest === item.candidateDigest));
  return {schemaVersion, mode, repository, baselineSha, baselineDigest, startedAt, wholeFiles, ...check, watched};
}

export function bindRuleLinks(value, records, evaluate) {
  return resolveRuleLinks(value, records, evaluate, normalizeShadow);
}

const hash = text => createHash('sha256').update(text).digest('hex');
const storedRecord = /^record-([0-9a-f]{64})-[0-9a-f]{64}\.json$/;
const storedReference = /^(?:mainline-([0-9a-f]{64})|business-([0-9a-f]{64})-[1-9]\d*)\.json$/;
const ownerOf = value => value?.catalog?.repository ?? value?.repository;

// New records retain an opaque repository key even if the JSON is truncated.
// Older, unnamed records can still be scoped if their owner is recoverable.
export function qualityRecordFile(repository,key) {
  requireRecord(repositoryId(repository));
  return 'record-' + hash(repository) + '-' + hash(key) + '.json';
}

export async function readQualityRecords(directory) {
  const output = {snapshots: [], experiments: [], shadows: [], verifications: [], issues: []};
  let entries;
  try {
    entries = await readdir(directory, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') return output;
    throw error;
  }
  const [monitor,service,remediation,work,checkouts]=await Promise.all([
    readMonitor(directory),readServiceStatus(directory),readTasks(directory),readWork(directory),readCheckouts(directory),
  ]);
  if (remediation) output.remediation=remediation;
  if (work) output.work=work;
  if (checkouts) output.checkouts=checkouts;
  if (service) output.service=service;
  if (monitor) output.monitor=monitor;
  const names = entries.filter(item => item.name.endsWith('.json'));
  if (names.length > recordLimits.count) throw new Error('报告过多，请归档旧轮次');
  const keys = new Map();
  const business = businessBaselineIndex();
  const deliveries = [];
  const assessments = [];
  const links = [];
  const owners = new Map(), slots = [];
  function warn(message, value, filename) {
    const reference = storedReference.exec(filename);
    const slot = storedRecord.exec(filename)?.[1] ?? reference?.[1] ?? reference?.[2];
    const owner = ownerOf(value);
    output.issues.push(message);
    slots.push(slot ?? (repositoryId(owner) ? hash(owner) : null));
  }
  let bytes = 0, storedBytes = 0;
  for (const item of names.sort((a, b) => a.name.localeCompare(b.name))) {
    let handle, value;
    try {
      requireRecord(item.isFile());
      handle = await open(join(directory, item.name), constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (stat.isFile()) storedBytes += stat.size;
      requireRecord(stat.isFile() && stat.size <= recordLimits.file);
      bytes += stat.size;
      requireRecord(bytes <= recordLimits.bytes);
      value = JSON.parse(await handle.readFile('utf8'));
      const owner = ownerOf(value);
      if (repositoryId(owner)) owners.set(hash(owner),owner);
      const slot = storedRecord.exec(item.name);
      if (slot) requireRecord(repositoryId(owner) && slot[1] === hash(owner));
      if (/^mainline-[a-f0-9]{64}\.json$/.test(item.name) ||
          value?.mode === 'remote-mainline') {
        const pointer = readMainline(item.name,value);
        (output.mainlines ??= []).push(pointer);
        continue;
      }
      if (business.add(item.name,value)) continue;
      if (value.mode === 'delivery-binding') {
        deliveries.push({value,name:item.name});
        continue;
      }
      if (value.mode === 'business-assessment') {
        assessments.push({value,name:item.name});
        continue;
      }
      if (value.mode === 'governance-links') {
        links.push({value,name:item.name});
        continue;
      }
      if (value.mode === 'baseline-experiment') {
        output.experiments.push(normalizeExperiment(value));
        continue;
      }
      const shadow = value.mode === 'baseline-shadow';
      const verification = ['assertion-experiment','response-contract'].includes(value.mode);
      const row = shadow ? normalizeShadow(value) : verification ? normalizeVerification(value) : normalizeSnapshot(value);
      const key = JSON.stringify([shadow ? 'shadow' : verification ? 'verification' : 'run',
        repositoryKey(row.repository ?? row.catalog.repository), row.runId]);
      if (keys.has(key)) {
        // A conflicting duplicate cannot be resolved by choosing the first filename.
        if (keys.get(key)) warn('运行号重复，已隔离冲突的记录。',row);
        keys.set(key, null);
        throw new Error('运行号重复');
      }
      keys.set(key, row);
    } catch {
      warn(business.reject(item.name,value)
        ? '业务基线损坏或版本冲突，已隔离该仓库的此版本及更早版本。'
        : '有一份记录损坏、重复、超限或版本不支持，已跳过。', value, item.name);
    } finally {
      await handle?.close();
    }
  }
  const rows = [...keys.values()].filter(Boolean).sort(compareRuns);
  output.shadows = rows.filter(row => row.mode === 'baseline-shadow');
  output.verifications = rows.filter(row => ['assertion-experiment','response-contract'].includes(row.mode));
  output.snapshots = rows.filter(row => row.catalog);
  const baselines = business.rows();
  if (baselines.length) output.businessBaselines = baselines;
  // Resolve after duplicate runs and conflicting baselines have been isolated.
  const bound = new Map();
  for (const {value,name} of assessments) {
    try {
      const record = bindAssessment(value, output);
      bound.set(assessmentKey(record), record);
    } catch {
      warn('留存评估缺少原始证据或复核不一致，已隔离。',value,name);
    }
  }
  if (bound.size) output.assessments = [...bound.values()];
  const linked = new Map();
  for (const {value,name} of links) {
    try {
      const record = bindRuleLinks(value,output);
      const key = ruleLinksKey(record);
      if (linked.has(key) && !isDeepStrictEqual(record,linked.get(key))) {
        if (linked.get(key)) warn('治理关联版本重复，已隔离冲突的记录。',linked.get(key));
        linked.set(key,null);
        throw new Error('治理关联版本冲突');
      }
      linked.set(key,record);
    } catch {
      warn('治理关联缺少原始证据、版本冲突或复核不一致，已隔离。',value,name);
    }
  }
  const ruleLinks = [...linked.values()].filter(Boolean);
  if (ruleLinks.length) output.ruleLinks = ruleLinks;
  for (const {value,name} of deliveries) {
    try {
      const row = readDelivery(value,output.snapshots);
      requireRecord(name === qualityRecordFile(row.repository,deliveryKey(row)));
      (output.deliveries ??= []).push(row);
    } catch {
      warn('交付凭据与原始质量轮次不一致，已隔离。',value,name);
    }
  }
  const fraction=Math.max(names.length/recordLimits.count,storedBytes/recordLimits.bytes);
  if (fraction>=0.8) output.capacity={state:fraction>=1?'full':'near',count:names.length,bytes:storedBytes,
    maxCount:recordLimits.count,maxBytes:recordLimits.bytes};
  // Assign damaged storage slots to their owner after all valid records are read.
  // A slot with no JSON owner left cannot belong to any other known repository.
  // An unidentifiable legacy file (null) still affects every default conclusion.
  if (slots.length) output.issueRepositories = slots.map(slot=>slot ? owners.get(slot) ?? slot : null);
  return output;
}
