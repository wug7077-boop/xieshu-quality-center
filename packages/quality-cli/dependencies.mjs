import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { posix } from 'node:path';

export const kinds = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
export const packageName = /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/;
const version = /^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const rangePart = /^(?:[~^]|[<>]=?|=)?v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

export function declaration(value) {
  if (typeof value !== 'string') return null;
  const tokens = value.trim().split(/\s+/);
  return tokens.every(item => rangePart.test(item) || ['||', '-', '>=', '<=', '<', '>', '='].includes(item)) &&
    tokens.some(item => rangePart.test(item)) ? tokens.join(' ') : null;
}

export function lockedVersion(lock, dir, name) {
  // npm may place a workspace's own version closer than the hoisted root dependency.
  while (true) {
    const row = lock?.packages?.[posix.join(dir, 'node_modules', name)];
    if (row || !dir) {
      const entry = row ?? (!lock?.packages ? lock?.dependencies?.[name] : null);
      return !entry?.link && typeof entry?.version === 'string' && version.test(entry.version)
        ? entry.version : null;
    }
    const parent = posix.dirname(dir);
    dir = parent === '.' ? '' : parent;
  }
}

export function readDependencies(root, repository, headSha) {
  if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      typeof headSha !== 'string' || !/^[a-f0-9]{40}$/.test(headSha)) throw new Error('仓库或提交标识无效');
  const cwd = realpathSync(root);
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    env: {PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull},
  });
  const origin = git('config', '--get', 'remote.origin.url').trim().replace(/\.git$/, '');
  if (!['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].some(prefix => prefix + repository === origin) ||
      git('rev-parse', '--show-toplevel').trim() !== cwd ||
      git('rev-parse', '--verify', headSha + '^{commit}').trim() !== headSha) {
    throw new Error('依赖来源与仓库或提交不匹配');
  }

  // Enumerate regular Git blobs only, without inspecting installed modules or the working tree.
  const files = new Map();
  for (const row of git('ls-tree', '-rz', headSha).split('\0')) {
    const match = row.match(/^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/);
    if (match) files.set(match[2], match[1]);
  }
  const read = file => files.has(file) ? git('cat-file', 'blob', files.get(file)) : null;
  return npmDependencies(files,read);
}

export function npmDependencies(files, read) {
  const manifest = file => {
    if (!files.has(file)) return null;
    try {
      return JSON.parse(read(file));
    } catch {
      throw new Error('无法读取依赖清单或锁文件');
    }
  };
  const main = manifest('package.json');
  const globs = main?.workspaces?.packages ?? main?.workspaces ?? [];
  const entries = main ? [{source: 'package.json', pkg: main, dir: '', workspace: true}] : [];
  for (const source of files.keys()) {
    if (!/^(?:[@\w-][\w.-]*\/)+package\.json$/.test(source) || source.includes('node_modules/')) continue;
    const dir = posix.dirname(source);
    const workspace = globs.reduce((selected, pattern) => {
      const include = !pattern.startsWith('!');
      const glob = pattern.replace(/^!/, '').replace(/^\.\//, '').replace(/\/$/, '');
      return posix.matchesGlob(dir, glob) ? include : selected;
    }, false);
    // Some projects publish packages/* independently with separate lockfiles.
    if (workspace || (!globs.length && /^packages\/[^/]+$/.test(dir)) || (!main && !dir.includes('/'))) {
      entries.push({source, pkg: manifest(source), dir, workspace});
    }
  }
  const local = new Set(entries.map(entry => entry.pkg.name));
  const shared = manifest('package-lock.json');
  const rows = [];
  for (const {source, pkg, dir, workspace} of entries) {
    const lock = workspace ? shared : manifest(dir + '/package-lock.json');
    for (const kind of kinds) {
      for (const [name, spec] of Object.entries(pkg[kind] ?? {})) {
        if (!packageName.test(name) || local.has(name)) continue;
        rows.push({name, version: lockedVersion(lock, workspace ? dir : '', name), declared: declaration(spec),
          kind, source, componentIds:[]});
      }
    }
  }
  return rows;
}

export function mergeDependencies(found, declared = [], adapter) {
  // A manifest supplies consumer links. A dynamic observation takes precedence
  // over a stale pinned version in the mapping.
  const rows = [...found], unresolvedDependencies = [];
  for (const item of declared) {
    const index = rows.findIndex(row => (row.ecosystem ?? 'npm') === (item.ecosystem ?? 'npm') &&
      row.source === item.source && row.name === item.name && (row.kind === item.kind || row.ecosystem === 'pypi'));
    const collectedSource = (adapter !== 'node' && item.ecosystem === 'pypi' && item.source === 'requirements.txt') ||
      (adapter !== 'python' && (item.ecosystem ?? 'npm') === 'npm');
    if (index >= 0) rows[index] = {...item, version: rows[index].version, declared: rows[index].declared};
    else if (collectedSource) unresolvedDependencies.push(item);
    else rows.push(item);
  }
  return {dependencies: rows, unresolvedDependencies};
}
