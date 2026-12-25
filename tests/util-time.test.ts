import assert from 'node:assert/strict';
import test from 'node:test';
import { timestamp } from '../src/util.ts';

test('zone-less ISO timestamps use Shanghai time while explicit zones remain unchanged', () => {
  assert.equal(timestamp('2026-11-20T09:00:00'), Math.floor(Date.parse('2026-11-20T01:00:00Z') / 1000));
  assert.equal(timestamp('2026-11-20T09:00:00Z'), Math.floor(Date.parse('2026-11-20T09:00:00Z') / 1000));
  assert.equal(timestamp('2026-11-20T09:00:00+09:00'), Math.floor(Date.parse('2026-11-20T00:00:00Z') / 1000));
});

test('impossible calendar dates are rejected instead of rolling into another day', () => {
  assert.equal(timestamp('2026-02-30T12:00:00Z'), 0);
  assert.equal(timestamp('2026-02-30 12:00:00'), 0);
  assert.equal(timestamp('2024-02-29T12:00:00Z'), Math.floor(Date.parse('2024-02-29T12:00:00Z') / 1000));
  assert.equal(timestamp('2024-02-29T12:00:00+14:00'), Math.floor(Date.parse('2024-02-29T12:00:00+14:00') / 1000));
});
