import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/runtime-status.js', import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-20T12:00:00Z');
const IDS = ['cloudBudgetLevel', 'cloudHealthBudget', 'cloudBudgetCountdown', 'cloudBudgetNotice', 'd1UsageReset',
  'cloudTaskStatus', 'cloudTaskPhase', 'cloudTaskNext', 'cloudTaskError', 'cloudTaskErrorAt'];
type Element = { textContent: string; hidden: boolean; dataset: Record<string, string> };
type Runtime = Record<string, any>;
type Status = { render(runtime: unknown, options: { authorized: () => boolean }): void; clear(): void };

function fixture() {
  const elements = new Map<string, Element>();
  for (const id of [...IDS, 'authMask', 'page-settings']) elements.set(id, { textContent: '', hidden: false, dataset: {} });
  elements.get('authMask')!.hidden = true;
  const events: Record<string, () => void> = {};
  const document = {
    hidden: false,
    getElementById: (id: string) => elements.get(id) ?? null,
    addEventListener: (type: string, callback: () => void) => { events[type] = callback; },
  };
  let clock = NOW;
  let administrator = true;
  let timerId = 0;
  const timers = new Map<number, () => void>();
  class Clock extends Date { static now() { return clock; } }
  const window = {} as { SubHubRuntimeStatus: Status };
  runInNewContext(source, { window, document, Date: Clock, Intl,
    setInterval: (callback: () => void, interval: number) => { assert.equal(interval, 1000); timers.set(++timerId, callback); return timerId; },
    clearInterval: (id: number) => { timers.delete(id); },
  });
  return {
    status: window.SubHubRuntimeStatus, document, timers,
    render: (runtime: unknown) => window.SubHubRuntimeStatus.render(runtime, { authorized: () => administrator }),
    element: (id: string) => elements.get(id)!,
    visibility: () => events.visibilitychange(),
    tick: () => { for (const callback of [...timers.values()]) callback(); },
    advance: (milliseconds: number) => { clock += milliseconds; },
    setAdmin: (value: boolean) => { administrator = value; },
  };
}

function runtime(patch: Runtime = {}): Runtime {
  return { checking: false, check_interval_min: 10, cloud: {
    requested_check_interval_min: 10, health_paused_until: null,
    health_budget_remaining: 18_000, health_daily_write_allowance: 20_000,
    usage: { rows_read: 1_000, read_soft_limit: 4_000_000, rows_written: 100, write_soft_limit: 45_000 },
    scheduler: { next_health_at: NOW + 60_000, last_phase: 'sync', last_error: null }, ...patch,
  } };
}

test('runtime card shows safe phase, next Beijing schedule and remaining application allowance', () => {
  const view = fixture();
  view.render(runtime());
  assert.equal(view.element('cloudTaskPhase').textContent, '订阅同步');
  assert.equal(view.element('cloudTaskStatus').textContent, '等待云端调度');
  assert.match(view.element('cloudTaskNext').textContent, /2026\/11\/20 20:01:00（北京时间）$/);
  assert.equal(view.element('cloudHealthBudget').textContent, '剩余 18,000 / 20,000 次估算写入');
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'ok');
  assert.match(view.element('cloudBudgetNotice').textContent, /不代表 Cloudflare 账号剩余额度/);
  assert.equal(view.element('cloudTaskError').textContent, '无已记录异常');
  assert.equal(view.timers.size, 0);
});

test('application soft budgets warn at 80 percent and show limits without claiming account exhaustion', () => {
  const view = fixture();
  const input = runtime();
  input.cloud.usage.rows_read = 3_200_000;
  view.render(input);
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'warn');
  assert.match(view.element('cloudBudgetNotice').textContent, /80%/);
  input.cloud.usage.rows_read = 4_000_000;
  view.render(input);
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'limit');
  assert.match(view.element('cloudBudgetNotice').textContent, /相关操作可能暂停/);
  assert.doesNotMatch(view.element('cloudBudgetNotice').textContent, /账号.*耗尽/);
  input.cloud.usage.rows_read = 100;
  input.cloud.health_budget_remaining = 4_000;
  view.render(input);
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'warn');
  input.cloud.health_budget_remaining = 0;
  view.render(input);
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'limit');
});

test('budget protection countdown reaches waiting confirmation and pauses hidden-page timers', () => {
  const view = fixture();
  view.render(runtime({ health_paused_until: NOW + 3_661_000 }));
  assert.equal(view.element('cloudBudgetCountdown').textContent, '1 小时 1 分 1 秒');
  assert.equal(view.element('cloudTaskStatus').textContent, '测活预算保护暂停');
  assert.equal(view.timers.size, 1);
  view.document.hidden = true;
  view.visibility();
  assert.equal(view.timers.size, 0);
  view.advance(1_000);
  view.document.hidden = false;
  view.visibility();
  assert.equal(view.element('cloudBudgetCountdown').textContent, '1 小时 1 分 0 秒');
  assert.equal(view.timers.size, 1);
  view.element('page-settings').hidden = true;
  view.tick();
  assert.equal(view.timers.size, 0);
  view.element('page-settings').hidden = false;
  view.advance(3_660_000);
  view.render(runtime({ health_paused_until: NOW + 3_661_000 }));
  assert.equal(view.element('cloudBudgetCountdown').textContent, '已到预计恢复时间，等待调度确认');
  assert.equal(view.timers.size, 0);
});

test('protection recovery date follows the actual pause rather than the next daily usage window', () => {
  const view = fixture();
  const input = runtime({ health_paused_until: NOW + 7 * 86_400_000 });
  input.cloud.usage.resets_at = Date.parse('2026-11-21T00:01:00Z');
  view.render(input);
  assert.equal(view.element('d1UsageReset').textContent, '2026/11/27 20:00:00（北京时间）');
  view.advance(7 * 86_400_000);
  view.tick();
  assert.equal(view.element('d1UsageReset').textContent, '2026/11/27 20:00:00（北京时间）');
  assert.equal(view.element('cloudBudgetCountdown').textContent, '已到预计恢复时间，等待调度确认');

  input.cloud.health_paused_until = Infinity;
  view.render(input);
  assert.equal(view.element('d1UsageReset').textContent, '2026/11/21 08:01:00（北京时间）');
  view.status.clear();
  assert.equal(view.element('d1UsageReset').textContent, '暂不可用');
});

test('runtime status clears private state and timers when authorization or login is lost', () => {
  const view = fixture();
  view.render(runtime({ health_paused_until: NOW + 60_000 }));
  view.setAdmin(false);
  view.tick();
  assert.equal(view.timers.size, 0);
  assert.equal(view.element('cloudTaskPhase').textContent, '暂不可用');
  assert.equal(view.element('cloudHealthBudget').textContent, '暂不可用');
  view.setAdmin(true);
  view.render(runtime({ health_paused_until: NOW + 60_000 }));
  view.element('authMask').hidden = false;
  view.tick();
  assert.equal(view.timers.size, 0);
  assert.equal(view.element('cloudTaskStatus').textContent, '暂不可用');
  view.element('authMask').hidden = true;
  view.render(runtime({ health_paused_until: NOW + 60_000 }));
  view.status.clear();
  assert.equal(view.timers.size, 0);
  assert.equal(view.element('cloudBudgetNotice').dataset.level, undefined);
});

test('scheduler errors use allowlisted descriptions and never expose arbitrary remote text', () => {
  const view = fixture();
  view.render(runtime({ scheduler: { last_phase: '<script>remote</script>', next_health_at: NOW,
    last_error: { phase: 'backup', code: 'task_failed', at: NOW } } }));
  assert.equal(view.element('cloudTaskPhase').textContent, '未知阶段');
  assert.equal(view.element('cloudTaskError').textContent, '自动备份：任务执行失败，将自动重试');
  assert.match(view.element('cloudTaskErrorAt').textContent, /20:00:00/);
  view.render(runtime({ scheduler: { last_error: { phase: 'unknown-secret-url', code: '<img src=secret>', at: Infinity } } }));
  assert.equal(view.element('cloudTaskError').textContent, '未知阶段：后台任务出现异常，请稍后刷新');
  assert.equal(view.element('cloudTaskErrorAt').textContent, '暂不可用');
  assert.ok(IDS.every(id => !/script|secret|img/.test(view.element(id).textContent)));
});

test('incomplete or invalid runtime fields degrade without stopping the page', () => {
  const view = fixture();
  for (const input of [null, {}, { cloud: null }, { cloud: [] }, runtime({ usage: {},
    scheduler: { last_phase: { toString: null }, next_health_at: 8_640_000_000_000_001,
      last_error: { phase: { toString: null }, code: { toString: null }, at: 'invalid' } },
    health_budget_remaining: -1, health_daily_write_allowance: 0, health_paused_until: Infinity })]) {
    assert.doesNotThrow(() => view.render(input));
  }
  assert.equal(view.element('cloudTaskNext').textContent, '暂不可用');
  assert.equal(view.element('cloudHealthBudget').textContent, '暂不可用');
  assert.equal(view.element('cloudBudgetLevel').dataset.level, 'unknown');
  const disabled = runtime({ requested_check_interval_min: 0 });
  view.render(disabled);
  assert.equal(view.element('cloudTaskNext').textContent, '自动测活已关闭');
});
