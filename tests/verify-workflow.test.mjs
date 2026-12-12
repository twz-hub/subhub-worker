import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('verification workflow remains manually dispatched only', () => {
  const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');
  const triggers = workflow.split('concurrency:')[0];
  assert.match(triggers, /^on:\s*\n\s+workflow_dispatch:\s*$/m);
  assert.doesNotMatch(triggers, /^\s+(?:push|pull_request|schedule):/m);
});
