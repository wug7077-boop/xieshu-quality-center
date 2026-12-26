import { readFile } from 'node:fs/promises';

// Standalone shell implementation that shares the Cordis host registry with any
// workbench-shell mounted in the same process via global Symbol-keyed WeakMaps.
const MOUNTED_KEY = Symbol.for('xieshu.workbench.navigation.mounted');
const RENDERER_KEY = Symbol.for('xieshu.workbench.navigation.renderer');
const DESCRIPTORS = Symbol.for('xieshu.workbench.navigation.descriptors');
const HOST_RENDER = Symbol.for('xieshu.workbench.navigation.hostRender');

const mounted = (globalThis[MOUNTED_KEY] ??= new WeakMap());
const renderers = (globalThis[RENDERER_KEY] ??= new WeakMap());

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HREF_RE = /^\/[^\s"'<>]+$/;
const escapeHtml = value => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

function normalizeDescriptor(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('动态导航项须为对象');
  }
  const { key, href, label, path = '', section = '质量与治理', integratedSection, dailyLabel, parent, before } = item;
  if (typeof key !== 'string' || !KEY_RE.test(key)) throw new Error('无效的动态导航标识');
  if (typeof href !== 'string' || !HREF_RE.test(href)) throw new Error('动态导航 href 须为合法站内路径');
  if (typeof label !== 'string' || !label.trim()) throw new Error('动态导航缺少有效名称');
  return {
    key,
    descriptor: Object.freeze({
      key,
      href,
      label: label.trim(),
      path,
      section,
      integratedSection: integratedSection ?? section,
      ...(dailyLabel !== undefined && { dailyLabel: dailyLabel.trim() }),
      ...(parent !== undefined && { parent }),
      ...(before !== undefined && { before }),
    }),
  };
}

export function registerNavigation(ctx, ...items) {
  const normalized = items.map(normalizeDescriptor);
  const pages = mounted.get(ctx.root) ?? new Map();
  mounted.set(ctx.root, pages);
  ctx.effect(() => {
    for (const { key, descriptor } of normalized) pages.set(key, descriptor);
    return () => {
      for (const { key, descriptor } of normalized) {
        if (pages.get(key) === descriptor) pages.delete(key);
      }
    };
  });
  return () => {
    const keys = [...pages.keys()];
    const snapshot = new Map();
    for (const key of keys) {
      const desc = pages.get(key);
      if (desc) snapshot.set(key, desc);
    }
    Object.defineProperty(keys, DESCRIPTORS, { value: snapshot, enumerable: false });
    const hostRender = renderers.get(ctx.root)?.render ?? null;
    if (hostRender) Object.defineProperty(keys, HOST_RENDER, { value: hostRender, enumerable: false });
    return keys;
  };
}

export function resolveNavigationHref(available, key) {
  const map = available?.[DESCRIPTORS];
  if (map instanceof Map && map.has(key)) return map.get(key).href;
  return null;
}

export function readShellCss() {
  return readFile(new URL('./shell.css', import.meta.url));
}

export function withNavigation(html, available) {
  if (typeof available?.[HOST_RENDER] === 'function') {
    return available[HOST_RENDER](html, available);
  }
  const marker = /<!-- workbench-navigation:([\w-]+) -->/;
  const current = marker.exec(html)?.[1];
  if (!current) return html;
  const map = available?.[DESCRIPTORS] instanceof Map ? available[DESCRIPTORS] : new Map();
  const mountedList = available.filter(key => map.has(key));
  const home = map.get(current)?.href ?? map.get(mountedList[0])?.href ?? '/';
  const groups = new Map();
  for (const key of mountedList) {
    const desc = map.get(key);
    const section = desc.section ?? '质量与治理';
    if (!groups.has(section)) groups.set(section, []);
    groups.get(section).push(key);
  }
  const items = [...groups.entries()].map(([name, keys]) => {
    const links = keys.map(key => {
      const { href, label, path } = map.get(key);
      return `<a class="wb-item" href="${href}"${current === key ? ' aria-current="page"' : ''} data-page="${key}"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>${escapeHtml(label)}</a>`;
    }).join('');
    return links && name ? `<details class="wb-group" open><summary>${escapeHtml(name)}</summary>${links}</details>` : links;
  }).join('');
  return html.replace(marker,
    `<div class="wb" data-current="${current}" data-mounted="${mountedList.join(' ')}"><aside class="wb-nav"><div class="wb-nav-inner"><a class="wb-brand" href="${home}"><span class="wb-mark" aria-hidden="true">测</span><span><b>测试中心</b><small>质量验证平台</small></span></a><nav id="wb-menu" class="wb-menu" aria-label="工作台导航">${items}</nav></div></aside><div class="wb-main-shell">`)
    .replace('</body>', '</div></div></body>');
}
