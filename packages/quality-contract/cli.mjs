#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { schemaVersion, validateCatalog, validateReport, parseDocument } from './index.mjs';
import metadata from './package.json' with {type:'json'};

const usage = 'quality-contract validate [--catalog FILE] [--report FILE]';

// Read-only and usable even when the producer has no repository or test runner.
export function validateFiles(args, options) {
  const {values, tokens} = parseArgs({args, tokens:true, options:{
    catalog: {type:'string'}, report: {type:'string'},
  }});
  if (!tokens.length || tokens.some(token => token.kind !== 'option' || !token.value?.trim()) ||
      new Set(tokens.map(token => token.name)).size !== tokens.length) throw new Error(usage);
  const bytes = values.catalog ? readFileSync(values.catalog) : undefined;
  const catalog = bytes && parseDocument(bytes, '清单');
  if (bytes) validateCatalog(catalog);
  const report = values.report && validateReport(parseDocument(readFileSync(values.report), '报告'), {...options, catalogBytes:bytes});
  const {repository, cases} = catalog ?? report.catalog;
  return {valid:true, schemaVersion, repository, cases:cases.length,
    ...(report && {runId:report.runId, catalogMatched:!!bytes})};
}

if (import.meta.main) {
  const [action, ...args] = process.argv.slice(2);
  try {
    if (['--help', '-h', 'help'].includes(action) || args.includes('--help')) console.log(usage);
    else if (action === '--version' && !args.length) {
      console.log(JSON.stringify({tool:'quality-contract',version:metadata.version,schemaVersion}));
    } else if (action === 'validate') console.log(JSON.stringify(validateFiles(args)));
    else throw new Error(usage);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
