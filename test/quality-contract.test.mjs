import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { schemaVersion, validateCatalog } from '@quality-center/contract';

const catalog = () => JSON.parse(readFileSync(new URL('../examples/quality/python/quality.json', import.meta.url)));

test('独立 v1 清单校验无需执行器，支持外部语言与分层测试并拒绝无效映射', () => {
  assert.equal(schemaVersion, 1);
  const input = catalog();
  assert.equal(validateCatalog(input).cases.size, 3);
  input.adapter = 'junit';
  Object.assign(input.cases[0], {level: 'L3', file:'src/test/ProbeTest.java', name:'rejectsInvalidInput'});
  assert.equal(validateCatalog(input).cases.get('negative').level, 'L3');
  for (const change of [
    c => c.schemaVersion = 2,
    c => c.cases[0].file = '../outside.java',
    c => c.cases[0].level = 'L4',
    c => c.cases[0].behaviorIds = ['missing'],
    c => c.components[0].dependsOn = ['unknown'],
    c => c.cases.push({...c.cases[0], id:'another'}),
  ]) {
    const invalid = structuredClone(input);
    change(invalid);
    assert.throws(() => validateCatalog(invalid));
  }
});

function externalReport() {
  const data = catalog();
  data.repository = 'acme/temperatures';
  data.sourceSha = 'a'.repeat(40);
  data.adapter = 'go';
  delete data.dependencies;
  data.cases = [{id:'threshold', level:'L1', name:'TestThreshold',file:'alarm_test.go',behaviorIds:['alarm.threshold']}];
  return {schemaVersion:1, mode:'project-report', catalog:data, runId:'go.1', headSha:'b'.repeat(40),
    catalogDigest:'c'.repeat(64), startedAt:'2026-10-01T01:02:03.000Z', runtime:'Go', dirty:false, checkoutChanged:false,
    files:[{file:'alarm_test.go',success:true,results:[{id:'threshold',status:'pass',stdout:'local only'}]}]};
}

test('外部报告与中心共用校验语义，保留缺证、隔离输出、拒绝跨文件和重复回执', async () => {
  const { validateReport } = await import('@quality-center/contract');
  const raw = externalReport();
  const original = structuredClone(raw);
  const row = validateReport(raw);
  assert.deepEqual(raw, original);
  assert.deepEqual(row.files[0].results, [{id:'threshold',status:'pass'}]);
  assert.deepEqual(validateReport({...raw,files:[]}).files, []);
  raw.files[0].results[0].children = [{name:'some case',status:'fail'}];
  assert.equal(validateReport(raw).files[0].results[0].status, 'incomplete');
  for (const change of [
    d => d.schemaVersion = 2, d => d.mode = 'local-diagnostic', d => d.catalog.schemaVersion = 2,
    d => d.headSha = 'short', d => d.files[0].results[0].id = 'unknown',
    d => d.files[0].results[0].status = 'success', d => d.files[0].file = 'other.go',
    d => d.files[0].results.push({...d.files[0].results[0]}),
    d => d.files[0].results[0].children = false, d => d.round = {kind:'mainline'},
    d => d.ci = {trigger:'pull_request',shards:2},
    d => d.packed = {caseId:'threshold'},
  ]) {
    const invalid = externalReport();
    change(invalid);
    assert.throws(() => validateReport(invalid));
  }
});

test('v1 JSON Schema 可离线编译并覆盖清单字段、报告状态和可选扩展', async () => {
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const { default: catalogSchema } = await import('@quality-center/contract/schemas/v1/catalog.json', {with:{type:'json'}});
  const { default: reportSchema } = await import('@quality-center/contract/schemas/v1/project-report.json', {with:{type:'json'}});
  const ajv = new Ajv({strict:true});
  const check = ajv.compile(catalogSchema);
  const report = ajv.compile(reportSchema);
  assert.equal(check(catalog()), true, JSON.stringify(check.errors));
  const go = externalReport();
  assert.equal(report(go), true, JSON.stringify(report.errors));
  assert.equal(report({...go, runtime:undefined, node:'v24.0.0'}), true);
  const service = {id:'read',providerId:'platform',consumers:[],
    fixtureProviders:[{componentId:'tools',file:'fixture.mjs',blob:'d'.repeat(40)}]};
  assert.ok(check({...catalog(),contracts:[service]}));
  assert.equal(check({...catalog(),contracts:[{...service,providerId:undefined}]}),false);
  assert.equal(check({...catalog(),contracts:[{...service,fixtureProviders:[{...service.fixtureProviders[0],blob:'x'}]}]}),false);
  for (const change of [
    d => delete d.files, d => d.mode = 'other', d => d.schemaVersion = 9,
    d => d.catalog.cases[0].file = '../outside.go', d => d.catalog.cases[0].level = 'L8',
    d => d.catalog.behaviors[0].componentIds = [], d => d.catalog.behaviors[0].version = 0,
    d => d.catalog.repository = 'repo', d => d.files[0].results[0].status = 'green',
    d => d.round = {kind:'mainline'}, d => d.governance = {tracked:[{path:'x',blob:'not-a-sha'}]},
    d => d.catalog.quality = {templates:['bogus']}, d => d.catalogDigest = 'mismatch',
  ]) {
    const invalid = externalReport();
    change(invalid);
    assert.equal(report(invalid), false, change.toString());
  }
});

test('独立校验器与中心 validate 在无 Git 仓下校验原始清单、摘要和报告映射，仅读取指定文件', async t => {
  const { mkdtempSync, readdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const { fileURLToPath } = await import('node:url');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'contract-check-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const input = externalReport();
  const bytes = JSON.stringify(input.catalog, null, 2) + '\n';
  input.catalogDigest = createHash('sha256').update(bytes).digest('hex');
  const write = data => writeFileSync(join(dir, 'run.json'), JSON.stringify(data));
  writeFileSync(join(dir, 'quality.json'), bytes);
  for (const entry of ['../packages/quality-contract/cli.mjs', '../bin/quality-center.mjs']) {
    const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL(entry, import.meta.url)), 'validate', ...args],
      {cwd:dir, encoding:'utf8'});
    write(input);
    const checked = run('--catalog','quality.json','--report','run.json');
    assert.equal(checked.status, 0, checked.stderr);
    assert.deepEqual(JSON.parse(checked.stdout), {valid:true, schemaVersion:1, repository:'acme/temperatures', cases:1,
      runId:'go.1', catalogMatched:true});
    assert.equal(run('--catalog','quality.json').status, 0);
    assert.equal(JSON.parse(run('--report','run.json').stdout).catalogMatched, false);
    assert.equal(run().status, 2);
    assert.equal(run('--report','run.json','--report','run.json').status, 2);
    write({...input,catalogDigest:'0'.repeat(64)});
    assert.equal(run('--catalog','quality.json','--report','run.json').status, 2);
    const altered = structuredClone(input);
    altered.catalog.cases[0].name = 'TestOther';
    write(altered);
    assert.equal(run('--catalog','quality.json','--report','run.json').status, 2);
    writeFileSync(join(dir, 'run.json'), '{"secret": "local only"');
    const invalid = run('--report','run.json');
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stderr, /local only/);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['quality.json', 'run.json']);
});

test('外部报告拒绝错误类型，错误信息标明有问题的字段，不能带出原始内容', async () => {
  const {validateReport, catalogDigest} = await import('@quality-center/contract');
  for (const [key, value] of Object.entries({node:'', runtime:' ', architecture:false, observation:0,
    dependencies:null, unresolvedDependencies:null, schemaVersion:2, headSha:'bad'})) {
    assert.throws(() => validateReport({...externalReport(), [key]:value}), new RegExp(key));
  }
  const bad = externalReport();
  bad.files[0].results[0].status = 'invalid';
  assert.throws(() => validateReport(bad), /files\[0\]\.results\[0\]\.status/);
  const catalogBytes = Buffer.from('{"secret":"private"');
  assert.throws(() => validateReport({...externalReport(),catalogDigest:catalogDigest(catalogBytes)}, {catalogBytes}),
    error => /UTF-8 JSON/.test(error.message) && !/secret|private/.test(error.message));
});

test('publish 可在写入前一并核对清单，拒绝摘要或映射不符的报告', async t => {
  const { mkdtempSync, readdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'paired-publish-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const cli = fileURLToPath(new URL('../bin/quality-center.mjs',import.meta.url));
  const run = (...args) => spawnSync(process.execPath,[cli,'publish','--catalog','catalog.json',...args],
    {cwd:dir,encoding:'utf8'});
  const input = externalReport();
  const bytes = Buffer.from(JSON.stringify(input.catalog));
  writeFileSync(join(dir,'catalog.json'),bytes);
  const publish = data => {
    writeFileSync(join(dir,'run.json'),JSON.stringify(data));
    return run('--report','run.json');
  };
  assert.equal(run('--offline').status,2);
  assert.match(publish(input).stderr,/catalogDigest/);
  input.catalogDigest = (await import('@quality-center/contract')).catalogDigest(bytes);
  const altered = structuredClone(input);
  altered.catalog.components[0].title = 'other';
  assert.equal(publish(altered).status,2);
  writeFileSync(join(dir,'run.json'),JSON.stringify(input));
  assert.equal(run('--catalog','catalog.json','--report','run.json').status,2);
  assert.equal(run('--report','run.json','--report','run.json').status,2);
  assert.deepEqual(readdirSync(dir),['catalog.json','run.json']);
  assert.equal(publish(input).status,0);
  assert.equal(publish(input).status,0);
  assert.equal(readdirSync(join(dir,'.quality-center/reports')).filter(n=>n.endsWith('.json')).length,1);
});

test('接口验证样例与独立清单配套，字段缺失和类型变化都会阻止通过', async () => {
  const {spawnSync} = await import('node:child_process');
  const {catalogDigest} = await import('@quality-center/contract');
  const contract = 'examples/quality/responses/temperature-contract.json';
  const run = receipt => spawnSync(process.execPath, ['packages/quality-cli/verify-response.mjs',
    '--catalog','packages/quality-contract/examples/catalog.json','--contract',contract,
    '--digest',catalogDigest(readFileSync(contract)), '--receipt','examples/quality/responses/temperature-' + receipt + '.json'],
    {encoding:'utf8'});
  const matched = run('fixture');
  assert.equal(matched.status,0,matched.stdout);
  const verification = JSON.parse(matched.stdout);
  const report = JSON.parse(readFileSync('packages/quality-contract/examples/project-report.json'));
  assert.equal(verification.verdict,'matched');
  assert.equal(verification.headSha,report.headSha);
  assert.equal(verification.catalogDigest,report.catalogDigest);
  const changed = run('changed');
  assert.equal(changed.status,1);
  assert.deepEqual(JSON.parse(changed.stdout).checks.map(c => c.status), ['matched','type-changed','missing']);
});

test('装配观测接受通用项目来源，已有临时装配回执仍能读', async () => {
  const {validateReport} = await import('@quality-center/contract');
  const data = externalReport();
  const assembly = {id:'sample',host:'custom',profile:'test',componentIds:['alarms']};
  data.catalog.assemblies=[assembly];
  const observation = {repository:data.catalog.repository,headSha:data.headSha,host:'custom',profile:'test',
    assemblyId:assembly.id,componentId:'alarms',status:'loaded',observedAt:data.startedAt,evidence:'out/summary.json'};
  data.governance={observations:[observation]};
  for (const source of ['local','host','ci','local-cordis']) {
    observation.source=source;
    assert.equal(validateReport(data).governance.observations[0].source,source);
  }
  observation.source='file:///private';
  assert.throws(() => validateReport(data));
});

test('清单中的依赖使用方不能在报告中被移除或换绑，允许实测版本和失效声明', async () => {
  const {catalogDigest, validateReport} = await import('@quality-center/contract');
  const data = externalReport();
  const original = catalog().dependencies[0];
  const bytes = Buffer.from(JSON.stringify({...data.catalog, dependencies:[original]}));
  data.catalogDigest = catalogDigest(bytes);
  const check = report => validateReport(report,{catalogBytes:bytes});
  assert.throws(() => check(data), /依赖/);
  const measured={...original, version:'1.2.3',declared:'==1.2.3'};
  assert.deepEqual(check({...data,dependencies:[measured]}).dependencies,[measured]);
  assert.deepEqual(check({...data,unresolvedDependencies:[original]}).unresolvedDependencies,[original]);
  assert.throws(() => check({...data,dependencies:[{...measured,componentIds:['alarms']}]}), /依赖/);
  assert.throws(() => check({...data,dependencies:[measured],unresolvedDependencies:[original]}), /依赖/);
});

test('运行覆盖率按受测版本、轮次和盘点文件校验，分母限于实测范围且不能重复计入', async ()=>{
  const {validateReport}=await import('@quality-center/contract');
  const {auditProject}=await import('@quality-center/workbench/governance');
  const data=externalReport();
  const a={file:'alarms.go',lines:{covered:4,total:6},branches:{covered:1,total:2},stdout:'discard'};
  const b={file:'lib.go',lines:{covered:0,total:3}};
  data.governance={
    scan:{sourceCount:3,testCount:1,truncated:false,components:[],assemblies:[],
      sources:['alarms.go','lib.go','other.go'],tests:['alarm_test.go']},
    coverage:{repository:data.catalog.repository,runId:data.runId,headSha:data.headSha,
      reports:[{tool:'go test',files:[a,b]}]},
  };
  const row=validateReport(data);
  assert.ok(!JSON.stringify(row.governance).includes('discard'));
  assert.deepEqual(auditProject(row).scope.coverage,[{tool:'go test',files:2,lines:{covered:4,total:9},
    branchFiles:1,branches:{covered:1,total:2}}]);
  for (const change of [
    r=>r.headSha='f'.repeat(40), r=>r.runId='another', r=>r.dirty=true, r=>r.checkoutChanged=true,
    r=>r.governance.coverage.repository='other/project', r=>r.governance.coverage.reports[0].files.push(a),
    r=>r.governance.coverage.reports.push({tool:'another',files:[b]}),
    r=>r.governance.coverage.reports[0].files[0].lines.covered=7,
    r=>r.governance.coverage.reports[0].files[1].lines.total=-1,
    r=>r.governance.coverage.reports[0].files[0].file='alarm_test.go',
    r=>r.governance.coverage.reports[0].files[0].file='outside.go',
    r=>r.governance.coverage.reports[0].files[0].branches.total=0.5,
    r=>delete r.governance.scan.sources,
  ]) {
    const copy=structuredClone(data);change(copy);
    assert.throws(()=>validateReport(copy));
  }
});
