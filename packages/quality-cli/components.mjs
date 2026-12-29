import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { relativeFile } from '@quality-center/contract';
import { ownerLookup, sourceOwnership } from '@quality-center/workbench/governance';
import { trackedFiles } from './checkout.mjs';

const contract = 'architecture.center.json';
const label = value => typeof value === 'string' && !!value.trim() && value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value);
const digest = text => createHash('sha256').update(text).digest('hex').slice(0,12);

// The architecture model is an optional data source. Never run its code, fetch
// a registry or accept a working-tree file in place of this commit's blob.
function architectureModules(root, headSha, entries, sources) {
  const [pinned] = trackedFiles(root, headSha, new Set([contract]));
  if (!pinned && !entries.has(contract)) return {status:'absent'};
  if (!pinned || pinned.blob !== entries.get(contract)) return {status:'changed'};
  let fd;
  try {
    fd = openSync(join(root,contract),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 512 * 1024) return {status:'invalid'};
    const bytes = readFileSync(fd);
    const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob !== pinned.blob) return {status:'changed'};
    const data = JSON.parse(bytes);
    if (data.schemaVersion !== 1 || !Array.isArray(data.modules) || !data.modules.length || data.modules.length > 2048) {
      return {status:'invalid'};
    }
    const ids = new Set(), modules = [], stale = [];
    for (const {id,title,paths,purpose} of data.modules) {
      if (!label(id) || !/^[a-zA-Z0-9][\w.-]*$/.test(id) || ids.has(id) || !label(title) ||
          !Array.isArray(paths) || !paths.length) return {status:'invalid'};
      ids.add(id);
      const selected = new Set();
      for (const raw of paths) {
        if (typeof raw !== 'string') return {status:'invalid'};
        const path = raw.replace(/\/$/,'');
        if (!relativeFile(path)) return {status:'invalid'};
        const matches = file => file === path || file.startsWith(path + '/');
        if (sources.some(matches)) selected.add(path);
        else if (!entries.keys().some(matches)) stale.push({id,path});
      }
      modules.push({id,title,type:'module',paths:[...selected],...(label(purpose) && {responsibility:purpose})});
    }
    return {status:'available',headSha,blob,modules,stale};
  } catch {
    return {status:'invalid'};
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function byDirectory(sources) {
  const groups = Map.groupBy(sources,file => {
    const parts = file.split('/');
    const depth = /^(?:src|lib|packages|apps|services|domains)$/.test(parts[0]) ? 2 : 1;
    return parts.slice(0,depth).join('/');
  });
  const used = new Set();
  return [...groups.keys()].map(path => {
    const slug = path.replace(/[^\w.-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,96);
    let id = 'module-' + (slug || digest(path));
    if (used.has(id)) id += '-' + digest(path);
    used.add(id);
    return {id,title:path,type:'module',paths:[path]};
  });
}

export function componentPlan(root, revision, entries, sources, catalog) {
  const {modules,...architecture} = architectureModules(root,revision.headSha,entries,sources);
  const suggestions = modules ?? byDirectory(sources);
  const ownership = sourceOwnership(sources,catalog?.components ?? modules ?? []);
  if (catalog && modules) {
    const mapped = ownerLookup(catalog.components), proposed = ownerLookup(modules);
    architecture.drift = [];
    for (const file of sources) {
      const declared = mapped(file), suggested = proposed(file);
      if (declared.size !== suggested.size || !declared.isSubsetOf(suggested)) {
        architecture.drift.push({file,declared:[...declared],suggested:[...suggested]});
      }
    }
  }
  return {architecture,ownership,suggestions};
}
