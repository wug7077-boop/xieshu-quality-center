import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/quality-center.mjs', import.meta.url));
const read = file => JSON.parse(readFileSync(file));
function project(t, files = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'quality-index-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const root = path.join(dir, 'example'), index = path.join(dir, 'index'), catalog = path.join(dir, 'quality.json');
  const env = {PATH:process.env.PATH, HOME:dir, GIT_CONFIG_NOSYSTEM:'1'};
  const git = (...args) => execFileSync('git', args, {cwd:root, env, encoding:'utf8'}).trim();
  function write(file, body) {
    const dest = path.join(root,file);
    mkdirSync(path.dirname(dest), {recursive:true});
    writeFileSync(dest, typeof body === 'string' ? body : JSON.stringify(body));
  }
  function commit() {
    git('add','.');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','change');
    return git('rev-parse','HEAD');
  }
  function run(args, status = 0) {
    const result = spawnSync(process.execPath,[cli,...args],{cwd:root,env,encoding:'utf8'});
    assert.equal(result.status,status,args.join(' ') + '\n' + result.stderr + result.stdout.slice(0,500));
    return result.stdout && JSON.parse(result.stdout);
  }
  write('requirements.txt','plug>=1.3,<2\n--extra-index-url https://example.invalid/\n');
  write('service.py','def value(): return 4\n');
  write('tests/test_service.py','import unittest\nclass Tests(unittest.TestCase):\n    def test_value(self): self.assertEqual(4, 4)\n');
  write('frontend/package.json',{name:'front',dependencies:{react:'^19.0.0'}});
  write('frontend/package-lock.json',{packages:{'node_modules/react':{version:'19.1.0'}}});
  write('frontend/page.ts','export const page = true');
  write('tests/proxy.test.mjs',"import test from 'node:test'; test('proxy', () => {})");
  for (const [file,body] of Object.entries(files)) write(file,body);
  git('init','-q','-b','main');
  const head = commit();
  return {dir,root,index,catalog,git,write,commit,run,head};
}

test('全量盘点同一检出的两种测试和前后端依赖，忽略未跟踪测试，不执行代码', t => {
  const {write,run} = project(t,{'tests/proxy.test.mjs':"throw Error('never run'); test('proxy', () => {})"});
  write('tests/local.test.js',"test('local', () => {})");
  const found = run(['discover']);
  assert.equal(found.adapter,'mixed');
  assert.deepEqual(found.plan.templates,['node','python','module','web']);
  assert.deepEqual(found.tests.map(x => x.name).sort(),['Tests.test_value','proxy']);
  assert.deepEqual(found.dependencies.map(({name,source,declared,version}) => [name,source,declared,version]).sort(),[
    ['plug','requirements.txt','>=1.3,<2',null], ['react','frontend/package.json','^19.0.0','19.1.0'],
  ]);
  assert.equal(run(['discover','--adapter','python']).tests.length,1);
});

function register({run,catalog}, edit) {
  run(['init','--catalog',catalog]);
  const data = read(catalog);
  delete data.quality;
  data.components = [
    {id:'backend',title:'Backend',type:'service',paths:['service.py']},
    {id:'ui',title:'Page',type:'view',paths:['frontend'],dependsOn:['backend']},
  ];
  data.behaviors = ['backend','ui'].map(id => ({id,feature:id,expect:'ok',version:1,variant:'normal',interfaces:[],componentIds:[id]}));
  data.cases = [
    {id:'read',level:'L1',behaviorIds:['backend'],file:'tests/test_service.py',name:'Tests.test_value'},
    {id:'proxy',level:'L1',behaviorIds:['ui'],file:'tests/proxy.test.mjs',name:'proxy'},
  ];
  edit?.(data);
  writeFileSync(catalog,JSON.stringify(data));
  return data;
}

test('混合适配器按文件精确执行，整文件回执和运行时同时保留两种语言', t => {
  const sample = project(t);
  const {run,catalog} = sample;
  const data = register(sample);
  const report = run(['collect','--catalog',catalog,'--whole-files']);
  assert.equal(report.summary.passed,2);
  assert.match(report.runtime,/Node\.js v.*Python 3/);
  assert.deepEqual(report.files.map(f => [f.file,f.wholeFile,f.enumerated]),data.cases.map(c => [c.file,true,1]));
  assert.deepEqual(report.governance.scan.testSelectors.files.map(f => f.matched),[['proxy'],['read']]);
  assert.equal(report.dependencies.length,2);
  data.cases[0].name = 'echo';
  writeFileSync(catalog,JSON.stringify(data));
  run(['doctor','--catalog',catalog],2);
});

const architecture = {schemaVersion:1,title:'Example',modules:[
  {id:'backend',title:'Backend',purpose:'Provide data',paths:['service.py','tests/test_service.py']},
  {id:'ui',title:'Page',paths:['frontend/']},
]};
test('架构模块来自同一提交，外置初稿只接收源码路径，不猜测行为、用例和依赖消费者', t => {
  const {run,catalog,head,git,index} = project(t,{'architecture.center.json':architecture});
  const {plan,components} = run(['discover','--index',index]);
  assert.deepEqual(components,plan.suggestions);
  assert.equal(plan.architecture.headSha,head);
  assert.equal(plan.architecture.status,'available');
  assert.deepEqual(plan.ownership,{total:2,unique:2,unassigned:[],multiple:[],empty:[]});
  const init=run(['init','--from-scan','--catalog',catalog,'--index',index]);
  assert.equal(init.index.mode,'unchanged');
  assert.equal(init.index.parsed,0);
  const draft = read(catalog);
  assert.equal(draft.components[0].responsibility,'Provide data');
  assert.deepEqual(draft.components.map(x=>[x.id,x.paths]),[['backend',['service.py']],['ui',['frontend']]]);
  assert.deepEqual(draft.cases,[]);
  assert.deepEqual(draft.behaviors,[]);
  assert.equal(draft.dependencies.length,2);
  assert.ok(draft.dependencies.every(row=>!row.componentIds.length));
  assert.equal(git('status','--porcelain'),'');
  const check = run(['doctor','--catalog',catalog],1);
  assert.deepEqual(check.ownership,plan.ownership);
});

test('无架构文件仍能建议普通目录，新增、重叠、失效路径不自动登记，脏文件不能替代提交', t => {
  const {run,write,commit,catalog} = project(t);
  const first = run(['discover']).plan;
  assert.equal(first.architecture.status,'absent');
  assert.ok(first.suggestions.some(c=>c.paths.includes('frontend')));
  write('architecture.center.json',{...architecture,modules:[
    ...architecture.modules,{id:'other',title:'Extra',paths:['frontend/page.ts']},
    {id:'gone',title:'Removed',paths:['absent/']},
  ]});
  write('service-new.py','');
  commit();
  const {plan} = run(['discover']);
  assert.deepEqual(plan.ownership.multiple,[{file:'frontend/page.ts',componentIds:['ui','other']}]);
  assert.deepEqual(plan.ownership.unassigned,['service-new.py']);
  assert.deepEqual(plan.ownership.empty,['gone']);
  run(['init','--from-scan','--catalog',catalog],2);
  write('architecture.center.json',architecture);
  assert.equal(run(['discover']).plan.architecture.status,'changed');
  run(['init','--from-scan','--catalog',catalog],2);
  write('architecture.center.json',{...architecture,modules:[{id:'bad',title:'bad',paths:['../outside']}]});
  commit();
  assert.equal(run(['discover']).plan.architecture.status,'invalid');
  run(['init','--from-scan','--catalog',catalog],2);
});

test('索引复用解析，改动导入常量会重算引用者，新增、删除、改名后等同强制全扫', t => {
  const {run,index,head,write,commit,git} = project(t,{
    'src/key.ts':"export const key = 'old'",
    'src/plugin.ts':"import {key} from './key.js'; ctx.provide(key,true)",
  });
  const args = ['discover','--index',index];
  const first = run(args);
  assert.equal(first.index.mode,'full');
  assert.equal(first.index.saved,true);
  assert.equal(first.index.reused,0);
  assert.deepEqual(first.plan.components[0].provides,['old']);
  const second = run(args);
  assert.equal(second.index.mode,'unchanged');
  assert.equal(second.index.parsed,0);
  assert.equal(second.index.reused,first.index.parsed);
  assert.deepEqual(second.plan,first.plan);
  write('src/key.ts',"export const key = 'next'");
  write('tests/test_extra.py','class Extra:\n    def test_more(self): pass');
  git('mv','frontend/page.ts','frontend/screen.ts');
  git('rm','-q','tests/proxy.test.mjs');
  commit();
  const incremental = run(args);
  assert.equal(incremental.index.mode,'incremental');
  assert.equal(incremental.index.baseSha,head);
  assert.deepEqual(incremental.index.changes,{
    added:['tests/test_extra.py'],removed:['tests/proxy.test.mjs'],modified:['src/key.ts'],
    renamed:[{from:'frontend/page.ts',to:'frontend/screen.ts'}],
  });
  assert.ok(incremental.index.reused > 0);
  assert.ok(incremental.index.parsed > 0);
  assert.deepEqual(incremental.plan.components[0].provides,['next']);
  assert.deepEqual(incremental.tests.map(c=>c.name),['Extra.test_more','Tests.test_value']);
  const full = run([...args,'--full']);
  assert.equal(full.index.mode,'full');
  assert.equal(full.index.reused,0);
  const withoutStats = ({index,...result})=>result;
  assert.deepEqual(withoutStats(incremental),withoutStats(full));
  write('src/key.js',"export const key = 'preferred'");
  commit();
  assert.deepEqual(run(args).plan.components[0].provides,['preferred']);
});

test('增量只复用语法事实，清单映射实时生效，执行失败不能沿用旧通过', t => {
  const sample = project(t);
  const {run,write,catalog,index,commit} = sample;
  const manifest = register(sample);
  const args = ['--catalog',catalog,'--index',index];
  const report = run(['collect',...args]);
  assert.equal(report.summary.passed,2);
  assert.equal(report.summary.index.mode,'full');
  const checked = run(['doctor',...args]);
  assert.equal(checked.index.parsed,0);
  assert.equal(checked.index.reused,report.summary.index.parsed);
  const next = {...manifest,cases:manifest.cases.slice(1)};
  writeFileSync(catalog,JSON.stringify(next));
  const result = run(['doctor',...args],1);
  assert.equal(result.index.parsed,0);
  assert.deepEqual(result.audit.uncovered.selectors,[{file:'tests/test_service.py',count:1}]);
  assert.equal(run(['enroll',...args,'--output',catalog+'.draft']).candidates,1);
  writeFileSync(catalog,JSON.stringify(manifest));
  write('service.py','def value(): return -1\n');
  write('tests/test_service.py','import unittest\nclass Tests(unittest.TestCase):\n    def test_value(self): self.fail("bad")');
  commit();
  const failed = run(['collect',...args],1);
  assert.notEqual(failed.runId,report.runId);
  assert.equal(failed.summary.passed,1);
  assert.equal(failed.summary.index.mode,'incremental');
  assert.deepEqual(failed.summary.index.affected.componentIds,['backend','ui']);
  assert.deepEqual(failed.summary.index.affected.caseIds,['read','proxy']);
});

test('脏检出、截断、索引损坏、非祖先和越界时不能复用过期解析或污染原件', t => {
  const {dir,run,index,git,write,commit} = project(t);
  const args = ['discover','--index',index];
  const first = run(args);
  const file = path.join(index,readdirSync(index)[0]);
  const prior = readFileSync(file,'utf8');
  assert.ok(!prior.includes('assertEqual'));
  write('tests/proxy.test.mjs',"test('dirty', () => {})");
  const dirty = run(args);
  assert.equal(dirty.index.reason,'dirty');
  assert.equal(dirty.index.saved,false);
  assert.ok(dirty.tests.some(row=>row.name==='dirty'));
  assert.equal(readFileSync(file,'utf8'),prior);
  write('tests/proxy.test.mjs',"test('oops'"); commit();
  const partial = run(args);
  assert.equal(partial.plan.truncated,true);
  assert.equal(partial.index.saved,false);
  assert.equal(readFileSync(file,'utf8'),prior);
  git('switch','--detach','-q',first.headSha);
  writeFileSync(file,'{"incomplete"');
  const repaired = run(args);
  assert.equal(repaired.index.reason,'invalid-index');
  assert.equal(repaired.index.reused,0);
  assert.deepEqual(repaired.tests,first.tests);
  writeFileSync(file,'null');
  const empty = run(args);
  assert.equal(empty.index.reason,'invalid-index');
  assert.equal(empty.index.saved,true);
  assert.deepEqual(empty.plan,first.plan);
  git('switch','--orphan','unrelated','-q');
  write('requirements.txt','');write('tests/test_service.py','');write('frontend/package.json',{});commit();
  const next = run(args);
  assert.equal(next.index.reason,'history-changed');
  assert.equal(next.index.reused,0);
  assert.equal(run([...args,'--adapter','python']).index.reason,'policy-changed');
  const link = path.join(dir,'link');
  symlinkSync(index,link);
  run(['discover','--index',link],2);
  run(['discover','--index','.cache'],2);
  rmSync(file);
  symlinkSync(path.join(dir,'do-not-write'),file);
  run(args,2);
});

test('盘点报告只带统计和前序提交，不带解析内容，工作台校验扫描范围', async t => {
  const {normalizeSnapshot} = await import('@quality-center/workbench/records');
  const sample = project(t);
  register(sample);
  const {run,index,catalog,write,commit,head} = sample;
  run(['discover','--index',index]);
  write('service.py','def value(): return 12');
  commit();
  const report = run(['collect','--index',index,'--catalog',catalog]);
  const {analysis} = normalizeSnapshot(report).governance.scan;
  assert.deepEqual(analysis,{mode:'incremental',baseSha:head,parsed:1,reused:3,changedFiles:1});
  for (const patch of [{reused:-1},{parsed:20},{mode:'unchanged'},{mode:'full'},{baseSha:'bad'},{changedFiles:-1}]) {
    report.governance.scan.analysis = {...analysis,...patch};
    assert.throws(()=>normalizeSnapshot(report));
  }
});

test('源码和测试的本地导入只建议组件关系，未支持语言和测试文件都保留盘点边界', t => {
  const {run,index,write,commit,git,root} = project(t,{
    'architecture.center.json':{...architecture,modules:[...architecture.modules,{id:'rules',title:'Rules',paths:['rules/']}]},
    'tests/test_service.py':'from service import value\nclass T:\n    def test_value(self): pass',
    'tests/proxy.test.mjs':"import '../frontend/page.js'; test('proxy',()=>{})",
    'service.py':'from rules import numbers\nfrom foreign import private\nraise Exception("not executed")',
    'rules/numbers.py':'x = 1',
    'start.ps1':'',
    'test/page.spec.ts':'',
    'lib/parser.go':'',
    'dist/skipped.js':'',
  });
  symlinkSync('service.py',path.join(root,'mirror.py'));
  git('add','mirror.py');commit();
  const args = ['discover','--index',index];
  const first = run(args);
  assert.deepEqual(first.plan.relations.components,[{from:'backend',to:'rules'}]);
  assert.deepEqual(first.plan.relations.tests,[
    {file:'tests/proxy.test.mjs',componentIds:['ui']},
    {file:'tests/test_service.py',componentIds:['backend']},
  ]);
  assert.deepEqual(first.plan.scope.otherCode,['lib/parser.go','start.ps1']);
  assert.deepEqual(first.plan.scope.testFilesWithoutParser,['test/page.spec.ts']);
  assert.equal(first.plan.scope.excluded,1);
  assert.equal(first.plan.scope.nonRegular,1);
  assert.equal(first.plan.scope.tracked,14);
  assert.equal(first.index.parsed,5);
  assert.ok(!JSON.stringify(first).includes('private'));
  write('service.py','from unknown import numbers'); commit();
  const second = run(args);
  assert.equal(second.index.parsed,1);
  assert.equal(second.index.reused,4);
  assert.deepEqual(second.plan.relations.components,[]);
  assert.deepEqual(second.plan,run(['discover']).plan);
  write('service.py','def bad('); commit();
  const partial = run(args);
  assert.equal(partial.index.saved,false);
  assert.equal(partial.plan.truncated,true);
  assert.deepEqual(partial.plan.scope.issues,[{file:'service.py',reason:'python-syntax'}]);
});

test('doctor 可复核原始项目回执，需版本、清单和扫描事实相符，缺项不能通过', t => {
  const sample=project(t);
  const {dir,run,catalog,commit,write}=sample;
  register(sample,data=>data.cases.push({id:'gate',level:'L3',file:'frontend/package.json',name:'build',behaviorIds:['ui']}));
  const file=path.join(dir,'report.json');
  run(['collect','--catalog',catalog,'--whole-files','--output',file],1);
  const args=['doctor','--catalog',catalog,'--index',path.join(dir,'verify'),'--report',file];
  const missing=run(args,1);
  assert.equal(missing.evidence.passed,2);
  const report=read(file);
  report.files.push({file:'frontend/package.json',success:true,results:[{id:'gate',status:'pass'}]});
  writeFileSync(file,JSON.stringify(report));
  const checked=run(args);
  assert.equal(checked.needsReview,false);
  assert.equal(checked.evidence.passed,3);
  const changed=structuredClone(report);
  changed.governance.scan.sources[0]='other.ts';
  writeFileSync(file,JSON.stringify(changed));
  run(args,2);
  writeFileSync(file,JSON.stringify({...report,dirty:true}));
  run(args,2);
  writeFileSync(file,JSON.stringify(report));
  write('service.py','# another version');commit();
  run(args,2);
});

test('扫描失败即使使用精简清单也必须复核，旧索引不得被不完整结果替换', t=>{
  const sample=project(t);
  const {run,catalog,index,write,commit}=sample;
  register(sample);
  const args=['--catalog',catalog,'--index',index];
  const before=run(['doctor',...args]);
  write('service.py','def bad(');
  commit();
  const partial=run(['doctor',...args],1);
  assert.equal(partial.index.saved,false);
  assert.equal(partial.needsReview,true);
  assert.equal(partial.scan.truncated,true);
  const runWithGap=run(['collect',...args],1);
  assert.equal(runWithGap.summary.passed,2);
  assert.equal(runWithGap.summary.needsReview,true);
  write('service.py','def value(): return 9');commit();
  const recovered=run(['doctor',...args]);
  assert.equal(recovered.index.baseSha,before.headSha);
  assert.equal(recovered.index.saved,true);
});

test('同一提交下清单和架构归属发生偏差会列出文件，但不会重写清单', t=>{
  const sample=project(t,{'architecture.center.json':architecture});
  const {run,catalog,index}=sample;
  const original=register(sample,data=>{
    data.components[1].paths=['service.py'];
    data.components[0].paths=['frontend'];
  });
  const result=run(['doctor','--catalog',catalog,'--index',index]);
  assert.deepEqual(result.moduleSource.drift,[
    {file:'frontend/page.ts',declared:['backend'],suggested:['ui']},
    {file:'service.py',declared:['ui'],suggested:['backend']},
  ]);
  assert.deepEqual(read(catalog),original);
});

test('带仓外清单发现新测试时保留全部名称和影响建议，动态声明与重名可见', t=>{
  const sample=project(t,{'architecture.center.json':architecture});
  const {run,write,catalog,index,commit}=sample;
  register(sample);
  const args=['discover','--catalog',catalog,'--index',index];
  const first=run(args);
  assert.equal(first.tests.length,2);
  assert.deepEqual(first.plan.registration,{unregistered:0,candidates:[],unmatched:[],ambiguous:[],dynamicFiles:[]});
  write('tests/proxy.test.mjs',"test('proxy',f);test('added',f);test('added',f);for(const n of list)test(n,f)");
  write('service.py','def value(): return 8');
  commit();
  const next=run(args);
  assert.equal(next.tests.length,3);
  assert.equal(next.plan.registration.unregistered,1);
  assert.deepEqual(next.plan.registration.candidates,[{file:'tests/proxy.test.mjs',name:'added',occurrences:2}]);
  assert.deepEqual(next.plan.registration.ambiguous,[{file:'tests/proxy.test.mjs',name:'added',occurrences:2}]);
  assert.deepEqual(next.plan.registration.dynamicFiles,['tests/proxy.test.mjs']);
  assert.deepEqual(next.index.affected.caseIds,['read','proxy']);
  assert.equal(next.index.mode,'incremental');
  assert.deepEqual(next.plan,run([...args,'--full']).plan);
  write('tests/proxy.test.mjs',"test('renamed',f)");
  commit();
  const renamed = run(args);
  assert.equal(renamed.tests.length,first.tests.length);
  assert.deepEqual(renamed.plan.registration.candidates,[{file:'tests/proxy.test.mjs',name:'renamed',occurrences:1}]);
  assert.deepEqual(renamed.plan.registration.unmatched,[{id:'proxy',file:'tests/proxy.test.mjs',name:'proxy'}]);
  assert.deepEqual(renamed.plan,run([...args,'--full']).plan);
  writeFileSync(catalog,JSON.stringify({...read(catalog),repository:'other/owner'}));
  run(args,2);
});
