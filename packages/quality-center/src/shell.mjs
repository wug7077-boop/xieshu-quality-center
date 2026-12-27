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

export function readShellCss() {
  return readFile(new URL('./shell.css', import.meta.url));
}

export function withNavigation(html, pages) {
  const marker = /<!-- workbench-navigation:([\w-]+) -->/;
  const current = marker.exec(html)?.[1];
  const home = pages.get(current);
  if (!home) return html;
  const items = [...pages.values()].map(({key, href, label, path = ''}) =>
    '<a class="wb-item" href="' + esc(href) + '"' + (current === key ? ' aria-current="page"' : '') +
    ' data-page="' + key + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + path + '</svg>' + esc(label) + '</a>'
  ).join('');
  return html.replace(marker, '<div class="wb" data-current="' + current + '" data-mounted="' + [...pages.keys()].join(' ') +
    '"><aside class="wb-nav"><div class="wb-nav-inner"><a class="wb-brand" href="' + esc(home.href) +
    '"><span class="wb-mark" aria-hidden="true">测</span><span><b>测试中心</b><small>质量验证平台</small></span></a>' +
    '<nav id="wb-menu" class="wb-menu" aria-label="工作台导航"><details class="wb-group" open><summary>' + esc(home.section) +
    '</summary>' + items + '</details></nav></div></aside><div class="wb-main-shell">')
    .replace('</body>', '</div></div></body>');
}
