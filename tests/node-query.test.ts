import assert from 'node:assert/strict';
import test from 'node:test';
import { queryNodes } from '../src/node-query.ts';

const entries = [
  { name: 'Alpha', server: 'alpha.example', port: 443, node_group: 'JP', country: 'US', status: 'alive' as const },
  { name: 'Beta', server: 'beta.example', port: 80, node_group: 'Sample', country: 'JP', status: 'dead' as const },
];
const select = (params: Record<string, string>) => queryNodes(entries, new URLSearchParams(params));

test('a group named like a country is a distinct filter scope', () => {
  assert.deepEqual(select({country:'group:JP'}), [entries[0]]);
  assert.deepEqual(select({country:'JP'}), [entries[1]]);
  assert.deepEqual(select({country:'group:JP',status:'dead'}), []);
});

test('free text matches name, endpoint, country code or label, and custom group', () => {
  for (const q of [' BETA ', 'beta.example:80', '日本', 'Sample']) assert.deepEqual(select({q}), [entries[1]]);
  assert.deepEqual(select({q:'us'}), [entries[0]]);
  assert.deepEqual(select({q:'jp'}), entries);
  assert.deepEqual(select({q:'missing'}), []);
});

test('node filters reject repeated, oversized and control-character values', () => {
  for (const query of [
    'q=Alpha&q=Beta',
    'country=US&country=JP',
    'status=alive&status=dead',
    `q=${'a'.repeat(257)}`,
    'q=bad%00query',
    'country=group%3Abad%0Agroup',
  ]) {
    assert.throws(() => queryNodes(entries, new URLSearchParams(query)));
  }
  assert.deepEqual(queryNodes(entries, new URLSearchParams('q=%E6%97%A5%E6%9C%AC')), [entries[1]]);
});
