import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/health-analytics.js', import.meta.url), 'utf8');

class ElementStub {
  children: ElementStub[] = [];
  parentNode: ElementStub | null = null;
  listeners = new Map<string, () => unknown>();
  attributes = new Map<string, string>();
  className = '';
  id = '';
  value = '';
  type = '';
  selected = false;
  disabled = false;
  title = '';
  private text = '';
  constructor(readonly tagName: string) {}
  set textContent(value: string) { this.text = value; this.replaceChildren(); }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  appendChild(child: ElementStub) { child.parentNode = this; this.children.push(child); return child; }
  append(...children: ElementStub[]) { for (const child of children) this.appendChild(child); }
  replaceChildren(...children: ElementStub[]) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...children); }
  removeChild(child: ElementStub) { this.children = this.children.filter(value => value !== child); child.parentNode = null; return child; }
  addEventListener(type: string, callback: () => unknown) { this.listeners.set(type, callback); }
  click() { return this.listeners.get('click')?.(); }
}

function fixture() {
  const window = {} as { SubHubHealthAnalytics?: any };
  runInNewContext(source, { window, document: {
    createElement: (name: string) => new ElementStub(name),
    createElementNS: (_namespace: string, name: string) => new ElementStub(name),
  } });
  return window.SubHubHealthAnalytics;
}

function find(root: ElementStub, predicate: (node: ElementStub) => boolean): ElementStub | undefined {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const result = find(child, predicate);
    if (result) return result;
  }
}

function renderReport(report: Record<string, unknown>) {
  const analytics = fixture();
  analytics.bind({ authorized: () => true });
  const root = analytics.mount(new ElementStub('main')) as ElementStub;
  analytics.render(report);
  return root;
}

test('analytics view mounts accessible controls and renders summaries as text', async () => {
  const analytics = fixture();
  let called = '';
  const navigated: string[] = [];
  analytics.bind({ api: async (path: string) => {
    called = path;
    return { analytics: { days: 7, generated_at: '2026-12-05T12:00:00Z', total: 1, checked: 1, alive_pct: 100,
      status: { alive: 1, dead: 0, unknown: 0, checking: 0, disabled: 0 },
      latency: { count: 1, avg_ms: 22, p50_ms: 22, p95_ms: 22, min_ms: 22, max_ms: 22 },
      trend: [{ day: '2026-12-05', checks: 1, alive: 1, dead: 0, skipped: 0, alive_pct: 100, avg_latency_ms: 22 }],
      countries: [{ country: 'JP', total: 1, alive: 1, alive_pct: 100 }],
      failure_reasons: [], slow_nodes: [{ name: '<img src=x>', country: 'JP', latency_ms: 22 }] } };
  }, authorized: () => true, epoch: () => 1, onCountry: (country: string) => navigated.push(country) });
  const parent = new ElementStub('main');
  const root = analytics.mount(parent) as ElementStub;
  await analytics.refresh();

  assert.equal(called, '/api/analytics/health?days=14');
  assert.equal(root.attributes.get('aria-labelledby'), 'healthAnalyticsTitle');
  assert.match(root.textContent, /节点存活率100%/);
  assert.match(root.textContent, /22 ms/);
  assert.match(root.textContent, /<img src=x>/);
  assert.doesNotMatch(source, /\.innerHTML\s*=|insertAdjacentHTML/);
  const country = find(root, node => node.className.includes('health-analytics-action') && node.textContent.includes('JP'));
  await country?.click();
  assert.deepEqual(navigated, ['JP']);

  analytics.clear();
  assert.match(root.textContent, /分析暂不可用/);
  assert.equal(root.children.some(node => node.className === 'health-analytics-trend'), false);
});

test('analytics view does not request or render data after authorization is lost', async () => {
  const analytics = fixture();
  let allowed = false, requests = 0;
  analytics.bind({ api: async () => { requests++; return { analytics: { total: 0 } }; }, authorized: () => allowed, epoch: () => 1 });
  const root = analytics.mount(new ElementStub('main')) as ElementStub;
  await analytics.refresh();
  assert.equal(requests, 0);
  assert.match(root.textContent, /分析暂不可用/);
  allowed = true;
  await analytics.refresh();
  assert.equal(requests, 1);
  allowed = false;
  analytics.clear();
  assert.match(root.textContent, /分析暂不可用/);
});

test('analytics trend uses a compact empty state when every day is missing a rate', () => {
  const root = renderReport({ trend: [
    { day: '2026-12-01', checks: 0, alive_pct: null },
    { day: '2026-12-02', checks: 2, alive_pct: null },
  ] });
  assert.match(root.textContent, /所选周期内暂无有效测活历史/);
  assert.equal(find(root, node => node.tagName === 'svg'), undefined);
  assert.equal(find(root, node => node.className === 'health-analytics-trend-list'), undefined);
});

test('analytics trend labels its axes and breaks its line across days without measurements', () => {
  const root = renderReport({ trend: [
    { day: '2026-12-01', checks: 1, alive_pct: 100 },
    { day: '2026-12-02', checks: 1, alive_pct: 50 },
    { day: '2026-12-03', checks: 0, alive_pct: null },
    { day: '2026-12-04', checks: 1, alive_pct: 0 },
  ] });
  const path = find(root, node => node.tagName === 'path');
  assert.equal(path?.attributes.get('d'), 'M80.0 24.0 L261.3 90.0 M624.0 156.0');
  for (const label of ['100%', '50%', '0%', '2026-12-01', '2026-12-04']) {
    assert.ok(find(root, node => node.tagName === 'span' && node.className === 'health-analytics-axis-label' && node.textContent === label));
  }
  assert.equal(find(root, node => node.tagName === 'text'), undefined);
  assert.ok(find(root, node => node.tagName === 'title' && node.textContent === '2026-12-02 · 50% 存活 · 1 次'));
  assert.ok(find(root, node => node.tagName === 'span' && node.textContent === '2026-12-03 · 暂无检测 · 0 次'));
});

test('analytics generation time follows the local Chinese date format and omits invalid timestamps', () => {
  const generatedAt = '2026-12-05T12:00:00Z';
  const root = renderReport({ days: 14, generated_at: generatedAt });
  const formatted = new Date(generatedAt).toLocaleString('zh-CN', { hour12: false });
  assert.ok(root.textContent.includes(`按最近 14 天测活历史汇总 · 更新于 ${formatted}`));
  assert.ok(!root.textContent.includes(generatedAt));
  const invalid = renderReport({ days: 7, generated_at: '<img src=x>' });
  assert.match(invalid.textContent, /按最近 7 天测活历史汇总/);
  assert.doesNotMatch(invalid.textContent, /更新于|Invalid Date|undefined|<img src=x>/);
});

test('analytics country labels are localized while country navigation keeps the original key', async () => {
  const analytics = fixture();
  const navigated: string[] = [];
  analytics.bind({ authorized: () => true, countryLabel: (country: string) => country === 'JP' ? '日本' : country,
    onCountry: (country: string) => navigated.push(country) });
  const root = analytics.mount(new ElementStub('main')) as ElementStub;
  analytics.render({ countries: [{ country: 'JP', total: 1, alive_pct: null }],
    slow_nodes: [{ name: 'Tokyo', country: 'JP', latency_ms: 15 }] });
  const country = find(root, node => node.className.includes('health-analytics-action') && node.textContent.startsWith('日本'));
  assert.ok(country);
  assert.match(country.textContent, /1 个 · 未检测/);
  assert.match(root.textContent, /15 ms · 日本/);
  await country.click();
  assert.deepEqual(navigated, ['JP']);
});

test('analytics treats missing or invalid country rates as not detected', () => {
  const root = renderReport({ countries: [
    { country: 'JP', total: 1 },
    { country: 'US', total: 2, alive_pct: Number.NaN },
    { country: 'DE', total: 3, alive_pct: 150 },
  ] });
  assert.match(root.textContent, /1 个 · 未检测/);
  assert.match(root.textContent, /2 个 · 未检测/);
  assert.match(root.textContent, /3 个 · 100% 存活/);
  assert.doesNotMatch(root.textContent, /NaN/);
});
