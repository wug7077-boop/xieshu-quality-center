import { posix } from 'node:path';
import { relativeFile } from '@quality-center/contract';
import { ownerLookup } from '@quality-center/workbench/governance';

// Keep only relative source paths. Bare packages and private URLs are neither
// evidence of ownership nor inputs to a resolver outside the Git inventory.
export function jsImports(ts, file, body) {
  const paths = new Set();
  for (const {fileName} of ts.preProcessFile(body,true,true).importedFiles) {
    if (!/^\.{1,2}\//.test(fileName)) continue;
    const name = posix.join(posix.dirname(file),fileName);
    if (relativeFile(name)) paths.add(name);
  }
  return [...paths];
}

function resolve(file,reference,sources) {
  if (file.endsWith('.py')) {
    const [module,symbol] = reference;
    const dots = module.match(/^\.+/)?.[0].length ?? 0;
    const name = module.slice(dots).replaceAll('.','/');
    const stems = dots ? [posix.join(posix.dirname(file),'../'.repeat(dots-1),name)] : [name,'src/'+name];
    for (const stem of stems) {
      for (const path of symbol ? [posix.join(stem,symbol),stem] : [stem]) {
        for (const suffix of ['.py','/__init__.py']) if (sources.has(path+suffix)) return path+suffix;
      }
    }
    return;
  }
  const paths = [reference,reference.replace(/\.([cm]?)js$/,'.$1ts'),reference.replace(/\.jsx?$/,'.tsx')];
  for (const ext of ['.ts','.tsx','.js','.jsx','.mjs','.cjs','.mts','.cts']) {
    paths.push(reference+ext,reference+'/index'+ext);
  }
  return paths.find(p=>sources.has(p));
}

// Project the facts again on every scan. An added target or a changed module
// boundary can change a relation even when the importing file is untouched.
export function importSuggestions(sources, tests, components, facts) {
  const files = new Set(sources), owners = new Map(), lookup = ownerLookup(components);
  for (const file of sources) {
    const matches = lookup(file);
    if (matches.size === 1) owners.set(file,matches.values().next().value);
  }
  function targets(file) {
    const ids = new Set();
    for (const ref of facts.get(file)?.value?.imports ?? []) {
      const owner = owners.get(resolve(file,ref,files));
      if (owner) ids.add(owner);
    }
    return [...ids].sort();
  }
  const edges = new Map();
  for (const [file,from] of owners) {
    for (const to of targets(file)) if (from !== to) edges.set(from + '/' + to,{from,to});
  }
  return {components:[...edges.values()],
    tests:tests.map(file=>({file,componentIds:targets(file)})).filter(row=>row.componentIds.length)};
}
