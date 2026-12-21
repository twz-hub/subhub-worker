import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8');

function section(start: string, end: string) {
  const first = app.indexOf(start), last = app.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return app.slice(first, last);
}

function inventory() {
  const checked = new Date().toISOString();
  const history = Array.from({ length: 3 }, () => ({ t: checked, ok: 1, ms: 30 }));
  return [
    { id: 'poor', name: 'Poor', pinned: false, status: 'dead', latency_ms: 4000, last_check: checked, history: [] },
    { id: 'unknown', name: 'Unknown', pinned: false, status: 'unknown', latency_ms: null, history: [] },
    { id: 'excellent', name: 'Excellent', pinned: false, status: 'alive', latency_ms: 30, last_check: checked, history },
    { id: 'pinned-poor', name: 'Pinned poor', pinned: true, status: 'dead', latency_ms: 4000, last_check: checked, history: [] },
    { id: 'good', name: 'Good', pinned: false, status: 'alive', latency_ms: 800, last_check: checked, history },
  ];
}

const sorting = section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗');

test('quality badges expose the displayed score to assistive technology and distinguish zero from unrated', () => {
  const render = runInNewContext([quality, sorting, section('function renderNodeRow(n)', 'function renderNodeRows(nodes)'), 'renderNodeRow'].join('\n'), {
    state: { selected: new Set() }, isAdmin: () => false, esc: String, flagSVG() {}, countryLabel() {}, statusBadge() {}, trendBars() {}, iconHTML() {},
    SubHubI18n: { getLang: () => 'en', translateQuality: (result: unknown) => result,
      t: (key: string) => ({ 'quality.excellent': 'Excellent', 'quality.poor': 'Poor', 'quality.unknown': 'Unrated' }[key]) },
  });
  const [poor, unknown, excellent] = inventory();
  assert.match(render(poor), /<summary aria-label="Quality: 0 Poor, scoring evidence">0 Poor<\/summary>/);
  assert.match(render(unknown), /<summary aria-label="Quality: Unrated, scoring evidence">— Unrated<\/summary>/);
  assert.match(render(excellent), /<summary aria-label="Quality: 100 Excellent, scoring evidence">100 Excellent<\/summary>/);
  assert.doesNotMatch(render(excellent), /−0/);
  assert.match(render(poor), /−55/);
});

test('quality ordering keeps pin tiers and puts unmeasured nodes last without changing inventory', () => {
  const nodes = inventory();
  const state = { nodes, sortMode: 'quality', qualityFilter: '' };
  const sort = runInNewContext(quality + '\n' + workspace + '\n' + sorting + ';sortedNodes', { state });
  const ids = () => Array.from(sort(), (node: any) => node.id);
  assert.deepEqual(ids(), ['pinned-poor', 'excellent', 'good', 'poor', 'unknown']);
  assert.deepEqual(nodes.map(node => node.id), ['poor', 'unknown', 'excellent', 'pinned-poor', 'good']);
  state.qualityFilter = 'poor';
  assert.deepEqual(ids(), ['pinned-poor', 'poor']);
  state.qualityFilter = 'unknown';
  assert.deepEqual(ids(), ['unknown']);
  state.qualityFilter = 'fair';
  assert.deepEqual(ids(), []);
});

test('quality evidence reasons filter by every matching deduction without collapsing healthy and unrated nodes', () => {
  const checked = new Date().toISOString();
  const nodes = [
    { id: 'failed', status: 'dead', latency_ms: 4000, fail_streak: 2, last_check: checked, history: [] },
    { id: 'unstable', status: 'alive', latency_ms: 150, last_check: checked,
      history: [{ t: checked, ok: 0 }, { t: checked, ok: 1 }, { t: checked, ok: 1 }] },
    { id: 'healthy', status: 'alive', latency_ms: 20, last_check: checked,
      history: Array.from({ length: 3 }, () => ({ t: checked, ok: 1 })) },
    { id: 'unrated', status: 'unknown', latency_ms: null, history: [] },
  ];
  const state = { nodes, sortMode: 'default', qualityFilter: '', qualityReasonFilter: '', protocolFilter: '', sourceFilter: '' };
  const sorted = runInNewContext(quality + '\n' + workspace + '\n' + sorting + ';sortedNodes', { state });
  const ids = () => Array.from(sorted(), (node: any) => node.id);
  assert.deepEqual(ids(), ['failed', 'unstable', 'healthy', 'unrated']);
  state.qualityReasonFilter = 'latency';
  assert.deepEqual(ids(), ['failed']);
  state.qualityReasonFilter = 'stability';
  assert.deepEqual(ids(), ['unstable']);
  state.qualityReasonFilter = 'no-deductions';
  assert.deepEqual(ids(), ['healthy']);
  state.qualityReasonFilter = 'unrated';
  assert.deepEqual(ids(), ['unrated']);
  state.qualityReasonFilter = 'error';
  assert.deepEqual(ids(), []);
  state.qualityReasonFilter = 'unknown-code';
  assert.deepEqual(ids(), []);
});

test('quality filters and ordering refresh cached scores after evidence ages', () => {
  let now = 1000, calls = 0;
  class TestDate extends Date { static now() { return now; } }
  const node = { id: 'changing', status: 'alive' };
  const state = { nodes: [node], sortMode: 'quality', qualityFilter: 'excellent' };
  const context = {
    Date: TestDate,
    state,
    SubHubNodeQuality: { safeScoreNodeQuality() {
      calls++;
      return now < 61000 ? { grade: 'excellent', score: 100 } : { grade: 'good', score: 80 };
    } },
  };
  const api = runInNewContext(workspace + '\n' + section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗') +
    ';({ sortedNodes, nodeQuality })', context) as { sortedNodes: () => any[]; nodeQuality: (item: unknown) => { score: number } };

  assert.deepEqual(Array.from(api.sortedNodes()), [node]);
  assert.equal(api.nodeQuality(node).score, 100);
  now = 61001;
  assert.deepEqual(Array.from(api.sortedNodes()), []);
  state.qualityFilter = '';
  assert.deepEqual(Array.from(api.sortedNodes()), [node]);
  assert.equal(api.nodeQuality(node).score, 80);
  assert.equal(calls, 2);
});

test('quality changes reuse loaded inventory, clear selection and reset pagination without a request', () => {
  const state = { nodes: inventory(), sortMode: 'quality', qualityFilter: '', qualityCoverageFilter: '', renderLimit: 500,
    nodeQueryKey: '', selected: new Set(['poor']), filters: { q: '', status: '', country: '' } };
  let change!: (event: { target: { value: string } }) => void;
  let requests = 0;
  const rendered: string[][] = [];
  const reset = { hidden: true };
  const nodes = state.nodes;
  const code = quality + '\n' + workspace + '\n' + sorting + '\n' +
    section("$('#qualityFilter').addEventListener", '/* 批量操作 */');
  const context = {
    state, api() { requests++; }, loadNodes() { requests++; },
    $: (selector: string) => selector === '#qualityFilter'
      ? { addEventListener(_event: string, handler: typeof change) { change = handler; } }
      : ['#qualityReasonFilter', '#qualityCoverageFilter'].includes(selector) ? { addEventListener() {} } : reset,
    renderNodes() {},
  };
  runInNewContext(code + '\nrenderNodes = () => record(sortedNodes().map(node => node.id));', {
    ...context, record: (ids: string[]) => rendered.push(Array.from(ids)),
  });
  change({ target: { value: 'excellent' } });
  assert.deepEqual(rendered, [['excellent']]);
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(reset.hidden, false);
  assert.equal(state.nodes, nodes);
  assert.equal(requests, 0);
  change({ target: { value: '' } });
  assert.equal(rendered[1].length, nodes.length);
  assert.equal(reset.hidden, true);
  assert.equal(requests, 0);
});

test('quality changes preserve a pending or failed list instead of rendering stale rows', () => {
  const state = { qualityFilter: '', qualityReasonFilter: '', qualityCoverageFilter: 'developing', renderLimit: 500, nodeQueryKey: null,
    selected: new Set(['stale']), filters: { q: '', status: '', country: '' } };
  let change!: (event: { target: { value: string } }) => void;
  let renders = 0;
  runInNewContext(section("$('#qualityFilter').addEventListener", '/* 批量操作 */'), {
    state, hasLocalNodeFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter),
    hasNodeFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter || state.filters.q || state.filters.status || state.filters.country),
    hasFilters: () => !!(state.qualityFilter || state.qualityReasonFilter || state.qualityCoverageFilter || state.filters.q || state.filters.status || state.filters.country),
    renderNodes() { renders++; },
    $: (selector: string) => selector === '#qualityFilter'
      ? { addEventListener(_event: string, handler: typeof change) { change = handler; } }
      : ['#qualityReasonFilter', '#qualityCoverageFilter'].includes(selector) ? { addEventListener() {} } : {},
  });
  change({ target: { value: 'good' } });
  assert.equal(state.qualityFilter, 'good');
  assert.equal(state.selected.size, 0);
  assert.equal(renders, 0);
});

test('evidence filter changes clear stale selection and keep pending or failed lists intact', () => {
  for (const nodeQueryKey of ['', null]) {
    const state = { qualityReasonFilter: '', renderLimit: 500, nodeQueryKey,
      selected: new Set(['stale']), filters: { q: '', status: '', country: '' } };
    let change!: (event: { target: { value: string } }) => void;
    let renders = 0;
    const reset = { hidden: true };
    runInNewContext(section("$('#qualityReasonFilter').addEventListener", '/* 批量操作 */'), {
      state,
      SubHubNodeQuality: { isFilterReason: (value: string) => ['', 'freshness', 'unrated'].includes(value) },
      hasLocalNodeFilters: () => !!state.qualityReasonFilter,
      applyLocalNodeFacet(field: string, value: string) {
        if (!['', 'freshness', 'unrated'].includes(value)) return;
        state[field] = value; state.renderLimit = 200; state.nodeOffset = 0; state.selected.clear();
        reset.hidden = !(state.qualityReasonFilter || state.filters.q || state.filters.status || state.filters.country);
        if (state.nodeQueryKey !== null) renders++;
      },
      renderNodes() { renders++; },
      $: (selector: string) => selector === '#qualityReasonFilter'
        ? { addEventListener(_event: string, handler: typeof change) { change = handler; } }
        : selector === '#qualityCoverageFilter' ? { addEventListener() {} } : reset,
    });
    change({ target: { value: 'freshness' } });
    assert.equal(state.qualityReasonFilter, 'freshness');
    assert.equal(state.selected.size, 0);
    assert.equal(state.renderLimit, 200);
    assert.equal(reset.hidden, false);
    assert.equal(renders, nodeQueryKey === null ? 0 : 1);
    change({ target: { value: 'unknown-code' } });
    assert.equal(state.qualityReasonFilter, 'freshness');
  }
});

test('clearing node filters removes the evidence reason and returns focus to search', () => {
  const state = { qualityFilter: 'poor', qualityReasonFilter: 'freshness', qualityCoverageFilter: 'limited', protocolFilter: 'ss', sourceFilter: 'text',
    selected: new Set(['one']), renderLimit: 700, nodeOffset: 50, nodeQueryKey: '' };
  const elements = new Map<string, any>();
  for (const id of ['qualityFilter', 'qualityReasonFilter', 'qualityCoverageFilter', 'protocolFilter', 'sourceFilter']) elements.set(id, { value: 'active' });
  elements.set('nodeReset', { hidden: false, addEventListener(_type: string, handler: () => void) { elements.set('resetHandler', handler); } });
  let focused = false;
  elements.set('nodeSearch', { focus() { focused = true; } });
  let renders = 0, patches = 0;
  const code = section("$('#nodeReset').addEventListener", "$('#btnRefreshNodes').addEventListener");
  runInNewContext(code, {
    state,
    $: (selector: string) => elements.get(selector.slice(1)),
    applyNodeFilters(patch: unknown) { patches++; assert.deepEqual(JSON.parse(JSON.stringify(patch)), { q: '', status: '', country: '' }); },
    renderNodes() { renders++; },
  });
  elements.get('resetHandler')();
  assert.equal(state.qualityFilter, '');
  assert.equal(state.qualityReasonFilter, '');
  assert.equal(state.qualityCoverageFilter, '');
  assert.equal(state.protocolFilter, '');
  assert.equal(state.sourceFilter, '');
  assert.equal(elements.get('qualityReasonFilter').value, '');
  assert.equal(elements.get('qualityCoverageFilter').value, '');
  assert.equal(elements.get('nodeReset').hidden, true);
  assert.equal(state.selected.size, 0);
  assert.equal(state.renderLimit, 200);
  assert.equal(state.nodeOffset, 0);
  assert.equal(focused, true);
  assert.equal(patches, 1);
  assert.equal(renders, 1);
});

test('reason picker exposes localized current-snapshot counts and preserves a zero-result selection', () => {
  const checked = new Date(Date.now() - 8 * 24 * 3600000).toISOString();
  const state = { nodes: [
    { type: 'ss', source: 'text', status: 'alive', latency_ms: 20, last_check: checked },
    { type: 'vless', source: 'subscription', status: 'unknown', latency_ms: null, history: [] },
  ], qualityReasonFilter: 'stability' };
  const elements = new Map<string, any>(['protocolFilter', 'sourceFilter', 'qualityReasonFilter'].map(id => [id, {
    value: '', children: id === 'qualityReasonFilter' ? [{ value: '', textContent: '全部评分依据' }] : [],
    replaceChildren(...children: any[]) { this.children = children; },
  }]));
  let language = 'zh-CN';
  const text = (key: string, params: any = {}) => {
    if (key === 'nodes.allQualityReasons') return language === 'en' ? 'All scoring evidence' : '全部评分依据';
    if (key === 'nodes.reasonCount') return `${params.label} · ${params.count}`;
    return key;
  };
  const code = [quality, readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8'),
    section('function refreshNodeFacets()', 'function applyLocalNodeFacet('), 'refreshNodeFacets'].join('\n');
  const refresh = runInNewContext(code, {
    state,
    document: { createElement: () => ({ value: '', textContent: '' }) },
    $: (selector: string) => elements.get(selector.slice(1)),
    SubHubI18n: { getLang: () => language, t: (key: string, params: any) => text(key, params) },
  }) as () => void;
  refresh();
  const options = elements.get('qualityReasonFilter').children;
  assert.equal(elements.get('qualityReasonFilter').value, 'stability');
  assert.ok(options.some((option: any) => option.value === 'freshness' && option.textContent === '测活证据已超过新鲜度阈值 · 1'));
  assert.ok(options.some((option: any) => option.value === 'unrated' && option.textContent === '待评估（证据不足） · 1'));
  assert.ok(options.some((option: any) => option.value === 'stability' && option.textContent === '近期有效历史中存在测活失败 · 0'));
  language = 'en';
  refresh();
  assert.ok(elements.get('qualityReasonFilter').children.some((option: any) => option.value === 'freshness' && option.textContent === 'Probe evidence exceeded a freshness threshold · 1'),
    JSON.stringify(elements.get('qualityReasonFilter').children));
  assert.equal(elements.get('qualityReasonFilter').value, 'stability');
});

test('quality score failures stay visible as a distinct filterable and explained empty-state category', () => {
  const code = [
    section('let sortedNodeCache =', '/* ---------------- 节点详情弹窗'),
    section('function renderNodeRow(n)', 'function renderNodeRows(nodes)'),
    '({ nodeQuality, renderNodeRow })',
  ].join('\n');
  const result = runInNewContext(code, {
    state: { nodes: [], sortMode: 'default', qualityFilter: '', qualityReasonFilter: '', protocolFilter: '', sourceFilter: '', selected: new Set() },
    SubHubNodeQuality: {
      safeScoreNodeQuality() { return { score: null, grade: 'unknown', label: 'Unrated', reasons: [], deductions: [], error: true }; },
      matchesFilterReason(result: any, reason: string) { return reason === 'error' && result.error === true; },
      presentQuality() { return { label: 'Scoring unavailable', details: 'Scoring evidence could not be read.' }; },
    },
    SubHubI18n: { translateQuality: (value: unknown) => value, getLang: () => 'en', t: (key: string) => key },
    esc: String, flagSVG: () => '', countryLabel: () => '', statusBadge: () => '', trendBars: () => '', iconHTML: () => '',
    isAdmin: () => false,
  }) as { nodeQuality: (node: unknown) => any; renderNodeRow: (node: any) => string };
  const score = result.nodeQuality({ id: 'broken-score' });
  assert.equal(score.error, true);
  const html = result.renderNodeRow({ id: 'broken-score', name: 'Broken score', status: 'unknown', server: 'node.invalid', port: 443 });
  assert.match(html, /Scoring unavailable/);
  assert.match(html, /Scoring evidence could not be read/);
  assert.doesNotMatch(html, /private score exception/);
});

test('select all and current-list checks only target the visible quality grade', async () => {
  const state = { nodes: inventory(), sortMode: 'quality', qualityFilter: 'excellent', selected: new Set() };
  const handlers = new Map<string, (event?: any) => any>();
  const writes: Array<{ path: string; payload: { ids: string[] } }> = [];
  let polls = 0;
  runInNewContext([
    quality, workspace, sorting,
    section("$('#cbAll').addEventListener", "$('#btnClearSelection').addEventListener"),
    section("$('#btnTestVisible').addEventListener", '/* 排序 */'),
  ].join('\n'), {
    state, authEpoch: 0, isAdmin: () => true,
    $: (selector: string) => ({ addEventListener(_event: string, handler: (event?: any) => any) { handlers.set(selector, handler); } }),
    $$: () => [], updateBatchBar() {}, toast() {},
    post: async (path: string, payload: { ids: string[] }) => {
      writes.push({ path, payload: JSON.parse(JSON.stringify(payload)) });
    },
    startCheckPolling() { polls++; },
  });
  handlers.get('#cbAll')!({ target: { checked: true } });
  assert.deepEqual([...state.selected], ['excellent']);
  await handlers.get('#btnTestVisible')!();
  assert.deepEqual(writes, [{ path: '/api/nodes/test', payload: { ids: ['excellent'] } }]);
  assert.equal(polls, 1);
  state.qualityFilter = 'fair';
  await handlers.get('#btnTestVisible')!();
  assert.equal(writes.length, 1);
  handlers.get('#cbAll')!({ target: { checked: false } });
  assert.equal(state.selected.size, 0);
});

test('quality explanations expose bilingual, bounded TCP evidence and preserve scoring shape', () => {
  const checked = new Date().toISOString();
  const input = { status: 'dead', latency_ms: 1800, fail_streak: 2, last_check: checked,
    history: Array.from({ length: 4 }, (_, index) => ({ t: checked, ok: index ? 1 : 0, ms: 20 })) };
  const context: any = {};
  runInNewContext(quality, context);
  const result = context.SubHubNodeQuality.scoreNodeQuality(input);
  const english = context.SubHubNodeQuality.explainQuality(result, 'en');
  const chinese = context.SubHubNodeQuality.explainQuality(result, 'zh-CN');
  assert.equal(result.score, 2);
  assert.equal(english.score, result.score);
  assert.equal(english.gradeLabel, 'Poor');
  assert.equal(english.evidence.type, 'Recent TCP probes');
  assert.equal(english.evidence.samples, 4);
  assert.equal(english.evidence.maximumSamples, 14);
  assert.equal(english.evidence.coverage, 'developing');
  assert.deepEqual(JSON.parse(JSON.stringify(english.calculation)), {
    startingScore: 100, deductionPoints: 98, floorApplied: false, displayedScore: 2, consistent: true,
    note: '100 − 98 = 2.',
  });
  assert.match(english.evidence.coverageNote, /final 14 history entries/);
  assert.ok(english.reasons.some((reason: any) => reason.code === 'stability' && reason.points === 8));
  assert.ok(english.reasons.every((reason: any) => typeof reason.nextStep === 'string' && reason.nextStep.length > 0));
  assert.ok(english.reasons.every((reason: any) => reason.detail.includes(reason.nextStep) && reason.detail.length < 400));
  assert.match(app, /qualityPresentation = globalThis\.SubHubNodeQuality\.presentQuality/);
  assert.match(quality, /reason\.detail\)\.join/);
  assert.ok(chinese.reasons.every((reason: any) => typeof reason.title === 'string' && reason.title.length > 0));
  assert.deepEqual(Object.keys(result).sort(), ['deductions', 'grade', 'label', 'reasons', 'samples', 'score']);
});

test('each deduction has a bilingual, code-specific manual next step without changing score output', () => {
  const context: any = {};
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  const engine = context.SubHubNodeQuality;
  const clock = Date.parse('2026-12-12T12:00:00Z');
  const old = Date.parse('2026-12-01T12:00:00Z');
  const rows = [
    { code: 'unavailable', node: { status: 'dead', latency_ms: 0, last_check: new Date(clock).toISOString() } },
    { code: 'status', node: { status: 'unknown', latency_ms: 0, last_check: new Date(clock).toISOString() } },
    { code: 'latency_missing', node: { status: 'alive', latency_ms: null, last_check: new Date(clock).toISOString() } },
    { code: 'latency', node: { status: 'alive', latency_ms: 600, last_check: new Date(clock).toISOString() } },
    { code: 'samples', node: { status: 'alive', latency_ms: 0, last_check: new Date(clock).toISOString(), history: [{ t: new Date(clock).toISOString(), ok: 1 }] } },
    { code: 'stability', node: { status: 'alive', latency_ms: 0, last_check: new Date(clock).toISOString(), history: [{ t: new Date(clock).toISOString(), ok: 0 }] } },
    { code: 'fail_streak', node: { status: 'alive', latency_ms: 0, fail_streak: 2, last_check: new Date(clock).toISOString() } },
    { code: 'freshness_missing', node: { status: 'alive', latency_ms: 0, last_check: 'invalid' } },
    { code: 'freshness', node: { status: 'alive', latency_ms: 0, last_check: new Date(old).toISOString() } },
  ];
  for (const { code, node } of rows) {
    const result = engine.scoreNodeQuality(node, clock);
    assert.ok(result.deductions.some((item: any) => item.code === code), code);
    const zh = engine.explainQuality(result, 'zh-CN').reasons.find((item: any) => item.code === code);
    const en = engine.explainQuality(result, 'en').reasons.find((item: any) => item.code === code);
    assert.ok(zh?.nextStep.includes('手动'), code);
    assert.ok(en?.nextStep.toLowerCase().includes('manually'), code);
    assert.notEqual(zh.nextStep, en.nextStep, code);
  }
  assert.deepEqual(Object.keys(engine.scoreNodeQuality({ status: 'alive', latency_ms: 0, last_check: new Date(clock).toISOString() })).sort(),
    ['deductions', 'grade', 'label', 'reasons', 'samples', 'score']);
});

test('quality explanations keep absent evidence unrated and ignore malformed deduction details', () => {
  const context: any = {};
  runInNewContext(quality, context);
  const engine = context.SubHubNodeQuality;
  const unknown = engine.explainQuality(engine.scoreNodeQuality({ status: 'unknown' }), 'en');
  assert.equal(unknown.score, null);
  assert.equal(unknown.gradeLabel, 'Unrated');
  assert.equal(unknown.evidence.samples, 0);
  assert.equal(unknown.reasons[0].code, 'unrated');
  assert.equal(unknown.calculation.displayedScore, null);
  assert.equal(unknown.calculation.floorApplied, false);
  const malformed = engine.explainQuality({ score: 101, grade: 'bogus', samples: 99,
    deductions: [{ code: 'latency', points: Number.MAX_SAFE_INTEGER, reason: 123 }, { code: 'secret', points: 90 }] });
  assert.equal(malformed.score, null);
  assert.equal(malformed.grade, 'unknown');
  assert.equal(malformed.evidence.samples, null);
  assert.equal(malformed.reasons.length, 1);
  assert.equal(malformed.reasons[0].code, 'unrated');
  assert.equal(malformed.evidence.coverage, 'unknown');
  assert.equal(malformed.calculation.deductionPoints, 0);
  assert.equal(malformed.calculation.displayedScore, null);
  assert.match(malformed.reasons[0].nextStep, /手动测活/);
  assert.equal(malformed.calculation.note, '待评估不参与计算。');
});

test('quality explanation makes the zero-score floor explicit when deductions exceed the base score', () => {
  const context: any = {};
  runInNewContext(quality, context);
  const now = Date.parse('2026-12-12T12:00:00Z');
  const result = context.SubHubNodeQuality.scoreNodeQuality({
    status: 'dead', latency_ms: null, fail_streak: 20,
    last_check: new Date(now - 8 * 24 * 3600000).toISOString(),
  }, now);
  const explanation = context.SubHubNodeQuality.explainQuality(result);
  assert.equal(result.score, 0);
  assert.ok(explanation.calculation.deductionPoints > 100);
  assert.equal(explanation.calculation.floorApplied, true);
  assert.equal(explanation.calculation.displayedScore, 0);
  assert.match(explanation.calculation.note, /100 − \d+ = -\d+，最低为 0，显示 0/);
  const english = context.SubHubNodeQuality.explainQuality(result, 'en');
  assert.match(english.calculation.note, /100 − \d+ = -\d+; floored at 0, displaying 0\./);
});

test('quality explanations flag stale or malformed score summaries instead of asserting false arithmetic', () => {
  const context: any = {};
  runInNewContext(quality, context);
  const engine = context.SubHubNodeQuality;
  for (const result of [
    { score: 100, grade: 'excellent', deductions: [{ code: 'latency', points: 5 }], samples: 2 },
    { score: 100, grade: 'poor', deductions: [], samples: 0 },
    { score: 100, grade: 'excellent', deductions: [{ code: 'unknown', points: 5 }], samples: 1 },
  ]) {
    const english = engine.explainQuality(result, 'en');
    assert.equal(english.score, 100);
    assert.equal(english.calculation.consistent, false);
    assert.match(english.calculation.note, /deduction details do not match the displayed score/);
    assert.equal(english.reasons.at(-1).code, 'calculation');
    assert.match(english.reasons.at(-1).nextStep, /Refresh the node score summary/);
    assert.match(engine.explainQuality(result).calculation.note, /无法核实评分计算/);
  }
  const valid = engine.scoreNodeQuality({ status: 'alive', latency_ms: 10,
    last_check: new Date().toISOString() });
  assert.equal(engine.explainQuality(valid).calculation.consistent, true);
});

test('quality explanations prioritize largest actionable deductions while preserving score and tied rule order', () => {
  const context: any = {};
  runInNewContext(quality, context);
  const now = Date.parse('2026-12-12T12:00:00Z');
  const checked = new Date(now - 48 * 3600000).toISOString();
  const result = context.SubHubNodeQuality.scoreNodeQuality({ status: 'dead', latency_ms: 1200, fail_streak: 2,
    last_check: checked, history: [{ t: checked, ok: 0 }, { t: checked, ok: 1 }] }, now);
  const explanation = context.SubHubNodeQuality.explainQuality(result, 'en');
  assert.deepEqual(JSON.parse(JSON.stringify(explanation.reasons.map((reason: any) => reason.code))), [
    'unavailable', 'latency', 'stability', 'samples', 'fail_streak', 'freshness',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(explanation.reasons.map((reason: any) => reason.points))), [55, 25, 15, 10, 10, 5]);
  assert.equal(explanation.reasons[0].nextStep, 'Confirm the node should remain, then retest it manually.');
  assert.equal(explanation.score, result.score);
  assert.equal(result.score, 0);
});

test('quality explanation describes the implemented history slice and sample-count tiers', () => {
  const context: any = {};
  runInNewContext(quality, context);
  const engine = context.SubHubNodeQuality;
  const now = Date.parse('2026-12-12T12:00:00Z');
  const records = Array.from({ length: 14 }, (_, index) => ({
    t: new Date(now - index * 60000).toISOString(), ok: 1,
    reason: index < 13 ? 'udp_unsupported' : undefined,
  }));
  records.push({ t: new Date(now).toISOString(), ok: 1, reason: undefined });
  const result = engine.scoreNodeQuality({ status: 'alive', last_check: new Date(now).toISOString(), latency_ms: 10, history: records }, now);
  const explanation = engine.explainQuality(result);
  assert.equal(result.samples, 2);
  assert.equal(explanation.evidence.coverage, 'limited');
  assert.match(explanation.reasons.find((reason: any) => reason.code === 'samples').detail, /历史队列末尾 14 条/);
  assert.match(explanation.reasons.find((reason: any) => reason.code === 'samples').nextStep, /不同时段手动测活/);
});

test('latency and freshness explanations identify the selected threshold without inventing measurements', () => {
  const context: any = {};
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  const engine = context.SubHubNodeQuality;
  const now = Date.parse('2026-12-12T12:00:00Z');
  const input = (latency: number, hoursAgo: number) => ({ status: 'alive', latency_ms: latency,
    last_check: new Date(now - hoursAgo * 3600000).toISOString(), history: [] });
  for (const [latency, points, threshold] of [[201, 5, 200], [501, 15, 500], [1001, 25, 1000], [3001, 35, 3000]]) {
    const result = engine.scoreNodeQuality(input(latency, 1), now);
    const detail = engine.explainQuality(result).reasons.find((reason: any) => reason.code === 'latency')?.detail;
    assert.equal(result.deductions.find((item: any) => item.code === 'latency')?.points, points);
    assert.match(detail, new RegExp(`超过 ${threshold} ms`));
    assert.match(detail, /不包含精确实测值/);
  }
  for (const [hoursAgo, points, threshold] of [[25, 5, '24 小时'], [73, 15, '72 小时'], [169, 25, '7 天']]) {
    const result = engine.scoreNodeQuality(input(0, hoursAgo), now);
    const detail = engine.explainQuality(result).reasons.find((reason: any) => reason.code === 'freshness')?.detail;
    assert.equal(result.deductions.find((item: any) => item.code === 'freshness')?.points, points);
    assert.match(detail, new RegExp(`超过 ${threshold}`));
    assert.match(detail, /不使用节点入库时间/);
  }
  const english = engine.explainQuality(engine.scoreNodeQuality(input(600, 73), now), 'en');
  assert.match(english.reasons.find((reason: any) => reason.code === 'latency').detail, /exceeded 500 ms/);
  assert.match(english.reasons.find((reason: any) => reason.code === 'freshness').detail, /exceeded 72 hours/);
});
