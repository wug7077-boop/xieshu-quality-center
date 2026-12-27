import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {dispatchTask, previewTask, runRemediation, verifyPendingDispatch} from '@quality-center/cli/remediate';
import {importRecords} from '@quality-center/cli/center';
import {validateQualityHost} from '@quality-center/runtime/host';
import {taskDigest} from '@quality-center/runtime/tasks';
import {normalizeDeliveryWork} from '@quality-center/runtime/work';
import {writeMainline} from '@quality-center/workbench/records';

test('宿主只需提供规范化的交付记录，可以省略流程实现细节', () => {
  const createdAt = '2026-10-01T12:00:00.000Z';
  const input = {runId:'delivery-1',repository:'demo/temperature',status:'running',createdAt,updatedAt:createdAt};
  assert.deepEqual(normalizeDeliveryWork(input), normalizeDeliveryWork({...input,
    rootRunId:input.runId,flowType:'delivery',privateData:'omitted'}));
  assert.equal(normalizeDeliveryWork(input).privateData,undefined);
  assert.throws(() => normalizeDeliveryWork({...input,status:'nonsense'}));
  assert.throws(() => validateQualityHost({dispatchRemediation:true}), /dispatchRemediation/);
});

test('委派只通过显式宿主能力传递已确认范围，回执可核对，重试不重复提交', async t => {
  const tmp=mkdtempSync(join(tmpdir(),'quality-host-task-'));
  const root=join(tmp,'project'), catalog=join(root,'quality.json'), directory=join(tmp,'center');
  const config=join(tmp,'projects.json'), registry=join(tmp,'registry'), report=join(tmp,'report.json');
  const originalPath=process.env.PATH;
  t.after(()=>{process.env.PATH=originalPath;rmSync(tmp,{recursive:true,force:true});});
  mkdirSync(root);
  const data=JSON.parse(readFileSync('packages/quality-contract/examples/project-report.json'));
  const {repository}=data.catalog;
  writeFileSync(catalog,readFileSync('packages/quality-contract/examples/catalog.json'));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{PATH:originalPath,HOME:tmp,GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  git('init','-q','--initial-branch=main');
  git('remote','add','origin','https://github.com/'+repository+'.git');
  git('add','.');
  git('-c','user.name=Example','-c','user.email=test@example.invalid','commit','-qm','fixture');
  const headSha=git('rev-parse','HEAD');
  // Never access a real remote or delegate a real operation.
  writeFileSync(join(tmp,'git'),'#!/bin/sh\nif [ "$1" = ls-remote ]; then\n' +
    '  printf "ref: refs/heads/main\\tHEAD\\n'+headSha+'\\tHEAD\\n"\n  exit 0\nfi\nPATH=${PATH#*:}; export PATH; exec git "$@"\n',
    {mode:0o700});
  process.env.PATH=tmp+':'+originalPath;
  writeFileSync(registry,'');
  writeFileSync(config,JSON.stringify({schemaVersion:1,projects:[{repository,root,catalog}]}));
  const observedAt=new Date().toISOString();
  data.startedAt=new Date(Date.now()-5000).toISOString();
  data.headSha=headSha;
  data.round={kind:'mainline',branch:'main',observedAt};
  data.files[0].success=false;
  data.files[0].results[0].status='fail';
  writeFileSync(report,JSON.stringify(data));
  await importRecords({directory,catalog,report},()=>{});
  await writeMainline(directory,{repository,branch:'main',headSha,observedAt,status:'verified'});
  const board=await runRemediation(['list','--repository',repository],directory);
  assert.equal(board.status,'ready');
  const options={registry,directory,config,repository,action:'analyze',group:board.groups[0].id};
  const preview=await previewTask(options);
  options.confirm=preview.confirmation;
  await assert.rejects(dispatchTask(options),/宿主/);
  let submitted, verified, receipt, calls=0;
  const host={
    listActiveProjects:()=>[repository],
    getProject:()=>({state:'active',baseBranch:'main'}),
    readRemediationRun:()=>receipt,
    readWorkSnapshot:()=>({tasks:[receipt],workProjects:[],deliveries:[],invalidTasks:new Set(),invalidRepositories:new Set()}),
    async dispatchRemediation({request,signal}) {
      calls++;
      submitted=request;
      signal.throwIfAborted();
      verified=await verifyPendingDispatch(registry,request.taskId,{host});
      receipt={...request.scope,taskId:request.taskId,status:'queued',updatedAt:new Date().toISOString(),advice:[]};
      return {state:'accepted'};
    },
  };
  await assert.rejects(dispatchTask({...options,confirm:'f'.repeat(64)},{host}),/确认摘要/);
  assert.equal(calls,0);
  const result=await dispatchTask(options,{host});
  assert.equal(result.state,'submitted');
  assert.equal(calls,1);
  assert.deepEqual(submitted,{schemaVersion:1,taskId:'qc-'+preview.confirmation,scope:preview.scope,
    title:preview.draft.title,items:preview.draft.items,readOnly:true,requireReview:false});
  assert.equal(verified,taskDigest(submitted));
  assert.equal((await dispatchTask(options,{host})).state,'recorded');
  assert.equal(calls,1);
});
