import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
function install(t, packages) {
  const cwd = mkdtempSync(join(tmpdir(), 'quality-export-'));
  t.after(() => rmSync(cwd, {recursive:true,force:true}));
  const npm = (dir, ...args) => execFileSync('npm', [...args, '--ignore-scripts','--offline','--no-audit','--no-fund'],
    {cwd:dir, encoding:'utf8', env:{...process.env, npm_config_update_notifier:'false'}});
  const archives = packages.map(name => {
    const [pkg] = JSON.parse(npm(root, 'pack', './packages/' + name, '--json', '--pack-destination', cwd));
    return join(cwd, pkg.filename);
  });
  // Reuse the two pinned external packages from npm ci without needing registry metadata.
  const external = packages.includes('quality-cli')
    ? ['typescript','yaml'].map(name => join(root,'node_modules',name)) : [];
  npm(cwd, 'install', '--prefix', cwd, '--install-links', '--no-save', ...archives, ...external);
  const run = (program, ...args) => execFileSync(program, args, {cwd, encoding:'utf8', env:{PATH:process.env.PATH}});
  return {cwd,run};
}

test('只安装契约 tarball 就能校验随包样例、加载 Schema 和跨语言接口', t => {
  const {cwd, run} = install(t, ['quality-contract']);
  const folder = join(cwd,'node_modules/@quality-center/contract');
  const metadata = JSON.parse(readFileSync(join(folder,'package.json')));
  assert.deepEqual(Object.keys({...metadata.dependencies,...metadata.peerDependencies,...metadata.optionalDependencies}), []);
  const result = run('./node_modules/.bin/quality-contract', 'validate',
    '--catalog', join(folder,'examples/catalog.json'), '--report', join(folder,'examples/project-report.json'));
  assert.equal(JSON.parse(result).catalogMatched,true);
  assert.equal(run(process.execPath, '--input-type=module', '-e', `
    import { validateReport } from '@quality-center/contract';
    import schema from '@quality-center/contract/schemas/v1/project-report.json' with {type:'json'};
    console.log(typeof validateReport, schema.properties.schemaVersion.const);
  `).trim(),'function 1');
});

test('发行包在无宿主环境安装和运行，默认目录可导入、生成离线页并查询外部报告', t => {
  const {cwd, run} = install(t, ['quality-contract', 'quality-runtime', 'quality-center', 'quality-cli']);
  const cli = (...args) => run('./node_modules/.bin/quality-center', ...args);
  const version = JSON.parse(cli('--version'));
  assert.equal(version.tool, 'quality-center');
  assert.equal(version.schemaVersion, 1);
  assert.match(cli('--help'), /quality-center validate/);
  const example = 'node_modules/@quality-center/contract/examples/project-report.json';
  assert.equal(JSON.parse(cli('validate', '--report', example)).valid, true);
  cli('publish', '--report', example, '--offline');
  assert.equal(JSON.parse(cli('impact','--report',example)).repository, 'demo/temperature');
  const overview = JSON.parse(cli('overview', '--kind', 'all'));
  assert.equal(overview.projects[0].repository, 'demo/temperature');
  assert.equal(overview.projects[0].cases, 1);
  const html = readFileSync(join(cwd, '.quality-center/reports/index.html'),'utf8');
  assert.match(html,/demo\/temperature/);
  assert.doesNotMatch(html, /src="quality.js"|href="quality.css"/);
  const map = html.match(/<script type="importmap">(.+?)<\/script>/)?.[1];
  assert.ok(map, '单文件工作台应复用各视图共享的监测模块');
  const {imports} = JSON.parse(map);
  assert.ok(html.includes('--dsw-alias-bg-base') && html.includes('.wb-hero-grid'));
  assert.ok(html.includes('id="theme-toggle"'));
  assert.ok(imports['quality/workbench-theme.js']);
  assert.ok(imports['quality/projection.js'] && imports['quality/governance.js']);
  for (const url of Object.values(imports)) {
    assert.match(url,/^data:text\/javascript;base64,/);
    const source = Buffer.from(url.split(',')[1],'base64').toString();
    assert.doesNotMatch(source,/data:text\/javascript;base64,/);
    for (const [,name] of source.matchAll(/from\s+['"](quality\/[^'"]+)['"]/g)) assert.ok(imports[name],name);
  }
  run(process.execPath, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { getQualityHost } from '@quality-center/runtime/host';
    import { readQualityRecords } from '@quality-center/workbench/records';
    assert.equal(getQualityHost(), null);
    assert.equal((await readQualityRecords('.quality-center/reports')).snapshots.length, 1);
    for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-host-webserver']) {
      assert.throws(() => import.meta.resolve(name), {code:'ERR_MODULE_NOT_FOUND'});
    }
  `);
});

test('独立 HTTP 工作台只绑定本机，拒绝外部来源并能回读刚导入的记录', async t => {
  const { startQualityServer, createQualityHandler } = await import('@quality-center/workbench');
  const dir = mkdtempSync(join(tmpdir(), 'quality-http-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  for (const origin of ['https://external.example', 'http://0.0.0.0', 'http://localhost/private']) {
    assert.throws(() => createQualityHandler({origin,directory:dir}));
  }
  for (const path of ['//external.example','/../settings','/path?query','/bad"href']) {
    assert.throws(() => createQualityHandler({origin:'http://localhost',directory:dir,links:{issues:path}}));
  }
  const service = await startQualityServer({directory:dir});
  t.after(() => service.close());
  assert.match(service.url, /^http:\/\/127\.0\.0\.1:\d+\/quality\/$/);
  const api = service.url + 'api/records';
  assert.equal((await fetch(api, {method:'POST'})).status,405);
  assert.equal((await fetch(api, {headers:{Origin:'http://external.example'}})).status,403);
  assert.equal((await (await fetch(api)).json()).snapshots.length,0);
  const html = await (await fetch(service.url)).text();
  assert.match(html,/测试中心/);
  assert.match(html,/rel="icon" href="quality.svg"/);
  assert.equal((await fetch(service.url + 'quality.svg')).status,200);
  assert.doesNotMatch(html,/data-issues-url=/);
  const js = await (await fetch(service.url + 'contract.js')).text();
  assert.match(js,/export const schemaVersion = 1/);
  assert.doesNotMatch(js, /@quality-center|["']node:/);
  execFileSync(process.execPath, ['bin/quality-center.mjs','publish','--report','packages/quality-contract/examples/project-report.json',
    '--directory',dir], {cwd:root});
  assert.equal((await (await fetch(api)).json()).snapshots[0].catalog.repository,'demo/temperature');
});

test('独立 MCP 可以按轮次查询跨语言报告，不开放写入或动态切换目录', t => {
  const cwd = mkdtempSync(join(tmpdir(),'quality-stdio-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const cli = join(root,'bin/quality-center.mjs');
  const example = join(root,'packages/quality-contract/examples');
  execFileSync(process.execPath,[cli,'publish','--report',join(example,'project-report.json'),
    '--catalog',join(example,'catalog.json')],{cwd});
  const call=(name,args={})=>({method:'tools/call',params:{name,arguments:args}});
  const requests=[
    {method:'initialize',params:{protocolVersion:'2025-06-18'}},
    {method:'tools/list'},
    call('quality_projects',{kind:'all'}),
    call('quality_component',{repository:'demo/temperature',component:'alarm',runId:'sample-1'}),
    call('quality_projects',{directory:'/other'}),
    call('quality_publish'),
  ];
  const input=requests.map((request,id)=>JSON.stringify({jsonrpc:'2.0',id,...request})).join('\n')+'\n';
  const output=execFileSync(process.execPath,[cli,'mcp'],{cwd,input,encoding:'utf8'});
  const replies=output.trim().split('\n').map(line=>JSON.parse(line).result);
  assert.equal(replies[0].serverInfo.name,'quality-center');
  assert.ok(replies[1].tools.every(row=>row.annotations.readOnlyHint));
  assert.equal(replies[2].structuredContent.projects[0].repository,'demo/temperature');
  assert.equal(replies[3].structuredContent.runId,'sample-1');
  assert.equal(replies[4].isError,true);
  assert.equal(replies[5].isError,true);
});
