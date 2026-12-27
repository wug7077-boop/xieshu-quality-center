import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { readServiceStatus } from '@quality-center/runtime/status';
import { navigationFor } from './shell.mjs';
import { createHandler, mount } from './http.mjs';
import { readMonitor, readQualityRecords } from './records.mjs';

export { mount };
export const navigationEntry = Object.freeze({
  key: 'quality',
  href: mount + '/',
  label: '测试中心',
  path: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/>',
  section: '质量与治理',
});

// Hosts supply trusted configuration explicitly. No global navigation state or
// runtime dependency on a particular web server is required.
export function createQualityHandler({origin, directory, links}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('测试中心需要绝对报告目录');
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('测试中心需要本机回环地址');
  }
  const navigation = navigationFor(navigationEntry, links);
  return createHandler(origin, () => readQualityRecords(directory), navigation,
    async () => ({service:await readServiceStatus(directory), monitor:await readMonitor(directory)}));
}

// The OS chooses an unused loopback port by default. Bind first so Host and
// Origin checks always use the actual port, including when the caller passes 0.
export async function startQualityServer({directory, port = 0, links} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口应为 0 到 65535 之间的整数');
  const server = createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    server.on('request', createQualityHandler({origin, directory, links}));
    return {
      url: origin + mount + '/',
      close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
