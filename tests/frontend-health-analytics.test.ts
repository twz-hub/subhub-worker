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
