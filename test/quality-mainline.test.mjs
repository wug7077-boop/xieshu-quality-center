import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {startQualityServer} from '@quality-center/workbench';

const cli = fileURLToPath(new URL('../bin/quality-center.mjs',import.meta.url));
const repository = 'acme/remote-monitor';

function project(t) {
  const dir = mkdtempSync(join(tmpdir(),'quality-mainline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root = join(dir,'checkout'), directory = join(dir,'reports'), config = join(dir,'projects.json');
  const env = {HOME:dir,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1'};
  const git = (...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
  mkdirSync(join(root,'test'),{recursive:true});
  git('init','-q','--initial-branch=topic');
  git('remote','add','origin','https://github.com/'+repository+'.git');
  // Keep the network boundary local. The checkout, collector, catalog and records are real.
  writeFileSync(join(dir,'git'),'#!/bin/sh\nif [ "$1" = ls-remote ]; then cat "$(dirname "$0")/head"; exit $?; fi\n'+
    'PATH=${PATH#*:}; export PATH; exec git "$@"\n',{mode:0o700});
  writeFileSync(config,JSON.stringify({schemaVersion:1,projects:[{repository,root,catalog:'checkout/quality.json'}]}));
  const catalog = {schemaVersion:1,adapter:'node',repository,sourceSha:'a'.repeat(40),
    quality:{templates:['node'],framework:'node:test',runtime:'Node.js',rules:['README.md']},
    components:[{id:'sensor',title:'温度',responsibility:'读取温度',paths:['sensor.js']}],
    behaviors:[{id:'read',version:1,feature:'温度',variant:'normal',expect:'读到温度',componentIds:['sensor'],interfaces:[]}],
    cases:[{id:'reading',level:'L1',name:'reading',file:'test/reading.test.mjs',behaviorIds:['read']}]};
  writeFileSync(join(root,'sensor.js'),'export const read = () => 20;');
  writeFileSync(join(root,'README.md'),'运行 node --test');
  const advertise = (sha,branch='trunk')=>writeFileSync(join(dir,'head'),'ref: refs/heads/'+branch+'\tHEAD\n'+sha+'\tHEAD\n');
  function commit({skip=false,fail=false}={}) {
    writeFileSync(join(root,'quality.json'),JSON.stringify(catalog));
    writeFileSync(join(root,'test/reading.test.mjs'),"import test from 'node:test';\n"+
      catalog.cases.map(c=>"test"+(skip?".skip":"")+"("+JSON.stringify(c.name)+",()=>{"+(fail?"throw Error('broken')":"")+"});").join('\n'));
    git('add','.');
    git('-c','user.name=Example','-c','user.email=test@example.invalid','commit','-qm','sample');
    const sha = git('rev-parse','HEAD');
    advertise(sha);
    return sha;
  }
  function invoke(args,exit=0) {
    const result=spawnSync(process.execPath,[cli,...args,'--directory',directory],
      {cwd:root,encoding:'utf8',env:{...env,PATH:dir+':'+env.PATH}});
    assert.equal(result.status,exit,result.stderr+result.stdout.slice(0,1500));
    return exit===2 ? result.stderr : JSON.parse(result.stdout);
  }
  const sync = (mode,exit)=>invoke(['sync','--config',config,'--mode',mode],exit).projects[0];
  return {commit,advertise,catalog,sync,invoke,directory,root};
}

test('首次主线采集无需历史或基线，未换提交时复用，远端变更立即撤下旧结果',t=>{
  const {commit,advertise,sync,invoke,directory}=project(t);
  const sha=commit();
  const first=sync('collect');
  assert.equal(first.status,'ready');
  assert.equal(first.action,'collected');
  assert.equal(first.headSha,sha);
  assert.equal(first.business.baseline,null);
  assert.equal(first.patrol.status,'initial');
  assert.equal(first.patrol.caseChanges,null);
  assert.equal(first.findings,0);
  assert.equal(existsSync(join(directory,'.quality-checkouts')),false);
  assert.equal(sync('refresh').status,'ready');
  const again=sync('collect');
  assert.equal(again.action,'reused');
  assert.equal(again.runId,first.runId);
  advertise('b'.repeat(40));
  assert.equal(sync('refresh',1).status,'missing');
  assert.equal(sync('collect',1).status,'checkout-required');
  assert.deepEqual(invoke(['overview']).projects,[]);
});

test('只读核对不受本地开发清单干扰，实际采集仍要求有效的清单和干净检出',t=>{
  const {commit,catalog,sync,root}=project(t);
  commit();
  const first=sync('collect');
  const file=join(root,'quality.json');
  catalog.cases[0].name='local experiment';
  writeFileSync(file,JSON.stringify(catalog));
  assert.equal(sync('refresh').runId,first.runId);
  assert.equal(sync('collect',1).status,'checkout-required');
  writeFileSync(file,'{');
  assert.equal(sync('refresh').status,'ready');
  assert.equal(sync('collect',1).status,'catalog-invalid');
});

test('只与同分支上一个不同主线提交自动比较，等量替换和重跑不会掩盖删除',t=>{
  const {commit,sync,catalog,invoke,directory}=project(t);
  const first=commit();
  sync('collect');
  catalog.cases.push({...catalog.cases[0],id:'second',name:'second'});
  const second=commit();
  const added=sync('collect');
  assert.equal(added.status,'ready');
  assert.deepEqual(added.patrol.caseChanges,{fromSha:first,added:1,removed:0,reassigned:0,regressions:0});
  catalog.cases[0].id='replacement';
  const third=commit();
  const changed=sync('collect',1);
  assert.equal(changed.status,'review');
  assert.equal(changed.passed,2);
  assert.equal(changed.findings,0);
  assert.deepEqual(changed.patrol.caseChanges,{fromSha:second,added:1,removed:1,reassigned:0,regressions:0});
  const rerun=sync('retest',1);
  assert.notEqual(rerun.runId,changed.runId);
  assert.deepEqual(rerun.patrol,changed.patrol);
  assert.deepEqual(JSON.parse(readFileSync(join(directory,'.quality-monitor'))).projects[0].caseChanges,changed.patrol.caseChanges);
  assert.deepEqual(invoke(['overview']).projects[0].patrol.caseChanges,changed.patrol.caseChanges);
  catalog.components[0].title='温度计';
  commit();
  const steady=sync('collect');
  assert.equal(steady.patrol.status,'steady');
  assert.deepEqual(steady.patrol.caseChanges,{fromSha:third,added:0,removed:0,reassigned:0,regressions:0});
});

test('CLI、MCP 和插件只读接口区分主线回执可用与测试失败，指针移动后不返回旧结论',async t=>{
  const {commit,sync,directory,invoke,advertise}=project(t);
  commit();
  sync('collect');
  commit({fail:true});
  const failed=sync('collect',1);
  const expected={status:'failed',passed:0,total:1,findings:failed.findings,caseChanges:failed.patrol.caseChanges};
  const server=await startQualityServer({directory});
  t.after(()=>server.close());
  const api=async path=>(await fetch(server.url+'api/'+path)).json();
  const path='summary?repository='+encodeURIComponent(repository);
  const summary=await api(path);
  assert.equal(summary.status,'ready');
  assert.equal(summary.available,false);
  assert.deepEqual(summary.monitoring,expected);
  assert.deepEqual((await api('projects')).projects[0].monitoring,expected);
  assert.deepEqual(invoke(['overview']).projects[0].monitoring,expected);
  const requests=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},
    {method:'notifications/initialized'},{id:2,method:'tools/call',params:{name:'quality_projects',arguments:{}}}];
  const input=requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})).join('\n')+'\n';
  const mcp=execFileSync(process.execPath,[cli,'mcp','--directory',directory],{input,encoding:'utf8'});
  const result=JSON.parse(mcp.trim().split('\n').at(-1)).result.structuredContent;
  assert.deepEqual(result.projects[0].monitoring,expected);
  advertise('c'.repeat(40));
  sync('refresh',1);
  assert.equal((await api(path)).monitoring,undefined);
  assert.equal((await api('projects')).projects[0].monitoring,undefined);
});

test('绑定变更、通过证据消失和运行失败仍能区分，显式声明的基线文件必须存在',t=>{
  const {commit,sync,catalog}=project(t);
  commit();
  sync('collect');
  catalog.cases[0].level='L0';
  commit();
  assert.equal(sync('collect',1).patrol.caseChanges.reassigned,1);
  commit({skip:true});
  const skipped=sync('collect',1);
  assert.equal(skipped.status,'review');
  assert.equal(skipped.patrol.caseChanges.regressions,1);
  commit({fail:true});
  assert.equal(sync('collect',1).status,'failed');
  catalog.quality.baseline='missing.json';
  commit();
  const missing=sync('collect',1);
  assert.equal(missing.status,'review');
  assert.equal(missing.findings,1);
});

test('主线同步共用静态索引，强制全扫不复用整轮，纯刷新不写索引',t=>{
  const {commit,invoke,directory,root}=project(t);
  const index=join(directory,'..','scan');
  const sync=(mode,extra=[],status=0)=>invoke(['sync','--mode',mode,'--config',join(root,'..','projects.json'),
    '--index',index,...extra],status).projects[0];
  const head=commit();
  sync('refresh',[],1);
  assert.equal(existsSync(index),false);
  const initial=sync('collect');
  assert.equal(initial.analysis.mode,'full');
  assert.equal(sync('collect').action,'reused');
  const forced=sync('collect',['--full']);
  assert.notEqual(forced.runId,initial.runId);
  assert.equal(forced.analysis.reused,0);
  assert.equal(sync('retest').analysis.mode,'unchanged');
  commit({fail:true});
  const failed=sync('collect',[],1);
  assert.equal(failed.analysis.mode,'incremental');
  assert.equal(failed.analysis.baseSha,head);
  assert.equal(failed.passed,0);
});

test('报告接管只读取指定回执，按版本和摘要入库，复测缺新报告时不启动本地测试或覆盖完整轮次', t=>{
  const {root,commit,invoke,directory,advertise}=project(t);
  const dir=join(root,'..'), config=join(dir,'report-projects.json'), report=join(dir,'incoming.json');
  const row={repository,root,catalog:'checkout/quality.json',report:'incoming.json'};
  const setup=p=>writeFileSync(config,JSON.stringify({schemaVersion:1,projects:[p]}));
  setup(row);
  const sync=(mode,exit=0)=>invoke(['sync','--config',config,'--mode',mode],exit).projects[0];
  const head=commit();
  assert.equal(sync('collect',1).status,'report-required');
  const first=invoke(['collect','--round','mainline','--catalog','quality.json','--whole-files']);
  writeFileSync(report,JSON.stringify(first));
  assert.equal(sync('refresh',1).status,'missing');
  const accepted=sync('collect');
  assert.equal(accepted.action,'imported');
  assert.equal(accepted.runId,first.runId);
  assert.equal(sync('collect').action,'reused');
  assert.equal(sync('retest',1).status,'report-required');
  assert.equal(sync('refresh').runId,first.runId);
  const next=invoke(['collect','--round','mainline','--catalog','quality.json','--whole-files']);
  writeFileSync(report,JSON.stringify(next));
  assert.equal(sync('retest').runId,next.runId);
  for (const stale of [first,{...next,catalogDigest:'c'.repeat(64)},{...next,round:{kind:'development'}},
    {...next,dirty:true},{...next,files:[]},{...next,headSha:'1'.repeat(40)},{...next,round:{...next.round,branch:'another'}}]) {
    writeFileSync(report,JSON.stringify(stale));
    assert.equal(sync('collect',1).status,'report-required');
    assert.equal(sync('refresh').runId,next.runId);
  }
  writeFileSync(report,JSON.stringify(next));
  advertise('2'.repeat(40));
  assert.equal(sync('collect',1).status,'report-required');
  assert.equal(invoke(['overview']).projects.length,0);
  advertise(head);
  assert.equal(sync('refresh').runId,next.runId);
  for (const invalid of [{...row,catalog:undefined},{...row,observations:'host.json'},{...row,report:''}]) {
    setup(invalid);
    assert.match(invoke(['sync','--config',config],2),/请配置/);
  }
  assert.ok(existsSync(directory));
});
