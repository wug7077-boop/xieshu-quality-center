import {sameRepository,repositoryKey, caseBindingChange, compareRuns, projectSnapshot, qualityScopes } from './projection.js';
import {businessSummary} from './impact.js';

import { localSelectorFiles, templates } from './contract.js';
export { localSelectorFiles, templates };

const covers = (path, file) => file === path || file.startsWith(path + '/');
// Explicit paths and pinned architecture citations may name the same component.
// Count each owner once, even when it has several matching path prefixes.
export function ownerLookup(components, nodes = []) {
  const extra = new Map(nodes.map(node => [node.id,node.paths.map(p=>p.path)]));
  const byPath = new Map();
  for (const {id,paths} of components) {
    for (const path of [...(paths ?? []),...(extra.get(id) ?? [])]) {
      if (!byPath.has(path)) byPath.set(path,new Set());
      byPath.get(path).add(id);
    }
  }
  return file => {
    const owners = new Set();
    for (let p = file; p; p = p.slice(0,Math.max(0,p.lastIndexOf('/')))) {
      for (const id of byPath.get(p) ?? []) owners.add(id);
    }
    return owners;
  };
}

export function sourceOwnership(sources, components, nodes = []) {
  const lookup = ownerLookup(components,nodes);
  const unassigned = [], multiple = [], seen = new Set();
  for (const file of sources) {
    const owners = lookup(file);
    for (const id of owners) seen.add(id);
    if (!owners.size) unassigned.push(file);
    if (owners.size > 1) multiple.push({file,componentIds:components.filter(c=>owners.has(c.id)).map(c=>c.id)});
  }
  const empty = components.filter(c=>!seen.has(c.id)).map(c=>c.id);
  return {total:sources.length,unique:sources.length - unassigned.length - multiple.length,unassigned,multiple,empty};
}

function filesPresent(paths, tracked) {
  if (!paths?.length || !tracked) return null;
  return paths.every(path => tracked.some(row => covers(path, row.path)));
}

const sourceLabels = {local:'本机临时装配','local-cordis':'本机临时装配',host:'宿主观测',ci:'CI 观测'};

function coverageSummary({tool,files}) {
  const sum = key => files.reduce((s,row)=>({
    covered:s.covered+(row[key]?.covered ?? 0),total:s.total+(row[key]?.total ?? 0),
  }),{covered:0,total:0});
  const branchFiles = files.filter(f=>f.branches).length;
  return {tool,files:files.length,lines:sum('lines'),branchFiles,...(branchFiles && {branches:sum('branches')})};
}

export function componentCoverage({governance},paths) {
  if (!governance?.coverage) return null;
  const sources = new Set(governance.scan.sources.filter(file=>paths.some(p=>covers(p,file))));
  const sourceCount = sources.size, coverage = [];
  for (const {tool,files} of governance.coverage.reports) {
    const selected = files.filter(row=>sources.delete(row.file));
    if (selected.length) coverage.push(coverageSummary({tool,files:selected}));
  }
  return {sourceCount,coverage,unmeasured:[...sources]};
}

export function assemblyView({catalog, governance, dirty, checkoutChanged}) {
  const observations = dirty || checkoutChanged ? [] : governance?.observations ?? [];
  return (catalog.assemblies ?? []).map(({id, host, profile, componentIds, paths = []}) => {
    let configured = filesPresent(paths, governance?.tracked);
    const patch = governance?.scan?.assemblies.filter(row => paths.includes(row.path));
    const members = componentIds.map(componentId => {
      const plugin = catalog.components.find(c => c.id === componentId)?.attributes?.plugin;
      if (plugin && patch?.length && !patch.some(item => item.plugins.includes(plugin))) configured = false;
      const proof = observations.find(row => row.assemblyId === id && row.componentId === componentId);
      return {componentId, status: proof?.status ?? 'unknown', evidence: proof?.evidence, observedAt:proof?.observedAt,
        ...(proof?.source ? {source:proof.source,sourceLabel:sourceLabels[proof.source]} : {})};
    });
    return {id, host, profile, paths, configured, members};
  });
}

const titles = {
  source:'源代码', tests:'测试代码', framework:'测试框架', components:'组件职责',
  mapping:'功能与用例映射', runtime:'运行环境与装配', dependencies:'依赖',
  contracts:'接口', rules:'工程规则', baseline:'保护基线',
};
export const keyOf = (...parts) => parts.map(part => part.replaceAll('_','__').replaceAll('.','_d')).join('.');

function inspect(snapshot,previous,prior) {
  const {catalog, governance, architecture, dirty, checkoutChanged} = snapshot;
  const {components, behaviors, cases, quality, contracts = []} = catalog;
  const selected = quality?.templates ?? [];
  const assemblies = assemblyView(snapshot);
  const scan = governance?.scan;
  const findings = new Map();
  const add = (category, id, subject, message, action) =>
    findings.set(id, {id, category, subject, message, action});
  const status = new Map();
  const unknown = category => status.set(category,'unknown');
  const mapped = new Set(cases.flatMap(c => c.behaviorIds));
  const assigned = new Set(behaviors.flatMap(b => b.componentIds));
  const paths = new Map(architecture?.nodes.map(n => [n.id,n.paths.map(p => p.path)]));
  const claims = (component,file) => component.paths?.some(p => covers(p,file));
  const owns = (component,file) => claims(component,file) || paths.get(component.id)?.includes(file);
  // An architecture diagram may cite a plugin's source to explain its host.
  // Only infer service ownership from those citations without explicit paths.
  const claimed = new Set(scan?.components.filter(row => components.some(c => claims(c,row.path))).map(row => row.path));
  // A test double applies only to this service in one reviewed source blob.
  // It cannot satisfy a production dependency or exempt other calls in that file.
  const reviewedFixture = (contract,componentId,file) =>
    dirty === false && checkoutChanged === false && scan?.truncated === false && scan.sources?.includes(file) &&
    contract.fixtureProviders?.some(f => f.componentId === componentId && f.file === file &&
      architecture?.nodes.some(node => node.id === componentId &&
        node.paths.some(p => p.path === file && p.blob === f.blob)));
  const assets = quality?.testAssets ?? [];
  const registeredTests = new Set([...cases.map(c => c.file), ...assets.map(a => a.file)]);
  const scannedTests = new Set(scan?.tests);
  if (scan?.tests && !scan.truncated) for (const asset of assets) {
    if (!scannedTests.has(asset.file)) add('tests',keyOf('asset',asset.file),asset.file,
      '已登记的测试辅助文件不在盘点范围内','核对文件位置和组件归属。');
  }
  const selectors = scan?.testSelectors?.files;
  const selectorCount = selectors?.reduce((sum,row) => sum + row.count,0);
  // Normalized reports bind unique case events to their file in this run.
  const observed = new Set(snapshot.files?.filter(f => f.success)
    .flatMap(f => f.results.filter(r => r.status === 'pass').map(r => r.id)));
  const runtimeSelectorIds = selectors && [];
  const verifiedFiles = new Set();
  const byFile = Map.groupBy(cases,c => c.file);
  const complete = dirty === false && checkoutChanged === false && scan?.sources && scan.tests &&
    !scan.truncated && selectors && !scan.testSelectors.truncated && !missingInventory(snapshot).size;
  const dynamicFiles = new Set(selectors?.filter(r=>r.dynamicDigest).map(r=>r.file));
  for (const row of snapshot.files ?? []) {
    if (!row.wholeFile || row.enumerated === undefined) continue;
    const expected = byFile.get(row.file) ?? [];
    if (row.enumerated > expected.length) dynamicFiles.add(row.file);
    if (!complete || !row.success || row.enumerated!==expected.length || row.results.length!==expected.length) continue;
    const ids = new Set(row.results.filter(r => r.status === 'pass').map(r => r.id));
    if (expected.every(c=>ids.has(c.id))) verifiedFiles.add(row.file);
  }
  for (const file of verifiedFiles) dynamicFiles.delete(file);
  // A smaller or filtered run cannot close an earlier runtime-only gap.
  const retained = new Set();
  if (prior?.scope.dynamicFiles.length) {
    const old = Map.groupBy(previous.catalog.cases,c=>c.file);
    const sizes = new Map(previous.files?.map(f=>[f.file,f.enumerated]));
    for (const file of prior.scope.dynamicFiles) {
      const current = byFile.get(file) ?? [];
      if (!verifiedFiles.has(file) || current.length < sizes.get(file) ||
          old.get(file)?.some(c=>!current.some(item=>item.id===c.id && item.name===c.name))) {
        dynamicFiles.add(file);
        retained.add(file);
      }
    }
  }
  if (dynamicFiles.size) add('tests','inventory.dynamic',[...dynamicFiles].slice(0,3).join('、'),
    dynamicFiles.size + ' 个文件的动态或额外测试尚未与整文件运行逐条核对',
    '核对完整运行的逐例事件及原用例范围。筛选执行仅能确认已登记名称，不能发现新生成的用例。');
  const ownership = scan?.sources && sourceOwnership(scan.sources,components,architecture?.nodes);
  const uncovered = {
    source:ownership?.unassigned,
    tests:scan?.tests?.filter(file => !registeredTests.has(file)),
    selectors:selectors?.map(row => ({file:row.file,count:row.count - row.matched.length - row.ambiguous.length}))
      .filter(row => row.count > 0),
  };
  for (const category of ['source','tests']) {
    const files = uncovered[category];
    if (files?.length) add(category,'inventory.' + category,files.slice(0,3).join('、'),
      files.length + ' 个候选' + titles[category] + '文件未关联','用 discover 对照完整列表，区分测试辅助文件和需要登记的行为。');
  }
  if (uncovered.selectors?.length) {
    const count = uncovered.selectors.reduce((sum,row) => sum + row.count,0);
    add('tests','inventory.selectors',uncovered.selectors.slice(0,3).map(row => row.file).join('、'),
      count + ' 个未登记选择器','用 discover 在项目内核对名称和断言，确认后再关联行为。');
  }
  if (!selectors) unknown('tests');
  else {
    const scanned = new Set(selectors.map(row => row.file));
    const matched = new Set(selectors.flatMap(row => row.matched));
    const ambiguous = new Set(selectors.flatMap(row => row.ambiguous));
    for (const file of snapshot.files ?? []) {
      for (const row of file.results) if (row.status === 'ambiguous') ambiguous.add(row.id);
    }
    for (const {id,file,level} of cases) {
      if (ambiguous.has(id)) add('tests',keyOf('ambiguous',id),file,
        '同一文件内有多个同名选择器 ' + id,'区分同名测试，再重新采集执行证据。');
      // L2 and L3 are supplied by other runners, outside the local selector grammar.
      else if (level === 'L2' || level === 'L3' || matched.has(id)) continue;
      else if (dirty === false && checkoutChanged === false && scanned.has(file) && observed.has(id)) runtimeSelectorIds.push(id);
      else add('tests',keyOf('unconfirmed',id),file,
        '静态盘点未确认选择器 ' + id,'核对动态生成、选择器拼写和扫描范围，结合运行证据判断。');
    }
    if (scan.testSelectors.truncated) add('tests','partial.selectors',catalog.repository,
      '静态选择器盘点不完整','检查测试文件大小、语法和解析环境。');
  }
  for (const row of scan?.components ?? []) {
    if (!components.some(c => owns(c,row.path))) {
      add('components',keyOf('candidate',row.id),row.path,'尚未归属的组件候选 ' + row.id,'确认插件职责和源码范围，或核实是否属于本次接入范围。');
    }
  }
  if (!components.length) add('components','empty.components',catalog.repository,'没有登记组件','确认模块边界和责任。');
  for (const c of components) {
    if (!c.responsibility) add('components',keyOf('responsibility',c.id),c.title,'缺少组件职责','填写 responsibility，说明负责的能力和边界。');
    if (!assigned.has(c.id)) add('mapping',keyOf('unlinked',c.id),c.title,'组件未关联行为','在行为的 componentIds 登记负责组件。');
    if (!(c.paths?.length || paths.get(c.id)?.length)) {
      add('source',keyOf('paths',c.id),c.title,'没有源码位置','在 paths 登记仓库相对路径。');
    } else if (architecture && c.paths?.some(path => !paths.get(c.id)?.some(file => covers(path,file)))) {
      add('source',keyOf('missing',c.id),c.title,'登记的源码未在提交中找到','核对路径、分支和实际提交。');
    }
    for (const row of scan?.components ?? []) {
      if (!(claimed.has(row.path) ? claims(c,row.path) : owns(c,row.path))) continue;
      for (const service of row.consumes) {
        if (!contracts.some(k => k.id === service && k.consumers.some(v => v.componentId === c.id))) {
          add('contracts',keyOf('consume',c.id,service),row.path,'发现可能漏登的消费关系 ' + service,'核实作用域与可选性后补充消费者。');
        }
      }
      for (const service of row.provides) {
        if (!contracts.some(k => k.id === service && (k.providerId === c.id || reviewedFixture(k,c.id,row.path)))) {
          add('contracts',keyOf('provide',c.id,service),row.path,'发现可能漏登的提供关系 ' + service,'核实服务合同和提供方。');
        }
      }
    }
  }
  if (!architecture || !scan?.sources || scan.truncated) unknown('source');
  if (!scan?.tests || scan.truncated) unknown('tests');
  if (scan?.truncated) add('source','partial.scan',catalog.repository,'静态扫描不完整','分范围核对候选或补交项目报告。');
  if (!cases.length) add('tests','empty.tests',catalog.repository,'没有登记用例','依据项目断言登记选择器和行为。');
  if (!behaviors.length) add('mapping','empty.behaviors',catalog.repository,'没有可验证行为','为功能补可观察的预期、边界和反例。');
  for (const b of behaviors) {
    if (!mapped.has(b.id)) add('mapping',keyOf('unmapped',b.id),b.id,'行为没有对应测试','补充断言和用例，再关联该行为。');
  }
  if (snapshot.files) {
    for (const c of cases) {
      if (!observed.has(c.id)) add('tests',keyOf('test',c.id),c.file,'用例未取得完整通过证据 ' + c.id,'检查用例与整文件状态，在可信检出重跑。');
    }
  } else unknown('tests');
  if (!quality?.framework) unknown('framework');
  if (!quality?.runtime || !snapshot.runtime) unknown('runtime');
  if (dirty || checkoutChanged) add('runtime','checkout',catalog.repository,'受测版本待确认','使用干净且稳定的检出重跑。');
  for (const [category, keys] of [['rules',quality?.rules], ['baseline',quality?.baseline && [quality.baseline]]]) {
    if (category === 'baseline' && !keys) {
      status.set(category,'na');
      continue;
    }
    const found = filesPresent(keys,governance?.tracked);
    if (found === null) unknown(category);
    if (found === false) add(category,'missing.' + category,keys.join('、'),'提交中未找到登记文件','核实登记路径，另行核对规则执行与保护回执。');
  }
  if (quality) {
    for (const field of ['framework','runtime','rules']) {
      if (!quality[field]?.length) add(field,'setting.' + field,catalog.repository,'未登记' + titles[field],'补充 quality.' + field + ' 的来源，保留待确认项。');
    }
  }
  const missingObservation = previous?.observation?.interfaces.some(old=>
    !snapshot.observation?.interfaces.some(now=>now.id===old.id));
  const gaps = snapshot.observation?.interfaces.filter(item =>
    !item.available || item.required.some(flag=>!item.flags.includes(flag)));
  if (gaps?.length) add('contracts','interface.observation',gaps.slice(0,3).map(item=>item.id).join('、'),
    gaps.length + ' 个接口未取得观测或缺少必需选项','在接口对比核对命令版本和必需选项，再补采证据。');
  if (missingObservation && !gaps?.length) add('contracts','interface.observation',catalog.repository,
    '接口观测范围缩小','核对上轮接口，补采缺少的命令观测。');
  if (!snapshot.dependencies?.length && !components.some(c => c.dependsOn?.length) && !contracts.length) unknown('dependencies');
  const unassigned = snapshot.dependencies?.filter(row => !row.componentIds.length) ?? [];
  if (unassigned.length) {
    add('dependencies','dependencies.unassigned',unassigned.slice(0,3).map(row => row.name).join('、'),
      unassigned.length + ' 个依赖声明未标明使用方','在依赖影响中核对来源，再登记消费组件。');
  }
  for (const {name,source} of snapshot.unresolvedDependencies ?? []) {
    add('dependencies',keyOf('dependency',name.replaceAll('/','-').replaceAll('@','-'),source.replaceAll('/','-')),
      source,'找不到依赖声明 ' + name,'确认依赖已移除或修正消费映射。');
  }
  if (!contracts.length) unknown('contracts');
  if (selected.some(t => ['api','plugin','cli','driver','web'].includes(t)) && !contracts.length) {
    add('contracts','empty.contracts',catalog.repository,'当前模板未登记接口','核对命令、服务或协议及使用方。');
  }
  for (const item of contracts) {
    const {id, consumers, providerId, external, version} = item;
    for (const {componentId,file} of item.fixtureProviders ?? []) {
      if (!scan?.components.some(c => c.path === file && c.provides.includes(id))) {
        add('contracts',keyOf('fixture',componentId,id,file),file,'未找到登记的验收夹具提供关系 ' + id,
          '核对夹具文件与提供的接口，确认移除后再更新登记。');
      }
    }
    if (!providerId && !external && consumers.some(c => !c.optional)) {
      add('contracts',keyOf('provider',id),id,'必需接口缺少提供方','补充 providerId 或确认由外部提供。');
    }
    if (filesPresent(item.paths,governance?.tracked) === false) {
      add('contracts',keyOf('contract',id),id,'接口文件缺失','核实合同路径和提交。');
    }
    for (const consumer of consumers) {
      if (version && consumer.version && version !== consumer.version) {
        add('contracts',keyOf('version',id,consumer.componentId),id,'接口与消费方登记的版本不同 ' + consumer.componentId,'运行兼容性验证，核实可接受范围。');
      }
    }
    const participants = new Set([providerId, ...consumers.map(c => c.componentId)].filter(Boolean));
    for (const componentId of participants) {
      if (!behaviors.some(b => b.componentIds.includes(componentId) && b.interfaces.includes(id) && mapped.has(b.id))) {
        add('contracts',keyOf('coverage',id,componentId),id + ' / ' + componentId,'该组件缺少直接关联此接口的用例','核对行为的 interfaces、组件和用例断言。');
      }
    }
    if (!participants.size) add('contracts',keyOf('empty',id),id,'没有登记接口参与方','核对提供方和消费方。');
  }
  if (selected.includes('plugin') && !assemblies.length) {
    add('runtime','empty.assemblies',catalog.repository,'插件未登记装配组合','登记宿主、profile、成员和装配文件。');
  }
  for (const {id,type} of components) {
    if (type === 'plugin' && !assemblies.some(a => a.members.some(m => m.componentId === id))) {
      add('runtime',keyOf('membership',id),id,'插件没有对应的装配组合','核对实际启用范围和配置入口。');
    }
  }
  for (const a of assemblies) {
    const members = new Set(a.members.map(m => m.componentId));
    for (const {id,providerId,consumers} of contracts) {
      if (!providerId || members.has(providerId)) continue;
      for (const {componentId,optional} of consumers) {
        if (!optional && members.has(componentId)) {
          add('runtime',keyOf('assembly',a.id,id,componentId),a.profile + ' / ' + componentId,
            '装配缺少必需接口 ' + id + ' 的提供方 ' + providerId,'核对同一宿主组合下的成员和服务作用域。');
        }
      }
    }
    if (a.configured !== true) add('runtime',keyOf('configuration',a.id),a.id,'装配配置缺失或未确认','检查配置文件、插件包和组合。');
    for (const m of a.members) {
      if (m.status !== 'loaded') add('runtime',keyOf('evidence',a.id,m.componentId),a.profile + ' / ' + m.componentId,
        m.status === 'unknown' ? '尚无加载证据' : '成员未处于加载状态','采集同一提交和组合下的宿主回执。');
    }
  }
  for (const template of selected.filter(t => ['driver','workflow'].includes(t))) {
    const targets = components.filter(c => c.type === template);
    if (!targets.length) add('components','type.' + template,template,'模板未标明对应组件','使用组件 type 标明 ' + template + '，或复核模板选择。');
    for (const {id} of targets) {
      if (!behaviors.some(b => b.componentIds.includes(id) && b.variant === 'recovery' && mapped.has(b.id))) {
        add('mapping',keyOf('recovery',template,id),id,'未登记该组件的恢复场景测试',templates[template]);
      }
    }
  }
  for (const f of findings.values()) status.set(f.category,'review');
  return {templates:selected, assemblies, findings, uncovered,
    scope:{sourceCount:scan?.sourceCount, testCount:scan?.testCount, truncated:scan?.truncated,
      ...(ownership && {ownership}),...(scan?.analysis && {analysis:scan.analysis}),
      ...(governance?.coverage && {coverage:governance.coverage.reports.map(coverageSummary)}),
      testAssets:assets, verifiedFiles:[...verifiedFiles], dynamicFiles:[...dynamicFiles],
      retainedDynamicFiles:[...retained], incompleteEvidence:retained.size>0 || Boolean(missingObservation),
      selectorCount,runtimeSelectorIds,selectorFileCount:selectors?.length,selectorsTruncated:scan?.testSelectors?.truncated,
      framework:quality?.framework, runtime:quality?.runtime, observedRuntime:snapshot.runtime,
      rules:quality?.rules, baseline:quality?.baseline}, categories:Object.entries(titles).map(([id,title]) =>
    ({id,title,status:status.get(id) ?? 'ok'}))};
}

export function auditProject(snapshot, previous = null) {
  return compareAudit(snapshot,previous,previous && inspect(previous));
}

function compareAudit(snapshot, previous, prior) {
  if (previous && !sameRepository(previous.catalog.repository,snapshot.catalog.repository)) throw new Error('仅可对比同一仓库');
  const current = inspect(snapshot,previous,prior);
  // File counts alone cannot establish that we checked the same paths.
  const scan = snapshot.governance?.scan, before = previous?.governance?.scan;
  const warnings = current.scope.warnings = [];
  function comparable(key, title) {
    const files = scan?.[key];
    if (!files || scan.truncated) {
      warnings.push(title + '清单缺失或扫描不完整，无法确认是否已补齐。');
      return false;
    }
    if (before && !before[key]) {
      warnings.push('对照轮次缺少' + title + '文件清单，无法确认两轮盘点范围一致。');
      return false;
    }
    const paths = new Set(files);
    const omitted = before?.[key]?.filter(file => !paths.has(file));
    if (omitted?.length) {
      warnings.push(title + '扫描范围缩小，对照轮次的 ' + omitted.length + ' 个文件本轮未盘点，请核对删除、迁移和扫描范围。');
      return false;
    }
    return true;
  }
  const sameSources = comparable('sources','源码'), sameTests = comparable('tests','测试');
  const counts = new Map(scan?.testSelectors?.files.map(row => [row.file,row.count]));
  const fewer = before?.testSelectors?.files.some(row => (counts.get(row.file) ?? -1) < row.count);
  const sameSelectors = sameTests && scan?.testSelectors && !scan.testSelectors.truncated && !fewer;
  if (scan?.testSelectors?.truncated || fewer) warnings.push('选择器盘点不完整或范围缩小，无法确认旧候选已补齐。');
  const retired = new Set();
  for (const [kind, prefixes] of [['cases',['test','ambiguous','unconfirmed']],['behaviors',['unmapped']]]) {
    const remaining = new Set(snapshot.catalog[kind].map(row => row.id));
    for (const {id} of previous?.catalog[kind] ?? []) {
      if (!remaining.has(id)) for (const prefix of prefixes) retired.add(keyOf(prefix,id));
    }
  }
  if (retired.size) warnings.push('部分行为或用例已移出清单，需按稳定 ID 核对历史与独立保护依据。');
  const tracking = new Map(snapshot.catalog.quality?.tracking?.map(row => [row.id,row]));
  const findings = [...current.findings.values()].map(item => ({...item, ...tracking.get(item.id),
    state:tracking.has(item.id) ? 'tracked' : prior?.findings.has(item.id) ? 'open' : 'new'}));
  if (prior && snapshot.catalog.quality) {
    // Runtime-only evidence explains a selector but does not repair the static inventory.
    const verifiedSelectors = new Set();
    for (const row of scan?.testSelectors?.files ?? []) {
      for (const id of row.matched) {
        if (current.findings.has(keyOf('ambiguous',id))) continue;
        verifiedSelectors.add(keyOf('ambiguous',id));
        verifiedSelectors.add(keyOf('unconfirmed',id));
      }
    }
    for (const item of prior.findings.values()) {
      if (item.id === 'interface.observation' && (snapshot.dirty || snapshot.checkoutChanged)) continue;
      if (item.category === 'tests' && (snapshot.dirty || snapshot.checkoutChanged)) continue;
      if (!snapshot.files && item.id.startsWith('test.')) continue;
      if (/^(ambiguous|unconfirmed)\./.test(item.id) && !verifiedSelectors.has(item.id)) continue;
      if (!sameSources && /^(inventory\.source$|partial\.scan$|candidate\.|consume\.|provide\.)/.test(item.id)) continue;
      if (!sameTests && item.id === 'inventory.tests') continue;
      if (!sameSelectors && /^(inventory\.(selectors|dynamic)$|asset\.|partial\.selectors$|ambiguous\.|unconfirmed\.)/.test(item.id)) continue;
      if (retired.has(item.id)) continue;
      if (!current.findings.has(item.id) && !current.categories.some(c => c.id === item.category && c.status === 'unknown')) {
        findings.push({...item, state:'resolved'});
      }
    }
  }
  return {...current, findings};
}

// A hash can select an existing finding, never supply its evidence or a ticket.
// Resolve against the visible run again before offering a local download.
export function remediationDraft(snapshot,previous,id) {
  const {findings,uncovered,scope} = auditProject(snapshot,previous);
  const finding = findings.find(item => item.id === id && item.state !== 'resolved');
  if (!finding) return null;
  const {repository,version,cases} = snapshot.catalog;
  const caseIds = cases.filter(c => ['test','ambiguous','unconfirmed'].some(type => keyOf(type,c.id) === id))
    .map(c => c.id);
  const group = id.startsWith('candidate.') ? 'source' :
    ['mapping','source','tests','dependencies'].includes(finding.category) ? finding.category : null;
  const query = caseIds.length || /^(candidate|unmapped)\./.test(id) ? finding.subject : '';
  const inventory = id === 'inventory.selectors' ? uncovered.selectors :
    id === 'inventory.source' ? uncovered.source : id === 'inventory.tests' ? uncovered.tests : undefined;
  const {headSha,runId,catalogDigest,startedAt,dirty,checkoutChanged} = snapshot;
  return {schemaVersion:1,mode:'remediation-draft',requiresConfirmation:true,
    repository,version,headSha,runId,catalogDigest,startedAt,dirty,checkoutChanged,
    previousRunId:previous?.runId ?? null,previousHeadSha:previous?.headSha ?? null,
    finding,evidence:{inventory,caseIds,warnings:scope.warnings},registration:{group,query},
    nextStep:'请项目负责人核对原工单和整改范围，确认预期后在项目中复测并导入新回执。'};
}

// Use only the latest catalog per project. A local name alone never links two repositories.
export function qualityPortfolio(records,kind='mainline') {
  const scopes = qualityScopes(records,kind);
  const pairs = scopes.filter(row=>row.current).map(({current:snapshot,prior:previous,mainline,counts})=>
    ({snapshot,previous,mainline,counts,kind}));
  const missing = scopes.filter(row=>!row.current).map(({repository,status,mainline,counts})=>
    ({repository,status,mainline,counts}));
  return {...summarizePortfolio(pairs,records),missing};
}

// Raw fixture and analysis API. Production overviews select their scope first.
export function portfolioOverview(snapshots) {
  const pairs = [...Map.groupBy(snapshots, row => repositoryKey(row.catalog.repository)).values()].map(runs=>{
    const [snapshot, previous] = runs.sort(compareRuns);
    return {snapshot,previous};
  });
  return summarizePortfolio(pairs);
}

function summarizePortfolio(pairs,records) {
  const projects = [], groups = new Map();
  for (const {snapshot,previous,...scope} of pairs) {
    const {repository} = snapshot.catalog;
    const {audit,patrol,business,monitoring} = records ?
      monitorProject(snapshot,previous,records) : reviewSnapshot(snapshot,previous);
    projects.push({snapshot,audit,patrol,...scope,...(business && {business}),
      ...(scope.kind === 'mainline' && {monitoring})});
    const contracts = snapshot.catalog.contracts?.filter(row => row.sharedKey);
    if (!contracts?.length) continue;
    const view = projectSnapshot(snapshot);
    const nodes = new Map(view.components.map(c => [c.id,c]));
    for (const {sharedKey:key, providerId, version, consumers} of contracts) {
      if (!groups.has(key)) groups.set(key,{key,providers:[],consumers:[]});
      const group = groups.get(key);
      if (providerId) group.providers.push({repository, componentId:providerId, version});
      for (const consumer of consumers) {
        const affected = new Set([consumer.componentId]);
        for (const id of affected) for (const next of nodes.get(id).consumers) affected.add(next);
        const ids = new Set([...affected].flatMap(id => nodes.get(id).cases.map(c => c.id)));
        group.consumers.push({repository,...consumer,caseIds:[...ids]});
      }
    }
  }
  const shared = [...groups.values()].filter(group => new Set(
    [...group.providers,...group.consumers].map(row => row.repository)).size > 1);
  return {projects,shared};
}

function passedIds(snapshot) {
  return new Set((snapshot.files ?? []).filter(row => row.success)
    .flatMap(row => row.results.filter(c => c.status === 'pass').map(c => c.id)));
}

function registrationChanges(snapshot,previous) {
  if (!previous) return null;
  return Object.fromEntries(['components','behaviors','cases'].map(kind => {
    const before = new Set(previous.catalog[kind].map(row => row.id));
    const after = new Set(snapshot.catalog[kind].map(row => row.id));
    return [kind,{added:[...after.difference(before)],removed:[...before.difference(after)]}];
  }));
}

function missingInventory(snapshot) {
  const scan = snapshot.governance?.scan;
  const covered = new Set(scan?.testSelectors?.files.map(f => f.file));
  const registered = Map.groupBy(snapshot.catalog.cases,item => item.file);
  const adapter = snapshot.catalog.adapter ?? (snapshot.runtime?.startsWith('Python') ? 'python' : 'node');
  const supported = Object.hasOwn(localSelectorFiles,adapter) && localSelectorFiles[adapter];
  const missing = new Set();
  for (const [file,cases] of registered) {
    if (cases.some(c => c.level === 'L0' || c.level === 'L1') && !covered.has(file)) missing.add(file);
  }
  for (const file of scan?.tests ?? []) {
    if (!registered.has(file) && !covered.has(file) && supported && supported.test(file)) missing.add(file);
  }
  return missing;
}

const incompleteMessage = '部分本地测试文件缺少静态盘点，无法确认未登记选择器总数。';

// Test names stay in the project. Compare their aggregate per-file digests,
// including duplicate occurrences, independently of registration counts.
function testChanges(before, after, warnings) {
  const index = scan => new Map(scan?.testSelectors?.files.map(row => [row.file,row]));
  const old = index(before), current = index(after);
  const point = row => row ? {count:row.count,missing:row.count-row.matched.length-row.ambiguous.length} : null;
  const oldPaths = new Set(before?.tests), newPaths = new Set(after?.tests);
  const files = [];
  let legacy = false, partial = false;
  for (const file of [...new Set([...old.keys(),...current.keys()])].sort()) {
    const a = old.get(file), b = current.get(file);
    if (!a || !b) {
      // A file missing only from the parser output can still exist in the
      // project. Never report its tests as deleted or newly introduced.
      const absent = a ? after : before;
      if (!absent?.tests || absent.truncated || (a ? newPaths : oldPaths).has(file)) {
        partial = true;
        continue;
      }
      files.push({file,change:a ? 'removed' : 'added',before:point(a),after:point(b),selectorChanged:null});
      continue;
    }
    const selectorChanged = a.selectorDigest && b.selectorDigest
      ? a.selectorDigest !== b.selectorDigest || a.dynamicDigest !== b.dynamicDigest : null;
    if (selectorChanged === null) legacy = true;
    const from = point(a), to = point(b);
    if (selectorChanged || from.count !== to.count || from.missing !== to.missing) {
      files.push({file,change:'changed',before:from,after:to,selectorChanged});
    }
  }
  if (legacy) warnings.push('部分文件缺少选择器摘要，只能比较数量，无法确认同数替换。');
  if (partial) warnings.push('部分文件在一轮中未完成选择器盘点，不能判定为新增或删除。');
  return files;
}

function patrolOf(snapshot, previous, current, prior, changes, verified) {
  const warnings = [];
  const addedGaps = {source:[],tests:[],dependencies:[]};
  if (!previous) return {status:'initial',caseChanges:null,warnings,files:[],regressions:[],reassigned:[],newFindings:[],addedGaps};
  const a = previous.governance?.scan, b = snapshot.governance?.scan;
  if ([previous,snapshot].some(row => row.dirty || row.checkoutChanged)) warnings.push('存在未提交改动或采集期间检出变化，需在稳定检出复核。');
  // A report-only integration can still compare registered IDs and outcomes.
  // Once inventory is present, a missing or partial side is a coverage warning.
  const inventory = Boolean(a || b);
  if (inventory && [a,b].some(scan => !scan?.sources || !scan.tests || !scan.testSelectors || scan.truncated || scan.testSelectors.truncated)) {
    warnings.push('缺少完整的源码、测试文件或选择器清单，无法确认全部变化。');
  }
  if (current.scope.incompleteEvidence) warnings.push('上轮动态用例或接口观测范围尚未完整复核。');
  if (inventory && (missingInventory(previous).size || missingInventory(snapshot).size)) warnings.push(incompleteMessage);
  const files = testChanges(a,b,warnings);
  const removedTests = new Set(files.filter(row => row.change === 'removed').map(row => row.file));
  for (const key of ['sources','tests']) {
    const paths = new Set(b?.[key]);
    if (a?.[key]?.some(file => !paths.has(file) && !removedTests.has(file))) {
      warnings.push((key === 'sources' ? '源码' : '测试') + '文件范围缩小，请核对移除、迁移及漏扫。');
    }
  }
  for (const kind of ['source','tests']) {
    const old = prior.uncovered[kind], next = current.uncovered[kind];
    if (old && next && !a.truncated) addedGaps[kind] = [...new Set(next).difference(new Set(old))];
  }
  const unclaimed = row => new Set((row.dependencies ?? []).filter(d => !d.componentIds.length)
    .map(d => (d.ecosystem ?? 'npm') + '/' + d.name + ' · ' + d.kind + ' · ' + d.source));
  addedGaps.dependencies = [...unclaimed(snapshot).difference(unclaimed(previous))];
  const active = new Set(snapshot.catalog.cases.map(item => item.id));
  const former = new Map(previous.catalog.cases.map(c => [c.id,c]));
  const reassigned = snapshot.catalog.cases.filter(c => {
    const old = former.get(c.id);
    return old && caseBindingChange(old,c);
  }).map(c => c.id);
  const regressions = [...passedIds(previous)].filter(id => active.has(id) && !verified.has(id));
  const newFindings = current.findings.filter(f => f.state !== 'resolved' && !prior.findings.has(f.id)).map(f => f.id);
  const risk = regressions.length || reassigned.length || newFindings.length || Object.values(addedGaps).some(rows => rows.length) ||
    Object.values(changes).some(group => group.removed.length) ||
    files.some(row => row.change === 'removed' || row.after.missing > (row.before?.missing ?? 0) ||
      (row.before && (row.after.count < row.before.count || (row.selectorChanged && row.after.count === row.before.count))));
  const caseChanges = {fromSha:previous.headSha,added:changes.cases.added.length,removed:changes.cases.removed.length,
    reassigned:reassigned.length,regressions:regressions.length};
  return {status:warnings.length ? 'incomplete' : risk ? 'attention' : 'steady',caseChanges,warnings,files,regressions,reassigned,newFindings,addedGaps};
}

// Routine monitoring only needs the audit and changes. Build registration
// groups and collect individual remediation items on explicit request.
export function reviewSnapshot(snapshot,previous = null) {
  const prior = previous && inspect(previous);
  const audit = compareAudit(snapshot,previous,prior);
  const changes = registrationChanges(snapshot,previous);
  const verified = passedIds(snapshot);
  return {audit,changes,verified,patrol:patrolOf(snapshot,previous,audit,prior,changes,verified)};
}

// Selection has already verified the branch and commit. A matching report
// may still be red, incomplete or require review of a change.
export function monitorProject(snapshot,previous,records) {
  const {audit,patrol,verified} = reviewSnapshot(snapshot,previous);
  const business = businessSummary(snapshot,records,previous ?? null);
  const passed = verified.size, total = snapshot.catalog.cases.length;
  const findings = audit.findings.filter(f=>f.state !== 'resolved').length;
  const failed = snapshot.files?.some(f=>!f.success || f.results.some(t=>t.status === 'fail'));
  const review = !total || passed !== total || findings || (business.baseline && business.risk !== 'none') ||
    !['initial','steady'].includes(patrol.status);
  const status = failed || business.summary.failed ? 'failed' : review ? 'review' : 'ready';
  return {audit,patrol,business,monitoring:{status,passed,total,findings,caseChanges:patrol.caseChanges}};
}

const reportRef = ({headSha,runId,catalogDigest,startedAt,dirty,checkoutChanged}) =>
  ({headSha,runId,catalogDigest,startedAt,dirty,checkoutChanged});

export function patrolReport(snapshot,previous,{changes,patrol}) {
  return {schemaVersion:1,repository:snapshot.catalog.repository,...reportRef(snapshot),
    previous:previous ? reportRef(previous) : null,changes,patrol};
}

// A registration plan is a projection of a verified report. It has no authority
// to assign an owner, invent an expectation or close a previously reported gap.
export function registrationPlan(snapshot, previous = null) {
  if (previous && previous.runId === snapshot.runId) throw new Error('请选择不同的对照轮次');
  const review = reviewSnapshot(snapshot,previous);
  const {audit,verified} = review;
  const {scope, uncovered, findings} = audit;
  const {catalog, governance, files, dependencies} = snapshot;
  const scan = governance?.scan;
  const plugins = Map.groupBy(scan?.components ?? [], item => item.path);
  // Older reports can identify a plugin without listing all tracked sources.
  const candidates = findings.filter(f => f.state !== 'resolved' && f.id.startsWith('candidate.'));
  const paths = new Set([...(uncovered.source ?? []),...candidates.map(f => f.subject)]);
  const source = [...paths].map(file => ({file,plugins:plugins.get(file) ?? []}))
    .sort((a,b) => b.plugins.length - a.plugins.length || a.file.localeCompare(b.file));
  const inventory = new Map(scan?.testSelectors?.files.map(row => [row.file,row]));
  const registered = Map.groupBy(catalog.cases, item => item.file);
  const unscanned = missingInventory(snapshot);
  const runtimeAmbiguities = new Set(files.flatMap(row => row.results.filter(c => c.status === 'ambiguous').map(c => c.id)));
  const pending = new Set(findings.filter(f => f.state !== 'resolved').map(f => f.id));
  const tests = [];
  const assets = new Set(scope.testAssets.map(a => a.file));
  const dynamicFiles = new Set(scope.dynamicFiles);
  for (const file of new Set([...(scan?.tests ?? []), ...registered.keys()])) {
    const row = inventory.get(file);
    const cases = registered.get(file) ?? [];
    const caseIds = cases.map(item => item.id);
    const missing = row ? row.count - row.matched.length - row.ambiguous.length : null;
    const requiresInventory = unscanned.has(file);
    const ambiguous = caseIds.filter(id => runtimeAmbiguities.has(id) || row?.ambiguous.includes(id));
    const unconfirmed = caseIds.filter(id => pending.has(keyOf('unconfirmed',id)));
    const unverified = caseIds.filter(id => !verified.has(id));
    if (assets.has(file) && !row) continue;
    const dynamic = dynamicFiles.has(file);
    if (caseIds.length && !dynamic && !requiresInventory && !missing && !unverified.length && !ambiguous.length && !unconfirmed.length) continue;
    tests.push({file,caseIds,missing,ambiguous,unverified,unconfirmed,requiresInventory,...(dynamic && {dynamic:true})});
  }
  const knownMissingSelectors = uncovered.selectors?.reduce((n,r) => n+r.count,0) ?? null;
  const incomplete = tests.some(row => row.requiresInventory);
  if (incomplete) scope.warnings.push(incompleteMessage);
  tests.sort((a,b) => (b.missing ?? -1) - (a.missing ?? -1) || a.file.localeCompare(b.file));
  const mapped = new Set(catalog.cases.flatMap(c => c.behaviorIds));
  const mapping = catalog.behaviors.filter(b => !mapped.has(b.id));
  const unassigned = dependencies.filter(row => !row.componentIds.length);
  return {...patrolReport(snapshot,previous,review),mode:'registration-plan',
    scope:{sourceCount:scan?.sources?.length ?? null,testCount:scan?.tests?.length ?? null,
      ...(scope.analysis && {analysis:scope.analysis}),...(scope.coverage && {coverage:scope.coverage}),
      selectorCount:scope.selectorCount ?? null,
      knownMissingSelectors,
      missingSelectors:scope.truncated || scope.selectorsTruncated || incomplete ? null : knownMissingSelectors,
      runtimeSelectorIds:scope.runtimeSelectorIds ?? [],truncated:scope.truncated ?? null,
      selectorsTruncated:scope.selectorsTruncated ?? null,warnings:scope.warnings},
    groups:{mapping,tests,source,dependencies:unassigned}};
}
