import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTraffic } from '../src/fetch.ts';

test('traffic metadata extracts supported non-negative integer fields', () => {
  assert.deepEqual(parseTraffic('upload=12; download=34; total=46; expire=1790000000; ignored=9'), {
    upload: 12,
    download: 34,
    total: 46,
    expire: 1_790_000_000,
  });
});

test('traffic metadata ignores empty and malformed values instead of treating them as zero', () => {
  assert.equal(parseTraffic(null), null);
  assert.equal(parseTraffic(''), null);
  assert.equal(parseTraffic('upload=; download=   '), null);
  assert.equal(parseTraffic('upload=1=2; download=-1; total=1.5; expire=not-a-number'), null);
});

test('traffic metadata rejects unsafe integers and retains other valid fields', () => {
  assert.deepEqual(parseTraffic('upload=9007199254740992; download=0; total=42'), {
    download: 0,
    total: 42,
  });
});
