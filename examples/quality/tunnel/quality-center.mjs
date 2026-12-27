import { runQualityCli } from '@quality-center/cli';
import { withEvidenceAdapter } from '@quality-center/workbench/evidence';
import { tunnelEvidence } from './evidence.mjs';

try {
  await withEvidenceAdapter(tunnelEvidence, () => runQualityCli(process.argv.slice(2)));
} catch (error) {
  console.error(error.cmd ? '请核对 Git 仓库、提交和检出权限' : error.message);
  process.exitCode = 2;
}
