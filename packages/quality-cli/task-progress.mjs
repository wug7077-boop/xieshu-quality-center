import {execFileSync} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {getQualityHost,requireQualityHost} from '@xieshu-v2/quality-runtime/host';
import {taskLimit,writeTasks} from '@xieshu-v2/quality-runtime/tasks';
import {readCheckouts,workLimit,writeCheckouts,writeWork} from '@xieshu-v2/quality-runtime/work';
import {withLease} from '@xieshu-v2/quality-runtime/files';
import {readQualityRecords} from '@xieshu-v2/quality-center/records';
import {checkoutRepository,inspectLocalMainline} from './checkout.mjs';

// Never infer inclusion from time, PR number, or branch name. No fetch or checkout.
async function includesMerge(project,task) {
  const targetSha=project?.headSha;
  if (!project?.root || !targetSha || targetSha===task.mergeSha || (task.headSha && targetSha===task.headSha)) return false;
  try {
    const root=await realpath(project.root);
    if (checkoutRepository(root)!==task.repository) return false;
    execFileSync('git',['--no-replace-objects','merge-base','--is-ancestor',task.mergeSha,targetSha],{
      cwd:root,stdio:'ignore',timeout:3000,env:{PATH:process.env.PATH,GIT_NO_LAZY_FETCH:'1',GIT_CONFIG_NOSYSTEM:'1'}});
    return true;
  } catch {return false;}
}

// Host storage owns the lifecycle. This replaceable projection contains no private prompts,
// worktree locations, raw decisions, access credentials, or unrecognized model text.
export async function refreshTasks({directory,registry,host},projects=[]) {
  const readWorkSnapshot=requireQualityHost(host,'readWorkSnapshot','读取编排进度需要配置宿主适配器');
  const sources=new Map(projects.map(p=>[p.repository.toLowerCase(),p]));
  return withLease(join(directory,'.quality-tasks.lock'),async()=>{
    const records=await readQualityRecords(directory);
    const visible=new Set(records.snapshots.map(row=>row.catalog.repository));
    const repositories=new Set([...visible].map(repo=>repo.toLowerCase()));
    const mainlines=new Map((records.mainlines??[]).map(row=>[row.repository.toLowerCase(),row]));
    const canonicalNames=new Map();
    for (const repo of visible) canonicalNames.set(repo.toLowerCase(),repo);
    for (const row of records.mainlines??[]) canonicalNames.set(row.repository.toLowerCase(),row.repository);
    for (const row of projects) if (row?.repository) canonicalNames.set(row.repository.toLowerCase(),row.repository);

    const {
      tasks,
      workProjects,
      deliveries,
      invalidTasks,
      invalidRepositories,
      workInvalid,
      workTruncated,
    }=readWorkSnapshot(registry,{repositories,mainlines,canonicalNames,taskLimit,workLimit});

    if (tasks.length || records.remediation || invalidTasks.size) {
      for (const task of tasks) {
        const source=sources.get(task.repository.toLowerCase());
        const headSha=source?.headSha ?? (mainlines.get(task.repository.toLowerCase())?.status==='verified'
          ? mainlines.get(task.repository.toLowerCase()).headSha : null);
        if (task.mergeSha && await includesMerge({root:source?.root,headSha},task)) {
          task.ancestorOf=headSha;
        }
      }
      await writeTasks(directory,tasks,{invalidRepositories:[...invalidTasks]});
    }

    if (workProjects.length || deliveries.length || records.work || invalidRepositories.size || workInvalid || workTruncated) {
      for (const item of deliveries) {
        if (!item.mergeSha) continue;
        const source=sources.get(item.repository.toLowerCase());
        const ref=mainlines.get(item.repository.toLowerCase());
        const headSha=source?.headSha ?? (ref?.status==='verified' ? ref.headSha : null);
        if (headSha && await includesMerge({root:source?.root,headSha},item)) {
          item.ancestorOf=headSha;
        }
      }
      await writeWork(directory,{projects:workProjects,deliveries,invalidRepositories:[...invalidRepositories],invalid:workInvalid,truncated:workTruncated});
    }
  },{retries:50});
}

// Read-only local mainline checkout inspection for explicitly configured projects.
export async function refreshCheckouts({directory,registry,host},projects=[],{merge=false}={}) {
  return withLease(join(directory,'.quality-checkouts.lock'),async()=>{
    const records=await readQualityRecords(directory);
    const mainlines=new Map((records.mainlines??[]).map(row=>[row.repository.toLowerCase(),row]));
    let registeredBranches=new Map();
    if (registry) {
      try {
        const reader=getQualityHost(host)?.readRegisteredBranches;
        if (reader) registeredBranches=reader(registry);
      } catch { /* fallback to mainline branch when registry is unavailable */ }
    }
    const prior=merge ? await readCheckouts(directory) : null;
    const invalidRepositories=new Set(prior?.invalidRepositories??[]);
    const byRepo=new Map((prior?.checkouts??[])
      .map(row=>[row.repository.toLowerCase(),row]));
    let invalid=Boolean(merge && prior?.invalid);
    for (const project of projects) {
      if (!project?.repository || project.repository.startsWith('local/')) continue;
      if (project.status==='inactive' || project.status==='unconfigured' || !project.root) continue;
      const key=project.repository.toLowerCase();
      const mainline=mainlines.get(key);
      const verified=mainline?.status==='verified';
      const defaultBranch=project.defaultBranch ?? (verified ? mainline.branch : null) ?? registeredBranches.get(key) ?? null;
      const remoteHeadSha=project.remoteHeadSha ?? (verified ? mainline.headSha : null);
      try {
        const state=inspectLocalMainline(project.root,{
          repository:project.repository,
          defaultBranch,
          remoteHeadSha,
        });
        byRepo.set(key,state);
        invalidRepositories.delete(key);
      } catch {
        byRepo.delete(key);
        invalidRepositories.add(key);
      }
    }
    if (!byRepo.size && !records.checkouts && !invalid && !invalidRepositories.size) return;
    await writeCheckouts(directory,[...byRepo.values()],{invalid,invalidRepositories:[...invalidRepositories],truncated:prior?.truncated});
  },{retries:50});
}
