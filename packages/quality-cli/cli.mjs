#!/usr/bin/env node
import metadata from './package.json' with { type:'json' };
import { catalogPath, defaultCenter, ensureCatalogDirectory } from './paths.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { schemaVersion, validateCatalog, validateReport, catalogDigest, templates, governanceOf, localSelectorFiles } from '@quality-center/contract';
import { evidenceAdapter } from '@quality-center/workbench/evidence';
import { validateFiles } from '@quality-center/contract/cli';
import { requireQualityHost } from '@quality-center/runtime/host';
import { regressionPlan, businessProtection } from '@quality-center/workbench/impact';
import { deliveryFor, isEarlier, previousFor, recordIssues, roundKind, roundLabels } from '@quality-center/workbench/projection';
import { auditProject, patrolReport, qualityPortfolio, registrationPlan, reviewSnapshot } from '@quality-center/workbench/governance';
import { dataFreshness, issueTrackingPortfolio } from '@quality-center/workbench/issue-tracking';
import { scanProject, trackedEntries } from './scan.mjs';
import { componentPlan } from './components.mjs';
import { scanIndex } from './scan-index.mjs';
import { importSuggestions } from './imports.mjs';
import { assessmentDigests, normalizeBusinessBaseline, normalizeSnapshot, readQualityRecords } from '@quality-center/workbench/records';
import { collect, discover, registrationInventory, validateSelectors } from './adapters/index.mjs';
import { registrationDraft, registerDraft, registerRules, verifyRegistrationFiles } from './enrollment.mjs';
import { architecture, checkout, trackedFiles } from './checkout.mjs';
import { ciPlan, bindPlan, shardReceipt, mergeShards, verifyDeliveryCheckout } from './ci.mjs';
import { importRecords } from './center.mjs';
import { beginRound, finishRound, refreshMainline } from './mainline.mjs';
import { readDependencies, mergeDependencies } from './dependencies.mjs';

const usage = [
  'quality-center --version',
  'quality-center validate [--catalog FILE] [--report FILE]',
  'quality-center init [--root DIR] [--adapter node|python|mixed] [--template FILE | --from-scan] [--templates node,module,plugin] [--catalog FILE]',
  'quality-center discover [--root DIR] [--adapter node|python|mixed] [--catalog FILE] [--output FILE]',
  'quality-center enroll [--root DIR] [--catalog FILE] [--review FILE | --rules FILE] --output FILE',
  'quality-center doctor [--root DIR] [--catalog FILE] [--observations FILE] [--report FILE]',
  'quality-center ci-plan --catalog FILE --repository OWNER/REPO --head SHA --trigger pull_request|approved_retest|merge_group --run ID --runtime LABEL [--delivery FILE [--pr NUMBER]] [--shards N] [--root DIR] --output FILE',
  'quality-center ci-merge --plan FILE --catalog FILE --receipts DIR --output FILE',
  'quality-center self --output FILE [--round development|mainline] [--directory DIR]',
  'quality-center collect [--whole-files] [--jobs 1..8] [--round mainline|development|pr|experiment | --ci-plan FILE --shard N] [--root DIR] [--catalog FILE] [--interfaces FILE] [--observations FILE] [--output FILE] [--directory DIR]',
  'quality-center business --report FILE [--baseline FILE] [--previous FILE] [--directory DIR] [--component ID] [--contract ID] [--dependency NAME] [--output FILE]',
  'quality-center impact --report FILE [--previous FILE] [--component ID] [--contract ID] [--dependency npm/NAME] [--directory DIR]',
  'quality-center plan --report FILE [--previous FILE | --directory DIR] [--output FILE]',
  'quality-center patrol --report FILE [--previous FILE | --directory DIR] [--output FILE]',
  'quality-center onboard --registry FILE [--workspace DIR] [--config FILE] --output FILE',
  'quality-center remediate list --repository OWNER/REPO [--directory DIR]',
  'quality-center remediate preview --repository OWNER/REPO --group ID --action analyze|deliver [--issue N] [--directory DIR]',
  'quality-center remediate dispatch --repository OWNER/REPO --group ID --action analyze|deliver [--issue N] --config FILE --confirm SHA256 [--registry FILE] [--directory DIR]（真实委派）',
  'quality-center remediate refresh [--registry FILE] [--config FILE] [--directory DIR] [--offline]',
  'quality-center service configure [--registry FILE] [--config FILE] [--directory DIR] [--mode refresh|collect] [--interval MINUTES] [--timeout MINUTES] [--retest-after MINUTES] [--offline]',
  'quality-center service start|stop|status|run-now|remove [--registry FILE]（由可选宿主的巡检进程托管）',
  'quality-center sync [--registry FILE] [--config FILE] [--mode refresh|collect|retest] [--interval MINUTES] [--retest-after MINUTES] [--directory DIR] [--offline]',
  'quality-center mainline [--root DIR] [--directory DIR] [--offline]',
  'quality-center overview [--kind mainline|development|pr|experiment|legacy|all] [--directory DIR]',
  'collect 默认采集开发轮次。mainline 核对远端默认分支。overview 只监测远程最新主线，--kind 可查历史记录。',
  'quality-center serve [--directory DIR] [--port 0..65535]（本机只读工作台）',
  'quality-center mcp [--directory DIR]（只读标准输入输出）',
  'quality-center publish [--report FILE [--catalog FILE] [--delivery-digest SHA256]] [--links FILE] [--business FILE] [--experiment FILE] [--shadow FILE] [--verification FILE] [--assessment FILE] [--directory DIR] [--offline]',
  '默认清单在目标仓 .quality-center/project.json。显式文件路径相对调用目录。publish 只写本机测试中心。',
  'discover、init --from-scan、doctor、enroll、collect、sync 支持 --index DIR 复用静态解析，--full 强制重建。索引目录在目标仓之外。',
  'self、onboard、名册同步和整改委派需要注册对应的宿主能力。独立巡检使用 sync --config FILE。',
  '仅在可信检出执行 collect。退出码 1 表示有待复核项，2 表示操作失败。',
].join('\n');
const options = {
  init: ['root', 'catalog', 'adapter', 'template', 'templates','from-scan'], discover: ['root', 'adapter', 'catalog','output'],
  enroll: ['root','catalog','review','rules','output'],
  'ci-plan': ['root','catalog','repository','head','trigger','run','runtime','shards','delivery','pr','output'],
  'ci-merge': ['plan','catalog','receipts','output'],
  self: ['output','round','directory'],
  doctor: ['root', 'catalog', 'observations','report'], collect: ['whole-files','jobs','round','ci-plan','shard','root', 'catalog', 'interfaces', 'observations', 'output','directory'],
  business: ['report','baseline','previous','component','contract','dependency','directory','output'],
  impact: ['report', 'previous', 'component', 'contract', 'dependency', 'directory'],
  plan: ['report','previous','directory','output'], overview: ['directory','kind'], mcp: ['directory'], serve: ['directory', 'port'],
  onboard: ['registry','workspace','config','output'],
  sync: ['registry','config','mode','interval','retest-after','directory','offline'],
  mainline: ['root','directory','offline'],
  patrol: ['report','previous','directory','output'],
  publish: ['catalog','links','delivery-digest','business','verification','report', 'experiment', 'shadow', 'assessment', 'directory', 'offline'],
};
for (const name of ['discover','init','doctor','enroll','collect','sync']) options[name].push('index','full');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const show = value => console.log(JSON.stringify(value, null, 2));
function save(file, value) {
  if (!file) return show(value);
  const pretty = JSON.stringify(value, null, 2);
  writeFileSync(file, (Buffer.byteLength(pretty) >= 2 ** 20 ? JSON.stringify(value) : pretty) + '\n', {flag: 'wx'});
}

function adapterOf(entries, selected) {
  if (selected) return selected;
  const paths = [...entries.keys()];
  const node = paths.some(file => localSelectorFiles.node.test(file) || /^(?:[\w-]+\/)?package\.json$/.test(file));
  const python = paths.some(file => localSelectorFiles.python.test(file) || ['pyproject.toml','requirements.txt','setup.py'].includes(file));
  if (!node && !python) throw new Error('请使用 --adapter node、python 或 mixed 指明采集方式');
  return node && python ? 'mixed' : node ? 'node' : 'python';
}

function mappings(catalog) {
  const links = new Set(catalog.cases.flatMap(item => item.behaviorIds));
  const components = new Set(catalog.behaviors.flatMap(item => item.componentIds));
  const unmapped = catalog.behaviors.filter(item => !links.has(item.id)).map(item => item.id);
  const unlinked = catalog.components.filter(item => !components.has(item.id)).map(item => item.id);
  return {unmapped,unlinked};
}

// L2 and L3 describe runs owned by the project. Keep their IDs in the
// snapshot even when a local adapter cannot supply the corresponding evidence.
const localCase = item => item.level === 'L0' || item.level === 'L1';
function executionScope({cases}) {
  const byLevel = {L0:[],L1:[],L2:[],L3:[]};
  const localIds = [], externalIds = [];
  for (const item of cases) {
    byLevel[item.level].push(item.id);
    (localCase(item) ? localIds : externalIds).push(item.id);
  }
  return {localIds,externalIds,byLevel};
}

function auditNeedsReview(catalog,audit) {
  return Boolean(audit.scope.truncated || audit.scope.selectorsTruncated || (catalog.quality && audit.findings.length));
}

function saveReport(report, output, missing = [], index) {
  const {catalog,headSha,runId,files} = report;
  const {unmapped,unlinked} = mappings(catalog);
  const audit = auditProject(report);
  const passed = files.filter(row => row.success).flatMap(row => row.results).filter(row => row.status === 'pass').length;
  const unresolvedDependencies = (report.unresolvedDependencies ?? []).map(item => item.name);
  const needsReview = Boolean(report.dirty || report.checkoutChanged || !catalog.cases.length ||
    unmapped.length || unlinked.length || missing.length || unresolvedDependencies.length ||
    auditNeedsReview(catalog,audit) || passed !== catalog.cases.length || files.some(row => !row.success));
  const summary = {repository:catalog.repository,headSha,runId,kind:roundKind(report),audit,requested:catalog.cases.length,passed,
    execution:executionScope(catalog),needsReview,unresolvedDependencies,unmapped,unlinked,missing,index};
  save(output,{...report,summary});
  if (output) show(summary);
  if (needsReview) process.exitCode = 1;
}

function inspect(root, catalog, adapter, revision) {
  if (catalog.repository !== revision.repository) throw new Error('清单与检出仓库不匹配');
  validateCatalog(catalog);
  validateSelectors(adapter, {cases:catalog.cases.filter(localCase)});
  const execution = executionScope(catalog);
  const {unmapped,unlinked} = mappings(catalog);
  const missing = [...new Set([...catalog.cases.map(row => row.file),
    ...catalog.components.flatMap(item => item.paths ?? [])])].filter(file => {
    const full = path.join(root, file);
    return !existsSync(full) || realpathSync(full) !== full;
  });
  return {...revision, adapter, components: catalog.components.length, cases: catalog.cases.length,
    execution, unmapped, unlinked, missing, needsReview: !!(revision.dirty || !catalog.cases.length ||
      missing.length || unmapped.length || unlinked.length)};
}

async function comparison(values,{records,standalone=false,center=defaultCenter()}={}) {
  if (!values.report) throw new Error('请提供 --report');
  const current = normalizeSnapshot(read(values.report));
  const repository = current.catalog.repository;
  let previous;
  if (values.previous !== undefined) {
    previous = normalizeSnapshot(read(values.previous));
    if (previous.catalog.repository !== repository || previous.runId === current.runId || !isEarlier(current,previous)) {
      throw new Error('请选择同仓更早的独立对照轮次');
    }
  }
  if (!records && (previous || standalone)) return {current,previous,issues:[]};
  records ??= await readQualityRecords(values.directory ?? center);
  const existing = records.snapshots.find(row => row.catalog.repository === repository && row.runId === current.runId);
  if (existing && !isDeepStrictEqual(existing,current)) throw new Error('快照目录中的同一运行与输入报告冲突');
  return {current,previous:previous ?? previousFor(current,records),issues:recordIssues(records,repository)};
}

async function impact(values) {
  const {current,previous} = await comparison(values);
  const repository = current.catalog.repository;
  const plan = regressionPlan(current, previous, values);
  show({repository, kind:roundKind(current), runId: current.runId, headSha: current.headSha, previousRunId: previous?.runId ?? null, ...plan});
}

export async function runQualityCli([action, ...args], { host, defaultCenterDir } = {}) {
  const center = defaultCenterDir ?? defaultCenter();
  if (!action || ['help', '-h', '--help'].includes(action) || args.includes('--help')) return console.log(usage);
  if (action === '--version' && !args.length) {
    const {version} = metadata;
    return show({tool: 'quality-center', version, schemaVersion});
  }
  if (action === 'validate') return show(validateFiles(args, evidenceAdapter()));
  if (action==='remediate') {
    const {runRemediation}=await import('./remediate.mjs');
    return show(await runRemediation(args,center,{host}));
  }
  if (action==='service') {
    const {runServiceCommand}=await import('./service.mjs');
    return show(await runServiceCommand(args,center,{host}));
  }
  if (!Object.hasOwn(options, action)) throw new Error(usage);
  let {values,tokens} = parseArgs({args, tokens:true, options: Object.fromEntries(options[action].map(key =>
    [key, {type: ['offline','whole-files','from-scan','full'].includes(key) ? 'boolean' : 'string'}]))});
  if (action==='publish' && new Set(tokens.map(t=>t.name)).size !== tokens.length) {
    throw new Error('导入选项不能重复');
  }
  if (tokens.filter(t=>t.name==='kind' || t.name==='round').length > 1) throw new Error('请仅指定一次轮次分类');
  let self;
  let selfCollector;
  if (action === 'self') {
    if (new Set(tokens.map(t=>t.name)).size!==tokens.length) throw new Error('自身采集选项不能重复');
    selfCollector = requireQualityHost(host, 'selfCollector', '当前环境未注册自身采集适配器');
    self = await selfCollector.selfInputs({directory:center,...values});
    values = self.values;
    action = 'collect';
  }
  if (action === 'plan' || action === 'patrol') {
    if (values.previous !== undefined && values.directory !== undefined) throw new Error('请选择对照文件或快照目录');
    const {current,previous,issues} = await comparison(values,{center,standalone:action === 'plan' && values.directory === undefined});
    if (action === 'plan') return save(values.output,registrationPlan(current,previous));
    const review = reviewSnapshot(current,previous);
    const passed = review.verified.size, total = current.catalog.cases.length;
    const findings = review.audit.findings.filter(f => f.state !== 'resolved').length;
    save(values.output,{...patrolReport(current,previous,review),mode:'quality-patrol',
      kind:roundKind(current),passed,total,findings,issues});
    const initialPass = review.patrol.status === 'initial' && passed > 0 && passed === total && !findings;
    if (issues.length || (!initialPass && review.patrol.status !== 'steady')) process.exitCode = 1;
    return;
  }
  if (action === 'ci-merge') {
    const report = mergeShards(read(values.plan),readFileSync(values.catalog),values.receipts);
    return saveReport(report,values.output);
  }
  if (action === 'serve') {
    if (values.port !== undefined && !/^(0|[1-9]\d{0,4})$/.test(values.port)) throw new Error('请指定有效端口');
    const {startQualityServer} = await import('@quality-center/workbench');
    const service = await startQualityServer({directory:path.resolve(values.directory ?? center),port:Number(values.port ?? 0)});
    return show({url:service.url});
  }
  if (action === 'mcp') {
    const {serveQuality} = await import('./mcp.mjs');
    return serveQuality(values.directory ?? center);
  }
  if (action === 'business') {
    const records = await readQualityRecords(values.directory ?? center);
    const {current,previous,issues} = await comparison(values,{records});
    const pinned = values.baseline === undefined ? null : normalizeBusinessBaseline(read(values.baseline));
    if (pinned && pinned.repository !== current.catalog.repository) throw new Error('业务基线与项目报告仓库不符');
    const result = businessProtection(current,pinned ? [pinned] : records.businessBaselines,previous,{...values,shadows:records.shadows});
    save(values.output,{...result,...assessmentDigests(current,previous),kind:roundKind(current),issues});
    if (result.risk !== 'none' || issues.length) process.exitCode = 1;
    return;
  }
  if (['sync','onboard'].includes(action) && new Set(tokens.map(t=>t.name)).size!==tokens.length) {
    throw new Error('接入与同步选项不能重复');
  }
  if (action === 'onboard') {
    const {onboard}=await import('./onboard.mjs');
    const plan=await onboard({...values,host});
    if (plan.needsReview) process.exitCode=1;
    return show(plan);
  }
  if (action === 'sync') {
    const {runSync} = await import('./sync.mjs');
    return runSync({directory:center,...values,host},show);
  }
  if (action === 'mainline') {
    const directory = values.directory ?? center;
    const reference = await refreshMainline({root:realpathSync(values.root ?? '.'),directory});
    if (values.offline) await importRecords({directory,offline:true},console.error);
    if (reference.status !== 'verified') process.exitCode = 1;
    return show(reference);
  }
  if (action === 'overview') {
    const kind = values.kind ?? 'mainline';
    if (!Object.hasOwn(roundLabels,kind)) throw new Error('不支持的轮次分类');
    const records = await readQualityRecords(values.directory ?? center);
    const {projects,shared,missing} = qualityPortfolio(records,kind);
    const tracking = kind !== 'mainline' && (records.work || records.checkouts) ? issueTrackingPortfolio(records) : null;
    return show({
      kind, issues:records.issues, monitor:records.monitor, service:records.service, capacity:records.capacity,
      ...(tracking ? {
        freshness: dataFreshness(records),
        developing: [...tracking.developingByRepo.values()].map(e => ({
          repository: e.repository, hasSnapshots: e.hasSnapshots,
          groups: e.groups.map(g => ({title: g.title, issue: g.issue, stage: g.stage, validationStatus: g.validationStatus, prs: g.prs, branchCount: g.branchCount})),
        })),
        pendingReviews: tracking.triage.pendingReviews.map(g => ({repository: g.repository, title: g.title, issue: g.issue, status: g.status, verifiedCount: g.verifiedCount, totalPrs: g.totalPrs})),
        localMainlines: tracking.localMainlines.map(({matchedTest, ...row}) => ({...row, matchedRunId: matchedTest?.snapshot.runId ?? null})),
      } : {}),
      shared, missing,
      projects:projects.map(({snapshot,audit,patrol,mainline,counts,business,monitoring}) => ({
        repository:snapshot.catalog.repository,runId:snapshot.runId,headSha:snapshot.headSha,
        kind:roundKind(snapshot),branch:snapshot.round?.branch,mainline,counts,delivery:deliveryFor(snapshot,records),
        startedAt:snapshot.startedAt,business,monitoring,components:snapshot.catalog.components.length,cases:snapshot.catalog.cases.length,audit,patrol,
      })),
    });
  }
  if (action === 'publish') return importRecords({directory: center, ...values});
  if (action === 'impact') return impact({directory:center,...values});

  const root = realpathSync(values.root ?? '.');
  const revision = checkout(root);
  const file = values.catalog ?? catalogPath(root);
  if (action === 'ci-plan') {
    if (values.pr !== undefined && (!values.delivery || !/^[1-9]\d*$/.test(values.pr))) throw new Error('请提供交付原件和有效 PR 编号');
    if (values.delivery !== undefined) {
      const receipt = read(values.delivery);
      if (values.pr !== undefined && receipt.pr !== undefined && receipt.pr !== Number(values.pr)) throw new Error('交付原件 PR 编号不符');
      values.delivery = {...receipt,...(values.pr !== undefined && {pr:Number(values.pr)})};
    }
    const plan = ciPlan(values,readFileSync(file),revision);
    verifyDeliveryCheckout(root,plan);
    return save(values.output,plan);
  }
  const scope = {};
  const tracked = trackedEntries(root,scope);
  async function inventoryOf(adapter,catalog) {
    const cache = scanIndex({root,revision,entries:tracked,adapter,index:values.index,full:values.full});
    const plan = scanProject(root,adapter,tracked,cache,scope);
    const selection = action === 'discover' ? {cases:[]} : catalog ?? {cases:[]};
    const {inventory,candidates} = await registrationInventory({root,adapter,catalog:selection,tests:plan.tests,cache});
    const scanned = new Set([...inventory.files.map(row=>row.file),...scope.testFilesWithoutParser]);
    for (const file of plan.tests) if (!scanned.has(file)) scope.issues.push({file,reason:'selector-unavailable'});
    const index = cache.finish(plan.truncated || inventory.truncated,catalog);
    return {plan,inventory,candidates,index,facts:cache.facts};
  }
  if (action === 'discover') {
    const catalog = values.catalog === undefined ? undefined : read(file);
    const adapter = adapterOf(tracked, values.adapter ?? catalog?.adapter);
    if (catalog) inspect(root,catalog,adapter,revision);
    const {plan,inventory,candidates,index,facts} = await inventoryOf(adapter,catalog);
    plan.truncated ||= inventory.truncated;
    const key = row => JSON.stringify([row.file,row.name]);
    const registered = new Set(catalog?.cases.map(key));
    const discovered = new Set(candidates.map(key));
    const selector = ({file,name,occurrences}) => ({file,name,occurrences});
    const pending = catalog && candidates.filter(row=>!registered.has(key(row))).map(selector);
    plan.registration = {
      unregistered:pending?.length ?? null,
      ...(catalog && {candidates:pending,unmatched:catalog.cases
        .filter(row=>localCase(row) && !discovered.has(key(row))).map(({id,file,name})=>({id,file,name}))}),
      ambiguous:candidates.filter(row=>row.occurrences>1).map(selector),
      dynamicFiles:inventory.files.filter(row=>row.dynamicDigest).map(row=>row.file),
    };
    const found = await discover({root, adapter, tracked, selectors:candidates.map(({file,name}) => ({file,name}))});
    const guidance = plan.templates.map(id => ({id, action:templates[id]}));
    const ownership = componentPlan(root,revision,tracked,plan.sources,catalog);
    const relations = importSuggestions(plan.sources,plan.tests,catalog?.components ?? ownership.suggestions,facts);
    if (ownership.architecture.status === 'available') found.components = ownership.suggestions;
    return save(values.output, {...revision, adapter, ...found, plan:{...plan, ...ownership, relations, scope, guidance},index});
  }
  if (action === 'init') {
    if (values.template && values['from-scan']) throw new Error('只能选择模板或扫描初稿');
    if (!values['from-scan'] && (values.index !== undefined || values.full)) throw new Error('初始化时使用扫描索引需要 --from-scan');
    const template = values.template && read(values.template);
    const adapter = adapterOf(tracked, values.adapter ?? template?.adapter);
    const catalog = template ? {...template, adapter} : {schemaVersion: 1, repository: revision.repository,
      sourceSha: revision.headSha, adapter, components: [], behaviors: [], cases: []};
    const scanned = values['from-scan'] && await inventoryOf(adapter);
    const scan = scanned ? scanned.plan : !template && scanProject(root,adapter,tracked);
    if (values['from-scan']) {
      const {architecture,ownership,suggestions} = componentPlan(root,revision,tracked,scan.sources);
      if (revision.dirty || scan.truncated || scanned.inventory.truncated || !['available','absent'].includes(architecture.status) ||
          ownership.multiple.length || ownership.empty.length || architecture.stale?.length) {
        throw new Error('请先用 discover 核对干净检出、扫描范围和架构模块的路径及归属');
      }
      catalog.components = suggestions;
      catalog.dependencies = (await discover({root,adapter,tracked,dependenciesOnly:true})).dependencies;
      if (!isDeepStrictEqual(checkout(root),revision)) throw new Error('生成初稿期间检出发生变化');
    }
    if (values.templates !== undefined || !template) {
      const selected = values.templates?.split(',').map(name => name.trim()) ?? scan.templates;
      catalog.quality = {...catalog.quality,templates:selected};
    }
    if (catalog.sourceSha === '0'.repeat(40)) catalog.sourceSha = revision.headSha;
    inspect(root, catalog, adapter, revision);
    if (!values.catalog) ensureCatalogDirectory(root);
    save(file, catalog);
    return show({file, repository: catalog.repository, adapter, cases: catalog.cases.length,...(scanned && {index:scanned.index})});
  }
  const bytes = readFileSync(file);
  const catalog = JSON.parse(bytes);
  const adapter = adapterOf(tracked, catalog.adapter);
  const diagnostic = inspect(root, catalog, adapter, revision);
  const {plan,inventory,candidates,index} = await inventoryOf(adapter,catalog);
  const {sources,tests,components,assemblies,truncated} = plan;
  if (action === 'enroll') {
    if (!values.output) throw new Error('请指定本地新文件 --output');
    if (values.review !== undefined && values.rules !== undefined) throw new Error('登记草案和项目规则只能指定一项');
    const input = values.review ?? values.rules;
    const selection = input === undefined ? undefined : read(input);
    const incomplete = truncated || inventory.truncated;
    const draft = registrationDraft({catalog,bytes,adapter,revision,candidates,incomplete});
    let result = draft;
    if (values.review !== undefined) result = registerDraft(catalog,draft,selection);
    if (values.rules !== undefined) result = registerRules(catalog,draft,selection);
    if (result !== draft) inspect(root,result,adapter,revision);
    const after = checkout(root);
    if (!bytes.equals(readFileSync(file)) || Object.keys(revision).some(k => after[k] !== revision[k])) {
      throw new Error('盘点期间检出或清单发生变化，请重新登记');
    }
    if (result === draft) {
      writeFileSync(values.output,JSON.stringify(draft,null,2) + '\n',{flag:'wx',mode:0o600});
    } else {
      verifyRegistrationFiles(root,candidates,result.cases.slice(catalog.cases.length));
      save(values.output,result);
    }
    const testFiles = tests.length, scannedFiles = inventory.files.length;
    show({...revision,adapter,index,incomplete,testFiles,scannedFiles,unscannedFiles:testFiles - scannedFiles,candidates:candidates.length,
      ambiguous:candidates.filter(c => c.occurrences > 1).length,added:result === draft ? 0 : result.cases.length - catalog.cases.length});
    if (incomplete) process.exitCode = 1;
    return;
  }
  const {repository, headSha} = revision;
  const model = architecture(root, repository, headSha, catalog.components);
  const fromGit = adapter !== 'python' && !repository.startsWith('local/');
  const observed = fromGit ? readDependencies(root, repository, headSha) : [];
  if (!fromGit || adapter === 'mixed') observed.push(...(await discover({root, tracked,
    adapter:fromGit ? 'python' : adapter, dependenciesOnly:true})).dependencies);
  const known = new Set(model.nodes.map(item => item.id));
  const linked = mergeDependencies(observed.map(item =>
    ({...item, componentIds: item.componentIds.filter(id => known.has(id))})), catalog.dependencies, adapter);
  const testSelectors = inventory;
  const {mode,baseSha,parsed,reused,changes} = index;
  const analysis = values['ci-plan'] ? undefined : {mode,baseSha,parsed,reused,
    ...(changes && {changedFiles:Object.values(changes).reduce((n,files)=>n+files.length,0)})};
  const paths = new Set([...(catalog.quality?.rules ?? []), ...[catalog.quality?.baseline].filter(Boolean),
    ...[...(catalog.contracts ?? []), ...(catalog.assemblies ?? [])].flatMap(row => row.paths ?? [])]);
  const governance = governanceOf({
    scan:{sources,tests,sourceCount:sources.length,testCount:tests.length,truncated,components,assemblies,testSelectors,analysis},
    tracked:trackedFiles(root, headSha, paths), observations:values.observations ? read(values.observations) : undefined,
  },catalog,headSha);
  const changedSinceScan = () => {
    const after = checkout(root);
    return Object.keys(revision).some(key => revision[key] !== after[key]) || !bytes.equals(readFileSync(file));
  };
  if (action === 'doctor') {
    let evidence;
    if (values.report !== undefined) {
      const report = validateReport(read(values.report),{catalogBytes:bytes,verifyPacked:evidenceAdapter()?.verifyPacked});
      // Ignore only the cost of the scan. The same checkout may be rescanned
      // without an index, but its files and selectors must be identical.
      const facts = scan => scan && {...scan,analysis:undefined};
      if (report.headSha !== headSha || revision.dirty || report.dirty || report.checkoutChanged ||
          !isDeepStrictEqual(facts(report.governance?.scan),facts(governance.scan))) {
        throw new Error('报告与当前干净检出、源码或选择器盘点不符');
      }
      const passed = report.files.filter(row=>row.success).flatMap(row=>row.results).filter(r=>r.status==='pass').length;
      evidence = {runId:report.runId,passed,total:catalog.cases.length};
      if (report.governance.coverage) governance.coverage = report.governance.coverage;
      governance.observations ??= report.governance.observations;
      Object.assign(linked,{files:report.files,runtime:report.runtime,observation:report.observation});
    }
    const {ownership,architecture:moduleSource} = componentPlan(root,revision,tracked,sources,catalog);
    const checkoutChanged = changedSinceScan();
    const audit = auditProject({catalog, architecture:model, governance, ...linked, ...revision, checkoutChanged});
    const needsReview = diagnostic.needsReview || checkoutChanged || auditNeedsReview(catalog,audit) || (evidence ?
      evidence.passed !== evidence.total || linked.files.some(f=>!f.success) : diagnostic.execution.externalIds.length > 0);
    show({...diagnostic, needsReview, audit, scan:governance.scan,ownership,moduleSource,index,scope,evidence});
    if (needsReview) process.exitCode = 1;
    return;
  }
  if (!catalog.cases.length) throw new Error('未登记用例，请先按 discover 建议补充清单');
  if (values.output && existsSync(values.output)) throw new Error('输出文件已存在，保留原始证据');
  const startedAt = new Date().toISOString();
  const inCI = Object.hasOwn(values,'ci-plan') || Object.hasOwn(values,'shard');
  if (inCI && (!values['ci-plan']?.trim() || !/^[1-9]\d*$/.test(values.shard))) {
    throw new Error('CI 计划和正整数分片号须同时指定');
  }
  if (inCI && values.round !== undefined) throw new Error('CI 分片的轮次类型由计划决定，不能指定 --round');
  const binding = inCI ? bindPlan(read(values['ci-plan']),bytes,revision,values.shard) : null;
  if (binding) verifyDeliveryCheckout(root,binding.plan);
  const selected = {...catalog, cases:catalog.cases.filter(c => localCase(c) &&
    (!binding || binding.files.includes(c.file)))};
  const wholeFiles = values['whole-files'] === true;
  if (wholeFiles) {
    if (inCI) throw new Error('整文件复测不能改变 CI 计划');
    const files = new Set(selected.cases.map(row => row.file));
    if (catalog.cases.some(row => files.has(row.file) && !localCase(row))) {
      throw new Error('整文件复测不得包含非本地层级用例，请分离专项测试文件');
    }
  }
  const runId = binding?.plan.run ?? randomUUID();
  const observation = values.interfaces ? read(values.interfaces) : null;
  const directory = values.directory ?? center;
  if (values.jobs !== undefined && (adapter !== 'node' || !/^[1-8]$/.test(values.jobs))) {
    throw new Error('仅 Node 采集支持 --jobs，取值为 1 至 8');
  }
  const round = binding ? undefined : self?.reference ?? await beginRound(root,revision,values.round,directory);
  let result;
  try {
    result = self ? await selfCollector.collectSelf(root,catalog) :
      await collect({root, catalog:selected, adapter, wholeFiles, jobs:Number(values.jobs ?? 1)});
  } finally {
    if (round?.kind === 'mainline') await finishRound(root,revision,round,directory);
  }
  const {files, runtime} = result;
  const checkoutChanged = changedSinceScan();
  if (self && checkoutChanged) throw new Error('宿主自采期间检出或清单发生变化');
  const report = normalizeSnapshot({schemaVersion: 1, mode: 'project-report', headSha,
    runId, round, startedAt, dirty: revision.dirty, checkoutChanged, catalog, files, runtime,
    catalogDigest: catalogDigest(bytes), node: process.version,
    observation, governance, ...linked, architecture: model});
  if (binding) {
    save(values.output,shardReceipt(binding,report));
    if (files.some(file => !file.success || file.results.some(r => r.status !== 'pass'))) process.exitCode = 1;
    return;
  }
  saveReport(report,values.output,diagnostic.missing,index);
}

if (import.meta.main) {
  try {
    await runQualityCli(process.argv.slice(2));
  } catch (error) {
    console.error(error.cmd ? '请核对 Git 仓库、提交和检出权限' : error.message);
    process.exitCode = 2;
  }
}
