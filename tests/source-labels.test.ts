import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSourceLabels, normalizeSourceLabelsValue, pruneSourceLabels, setSourceLabels, sourceLabelsView } from '../src/source-labels.ts';

const now = Date.parse('2026-12-12T00:00:00Z');

test('source labels normalize Unicode, preserve case and deduplicate normalized tags', () => {
  assert.deepEqual(normalizeSourceLabelsValue({ group: ' 香港 🌏 ', tags: [' cafe\u0301 ', 'café', 'HK', 'hk'] }),
    { group: '香港 🌏', tags: ['café', 'HK', 'hk'] });
  assert.equal(normalizeSourceLabelsValue({ group: '🌏'.repeat(40), tags: [] }).group.length, 80);
  for (const value of [null, [], {}, { group: '', tags: [''] }, { group: 'x', tags: ['a\n'] },
    { group: '\u202etest', tags: [] }, { group: 'a'.repeat(41), tags: [] }, { group: '', tags: ['x'.repeat(25)] },
    { group: '', tags: Array(11).fill('x') }, { group: '', tags: [1] }, { group: '', tags: [], unknown: 'secret' }]) {
    assert.throws(() => normalizeSourceLabelsValue(value), /来源/);
  }
});

test('source labels survive JSON restart and support prototype-like source IDs safely', () => {
  let state = normalizeSourceLabels(undefined, now);
  state = setSourceLabels(state, '__proto__', { group: '共有', tags: ['已审'] }, now);
  state = setSourceLabels(state, 'constructor', { group: '', tags: ['二'] }, now);
  state = normalizeSourceLabels(JSON.parse(JSON.stringify(state)), now + 1);
  assert.equal(Object.getPrototypeOf(state.entries), null);
  assert.deepEqual(sourceLabelsView(state, ['__proto__', 'constructor', 'missing'], now + 1), [
    { id: '__proto__', group: '共有', tags: ['已审'], updatedAt: now },
    { id: 'constructor', group: '', tags: ['二'], updatedAt: now },
    { id: 'missing', group: '', tags: [], updatedAt: null },
  ]);
  const unchanged = setSourceLabels(state, '__proto__', { group: '共有 ', tags: ['已审'] }, now + 100);
  assert.equal(unchanged.entries.__proto__.updatedAt, now);
  const cleared = setSourceLabels(unchanged, '__proto__', { group: '', tags: [] }, now + 100);
  assert.equal(Object.hasOwn(cleared.entries, '__proto__'), false);
  assert.equal(state.entries.__proto__.group, '共有');
});

test('source labels retain at most 100 records without evicting live labels on updates', () => {
  let state = normalizeSourceLabels(null, now);
  for (let index = 0; index < 100; index++) state = setSourceLabels(state, `source-${index}`, { group: 'A', tags: [] }, now);
  assert.throws(() => setSourceLabels(state, 'new', { group: 'B', tags: [] }, now), /容量/);
  assert.equal(setSourceLabels(state, 'source-0', { group: 'B', tags: [] }, now).entries['source-0'].group, 'B');
  assert.equal(Object.keys(state.entries).length, 100);
  const pruned = pruneSourceLabels(state, ['source-1'], now);
  assert.deepEqual(Object.keys(pruned.entries), ['source-1']);
  assert.deepEqual(sourceLabelsView(state, ['source-1'], now), [{ id: 'source-1', group: 'A', tags: [], updatedAt: now }]);
});

test('damaged state and caller mutation cannot leak additional fields or labels of deleted sources', () => {
  const state = normalizeSourceLabels({ version: 1, entries: {
    good: { group: 'G', tags: ['T'], updatedAt: now, url: 'PRIVATE_URL', token: 'PRIVATE_TOKEN' },
    future: { group: 'G', tags: [], updatedAt: now + 1 }, invalid: { group: 'G', tags: [1], updatedAt: now },
  } }, now);
  assert.deepEqual(Object.keys(state.entries), ['good']);
  const view = sourceLabelsView(state, ['good'], now);
  view[0].tags.push('mutated');
  assert.deepEqual(state.entries.good.tags, ['T']);
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE|url|token/);
  assert.deepEqual(sourceLabelsView(state, [], now), []);
  assert.deepEqual(Object.keys(normalizeSourceLabels({ version: 2, entries: state.entries }, now).entries), []);
  assert.throws(() => setSourceLabels(state, 'bad/id', { group: '', tags: [] }, now), /参数/);
});
