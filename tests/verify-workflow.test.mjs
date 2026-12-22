import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('verification workflow keeps manual dispatch as its only trigger', () => {
  const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');
  const triggers = workflow.split('concurrency:')[0];
  assert.equal(triggers.trim(), 'name: Verify\n\non:\n  workflow_dispatch:');
});

test('isolated predeploy verification runs the full test set serially', () => {
  const check = readFileSync(new URL('../scripts/predeploy-check.mjs', import.meta.url), 'utf8');
  assert.match(check, /label: '自动化测试',[\s\S]*?args: \['--import', 'tsx', '--test', '--test-concurrency=1', \.\.\.testFiles\]/);
});

test('workflow keeps least privilege, pinned actions, isolated runtime and complete verification steps', () => {
  const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^permissions:\n  contents: read\n\njobs:/m);
  assert.match(workflow, /^concurrency:\n  group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}\n  cancel-in-progress: true$/m);
  assert.match(workflow, /^\s+fail-fast: false$/m);
  assert.match(workflow, /^\s+os: \[ubuntu-latest\]$/m);
  assert.match(workflow, /^\s+runs-on: \$\{\{ matrix\.os \}\}$/m);
  assert.match(workflow, /^\s+timeout-minutes: 20$/m);
  assert.match(workflow, /uses: actions\/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n\s+with:\n\s+persist-credentials: false/m);
  assert.match(workflow, /uses: actions\/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6\n\s+with:\n\s+node-version: 24\n\s+cache: npm/m);
  assert.match(workflow, /^    env:\n      CI: 'true'\n      WRANGLER_SEND_METRICS: 'false'\n      CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false'\n/m);
  assert.deepEqual([...workflow.matchAll(/^\s+- run: (.+)$/gm)].map(([, command]) => command), [
    'npm ci', 'npm run verify:isolated', 'npm run check:scripts',
  ]);
});
