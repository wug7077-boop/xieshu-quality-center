import {parseArgs} from 'node:util';
import {readdir,realpath,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {readQualityRecords} from '@quality-center/workbench/records';
import {repositoryId} from '@quality-center/contract';
import {remediationBoard,taskDraft} from '@quality-center/workbench/remediation';
import {requireQualityHost} from '@quality-center/runtime/host';
import {taskScope,taskDigest,taskId,normalizeTaskReceipt} from '@quality-center/runtime/tasks';
import {atomicFile,readSmallJson,withLease} from '@quality-center/runtime/files';
import {targets,catalogDigest} from './onboard.mjs';
import {checkoutRepository} from './checkout.mjs';
import {refreshMainline} from './mainline.mjs';
import {refreshCheckouts,refreshTasks} from './task-progress.mjs';
import {importRecords} from './center.mjs';

const ensure=(ok,message)=>{if(!ok) throw new Error(message);};
const issueNo=raw=>typeof raw==='string' && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw));

function checkTicket(ticket,repository,issue) {
  if (!ticket) return;
  const repo=repository.toLowerCase();
  ensure([String(issue),'#'+issue,repo+'#'+issue,'https://github.com/'+repo+'/issues/'+issue].includes(ticket.toLowerCase()),
    '已有工单与委派目标不一致，请核对原跟踪记录');
}

export async function previewTask(options,{readIssue,host}={}) {
  const {repository,group,directory,action}=options;
  const data=await readQualityRecords(directory);
  const board=remediationBoard(data,repository);
  const draft=taskDraft(board,group);
  ensure(board.status==='ready' && draft,'仅可办理当前远程主线的待处理问题组，请刷新巡检');
  ensure(['analyze','deliver'].includes(action),'请指定 analyze 或 deliver');
  const delivery=action==='deliver';
  ensure(delivery ? draft.canDeliver && issueNo(options.issue) : options.issue===undefined,
    '补证与负责人确认项不能自动改码，实施须指定有效的同仓工单，分析无需工单');
  const issue=delivery?Number(options.issue):null;
  if (delivery) checkTicket(draft.ticket,repository,issue);
  const issueReader=delivery ? (readIssue ?? requireQualityHost(host,'readIssue','读取实施工单需要配置宿主适配器')) : null;
  const card=delivery?(await issueReader({repository},issue,{mode:'required'})).card:null;
  if (delivery) {
    ensure(card?.url?.toLowerCase()==='https://github.com/'+repository.toLowerCase()+'/issues/'+issue,
      '实施工单与目标仓库或编号不一致');
    const ids=new Set(card.scope.split(/[^\w.-]+/));
    ensure(draft.ticket || draft.items.every(f=>ids.has(f.id)),'请在同仓工单的范围中逐项列出问题 ID 或使用已跟踪的工单');
  }
  const scope=taskScope({repository,branch:draft.branch,sourceRunId:draft.runId,headSha:draft.headSha,
    catalogDigest:draft.catalogDigest,groupId:group,findingIds:draft.items.map(f=>f.id),action,issue,
    revision:card?.revision??null,scopeDigest:taskDigest(draft)});
  const preview={draft,card,scope,confirmation:taskId(scope).slice(3)};
  command(preview);
  return preview;
}

// The host owns its transport, credentials and workflow representation. Only
// this bounded, reproducible request can cross the approved task boundary.
function command({scope,draft}) {
  const body={schemaVersion:1,taskId:taskId(scope),scope,title:draft.title,items:draft.items,
    readOnly:scope.action==='analyze',requireReview:scope.action==='deliver'};
  ensure(Buffer.byteLength(JSON.stringify(body))<=65536,'问题组超出委派输入上限，请拆分跟踪范围');
  return body;
}

function lookup({registry,confirm,repository,group,action,issue},host) {
  const readRemediationRun=requireQualityHost(host,'readRemediationRun','查询整改任务回执需要配置宿主适配器');
  const raw=readRemediationRun(registry,'qc-'+confirm);
  if (!raw) return;
  const row=normalizeTaskReceipt(raw);
  ensure(row.taskId==='qc-'+confirm && row.repository===repository && row.groupId===group && row.action===action &&
    (row.issue===null ? issue===undefined : String(row.issue)===issue),'确认摘要已用于另一办理范围');
  return row;
}

async function binding(options,scope,host) {
  const {registry,config,repository}=options;
  ensure(config,'委派必须指定本机授权的项目配置 --config');
  const project=(await targets({registry,config,host})).find(p=>p.repository===repository);
  const getProject=requireQualityHost(host,'getProject','查询受管项目需要配置宿主适配器');
  const current=getProject(registry,repository);
  ensure(current?.state==='active' && current.baseBranch===scope.branch && !project?.status &&
    project?.catalog && await catalogDigest(project.catalog,repository)===scope.catalogDigest,
    '项目停管、分支或可信清单与任务不一致');
  const root=await realpath(project.root);
  ensure(checkoutRepository(root)===repository,'可信检出与任务仓库不符');
  const head=await refreshMainline({root,directory:options.directory});
  ensure(head.status==='verified' && head.branch===scope.branch && head.headSha===scope.headSha,
    '远程主线变化或无法核对，原确认失效');
}

// Changing the issue revision, grouping or action must not circumvent an
// unacknowledged submission. Only a committed run can retire its pending marker.
async function checkPending(registry,scope,host) {
  const readRemediationRun=requireQualityHost(host,'readRemediationRun','核对待确认整改任务需要配置宿主适配器');
  const prefix=basename(registry)+'.quality-dispatch-';
  for (const name of await readdir(dirname(registry))) {
    if (!name.startsWith(prefix) || !/^[0-9a-f]{64}$/.test(name.slice(prefix.length))) continue;
    const path=join(dirname(registry),name);
    const marker=await readSmallJson(path,{privateFile:true});
    if (!marker) continue;
    const prior=taskScope(marker.scope);
    const key=taskId(prior);
    ensure(marker.pending_op_key===key && name===prefix+key.slice(3),'待核对操作键与范围不一致');
    if (prior.repository!==scope.repository || (!(scope.issue && scope.issue===prior.issue) &&
        !prior.findingIds.some(id=>scope.findingIds.includes(id)))) continue;
    let run=null;
    try { run=normalizeTaskReceipt(readRemediationRun(registry,key)); }
    catch { run=null; }
    ensure(run && run.repository.toLowerCase()===scope.repository.toLowerCase() && run.taskId===key,
      '原操作 '+key+' 回执仍待核对，不能换键委派');
    await rm(path,{force:true});
  }
}

function checkAdmission(registry,{scope,card},host) {
  if (!card) return;
  const assertIssueApproved=requireQualityHost(host,'assertIssueApproved','核对工单准入需要配置宿主适配器');
  assertIssueApproved(registry,{repository:scope.repository,issue:scope.issue,card});
}

// A request ID alone is not authority. Rebuild the complete command from
// private local state, including the current issue, mainline and catalog.
export async function verifyPendingDispatch(registry,runId,{readIssue,host}={}) {
  ensure(/^qc-[a-f0-9]{64}$/.test(runId),'无效整改操作键');
  const path=registry+'.quality-dispatch-'+runId.slice(3);
  const marker=await readSmallJson(path,{privateFile:true});
  ensure(marker?.pending_op_key===runId && marker.expiresAt>Date.now(),'缺少有效委派预留');
  const scope=taskScope(marker.scope);
  ensure(taskId(scope)===runId,'委派预留身份不符');
  const {repository,groupId:group,action,issue}=scope;
  const options={registry,repository,group,action,issue:issue===null?undefined:String(issue),
    directory:marker.directory,config:marker.config};
  await binding(options,scope,host);
  const current=await previewTask(options,{readIssue,host});
  ensure(taskId(current.scope)===runId,'委派范围已变化');
  checkAdmission(registry,current,host);
  const latest=await readSmallJson(path,{privateFile:true});
  ensure(latest && taskDigest(latest)===taskDigest(marker) && latest.expiresAt>Date.now(),'委派预留已失效');
  return taskDigest(command(current));
}

// Only the local operator can cross this boundary. After an ambiguous reply do
// not submit a second request, even after restart: read the deterministic run ID.
export async function dispatchTask(options,{readIssue,host}={}) {
  const {registry,confirm,directory}=options;
  ensure(/^[0-9a-f]{64}$/.test(confirm??''),'请先预览并提供完整的 --confirm');
  const submit=requireQualityHost(host,'dispatchRemediation','委派整改任务需要配置宿主适配器');
  const taskKey='qc-'+confirm;
  const marker=registry+'.quality-dispatch-'+confirm;
  const readBack=()=>{
    const task=lookup(options,host);
    return task && {state:'recorded',taskId:taskKey,task};
  };
  const pending={state:'unknown',taskId:taskKey,message:'回执待核对。仅按原确认回读，不重复派发。'};
  const prior=readBack();
  if (prior) return prior;
  if (await readSmallJson(marker,{privateFile:true})) return pending;
  const preview=await previewTask(options,{readIssue,host});
  ensure(preview.confirmation===confirm,'确认摘要失效，请重新核对主线、清单、问题组与工单版本');
  const body=command(preview);
  const outcome=await withLease(registry+'.quality-dispatch.lock',async()=>{
    const recorded=readBack();
    if (recorded) return recorded;
    if (await readSmallJson(marker,{privateFile:true})) return pending;
    await checkPending(registry,preview.scope,host);
    await binding(options,preview.scope,host);
    const checked=await previewTask(options,{readIssue,host});
    ensure(checked.confirmation===confirm,'确认后办理范围已经变化');
    // An unapproved issue can be approved later without consuming its deterministic run ID.
    // The receiving host rechecks the same approval before accepting the request.
    checkAdmission(registry,checked,host);
    await atomicFile(marker,JSON.stringify({pending_op_key:taskKey,scope:checked.scope,
      directory:resolve(directory),config:resolve(options.config),expiresAt:Date.now()+120000}),{exclusive:true});
    let response;
    try {
      response=await submit({registry,request:body,signal:AbortSignal.timeout(100000)});
    } catch {
      // Only a confirmed read-back proves the operation committed.
    }
    const observed=readBack();
    const failure=['unsupported','conflict','rejected'].includes(response?.state);
    if (observed || failure) await rm(marker,{force:true});
    if (observed) return {...observed,state:'submitted'};
    if (response?.state==='unsupported') throw new Error('宿主不支持当前整改委派入口');
    if (response?.state==='conflict') throw new Error('工单或问题已有在途任务，请刷新办理进度');
    if (response?.state==='rejected') throw new Error('宿主拒绝本次任务，请核对操作员授权与办理范围');
    return pending;
  },{retries:600});
  if (outcome.task) {
    try {await refreshTasks({registry,directory,host});}
    catch {return {...outcome,refreshRequired:true};}
  }
  return outcome;
}

export async function runRemediation([operation,...args],directory,{host}={}) {
  const keys={
    list:['repository'],preview:['repository','group','action','issue'],
    dispatch:['repository','group','action','issue','registry','config','confirm'],
    refresh:['registry','config','offline'],
  };
  ensure(Object.hasOwn(keys,operation),'请选择整改操作 list、preview、dispatch 或 refresh');
  const {values,tokens}=parseArgs({args,tokens:true,options:Object.fromEntries(['directory',...keys[operation]].map(k=>
    [k,{type:k==='offline'?'boolean':'string'}]))});
  ensure(tokens.length===new Set(tokens.map(t=>t.name)).size,'整改参数不能重复');
  const o={directory,...values,host};
  if (operation!=='refresh') ensure(repositoryId(o.repository),'请指定有效的 --repository');
  if (operation==='list') return remediationBoard(await readQualityRecords(o.directory),o.repository);
  if (operation==='preview') return previewTask(o,{host});
  const defaultRegistryPath=o.registry===undefined
    ? requireQualityHost(host,'defaultRegistryPath','未指定 --registry 且未配置宿主默认登记库')
    : null;
  o.registry=await realpath(o.registry ?? await defaultRegistryPath());
  if (operation==='dispatch') {
    const result=await dispatchTask(o,{host});
    if (result.state==='unknown' || result.refreshRequired) process.exitCode=1;
    return result;
  }
  const records=await readQualityRecords(o.directory);
  const projects=await targets(o);
  const targetsWithHead=projects.map(p=>({...p,headSha:records.mainlines?.find(m=>m.repository===p.repository)?.headSha}));
  await refreshTasks(o,targetsWithHead);
  await refreshCheckouts(o,targetsWithHead);
  if (o.offline) await importRecords({directory:o.directory,offline:true},()=>{});
  return (await readQualityRecords(o.directory)).remediation ?? {tasks:[],truncated:false};
}
