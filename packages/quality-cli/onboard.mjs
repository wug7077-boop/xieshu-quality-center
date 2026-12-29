import {catalogPath} from './paths.mjs';
import {lstat,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {repositoryId,validateCatalog,catalogDigest as digest} from '@quality-center/contract';
import {getQualityHost,requireQualityHost} from '@quality-center/runtime/host';
import {checkoutRepository} from './checkout.mjs';

const pathValue = value => typeof value === 'string' && value.trim() && !value.includes('\0');
export async function catalogDigest(catalog,repository) {
  const bytes=await readFile(catalog);
  const data=JSON.parse(bytes);
  validateCatalog(data);
  if (data.repository!==repository) throw new Error('项目身份不符');
  return digest(bytes);
}

function allowedProject(p, selfCollector) {
  if (!repositoryId(p?.repository) || p.repository.startsWith('local/')) return false;
  if (p.collector !== undefined) {
    return Boolean(selfCollector) && p.collector===selfCollector.id &&
      p.repository===selfCollector.repository && Object.keys(p).length===2;
  }
  return pathValue(p.root) && (p.catalog===undefined || pathValue(p.catalog)) &&
    (p.observations===undefined || (p.catalog && pathValue(p.observations))) &&
    (p.report===undefined || (p.catalog && !p.observations && pathValue(p.report))) &&
    Object.keys(p).every(k=>['repository','root','catalog','observations','report'].includes(k));
}

async function settings(config, registry, host) {
  if (config === undefined && registry) return [];
  const data = JSON.parse(await readFile(config,'utf8'));
  const projects = data?.projects;
  const selfCollector = getQualityHost(host)?.selfCollector;
  if (data?.schemaVersion !== 1 || Object.keys(data).some(k=>!['schemaVersion','projects'].includes(k)) || !Array.isArray(projects) || (!projects.length && !registry) || projects.length>100 ||
    !projects.every(p => allowedProject(p, selfCollector)) ||
    new Set(projects.map(p=>p.repository.toLowerCase())).size !== projects.length) {
    throw new Error('请配置不重复的 GitHub 项目、检出路径和可选清单，不接受项目命令');
  }
  return projects.map(({repository,root,catalog,observations,collector,report})=>collector ?
    {repository,root:selfCollector.root,collector} : {repository,root:resolve(dirname(config),root),
    ...(report && {report:resolve(dirname(config),report)}),
    catalog:catalog && resolve(dirname(config),catalog),observations:observations && resolve(dirname(config),observations)});
}

// The operator's registry can restrict a local allowlist, never expand execution rights.
function activeProjects(registry, host) {
  const listActiveProjects = requireQualityHost(host, 'listActiveProjects', '读取受管项目名册需要配置宿主适配器');
  const active = listActiveProjects(registry);
  if (!Array.isArray(active) || active.length>100 || active.some(repo=>!repositoryId(repo) || repo.startsWith('local/')) ||
      new Set(active.map(repo=>repo.toLowerCase())).size!==active.length) {
    throw new Error('受管项目名册不可用或超出 100 个活跃项目，请核对登记库');
  }
  return active;
}

export async function targets({config,registry,host}) {
  if (registry!==undefined && !pathValue(registry)) throw new Error('请指定受管项目名册');
  const rows=await settings(config,registry,host);
  if (!registry) return rows;
  const map=new Map(rows.map(p=>[p.repository,p]));
  const active=activeProjects(registry,host);
  return [...active.map(repository=>map.get(repository) ?? {repository,status:'unconfigured'}),
    ...rows.filter(p=>!active.includes(p.repository)).map(({repository})=>({repository,status:'inactive'}))];
}

async function candidates(workspace,allowed) {
  const matches=new Map();
  if (!workspace) return matches;
  const base=await realpath(workspace);
  for (const entry of await readdir(base,{withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const root=join(base,entry.name);
    try {
      const git=await lstat(join(root,'.git'));
      if (!git.isDirectory() && !git.isFile()) continue;
      const repository=checkoutRepository(root);
      if (!allowed.has(repository)) continue;
      const list=matches.get(repository) ?? [];
      list.push(root);
      matches.set(repository,list);
    } catch { /* Unrelated or unreadable checkouts are not candidates. */ }
  }
  return matches;
}

export async function onboard(options) {
  if (!options.registry || !options.output) throw new Error('请指定 --registry 和新建的 --output 配置路径');
  const rows=await targets(options);
  const found=await candidates(options.workspace,new Set(rows.filter(p=>!p.root).map(p=>p.repository)));
  const draft=[], projects=[];
  for (const {repository,root,catalog,observations,collector,status,report} of rows) {
    if (status==='inactive') { projects.push({repository,status}); continue; }
    const paths=root ? [root] : found.get(repository) ?? [];
    if (paths.length!==1) {
      projects.push({repository,status:paths.length?'ambiguous':'unconfigured'});
      continue;
    }
    try {
      const path=await realpath(paths[0]);
      if (checkoutRepository(path)!==repository) throw new Error();
      if (collector) {
        draft.push({repository,collector});
        projects.push({repository,status:'configured',collector});
        continue;
      }
      draft.push({repository,root:path,catalog,observations,report});
      const hint=await lstat(catalogPath(path)).then(s=>s.isFile(),()=>false);
      const verified=catalog && await catalogDigest(catalog,repository).catch(()=>null);
      const state=!catalog?'observe-only':verified?'configured':'catalog-invalid';
      projects.push({repository,status:state,catalogCandidate:hint});
    } catch {
      projects.push({repository,status:'unavailable'});
    }
  }
  await writeFile(options.output,JSON.stringify({schemaVersion:1,projects:draft},null,2)+'\n',{flag:'wx',mode:0o600});
  return {projects,needsReview:!projects.length || projects.some(p=>p.status!=='configured')};
}
