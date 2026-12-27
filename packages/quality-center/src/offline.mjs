import {readFile} from 'node:fs/promises';
import {browserModules,readShellCss} from './shell.mjs';

// Keep the offline entry point and its browser assets in the same package.
const asset = name => readFile(new URL('../client/' + name, import.meta.url), 'utf8');

export async function renderOffline(records) {
  // Data URLs have no base for relative imports. Use a single local import map
  // so shared dependencies are encoded once, including on file:// pages.
  const names = [...browserModules.keys(),'interfaces.js','projection.js','impact.js','governance.js','portfolio.js',
    'remediation-plan.js','remediation-ui.js','issue-tracking.js','issue-tracking-ui.js','tree.js'];
  const link = source => source.replace(/(from\s+['"])\.\/([\w-]+\.js)(?=['"])/g,(_,prefix,name)=>{
    if (!names.includes(name)) throw new Error('离线工作台缺少模块 ' + name);
    return prefix + 'quality/' + name;
  });
  const imports = Object.fromEntries(await Promise.all(names.map(async name=>{
    const url = browserModules.get(name);
    const source = url ? await readFile(new URL(url), 'utf8') : await asset(name);
    return ['quality/' + name, 'data:text/javascript;base64,' + Buffer.from(link(source)).toString('base64')];
  })));
  const script = link(await asset('quality.js'));
  const payload = {...records, generatedAt: records.generatedAt ?? new Date().toISOString()};
  const data = JSON.stringify(payload).replaceAll('<', '\\u003c');
  return (await asset('index.html'))
    .replace('href="quality.svg"', 'href="data:image/svg+xml;base64,' + Buffer.from(await asset('quality.svg')).toString('base64') + '"')
    .replace('<link rel="stylesheet" href="shell.css">', '<style>' + await readShellCss() + '</style>')
    .replace('<link rel="stylesheet" href="quality.css">', '<style>' + await asset('quality.css') + '</style>')
    .replace('<script type="module" src="quality.js"></script>', () =>
      '<script type="application/json" id="quality-snapshots">' + data + '</script>\n' +
      '<script type="importmap">' + JSON.stringify({imports}) + '</script>\n' +
      '<script type="module">' + script + '</script>');
}
