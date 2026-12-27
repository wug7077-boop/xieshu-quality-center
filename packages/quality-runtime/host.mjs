// Explicit host bridge contract for optional platform integrations.
// Generic Testing Center code depends only on this port, never on host internals.

import { AsyncLocalStorage } from 'node:async_hooks';

const functionCapabilities = [
  'defaultRegistryPath',
  'listActiveProjects',
  'getProject',
  'readRegisteredBranches',
  'readRemediationRun',
  'readWorkSnapshot',
  'readIssue',
  'assertIssueApproved',
  'dispatchRemediation',
];

const selfCollectorMethods = ['releaseManifest', 'selfReceipt', 'selfInputs', 'collectSelf'];

function validateSelfCollector(collector) {
  if (collector === undefined || collector === null) return undefined;
  if (typeof collector !== 'object' || Array.isArray(collector)) {
    throw new Error('宿主自采适配器格式无效');
  }
  if (typeof collector.id !== 'string' || !collector.id.trim() ||
      typeof collector.repository !== 'string' || !collector.repository.trim() ||
      typeof collector.root !== 'string' || !collector.root.trim()) {
    throw new Error('宿主自采适配器缺少 id、repository 或 root');
  }
  if (collector.cliPath !== undefined && (typeof collector.cliPath !== 'string' || !collector.cliPath.trim())) {
    throw new Error('宿主自采适配器 cliPath 无效');
  }
  for (const method of selfCollectorMethods) {
    if (typeof collector[method] !== 'function') {
      throw new Error('宿主自采适配器缺少方法 ' + method);
    }
  }
  return Object.freeze({
    id: collector.id,
    repository: collector.repository,
    root: collector.root,
    ...(collector.cliPath !== undefined && { cliPath: collector.cliPath }),
    releaseManifest: collector.releaseManifest,
    selfReceipt: collector.selfReceipt,
    selfInputs: collector.selfInputs,
    collectSelf: collector.collectSelf,
  });
}

export function validateQualityHost(adapter) {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) {
    throw new Error('测试中心宿主适配器须为对象');
  }
  const normalized = {};
  if (adapter.name !== undefined) {
    if (typeof adapter.name !== 'string' || !adapter.name.trim()) {
      throw new Error('测试中心宿主适配器名称无效');
    }
    normalized.name = adapter.name;
  }
  for (const capability of functionCapabilities) {
    if (adapter[capability] === undefined) continue;
    if (typeof adapter[capability] !== 'function') {
      throw new Error('测试中心宿主适配器能力 ' + capability + ' 须为函数');
    }
    normalized[capability] = adapter[capability];
  }
  const selfCollector = validateSelfCollector(adapter.selfCollector);
  if (selfCollector) normalized.selfCollector = selfCollector;
  return Object.freeze(normalized);
}

// Registration supplies a process default. Scoped overrides, including an
// explicit null, must never change the default for a concurrent request.
const scopedHost = new AsyncLocalStorage();
let activeHost = null;

export function registerQualityHost(adapter) {
  const previous = activeHost;
  activeHost = adapter == null ? null : validateQualityHost(adapter);
  return previous;
}

export function getQualityHost(override) {
  if (override !== undefined) return override == null ? null : validateQualityHost(override);
  const scoped = scopedHost.getStore();
  return scoped === undefined ? activeHost : scoped;
}

export function requireQualityHost(override, capability, message) {
  const host = getQualityHost(override);
  const value = host?.[capability];
  if (value === undefined || value === null) {
    throw new Error(message ?? `未配置支持 ${capability} 的测试中心宿主适配器`);
  }
  return value;
}

export async function withQualityHost(adapter, fn) {
  return scopedHost.run(adapter == null ? null : validateQualityHost(adapter), fn);
}
