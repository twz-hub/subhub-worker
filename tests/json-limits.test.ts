import assert from 'node:assert/strict';
import test from 'node:test';
import { BACKUP_JSON_LIMITS, parseBackup, serializeBackup } from '../src/backup-format';
import { API_JSON_LIMITS, assertJsonTextLimits, assertJsonValueLimits } from '../src/json-limits';

test('JSON structure limits leave JSON syntax and escaped string handling to the native parser', () => {
  const value = { nodes: [], settings: { value: '\\"[{},]:\n界🌏', enabled: true, count: 3.25, missing: null } };
  const text = JSON.stringify(value);
  assert.deepEqual(parseBackup(text), value);
  assert.deepEqual(parseBackup('{"n\\u006fdes":[],"exported":"legacy date","version":2}'),
    { nodes: [], exported: 'legacy date', version: 2 });
  for (const malformed of ['{', '{"nodes":[]', '{"nodes":[] "settings":{}}', '{"nodes":[NaN]}', '{"nodes":[]}{}']) {
    assert.throws(() => parseBackup(malformed));
  }
});

test('unknown, duplicated, escaped and oversized backup root fields reject before full graph parsing', t => {
  for (const text of [
    '{"nodes":[],"unused":[]}',
    '{"nodes":[],"n\\u006fdes":[]}',
    '{"nodes":[],"__proto__":{"nodes":[]}}',
    '{"' + 'unknown'.repeat(24) + '":[]}',
  ]) {
    const nativeParse = JSON.parse;
    const parse = t.mock.method(JSON, 'parse', ((input: string) => {
      assert.notEqual(input, text, 'untrusted backup graph must not reach JSON.parse');
      return nativeParse(input);
    }) as typeof JSON.parse);
    try { assert.throws(() => parseBackup(text), /顶层字段/); }
    finally { parse.mock.restore(); }
  }
});

test('decoded duplicate keys reject within each object but not in its siblings', () => {
  assert.throws(() => assertJsonTextLimits('{"limit":1,"l\\u0069mit":2}', API_JSON_LIMITS), /重复/);
  assert.throws(() => parseBackup('{"nodes":[{"detail":{"port":80,"p\\u006frt":443}}]}'), /重复/);
  assert.doesNotThrow(() => parseBackup('{"nodes":[{"id":"a"},{"id":"b"}],"settings":{"id":1}}'));
});

test('JSON numbers that would be stored as null cannot silently replace backup values', () => {
  for (const raw of ['1e309', '-1E+309', '9'.repeat(400)]) {
    assert.throws(() => parseBackup(`{"nodes":[],"settings":{"check_timeout_s":${raw}}}`), /JSON/);
    assert.throws(() => assertJsonTextLimits(`{"count":${raw}}`, API_JSON_LIMITS), /JSON/);
  }
  for (const count of [NaN, Infinity, -Infinity]) {
    assert.throws(() => serializeBackup({ nodes: [], settings: { count } }), /JSON/);
  }
  assert.doesNotThrow(() => parseBackup('{"nodes":[],"settings":{"ratio":1e-3,"text":"1e309"}}'));
});

test('a small but allocation-heavy backup under a recognized field is rejected before graph allocation', t => {
  const text = '{"nodes":[],"settings":{"unused":[' + '{},'.repeat(2_000_000 - 1) + '{}]}}';
  assert.ok(Buffer.byteLength(text) < 8 * 1024 * 1024);
  const nativeParse = JSON.parse;
  t.mock.method(JSON, 'parse', ((input: string) => {
    assert.notEqual(input, text, 'the two-million-object graph must never be allocated');
    return nativeParse(input);
  }) as typeof JSON.parse);
  assert.throws(() => parseBackup(text), /结构过于复杂/);
});

test('depth, container and scalar bounds apply equally to JSON text and direct object callers', () => {
  const limits = { depth: 2, containers: 3, values: 20 };
  assert.doesNotThrow(() => assertJsonTextLimits('[{},{}]', limits));
  assert.doesNotThrow(() => assertJsonValueLimits([{}, {}], limits));
  for (const [text, value] of [
    ['[[[]]]', [[[]]]],
    ['[{},{},{}]', [{}, {}, {}]],
    ['[' + Array(21).fill('0').join(',') + ']', Array(21).fill(0)],
  ] as const) {
    assert.throws(() => assertJsonTextLimits(text, limits), /结构过于复杂/);
    assert.throws(() => assertJsonValueLimits(value, limits), /结构过于复杂/);
  }
  const cyclic: Record<string, unknown> = {};
  cyclic.settings = cyclic;
  assert.throws(() => assertJsonValueLimits(cyclic, BACKUP_JSON_LIMITS), /结构过于复杂/);
  assert.throws(() => assertJsonTextLimits('{"unused":[' + '{},'.repeat(API_JSON_LIMITS.containers) + '{}]}', API_JSON_LIMITS), /结构过于复杂/);
});

test('direct backup serialization rejects unknown shapes and cycles before copying the graph', () => {
  assert.throws(() => serializeBackup({ nodes: [], unused: [{}] }), /顶层字段/);
  const cyclic: Record<string, unknown> = { nodes: [] };
  cyclic.settings = cyclic;
  assert.throws(() => serializeBackup(cyclic), /结构过于复杂/);
  assert.equal(serializeBackup({ nodes: [], exported: 'legacy', settings: { text: '界🌏' } }),
    '{"nodes":[],"exported":"legacy","settings":{"text":"界🌏"}}');
});

test('wide objects, large arrays, long keys and many distinct keys have independent allocation bounds', () => {
  const wide = { nodes: [], settings: Object.fromEntries(Array.from({ length: 513 }, (_, index) => ['k' + index, 0])) };
  const array = { nodes: [], settings: { unused: Array(5001).fill(0) } };
  const longKey = { nodes: [], settings: { ['k'.repeat(257)]: 0 } };
  const distinct = { nodes: [], settings: { unused: Array.from({ length: 5 }, (_, group) =>
    Object.fromEntries(Array.from({ length: 500 }, (_, index) => ['key' + (group * 500 + index), 0]))) } };
  for (const value of [wide, array, longKey, distinct]) {
    assert.throws(() => parseBackup(JSON.stringify(value)), /结构过于复杂/);
    assert.throws(() => serializeBackup(value), /结构过于复杂/);
  }
  const valid = { nodes: Array(5000).fill({}), settings: Object.fromEntries(Array.from({ length: 512 }, (_, index) => ['k' + index, 0])) };
  assert.deepEqual(parseBackup(JSON.stringify(valid)), valid);
  assert.doesNotThrow(() => serializeBackup(valid));
});
