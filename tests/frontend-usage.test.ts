import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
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

test('settings page connects the D1 usage display to runtime updates with the account-scope disclaimer', () => {
  const runtimeStart = app.indexOf('function renderRuntime(rt) {');
  const runtimeEnd = app.indexOf('\nfunction renderDist()', runtimeStart);
  assert.ok(runtimeStart >= 0 && runtimeEnd > runtimeStart, 'runtime renderer must remain present');
  assert.match(app.slice(runtimeStart, runtimeEnd), /renderD1Usage\(rt\)/);

  const settingsStart = html.indexOf('<section class="page" id="page-settings"');
  const settingsEnd = html.indexOf('</section>', settingsStart);
  assert.ok(settingsStart >= 0 && settingsEnd > settingsStart, 'settings page must remain present');
  const settings = html.slice(settingsStart, settingsEnd);
  for (const id of ['d1UsageRead', 'd1UsageWrite', 'd1UsageReset']) {
    assert.match(settings, new RegExp('id="' + id + '"'));
  }
  assert.match(settings, /不代表 Cloudflare 账号实际总量/);
});

test('D1 usage display does not coerce missing or nonnumeric counters into zero', () => {
  for (const invalid of [undefined, null, '', '  ', false, true, {}, [], NaN, Infinity, -1]) {
    const missingCount = formatD1Usage({ rows_read: invalid, read_soft_limit: 10,
      rows_written: invalid, write_soft_limit: 10 });
    assert.equal(missingCount.read, '暂不可用');
    assert.equal(missingCount.write, '暂不可用');

    const missingLimit = formatD1Usage({ rows_read: 0, read_soft_limit: invalid,
      rows_written: 0, write_soft_limit: invalid });
    assert.equal(missingLimit.read, '暂不可用');
    assert.equal(missingLimit.write, '暂不可用');
  }

  const numericStrings = formatD1Usage({ rows_read: '0', read_soft_limit: '10',
    rows_written: '5', write_soft_limit: '10' });
  assert.equal(numericStrings.read, '0 / 10 行（0.0%）');
  assert.equal(numericStrings.write, '5 / 10 行（50.0%）');
});

test('D1 usage display treats invalid and out-of-range reset timestamps as unavailable', () => {
  for (const resets_at of [undefined, null, '', '  ', false, true, 'invalid-date', {}, [],
    0, -1, NaN, Infinity, -Infinity, 8_640_000_000_000_001, Number.MAX_SAFE_INTEGER]) {
    const view = formatD1Usage({ rows_read: 0, read_soft_limit: 10, rows_written: 0,
      write_soft_limit: 10, resets_at });
    assert.equal(view.reset, '暂不可用');
    assert.equal(view.read, '0 / 10 行（0.0%）');
    assert.equal(view.write, '0 / 10 行（0.0%）');
  }
});
