// A report describes an execution. The operator's remote HEAD observation is a
// separate record, outside the snapshot import contract.
import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir, open, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {repositoryId, validBranch} from '@quality-center/contract';
import {archiveMessage, withRecordWriter} from './storage.mjs';

const iso = text => typeof text === 'string' && Number.isFinite(Date.parse(text)) &&
  new Date(text).toISOString() === text;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const hash = text => createHash('sha256').update(text).digest('hex');

export {validBranch};

function payload({repository,branch,headSha,observedAt,status}) {
  if (!repositoryId(repository) || repository.startsWith('local/') || !iso(observedAt) ||
      !(status === 'verified' ? validBranch(branch) && sha(headSha) :
        status === 'unavailable' && branch == null && headSha == null)) {
    throw new Error('远程主线记录缺少有效的仓库、分支、完整提交或核对时间');
  }
  return {repository,branch:branch ?? null,headSha:headSha ?? null,observedAt,status};
}

const filename = repository => 'mainline-' + hash(repository) + '.json';
export function readMainline(name,value) {
  const row = payload(value);
  if (value.schemaVersion !== 1 || value.mode !== 'remote-mainline' ||
      name !== filename(row.repository) || value.digest !== hash(JSON.stringify(row))) {
    throw new Error('远程主线记录标识或摘要与内容不符');
  }
  return row;
}

function encodeReference(row) {
  return JSON.stringify({schemaVersion:1,mode:'remote-mainline',...row,digest:hash(JSON.stringify(row))});
}

// Each repository has one replaceable pointer. A failed refresh must replace
// the old pointer too, otherwise an outdated green run looks current.
export async function writeMainline(directory, input) {
  const row = payload(input);
  const name = filename(row.repository);
  const path = join(directory,name);
  const temp = path + '.' + randomUUID();
  await mkdir(directory,{recursive:true});
  return withRecordWriter(directory,async fits=>{
    let previousBytes = 0;
    const previous = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(error=>{ if (error.code !== 'ENOENT') throw error; });
    if (previous) {
      try {
        const stat = await previous.stat();
        if (!stat.isFile()) throw new Error('主线核对目标必须是普通文件');
        previousBytes = stat.size;
        let last;
        if (stat.size <= 8192) {
          const text = await previous.readFile('utf8');
          try { last = readMainline(name,JSON.parse(text)); } catch { /* replace damaged pointer */ }
        }
        if (last && last.observedAt > row.observedAt) throw new Error('已有更新的主线核对记录，请重新核对');
      } finally { await previous.close(); }
    }
    let json = encodeReference(row);
    const fitsBudget = await fits(previous ? 0 : 1,Buffer.byteLength(json) - previousBytes);
    if (!fitsBudget) {
      // Even a legacy directory already over budget must admit a smaller
      // invalidation. Never retain a green pointer if a new branch won't fit.
      json = encodeReference(payload({repository:row.repository,observedAt:row.observedAt,status:'unavailable'}));
      if (Buffer.byteLength(json) > previousBytes) throw new Error(archiveMessage);
    }
    try {
      await writeFile(temp,json,{flag:'wx',mode:0o600});
      await rename(temp,path);
    } finally { await rm(temp,{force:true}); }
    if (!fitsBudget && row.status === 'verified') throw new Error(archiveMessage + '，已撤销旧基准');
    return row;
  });
}
