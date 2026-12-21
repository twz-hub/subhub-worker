import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('verification workflow keeps manual dispatch (push trigger allowed on mirrors)', () => {
  const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');
  const triggers = workflow.split('concurrency:')[0];
  assert.match(triggers, /^on:\s*\n(?:\s+.*\n)*?\s+workflow_dispatch:/m);
  assert.doesNotMatch(triggers, /^\s+(?:pull_request|schedule):/m);
});
