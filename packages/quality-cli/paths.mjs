import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const folder = '.quality-center';
export const catalogPath = root => join(root, folder, 'project.json');
export const defaultCenter = () => resolve(folder, 'reports');

export function ensureCatalogDirectory(root) {
  const dir = join(root, folder);
  if (!existsSync(dir)) mkdirSync(dir);
  if (!lstatSync(dir).isDirectory()) throw new Error('默认配置目录不能是符号链接或文件');
}
