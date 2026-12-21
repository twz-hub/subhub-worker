import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const quality = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');
const coverage = readFileSync(new URL('../static/node-evidence-coverage.js', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('../static/node-workspace.js', import.meta.url), 'utf8');
const sorting = app.slice(app.indexOf('let sortedNodeCache ='), app.indexOf('/* ---------------- 节点详情弹窗'));

function engine() {
  const context = { Date, document: { createElement: () => ({}) } };
  runInNewContext(quality + '\n' + coverage, context);
  return context.SubHubNodeEvidenceCoverage;
}

function sampledNode(samples, id = String(samples)) {
  const timestamp = new Date().toISOString();
  return { id, status: 'alive', latency_ms: 20, last_check: timestamp,
    history: Array.from({ length: samples }, () => ({ t: timestamp, ok: 1, ms: 20 })) };
}

test('coverage categories enforce bounded evidence bands and distinguish unrated, unknown, and errors', () => {
  const module = engine();
  assert.deepEqual([0, 2, 3, 7, 8, 14].map(samples => module.classify({ score: 80, samples })),
    ['limited', 'limited', 'developing', 'developing', 'broader', 'broader']);
  assert.equal(module.classify({ score: null, samples: 0 }), 'unrated');
  assert.equal(module.classify({ score: null, samples: 8 }), 'unknown');
  assert.equal(module.classify({ score: 80, samples: null }), 'unknown');
  assert.equal(module.classify({ score: '80', samples: 8 }), 'unknown');
  assert.equal(module.classify({ error: true }), 'error');
  assert.equal(module.isFilter('developing'), true);
  assert.equal(module.isFilter('private-account-value'), false);
  assert.equal(module.matches({ score: 80, samples: 7 }, 'developing'), true);
  assert.equal(module.matches({ score: 80, samples: 7 }, 'broader'), false);
  assert.equal(module.matches({ score: 80, samples: 7 }, 'private-account-value'), false);
});

test('coverage counts use loaded samples only and never expose node identity or mutate inventory', () => {
  const module = engine();
  const nodes = [sampledNode(2, 'private-node'), sampledNode(3), sampledNode(8), { status: 'unknown' }, { status: 'alive' }];
  const original = structuredClone(nodes);
  const tally = module.counts(nodes, node => {
    if (node.status === 'alive' && node.id === undefined) throw new Error('private score failure');
    if (node.status === 'unknown') return { score: null, samples: 0 };
    return { score: 80, samples: node.history.length };
  });
  assert.deepEqual(JSON.parse(JSON.stringify(tally)), { limited: 1, developing: 1, broader: 1, unrated: 1, unknown: 0, error: 1 });
  assert.deepEqual(nodes, original);
  assert.doesNotMatch(JSON.stringify(tally), /private-node/);
});

test('sample picker updates counts in place, keeps selection and localizes accessible labels', () => {
  let language = 'zh-CN';
  const context = { Date, document: { createElement: () => ({}) }, SubHubI18n: { getLang: () => language } };
  runInNewContext(quality + '\n' + coverage, context);
  const module = context.SubHubNodeEvidenceCoverage;
  const picker = { value: 'developing', children: ['', 'limited', 'developing', 'broader', 'unrated', 'unknown', 'error']
    .map(value => ({ value, textContent: 'old label' })), replaced: 0,
    get options() { return this.children; },
    replaceChildren(...children) { this.replaced++; this.children = children; } };
  const nodes = [sampledNode(2), sampledNode(3), sampledNode(8), { status: 'unknown' }];
  const selectedOption = picker.children[2];
  module.render(picker, nodes, 'developing', node => ({ score: node.status === 'unknown' ? null : 80, samples: node.history?.length ?? 0 }));
  assert.equal(picker.value, 'developing');
  assert.equal(picker.children[2], selectedOption);
  assert.equal(picker.children[2].textContent, '样本初步（3–7 次） · 1');
  assert.equal(picker.replaced, 0);
  language = 'en';
  module.render(picker, nodes, 'developing', node => ({ score: node.status === 'unknown' ? null : 80, samples: node.history?.length ?? 0 }));
  assert.equal(picker.children[2].textContent, 'Developing sample breadth (3–7) · 1');
  assert.equal(picker.value, 'developing');
  assert.equal(picker.replaced, 0);
});

test('dynamic picker binds once, exposes load state, and rerenders through workspace state', () => {
  const calls = [];
  const picker = { value: '', disabled: true, dataset: {}, addEventListener: (name, handler) => calls.push([name, handler]),
    children: [], replaceChildren(...children) { this.children = children; }, ownerDocument: { createElement: () => ({}) } };
  const status = { hidden: false };
  const summary = { children: [], ownerDocument: { createElement: () => ({}) }, replaceChildren(...children) { this.children = children; } };
  const makeElement = () => ({ className: '', textContent: '' });
  const document = { getElementById: id => ({ qualityCoverageFilter: picker, qualityCoverageStatus: status,
    nodeWorkspaceSummary: summary })[id], createElement: makeElement };
  const context = { document, Date, SubHubI18n: { getLang: () => 'en' },
    applyLocalNodeFacet: (...args) => calls.push(args) };
  runInNewContext(quality + '\n' + coverage, context);
  const module = context.SubHubNodeEvidenceCoverage;
  const nodes = [sampledNode(8)];
  const getScore = () => ({ score: 90, samples: 8 });
  module.renderPanel({ nodes, qualityCoverageFilter: 'broader', filters: {} }, getScore, nodes);
  assert.equal(picker.disabled, false);
  assert.equal(status.hidden, true);
  assert.equal(picker.dataset.coverageBound, 'true');
  assert.equal(picker.value, 'broader');
  assert.equal(calls.length, 1);
  calls[0][1]({ target: { value: 'limited' } });
  assert.deepEqual(calls[1], ['qualityCoverageFilter', 'limited']);
  assert.match(summary.children.at(-1).textContent, /Broader sample breadth/);
});

test('summary distinguishes empty inventory from zero-match filters and only renders text nodes', () => {
  const module = engine();
  let language = 'zh-CN';
  const parent = { children: [{ className: 'workspace-stat', textContent: 'base summary' }],
    ownerDocument: { createElement: () => ({}) },
    replaceChildren(...children) { this.children = children; } };
  module.appendSummary(parent, [], '', false);
  assert.equal(parent.children[1].textContent, '暂无样本覆盖 · 暂无节点数据');
  module.appendSummary(parent, [], 'limited', true);
  assert.equal(parent.children.at(-1).textContent, '当前筛选无匹配节点 · 没有可汇总的样本覆盖 · 样本覆盖：样本有限（0–2 次） · 当前匹配 0 个');
  module.appendSummary(parent, [sampledNode(3)], 'developing', true);
  assert.match(parent.children.at(-1).textContent, /样本初步（3–7 次） · 当前匹配 1 个/);
  const context = { Date, document: { createElement: () => ({}) }, SubHubI18n: { getLang: () => language } };
  runInNewContext(coverage, context);
  language = 'en';
  context.SubHubNodeEvidenceCoverage.appendSummary(parent, [], '', true);
  assert.equal(parent.children.at(-1).textContent, 'No nodes match these filters · Sample breadth has no matching data');
  assert.equal(parent.innerHTML, undefined);
});

test('node list intersects coverage with existing local filters without mutating loaded records', () => {
  const nodes = [sampledNode(2), sampledNode(3), sampledNode(8)];
  const state = { nodes, sortMode: 'default', qualityFilter: '', qualityReasonFilter: '', qualityCoverageFilter: 'developing',
    protocolFilter: '', sourceFilter: '' };
  const context = { Date, state };
  runInNewContext(quality + '\n' + coverage + '\n' + workspace, context);
  const sort = runInNewContext(sorting + '\n;sortedNodes', context);
  assert.deepEqual(Array.from(sort(), node => node.history.length), [3]);
  state.protocolFilter = 'ss';
  assert.deepEqual(Array.from(sort(), node => node.history.length), []);
  assert.equal(nodes.length, 3);
});
