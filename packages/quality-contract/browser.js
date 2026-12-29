// Shared v1 vocabulary. This module can also be served directly to a browser.
export const schemaVersion = 1;

// Shared by the CLI and both read-only pages. A template adds guidance, never a command.
export const templates = Object.freeze({
  module: '标明模块职责、源码边界和被依赖方，关联可验证行为。',
  node: '登记 Node.js 版本、测试框架、锁文件和顶层测试选择器。',
  python: '登记 Python 版本、测试框架、依赖声明和测试方法。',
  cli: '按命令登记参数、退出状态和异常回执的验证用例。',
  web: '登记交互入口、依赖的服务接口和浏览器验证范围。',
  api: '登记接口提供方、消费方、版本及兼容性验证。',
  plugin: '登记宿主、配置组合、装配来源及各成员的运行证据。',
  workflow: '标出工作流的恢复、重放和外部回执验证。',
  driver: '标出设备接口、异常断连及恢复行为的验证。',
});

const node = /^tests?\/(?:[\w-]+\/)*[\w.-]+\.test\.[cm]?js$/;
const python = /^tests?\/(?:[\w-]+\/)*(?:test[\w-]*|[\w-]+_test)\.py$/;
export const localSelectorFiles = Object.freeze({node, python, mixed:new RegExp(node.source + '|' + python.source)});

// Only metadata from a help probe may reach the component view. Never forward raw CLI output.
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  !/[\u0000-\u001f\u007f]/.test(value);
const unique = values => [...new Set(values)].sort();
const names = values => Array.isArray(values) && values.every(text) && new Set(values).size === values.length;

export function normalizeObservation(value, repository) {
  if (value?.schemaVersion !== 1 || !text(repository) || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      value.repository !== repository || !Array.isArray(value.interfaces) ||
      !text(value.observedAt) || !Number.isFinite(Date.parse(value.observedAt)) ||
      new Date(value.observedAt).toISOString() !== value.observedAt) {
    throw new Error('接口观测格式、仓库或采集时间不匹配');
  }
  const seen = new Set();
  const interfaces = value.interfaces.map(item => {
    const {id, componentIds, dependency, version, available, flags, required, usage, helpDigest} = item ?? {};
    if (!text(id) || seen.has(id) || !names(componentIds) || !componentIds.length ||
        !componentIds.every(name => /^[\w.-]+$/.test(name)) ||
        (dependency !== undefined && !text(dependency)) ||
        typeof available !== 'boolean' || !names(flags) || !names(required) ||
        !(version === null || text(version)) ||
        (available ? !version || !text(usage) || !text(helpDigest) || !/^[a-f0-9]{64}$/.test(helpDigest)
          : flags.length !== 0 || usage !== '' || helpDigest !== null)) {
      throw new Error('接口观测字段无效或存在重复接口');
    }
    seen.add(id);
    return {id, componentIds: unique(componentIds), ...(dependency ? {dependency} : {}), version, available, flags: unique(flags),
      required: unique(required), usage, helpDigest};
  });
  return {schemaVersion: 1, repository, observedAt: value.observedAt, interfaces};
}
