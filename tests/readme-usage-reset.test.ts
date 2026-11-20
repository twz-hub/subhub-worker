import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { nextUtcDay } from '../src/free-policy.ts';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const start = readme.indexOf('### 应用预算与平台额度');
const end = readme.indexOf('\n## 功能与兼容性', start);
assert.ok(start >= 0 && end > start, 'usage budget documentation must remain present');
const section = readme.slice(start, end);

test('README distinguishes the application soft-budget resume time from Cloudflare platform reset', () => {
  assert.equal(nextUtcDay(Date.parse('2026-11-19T12:00:00Z')), Date.parse('2026-11-20T00:01:00Z'));
  assert.match(section, /应用软预算[\s\S]*?00:01 UTC（北京时间 08:01）/);
  assert.match(section, /Cloudflare 平台日额度[\s\S]*?00:00 UTC（北京时间 08:00）/);
  assert.match(section, /不是同一计数器或同一恢复时刻/);
});
