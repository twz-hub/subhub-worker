import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('function formatD1Usage(usage) {');
const end = app.indexOf('\nfunction ', start + 1);
assert.ok(start >= 0 && end > start, 'D1 usage formatter must remain present');
const source = app.slice(start, end);
const formatD1Usage = runInNewContext('(() => { ' + source + ' return formatD1Usage; })()') as
  (usage: unknown) => { read: string; write: string; reset: string };

test('D1 usage display formats application soft-budget ratios and Beijing reset time', () => {
  const view = formatD1Usage({
    rows_read: 2_000_000,
    read_soft_limit: 4_000_000,
    rows_written: 22_500,
    write_soft_limit: 45_000,
    resets_at: Date.parse('2026-11-20T00:01:00Z'),
  });

  assert.equal(view.read, '2,000,000 / 4,000,000 行（50.0%）');
  assert.equal(view.write, '22,500 / 45,000 行（50.0%）');
  assert.match(view.reset, /2026\/11\/20 08:01:00（北京时间）$/);
});

test('D1 usage display preserves over-budget ratios and handles unavailable data', () => {
  const over = formatD1Usage({ rows_read: 5, read_soft_limit: 4, rows_written: 0, write_soft_limit: 10, resets_at: 0 });
  assert.equal(over.read, '5 / 4 行（125.0%）');
  assert.equal(over.write, '0 / 10 行（0.0%）');

  const unavailable = formatD1Usage(null);
  assert.deepEqual({ ...unavailable }, { read: '暂不可用', write: '暂不可用', reset: '暂不可用' });
});
