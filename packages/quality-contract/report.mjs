import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { componentRecord, dependencyKey, dependencyList, relativeFile, validateCatalog } from './catalog.mjs';
import { normalizeObservation, schemaVersion } from './browser.js';
import { deliveryOrigin, normalizeRound } from './origin.mjs';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[\w][\w.-]*$/.test(value);
const states = ['pass', 'fail', 'skip', 'todo', 'ambiguous', 'unobserved', 'incomplete'];
const unique = entries => new Set(entries).size === entries.length;
const ids = entries => Array.isArray(entries) && entries.every(id) && unique(entries);
function requireRecord(condition, field) {
  if (!condition) throw new Error('测试记录的版本、来源或内容无效' + (field ? '（' + field + '）' : ''));
}

function architectureOf(model, repository, headSha) {
  if (model == null) return null;
  requireRecord(Array.isArray(model.nodes) && Array.isArray(model.edges), 'architecture');
  requireRecord(model.repository === repository && model.headSha === headSha &&
    ids(model.nodes.map(node => node.id)));
  const nodes = model.nodes.map(({id, title, paths}) => {
    requireRecord(typeof title === 'string' && title.trim() && unique(paths.map(item => item.path)));
    return {id, title, paths: paths.map(({path, blob}) => {
      requireRecord(relativeFile(path) && sha(blob));
      return {path, blob};
    })};
  });
  const known = new Set(nodes.map(row => row.id));
  const edges = model.edges.map(({from, to}) => {
    requireRecord(known.has(from) && known.has(to));
    return {from, to};
  });
  return {repository, headSha, nodes, edges};
}

function normalizeCoverage({repository,headSha,runId,reports},sources) {
  const available = new Set(sources);
  requireRecord(id(runId) && Array.isArray(reports) && reports.length > 0 && reports.length <= 64 &&
    unique(reports.map(r=>r.tool)), 'coverage.reports');
  const metric = ({covered,total}) => {
    requireRecord([covered,total].every(n=>Number.isSafeInteger(n) && n >= 0 && n <= 1e9) && covered <= total,'coverage.count');
    return {covered,total};
  };
  return {repository,headSha,runId,reports:reports.map(({tool,files})=>{
    requireRecord(typeof tool === 'string' && /^[\w][\w.: +@-]{0,79}$/.test(tool) &&
      Array.isArray(files) && files.length > 0 && files.length <= 2048, 'coverage.tool');
    return {tool,files:files.map(({file,lines,branches})=>{
      requireRecord(available.delete(file),'coverage.file');
      return {file,lines:metric(lines),...(branches !== undefined && {branches:metric(branches)})};
    })};
  })};
}

export function governanceOf(value, catalog, headSha) {
  requireRecord(value && typeof value === 'object' && !Array.isArray(value));
  const {tracked, observations, scan} = value;
  const out = {};
  if (tracked !== undefined) {
    requireRecord(Array.isArray(tracked) && unique(tracked.map(row => row.path)));
    out.tracked = tracked.map(({path, blob}) => {
      requireRecord(relativeFile(path) && sha(blob));
      return {path, blob};
    });
  }
  if (observations !== undefined) {
    requireRecord(Array.isArray(observations) && unique(observations.map(row =>
      JSON.stringify([row.assemblyId, row.componentId]))));
    out.observations = observations.map(row => {
      const {assemblyId, componentId, status, host, profile, repository, evidence, observedAt, source} = row;
      const assembly = catalog.assemblies?.find(item => item.id === assemblyId);
      requireRecord(repository === catalog.repository && row.headSha === headSha &&
        assembly?.componentIds.includes(componentId) && assembly.host === host && assembly.profile === profile &&
        ['loaded','failed','unloaded'].includes(status) && relativeFile(evidence) &&
        (source === undefined || ['local','host','ci','local-cordis'].includes(source)) &&
        typeof observedAt === 'string' && new Date(observedAt).toISOString() === observedAt);
      return {repository, headSha, assemblyId, host, profile, componentId, status, evidence, observedAt,
        ...(source ? {source} : {})};
    });
  }
  if (scan !== undefined) {
    const {sourceCount, testCount, truncated, components, assemblies} = scan;
    requireRecord([sourceCount,testCount].every(n => Number.isSafeInteger(n) && n >= 0) &&
      typeof truncated === 'boolean' && Array.isArray(components) && Array.isArray(assemblies));
    out.scan = {sourceCount, testCount, truncated,
      components: components.map(({id: key, path, provides, consumes}) => {
        requireRecord(id(key) && relativeFile(path) && ids(provides) && ids(consumes));
        return {id:key, path, provides, consumes};
      }),
      assemblies: assemblies.map(({path, plugins}) => {
        requireRecord(relativeFile(path) && Array.isArray(plugins) && plugins.every(relativeFile));
        return {path, plugins};
      })};
    for (const [kind, count] of [['sources',sourceCount],['tests',testCount]]) {
      if (scan[kind] === undefined) continue;
      const files = scan[kind];
      requireRecord(Array.isArray(files) && files.length === count && unique(files) && files.every(relativeFile));
      out.scan[kind] = files;
    }
    if (scan.analysis !== undefined) {
      const {mode,baseSha,parsed,reused,changedFiles} = scan.analysis;
      const count = n => Number.isSafeInteger(n) && n >= 0;
      requireRecord(count(parsed) && count(reused) && parsed + reused <= sourceCount + testCount &&
        (mode === 'full' ? baseSha === undefined && changedFiles === undefined && reused === 0 :
          sha(baseSha) && count(changedFiles) && (mode === 'unchanged' ? headSha === baseSha && changedFiles === 0 :
            mode === 'incremental' && headSha !== baseSha)), 'scan.analysis');
      out.scan.analysis = {mode,parsed,reused,...(baseSha && {baseSha,changedFiles})};
    }
    if (scan.testSelectors !== undefined) {
      const {files,truncated} = scan.testSelectors;
      const tracked = new Set(out.scan.tests);
      const cases = new Map(catalog.cases.map(c => [c.id,c.file]));
      requireRecord(Array.isArray(out.scan.tests) && typeof truncated === 'boolean' &&
        Array.isArray(files) && files.length <= 2048 && unique(files.map(row => row.file)));
      let total = 0;
      out.scan.testSelectors = {truncated,files:files.map(({file,count,matched,ambiguous,selectorDigest,dynamicDigest}) => {
        requireRecord(tracked.has(file) && Number.isSafeInteger(count) && count >= 0 &&
          ids(matched) && ids(ambiguous) && matched.length + ambiguous.length <= count &&
          (selectorDigest === undefined || digest(selectorDigest)) &&
          (dynamicDigest === undefined || digest(dynamicDigest)));
        const all = [...matched,...ambiguous];
        total += count;
        requireRecord(Number.isSafeInteger(total) && unique(all) && all.every(id => cases.get(id) === file));
        return {file,count,matched,ambiguous,...(selectorDigest ? {selectorDigest} : {}),...(dynamicDigest && {dynamicDigest})};
      })};
    }
  }
  if (value.coverage !== undefined) {
    requireRecord(value.coverage?.repository === catalog.repository && value.coverage.headSha === headSha,'coverage.revision');
    out.coverage = normalizeCoverage(value.coverage,out.scan?.sources);
  }
  return out;
}

export function ciOrigin(value) {
  const {trigger,shards} = value ?? {};
  requireRecord(['pull_request','approved_retest','merge_group'].includes(trigger) &&
    Number.isSafeInteger(shards) && shards >= 1 && shards <= 64);
  return {trigger,shards,...(value.delivery !== undefined && {delivery:deliveryOrigin(value.delivery,trigger)})};
}

// Composite evidence has a project-specific provenance policy. Only a trusted
// adapter may attest the expected repository, selector and artifact format.
function packedSource(data,cases,files,seen,verifyPacked) {
  const {repository,headSha,caseId,localRunId,localDigest,localStartedAt,packedRunId,packedDigest,
    packedStartedAt,packedFinishedAt,packageDigest} = data.packed;
  const item = cases.get(caseId);
  const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
  requireRecord(data.mode === 'project-report' && !data.dirty && !data.checkoutChanged && data.ci === undefined &&
    repository === data.catalog.repository && headSha === data.headSha && headSha === data.catalog.sourceSha &&
    item?.level === 'L2' && typeof verifyPacked === 'function' && verifyPacked(data,item) === true &&
    id(localRunId) && id(packedRunId) &&
    unique([localRunId,packedRunId,data.runId]) &&
    [localDigest,packedDigest,packageDigest].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) &&
    [localStartedAt,packedStartedAt,packedFinishedAt].every(validTime) &&
    packedStartedAt < packedFinishedAt && packedFinishedAt <= data.startedAt && localStartedAt <= data.startedAt);
  // normalizeSnapshot already rejected duplicate IDs and results from the
  // wrong file. Missing local cases and incomplete children still disqualify
  // the entire composite, even if the browser case itself passed.
  requireRecord(cases.size > 1 && seen.size === cases.size &&
    [...cases.values()].every(c => c.id === caseId ||
      (c.level === 'L0' || c.level === 'L1')) &&
    files.every(row => row.success && row.results.length && row.results.every(result => result.status === 'pass')));
  return {repository,headSha,caseId,localRunId,localDigest,localStartedAt,packedRunId,packedDigest,
    packedStartedAt,packedFinishedAt,packageDigest};
}

export function reportCatalog(input, extensions = validateCatalog(input,{importOnly:true}).extensions) {
  const {repository, sourceSha} = input;
  return {
    schemaVersion, repository, sourceSha, ...extensions,
    ...(input.adapter ? {adapter: input.adapter} : {}),
    components: input.components.map(componentRecord),
    behaviors: input.behaviors.map(({id, title, defect, version, feature, expect, variant, componentIds, interfaces}) =>
      ({id, ...(title ? {title} : {}), ...(defect ? {defect} : {}), version, feature, expect, variant, componentIds, interfaces})),
    cases: input.cases.map(({id, name, level, file, behaviorIds}) => ({id, name, level, file, behaviorIds})),
  };
}

// Project only fields needed by the reader. Never serve raw runner output or local paths.
export function normalizeSnapshot(data, {verifyPacked} = {}) {
  requireRecord(data?.schemaVersion === schemaVersion, 'schemaVersion');
  requireRecord(['local-diagnostic','project-report'].includes(data.mode), 'mode');
  const {headSha, runId, startedAt, dirty, checkoutChanged, catalogDigest, node, runtime} = data;
  requireRecord(sha(headSha), 'headSha');
  requireRecord(id(runId), 'runId');
  requireRecord(typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) &&
    new Date(startedAt).toISOString() === startedAt, 'startedAt');
  requireRecord(typeof dirty === 'boolean', 'dirty');
  requireRecord(typeof checkoutChanged === 'boolean', 'checkoutChanged');
  requireRecord(node === undefined ? data.mode === 'project-report' && runtime !== undefined :
    typeof node === 'string' && node.trim(), 'node / runtime');
  requireRecord(runtime === undefined || (typeof runtime === 'string' && runtime.trim() && runtime.length <= 180), 'runtime');
  requireRecord(digest(catalogDigest), 'catalogDigest');
  requireRecord(Array.isArray(data.files), 'files');
  for (const key of ['dependencies','unresolvedDependencies']) {
    requireRecord(data[key] === undefined || Array.isArray(data[key]), key);
  }
  requireRecord(data.observation == null || typeof data.observation === 'object', 'observation');
  const {cases, extensions} = validateCatalog(data.catalog, {importOnly: data.mode === 'project-report'});
  const {repository} = data.catalog;
  const catalog = reportCatalog(data.catalog,extensions);
  const knownFiles = Map.groupBy(catalog.cases, item => item.file);
  const seen = new Set();
  requireRecord(data.files.every(row => row && typeof row === 'object') &&
    unique(data.files.map(row => row.file)), 'files[].file');
  const files = data.files.map(({file, success, wholeFile, enumerated, results}, index) => {
    const path = 'files[' + index + ']';
    requireRecord(knownFiles.has(file), path + '.file');
    requireRecord(typeof success === 'boolean', path + '.success');
    requireRecord(Array.isArray(results) && results.every(row => row && typeof row === 'object'), path + '.results');
    // Legacy and selector-only receipts provide no evidence of a full-file run.
    // Unique, same-file IDs below make this count an exact check of the registered set.
    requireRecord(wholeFile === undefined || (typeof wholeFile === 'boolean' &&
      (!wholeFile || results.length === knownFiles.get(file).length)));
    requireRecord(enumerated === undefined || (wholeFile && Number.isSafeInteger(enumerated) &&
      enumerated >= results.filter(r => r.status !== 'unobserved').length));
    return {file, success, ...(enumerated === undefined ? {} : {enumerated}), ...(wholeFile === undefined ? {} : {wholeFile}), results: results.map(({id, status, line, durationMs, children}, i) => {
      const field = path + '.results[' + i + ']';
      requireRecord(cases.get(id)?.file === file && !seen.has(id), field + '.id');
      requireRecord(states.includes(status), field + '.status');
      seen.add(id);
      const result = {id, status};
      if (line != null) {
        requireRecord(Number.isSafeInteger(line) && line > 0);
        result.line = line;
      }
      if (durationMs != null) {
        requireRecord(Number.isFinite(durationMs) && durationMs >= 0);
        result.durationMs = durationMs;
      }
      if (children !== undefined) {
        requireRecord(Array.isArray(children));
        result.children = children.map(({name, status}) => {
          requireRecord(typeof name === 'string' && states.includes(status));
          return {name, status};
        });
      }
      if (result.status === 'pass' && result.children?.some(child => child.status !== 'pass')) {
        result.status = 'incomplete';
      }
      return result;
    })};
  });
  const ci = data.ci === undefined ? undefined : ciOrigin(data.ci);
  if (ci) {
    if (ci.delivery) requireRecord(ci.delivery.repository === repository && ci.delivery.testedSha === headSha);
    requireRecord(data.mode === 'project-report' && !dirty && !checkoutChanged && runtime?.trim() &&
      ci.shards <= knownFiles.size && files.length === knownFiles.size && seen.size === cases.size);
  }
  const architecture = architectureOf(data.architecture, repository, headSha);
  const known = new Set([...catalog.components, ...(architecture?.nodes ?? [])].map(item => item.id));
  const dependencies = dependencyList(data.dependencies ?? data.catalog.dependencies ?? [],
    data.mode === 'project-report' ? known : null);
  const unresolvedDependencies = dependencyList(data.unresolvedDependencies ?? [], known);
  if (data.governance?.coverage !== undefined) {
    requireRecord(!dirty && !checkoutChanged && data.governance.coverage?.runId === runId,'coverage.runId');
  }
  return {schemaVersion, mode: data.mode, runId, headSha, startedAt, node, dirty, checkoutChanged, dependencies,
    ...(unresolvedDependencies.length ? {unresolvedDependencies} : {}),
    ...(data.governance === undefined ? {} : {governance: governanceOf(data.governance, catalog, headSha)}),
    ...(ci ? {ci} : {}),
    ...(data.round === undefined ? {} : {round:normalizeRound(data.round,data)}),
    ...(data.packed === undefined ? {} : {packed:packedSource(data,cases,files,seen,verifyPacked)}),
    catalogDigest, catalog, files, architecture, ...(runtime ? {runtime} : {}),
    observation: data.observation ? normalizeObservation(data.observation, repository) : null};
}

// Entry point for external producers. Local diagnostics are read only by legacy consumers.
export function validateReport(data, {catalogBytes, verifyPacked} = {}) {
  if (data?.mode !== 'project-report') throw new Error('Expected mode project-report');
  const report = normalizeSnapshot(data, {verifyPacked});
  if (catalogBytes !== undefined) {
    if (catalogDigest(catalogBytes) !== report.catalogDigest) throw new Error('原始清单与报告的 catalogDigest 不符');
    const catalog = parseDocument(catalogBytes, '清单');
    // Runners may resolve versions and move dependency observations to the report.
    // The registered behavior, case and component mappings must still be identical.
    if (!isDeepStrictEqual(reportCatalog(catalog), report.catalog) ||
        (data.catalog.dependencies !== undefined && !isDeepStrictEqual(data.catalog.dependencies, catalog.dependencies))) {
      throw new Error('报告内嵌清单与原始清单不符');
    }
    const consumers = new Map();
    for (const row of [...report.dependencies, ...(report.unresolvedDependencies ?? [])]) {
      const key = dependencyKey(row);
      if (consumers.has(key)) throw new Error('同一依赖同时标为已观测和未解析');
      consumers.set(key, new Set(row.componentIds));
    }
    for (const declared of catalog.dependencies ?? []) {
      if (!isDeepStrictEqual(consumers.get(dependencyKey(declared)), new Set(declared.componentIds))) {
        throw new Error('报告缺少原始清单的依赖或更改了使用方映射');
      }
    }
  }
  return report;
}

export function catalogDigest(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('需要原始清单字节');
  return createHash('sha256').update(bytes).digest('hex');
}

export function parseDocument(bytes, kind = '契约数据') {
  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
  } catch {
    throw new Error(kind + ' 需要 UTF-8 JSON 文件');
  }
}
