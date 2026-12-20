import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function fixture(withEngine = true) {
  const context: any = {};
  runInNewContext((withEngine ? quality : '') + '\n' + source, context);
  return { module: context.SubHubNodeWorkspace, context };
}

test('protocol and source facets use bounded exact values and do not mutate inventory', () => {
  const { module } = fixture();
  const nodes = Object.freeze([
    Object.freeze({ type: 'ss', source: 'text' }),
    Object.freeze({ type: 'vless', source: 'subscription' }),
    Object.freeze({ type: 'ss', source: 'subscription' }),
    Object.freeze({ type: '<img>', source: 'https://provider.invalid/private' }),
    null,
  ]);
  assert.equal(module.filterNodes(nodes, {}), nodes);
  assert.deepEqual(plain(module.filterNodes(nodes, { protocol: 'ss', source: 'subscription' })), [nodes[2]]);
  assert.deepEqual(plain(module.filterNodes(nodes, { protocol: 'SS' })), []);
  for (const value of ['<img>', 'x'.repeat(129), {}, 12, 'ss\n']) {
    assert.deepEqual(plain(module.filterNodes(nodes, { protocol: value })), []);
    assert.deepEqual(plain(module.filterNodes(nodes, { source: value })), []);
  }
  assert.deepEqual(plain(module.facets(nodes)), {
    protocols: [{ value: 'ss', label: 'ss', count: 2 }, { value: 'vless', label: 'vless', count: 1 }],
    sources: [{ value: 'text', label: '粘贴导入', count: 1 }, { value: 'subscription', label: '订阅来源', count: 2 }],
  });
  assert.equal(nodes.length, 5);
  assert.equal(module.facets([{ source: '__proto__' }]).sources[0].label, '__proto__');
});

test('empty, missing and single-node evidence use explicit denominators and unscored quality', () => {
  const { module } = fixture();
  assert.deepEqual(plain(module.summarize(undefined)), {
    total: 0, alive: 0, dead: 0, unknown: 0, alivePct: null,
    quality: { excellent: 0, good: 0, fair: 0, poor: 0, unknown: 0 },
  });
  const summary = module.summarize([{}, { status: 'checking' }, null]);
  assert.equal(summary.total, 2);
  assert.equal(summary.alivePct, 0);
  assert.equal(summary.unknown, 2);
  assert.equal(summary.quality.unknown, 2);
  const checked = new Date().toISOString();
  const healthy = { status: 'alive', latency_ms: 10, last_check: checked,
    history: Array.from({ length: 3 }, () => ({ t: checked, ok: 1, ms: 10 })) };
  assert.equal(module.summarize([healthy]).quality.excellent, 1);
  assert.equal(module.summarize([healthy]).alivePct, 100);
});

test('thousands of nodes are processed without sorting, copying records or repeating quality work', () => {
  const { module, context } = fixture(false);
  let calls = 0;
  context.SubHubNodeQuality = { scoreNodeQuality() { calls++; return { score: 80, grade: 'good', deductions: [] }; } };
  const nodes = Object.freeze(Array.from({ length: 5000 }, (_, index) => Object.freeze({
    id: index, status: index % 2 ? 'alive' : 'dead', type: index % 2 ? 'ss' : 'vless', source: 'text',
  })));
  const first = module.summarize(nodes);
  assert.equal(first.total, 5000);
  assert.equal(first.alivePct, 50);
  assert.equal(first.quality.good, 5000);
  assert.equal(calls, 5000);
  assert.equal(module.qualityReasonCounts(nodes)['no-deductions'], 5000);
  assert.equal(calls, 5000);
  assert.equal(module.filterNodes(nodes, { protocol: 'ss' })[0], nodes[1]);
  module.summarize(module.filterNodes(nodes, { protocol: 'ss' }));
  assert.equal(calls, 5000);
  module.clearCache();
  module.summarize([nodes[0]]);
  assert.equal(calls, 5001);
});

test('cached quality summaries refresh when probe freshness crosses a grading threshold', () => {
  let now = Date.parse('2026-12-12T23:59:30Z');
  class TestDate extends Date {
    static now() { return now; }
  }
  const context: any = { Date: TestDate };
  runInNewContext(quality + '\n' + source, context);
  const node = { status: 'alive', latency_ms: 0, last_check: new Date(now - 24 * 3600000 + 30000).toISOString() };
  const summarize = context.SubHubNodeWorkspace.summarize;
  assert.equal(summarize([node]).quality.excellent, 1);
  now += 60000;
  assert.equal(summarize([node]).quality.good, 1);
  assert.equal(summarize([node]).quality.excellent, 0);
});

test('quality reason options refresh at score expiry without replacing focused options', () => {
  let now = Date.parse('2026-12-12T23:59:30Z');
  class TestDate extends Date {
    static now() { return now; }
  }
  const context: any = { Date: TestDate };
  runInNewContext(quality + '\n' + source, context);
  const node = { status: 'alive', latency_ms: 0, last_check: new Date(now - 24 * 3600000 + 30000).toISOString() };
  const select: any = {
    value: '', children: [], replaceCount: 0, focused: false,
    ownerDocument: { createElement: () => ({ value: '', textContent: '' }) },
    replaceChildren(...children: unknown[]) {
      this.children = children;
      this.replaceCount++;
      this.focused = false;
    },
  };
  const refresh = () => context.SubHubNodeWorkspace.renderQualityReasons(select, [node], 'freshness');
  refresh();
  const freshness = () => select.children.find((item: any) => item.value === 'freshness');
  const option = freshness();
  assert.match(option.textContent, /阈值 · 0$/);
  select.value = 'freshness';
  select.focused = true;
  now += 60000;
  refresh();
  assert.match(option.textContent, /阈值 · 1$/);
  assert.equal(freshness(), option);
  assert.equal(select.replaceCount, 1);
  assert.equal(select.focused, true);
  assert.equal(select.value, 'freshness');
});

test('summary rendering uses text nodes and clears stale content without network access', () => {
  const { module, context } = fixture();
  const parent: any = {
    children: [{ textContent: 'stale' }],
    ownerDocument: { createElement(tag: string) { return { tag, className: '', textContent: '' }; } },
    replaceChildren(...children: unknown[]) { this.children = children; },
  };
  const result = module.renderSummary(parent, [{ name: '<script>bad()</script>', status: 'unknown' }]);
  assert.equal(result.total, 1);
  assert.deepEqual(Array.from(parent.children, (child: any) => child.textContent),
    ['当前结果 1 个', '存活 0 个 · 0%（占当前结果）', '已评分 0 / 1 · 0% · 待评估 1 个']);
  module.renderSummary(parent, []);
  assert.equal(parent.children[1].textContent, '暂无节点数据');
  assert.equal(parent.children[2].textContent, '暂无评分覆盖率');
  let language = 'en';
  context.SubHubI18n = { getLang: () => language };
  const nodes = [{ status: 'alive' }, { status: 'unknown' }, { status: 'dead', latency_ms: 4000 }];
  const summaryText = () => Array.from(parent.children, (child: any) => child.textContent);
  module.renderSummary(parent, nodes);
  assert.deepEqual(summaryText(), ['Current results 3', 'Alive 1 · 33.3% of current results', 'Scored 2 / 3 · 66.7% · Unrated 1']);
  module.renderSummary(parent, []);
  assert.deepEqual(summaryText(), ['Current results 0', 'No node data', 'Scoring coverage unavailable']);
  language = 'zh-CN';
  module.renderSummary(parent, nodes);
  assert.deepEqual(summaryText(), ['当前结果 3 个', '存活 1 个 · 33.3%（占当前结果）', '已评分 2 / 3 · 66.7% · 待评估 1 个']);
  assert.equal(module.renderSummary(null, []).total, 0);
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|innerHTML/);
});

test('coverage uses the filtered denominator and counts a zero score as assessed', () => {
  const { module, context } = fixture();
  const parent: any = { ownerDocument: { createElement: () => ({}) },
    replaceChildren(...children: unknown[]) { this.children = children; } };
  const failed = { type: 'ss', status: 'dead', latency_ms: 4000 };
  assert.equal(context.SubHubNodeQuality.scoreNodeQuality(failed).score, 0);
  const nodes = [failed, { type: 'vless', status: 'unknown' }];
  module.renderSummary(parent, nodes);
  assert.equal(parent.children[2].textContent, '已评分 1 / 2 · 50% · 待评估 1 个');
  module.renderSummary(parent, module.filterNodes(nodes, { protocol: 'ss' }));
  assert.equal(parent.children[2].textContent, '已评分 1 / 1 · 100% · 待评估 0 个');
  module.renderSummary(parent, [failed], 'freshness');
  assert.equal(parent.children[3].textContent, '评分依据：测活证据已超过新鲜度阈值 · 当前匹配 1 个');
  module.renderSummary(parent, [failed], 'error');
  assert.equal(parent.children[3].textContent, '评分依据：评分暂不可用 · 当前匹配 1 个');
});

test('quality reason counts include multiple deductions and keep unrated, healthy, and scoring errors distinct', () => {
  const { module, context } = fixture();
  const checked = new Date().toISOString();
  const failed = { status: 'dead', latency_ms: 4000, fail_streak: 2, last_check: checked };
  const healthy = { status: 'alive', latency_ms: 20, last_check: checked,
    history: Array.from({ length: 3 }, () => ({ t: checked, ok: 1 })) };
  const unrated = { status: 'unknown', latency_ms: null, history: [] };
  const counts = module.qualityReasonCounts([failed, healthy, unrated]);
  assert.equal(counts.unavailable, 1);
  assert.equal(counts.latency, 1);
  assert.equal(counts.samples, 1);
  assert.equal(counts.fail_streak, 1);
  assert.equal(counts['no-deductions'], 1);
  assert.equal(counts.unrated, 1);
  assert.equal(counts.error, 0);
  context.SubHubNodeQuality = { scoreNodeQuality() { throw new Error('private failure'); } };
  assert.equal(module.qualityReasonCounts([{ status: 'alive' }]).error, 1);
  assert.doesNotMatch(JSON.stringify(module.qualityReasonCounts([{ status: 'alive' }])), /private failure/);
});
