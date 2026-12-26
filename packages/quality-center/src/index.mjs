import path from 'node:path';
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver';
import { registerNavigation } from './shell.mjs';
import { createHandler, mount } from './http.mjs';
import { readServiceStatus } from '@xieshu-v2/quality-runtime/status';
import { readMonitor, readQualityRecords } from './records.mjs';

export const name = 'xieshu-v2-quality-center';
export const inject = ['webServer'];

export const navigationEntry = Object.freeze({
  key: 'quality',
  href: mount + '/',
  label: '测试中心',
  path: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/>',
  section: '质量与治理',
  integratedSection: '项目与质量',
  before: 'repo-governance',
});

export function apply(ctx, { directory }) {
  const host = ctx.webServer;
  if (!isLoopbackHost(host.host)) throw new Error('测试中心需要本机回环地址');
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('测试中心需要绝对报告目录');
  const navigation = registerNavigation(ctx, navigationEntry);
  const handler = createHandler(host.getOrigin(), () => readQualityRecords(directory), navigation,
    async () => ({service:await readServiceStatus(directory),monitor:await readMonitor(directory)}));
  ctx.effect(() => host.register({ kind: 'prefix', path: mount, handler }));
}
