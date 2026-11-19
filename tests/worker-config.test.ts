import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')) as {
  compatibility_flags?: string[];
};

test('Worker fetch stays on the public internet instead of same-zone internal routing', () => {
  assert.ok(config.compatibility_flags?.includes('global_fetch_strictly_public'));
});
