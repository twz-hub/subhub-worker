import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')) as {
  compatibility_flags?: string[];
  vars?: { REMOTE_HTTP_ENABLED?: unknown };
};

test('Worker fetch stays on the public internet instead of same-zone internal routing', () => {
  assert.ok(config.compatibility_flags?.includes('global_fetch_strictly_public'));
});

test('the checked-in deployment keeps unverified arbitrary outbound fetch disabled', () => {
  assert.equal(config.vars?.REMOTE_HTTP_ENABLED, 'false');
});
