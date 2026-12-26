#!/usr/bin/env node
import path from 'node:path';
import { runQualityCli } from '@xieshu-v2/quality-cli';

try {
  await runQualityCli(process.argv.slice(2), {
    defaultCenterDir: path.resolve(process.cwd(), '.xieshu/reports/engineering-quality/center'),
  });
} catch (error) {
  console.error(error.cmd ? '请核对 Git 仓库、提交和检出权限' : error.message);
  process.exitCode = 2;
}
