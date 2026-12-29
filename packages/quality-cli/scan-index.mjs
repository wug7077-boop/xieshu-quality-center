import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ownerLookup } from '@quality-center/workbench/governance';
import { checkout, isAncestor } from './checkout.mjs';

const sha256 = input => createHash('sha256').update(input).digest('hex');
const limit = 16 * 2 ** 20;
const require = createRequire(import.meta.url);

// Changes to parsing semantics or runtimes invalidate syntax facts. A catalog
// does not belong in this key: owners and case links are always recomputed.
function policy(adapter) {
  const python = adapter === 'node' ? '' : spawnSync('python3',['-I','-B','-S','--version'],
    {encoding:'utf8',timeout:5000}).stdout?.trim();
  const code = ['scan-index.mjs','scan.mjs','imports.mjs','adapters/index.mjs','adapters/python_runner.py']
    .map(file=>sha256(readFileSync(new URL(file,import.meta.url))));
  return sha256(JSON.stringify([1,adapter,process.version,python,require('typescript/package.json').version,code]));
}

function indexFile(root, directory, repository) {
  if (!directory?.trim()) throw new Error('请指定独立的扫描索引目录');
  const dir = resolve(directory);
  // A project checkout must not supply its own cached observations.
  if (dir === root || dir.startsWith(root + sep)) throw new Error('扫描索引须放在目标仓库之外');
  let ancestor = dir;
  while (true) {
    try {
      if (realpathSync(ancestor) !== ancestor) throw new Error('扫描索引目录不能经过符号链接');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT' || dirname(ancestor) === ancestor) throw error;
      ancestor = dirname(ancestor);
    }
  }
  return join(dir,sha256(repository) + '.json');
}

function load(file) {
  let fd;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new Error('扫描索引必须是常规文件');
    fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size > limit) return {reason:'invalid-index'};
    const {digest,data} = JSON.parse(readFileSync(fd,'utf8')) ?? {};
    if (data && digest === sha256(JSON.stringify(data)) && Array.isArray(data.entries) &&
        Array.isArray(data.facts)) return {data};
    return {reason:'invalid-index'};
  } catch (error) {
    if (error.code === 'ENOENT') return {reason:'first'};
    if (error instanceof SyntaxError) return {reason:'invalid-index'};
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function save(file, data) {
  const json = JSON.stringify({digest:sha256(JSON.stringify(data)),data});
  if (Buffer.byteLength(json) > limit) return false;
  const directory = dirname(file);
  mkdirSync(directory,{recursive:true,mode:0o700});
  if (realpathSync(directory) !== directory) throw new Error('扫描索引目录已变化');
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp,json,{mode:0o600,flag:'wx'});
    renameSync(temp,file);
    return true;
  } finally {
    rmSync(temp,{force:true});
  }
}

function difference(before, after) {
  const added = [], modified = [], removed = [], renamed = [];
  const missing = [...before.keys()].filter(file => !after.has(file));
  const fresh = [...after.keys()].filter(file => !before.has(file));
  const from = Map.groupBy(missing,file=>before.get(file)), to = Map.groupBy(fresh,file=>after.get(file));
  // Only unique, byte-identical moves are certain. Edits and ambiguous copies
  // remain an explicit removal plus an addition.
  for (const file of missing) {
    const blob = before.get(file);
    if (from.get(blob).length === 1 && to.get(blob)?.length === 1) renamed.push({from:file,to:to.get(blob)[0]});
    else removed.push(file);
  }
  const moved = new Set(renamed.map(item=>item.to));
  for (const [file,blob] of after) {
    if (!before.has(file)) {
      if (!moved.has(file)) added.push(file);
    } else if (before.get(file) !== blob) modified.push(file);
  }
  return {added,modified,removed,renamed};
}

function affected(changes,catalog) {
  const files = new Set([...changes.added,...changes.modified,...changes.removed,...changes.renamed.flatMap(r=>[r.from,r.to])]);
  const ids = new Set(), unknown = [], selected = new Set();
  const matches = (paths,file) => paths?.some(p=>p === file || file.startsWith(p + '/'));
  const behaviorIds = new Set(), lookup = ownerLookup(catalog.components);
  const byTest = Map.groupBy(catalog.cases,c=>c.file);
  const bySource = Map.groupBy(catalog.dependencies ?? [],dep=>dep.source);
  for (const file of files) {
    const owners = lookup(file);
    for (const id of owners) ids.add(id);
    const tests = byTest.get(file) ?? [];
    for (const c of tests) selected.add(c.id);
    for (const dep of bySource.get(file) ?? []) for (const id of dep.componentIds) ids.add(id);
    for (const contract of catalog.contracts ?? []) if (matches(contract.paths,file)) {
      if (contract.providerId) ids.add(contract.providerId);
      for (const consumer of contract.consumers) ids.add(consumer.componentId);
    }
    if ((!owners.size && !tests.length) || matches(catalog.quality?.rules,file)) unknown.push(file);
  }
  for (const id of ids) {
    for (const c of catalog.components) if (c.dependsOn?.includes(id)) ids.add(c.id);
    for (const k of catalog.contracts ?? []) if (k.providerId === id) for (const c of k.consumers) ids.add(c.componentId);
  }
  for (const b of catalog.behaviors) if (b.componentIds.some(id=>ids.has(id))) behaviorIds.add(b.id);
  return {componentIds:catalog.components.filter(c=>ids.has(c.id)).map(c=>c.id),
    caseIds:catalog.cases.filter(c=>selected.has(c.id) || c.behaviorIds.some(id=>behaviorIds.has(id))).map(c=>c.id),unknown};
}

// The caller supplies content digests for all parseable inputs, including
// previously missing import targets. No runtime receipts enter the index.
export function scanIndex({root,revision,entries,adapter,index,full}) {
  const {repository,headSha,dirty} = revision;
  const file = index === undefined ? null : indexFile(root,index,repository);
  const signature = file ? policy(adapter) : null;
  const existing = file ? load(file) : {};
  const prior = existing.data;
  const reason = !file ? 'no-index' : dirty ? 'dirty' : full ? 'forced' : existing.reason ??
    (prior.repository !== repository || prior.policy !== signature ? 'policy-changed' :
      !isAncestor(root,prior.headSha,headSha) ? 'history-changed' : null);
  const before = reason ? null : new Map(prior.entries);
  const previous = new Map(reason ? [] : prior.facts);
  const changes = before && difference(before,entries);
  const stats = {mode:reason ? 'full' : headSha === prior.headSha ? 'unchanged' : 'incremental',
    ...(reason ? {reason} : {baseSha:prior.headSha,changes}),parsed:0,reused:0,saved:false};
  const facts = new Map();
  return {
    facts,
    get(path,hash,hashes) {
      const old = previous.get(path);
      if (!old || old.hash !== hash || old.refs?.some(([name,value])=>(hashes.get(name) ?? null) !== value)) return;
      facts.set(path,old);
      stats.reused++;
      return old.value;
    },
    set(path,hash,value,refs) {
      stats.parsed++;
      facts.set(path,{hash,value,...(refs?.length && {refs})});
    },
    finish(incomplete,catalog) {
      if (catalog && changes) stats.affected = affected(changes,catalog);
      if (file && !dirty && !incomplete) {
        if (!isDeepStrictEqual(revision,checkout(root))) throw new Error('扫描期间检出变化，未更新索引');
        stats.saved = save(file,{repository,headSha,policy:signature,entries:[...entries],facts:[...facts]});
      }
      return stats;
    },
  };
}
