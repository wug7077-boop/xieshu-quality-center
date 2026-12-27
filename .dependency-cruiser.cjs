const fs = require('node:fs');
const path = require('node:path');

const ioModules = '^(?:node:)?(fs|child_process|worker_threads|http|http2|https|net|tls|dns|dgram|cluster|readline|tty|inspector|sqlite|process|module|os)(/|$)';
const npmRoot = '(?:^|(?:^|/)node_modules/)';
const dshPackages = `${npmRoot}(@deepseek-ai/|@cordisjs/|cordis(/|$))`;
const runtimeConditions = ['import', 'require', 'node', 'default'];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, char => (char === '$' ? '[$]' : `\\${char}`));
}

function collectExportTargets(value, targets = []) {
  if (typeof value === 'string') targets.push(value);
  else if (Array.isArray(value)) for (const item of value) collectExportTargets(item, targets);
  else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (!key.startsWith('.') && !runtimeConditions.includes(key)) continue;
      collectExportTargets(entry, targets);
    }
  }
  return targets;
}

function exportTargetToPattern(pkgDirName, target) {
  if (!target.startsWith('./')) return null;
  const normalized = path.posix.normalize(target.slice(2));
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized.startsWith('/')) return null;
  const fullPath = `packages/${pkgDirName}/${normalized}`;
  return `^${fullPath.split('*').map(escapeRegExp).join('.+')}$`;
}

function workspaceExportPatterns(rootDir = process.cwd()) {
  const packagesDir = path.join(rootDir, 'packages');
  if (!fs.existsSync(packagesDir)) return [];
  const patterns = [];
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgJsonPath = path.join(packagesDir, entry.name, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    for (const target of collectExportTargets(pkg.exports)) {
      const pattern = exportTargetToPattern(entry.name, target);
      if (pattern) patterns.push(pattern);
    }
  }
  return patterns;
}

module.exports = {
  forbidden: [
    {
      name: 'quality-contract-independent',
      severity: 'error',
      comment: '契约只依赖标准库，必须能单独打包并在宿主和执行器之外校验。',
      from: { path: '^packages/quality-contract/' },
      to: { reachable: true, path: ['^packages/(?!quality-contract/)', '^(?:bin|examples|test|scripts)/', '(^|/)node_modules/'] },
    },
    {
      name: 'quality-contract-no-io',
      severity: 'error',
      comment: '只有契约包的命令行入口可以读取文件，数据校验不能访问环境、网络或启动进程。',
      from: { path: '^packages/quality-contract/(?!cli\\.mjs$)' },
      to: { reachable: true, path: ioModules },
    },
    {
      name: 'standalone-no-host-or-project',
      severity: 'error',
      comment: '独立发行包不加载宿主框架、业务样例和测试代码。',
      from: { path: '^packages/quality-(?:cli|center|runtime|contract)/' },
      to: { reachable: true, path: ['^packages/quality-dsh/', '^(?:examples|test)/', dshPackages] },
    },
    {
      name: 'quality-runtime-pure',
      severity: 'error',
      comment: '@quality-center/runtime 仅承载纯运行时契约与文件原语，不得依赖 DSH/Cordis 或其他 workspace 包。',
      from: { path: '^packages/quality-runtime/' },
      to: { reachable: true, path: ['^bin/', '^packages/(?!quality-runtime/)', dshPackages] },
    },
    {
      name: 'browser-client-boundary',
      severity: 'error',
      comment: '浏览器客户端不得导入服务端模块、CLI 或 Node IO。',
      from: { path: '^packages/quality-center/client/' },
      to: { reachable: true, path: ['^packages/quality-center/src/', '^packages/quality-contract/(?!browser\\.js$)', '^packages/quality-cli/', '^packages/quality-runtime/', '^bin/', ioModules] },
    },
    {
      name: 'quality-center-no-cli',
      severity: 'error',
      comment: '只读工作台插件不得依赖 CLI 执行器包。',
      from: { path: '^packages/quality-center/' },
      to: { reachable: true, path: ['^packages/quality-cli/', '^bin/'] },
    },
    {
      name: 'workspace-package-exports-only',
      severity: 'error',
      comment: '跨包引用只能通过 package.json#exports 公开入口。',
      from: { path: '^(?:packages/([^/]+)/|(?!packages/))' },
      to: {
        path: '^packages/[^/]+/',
        pathNot: ['^packages/$1/', ...workspaceExportPatterns()],
      },
    },
    {
      name: 'no-unresolved-imports',
      severity: 'error',
      comment: '所有静态导入必须可解析并符合 exports 声明。',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: '(^|/)node_modules/' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: runtimeConditions,
    },
  },
};
