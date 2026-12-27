import assert from 'node:assert/strict';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';

// Keep local project integrations runnable from the standalone repository.
test('接入文档与包说明的本地链接都指向可用文件', () => {
  const broken = [];
  for (const file of ['README.md', ...globSync('{docs,skills,packages,examples}/**/*.md', {exclude:['**/node_modules/**']})]) {
    const content = readFileSync(file,'utf8').replace(/\x60{3}[^]*?\x60{3}/g,'');
    for (const [,link] of content.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|#)/.test(link)) continue;
      const path=resolve(dirname(file),link.split('#')[0]);
      if (!existsSync(path)) broken.push(file+' → '+link);
    }
  }
  assert.deepEqual(broken,[]);
});
