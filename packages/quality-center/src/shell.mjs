import { readFile } from 'node:fs/promises';
import { esc, localLink } from '../client/portfolio.js';

const labels = new Map([
  ['governance', '项目治理'], ['orchestration', '编排看板'], ['issues', '工单'],
  ['approvals', '审批'], ['deliveries', '交付记录'],
]);

export function navigationFor(entry, links = {}) {
  if (!links || typeof links !== 'object' || Array.isArray(links)) throw new Error('工作台链接格式错误');
  const pages = new Map([[entry.key,entry]]);
  for (const [key, href] of Object.entries(links)) {
    if (!labels.has(key) || !localLink(href)) throw new Error('工作台链接须为已知入口的站内路径');
    pages.set(key, {key, href, label:labels.get(key)});
  }
  return () => pages;
}

// Only these two package modules are browser entries in both delivery modes.
export const browserModules = new Map([
  ['contract.js', import.meta.resolve('@quality-center/contract/browser')],
  ['workbench-theme.js', import.meta.resolve('@wgq/workbench-ui/theme')],
]);

export async function readShellCss() {
  const sheets = [
    new URL(import.meta.resolve('@wgq/workbench-ui/tokens.css')),
    new URL(import.meta.resolve('@wgq/workbench-ui/workbench.css')),
    new URL('./shell.css', import.meta.url),
  ];
  return (await Promise.all(sheets.map(url => readFile(url, 'utf8')))).join('\n');
}

export function withNavigation(html, pages) {
  const marker = /<!-- workbench-navigation:([\w-]+) -->/;
  const current = marker.exec(html)?.[1];
  const home = pages.get(current);
  if (!home) return html;
  const items = [...pages.values()].filter(page => page.key !== current).map(({key, href, label}) =>
    '<a href="' + esc(href) + '" data-page="' + esc(key) + '">' + esc(label) + '</a>'
  ).join('');
  return html.replace('href="#overview"', 'href="' + esc(home.href) + '" aria-current="page"')
    .replace(marker, items ? '<nav class="host-links" aria-label="工作台导航">' + items + '</nav>' : '');
}
