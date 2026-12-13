import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-business-copy.js', import.meta.url), 'utf8');
const scoring = readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8');

function fixture() {
  const root = { childNodes: [], elements: [], querySelectorAll() { return this.elements; }, contains(node) { return this === node || this.elements.includes(node) || this.elements.some(item => item.childNodes.includes(node)); } };
  const make = (label, attributes = {}) => {
    const child = { nodeType: 3, nodeValue: label, isConnected: true };
    const element = { nodeType: 1, tagName: 'BUTTON', childNodes: [child], attributes,
      getAttribute(key) { return this.attributes[key] ?? null; }, setAttribute(key, value) { this.attributes[key] = value; } };
    root.elements.push(element); return { element, child };
  };
  const staticButton = make('  导出备份  ', { title: '导出备份', href: '导出备份' });
  const icon = { nodeType: 1, tagName: 'SVG' }; staticButton.element.childNodes.unshift(icon);
  const context = { window: {}, document: root, fetch() { assert.fail('translations must be local'); } };
  runInNewContext(source, context);
  runInNewContext(scoring, context);
  return { api: context.window.SubHubBusinessCopy, score: context.SubHubNodeQuality.scoreNodeQuality, root, make, staticButton, icon };
}

test('static business strings translate both ways without replacing icons or unsafe attributes', () => {
  const view = fixture();
  view.api.apply(view.root, 'en');
  assert.equal(view.staticButton.child.nodeValue, '  Export backup  ');
  assert.equal(view.staticButton.element.childNodes[0], view.icon);
  assert.equal(view.staticButton.element.attributes.title, 'Export backup');
  assert.equal(view.staticButton.element.attributes.href, '导出备份');
  view.api.apply(view.root, 'zh-CN');
  assert.equal(view.staticButton.child.nodeValue, '  导出备份  ');
  assert.equal(view.staticButton.element.attributes.title, '导出备份');
  assert.ok(Object.keys(view.api.catalog).length >= 240);
});

test('untrusted dynamic node labels, edited contents and arbitrary server errors are preserved', () => {
  const view = fixture();
  const userNode = view.make('导出备份');
  view.staticButton.child.nodeValue = 'Administrator-supplied name';
  view.api.apply(view.root, 'en');
  assert.equal(userNode.child.nodeValue, '导出备份');
  assert.equal(view.staticButton.child.nodeValue, 'Administrator-supplied name');
  for (const value of ['constructor', '<img src=x onerror=alert(1)>', '数据库读取失败 secret.invalid', '供应商订阅']) assert.equal(view.api.text(value, 'en'), value);
  assert.equal(view.api.text('导出备份'), '导出备份');
});

test('every scoring branch translates reason evidence without changing numeric scores', () => {
  const view = fixture(), now = Date.parse('2026-12-12T00:00:00Z');
  const history = [0, 1, 1].map((ok, index) => ({ ok, ms: 10, t: new Date(now - index * 1000).toISOString() }));
  const inputs = [{}, { status: 'alive', latency_ms: 10, last_check: new Date(now).toISOString(), history: history.map(item => ({ ...item, ok: 1 })) },
    ...[null, 201, 501, 1001, 3001].map(latency_ms => ({ status: 'dead', latency_ms, history, fail_streak: 4 })),
    ...[25, 73, 169].map(hours => ({ status: 'alive', latency_ms: 10, last_check: new Date(now - hours * 3600000).toISOString() })),
    { status: 'unknown', latency_ms: 20, history: [] }, { status: 'dead', fail_streak: 1e100 }];
  for (const node of inputs) {
    const result = view.score(node, now);
    const translated = view.api.translateQuality(result, 'en');
    assert.equal(translated.score, result.score); assert.equal(translated.samples, result.samples); assert.equal(translated.grade, result.grade);
    assert.ok(translated.reasons.every(reason => !/[\u3400-\u9fff]/.test(reason)), translated.reasons.join(';'));
    assert.deepEqual(JSON.parse(JSON.stringify(view.api.translateQuality(result, 'zh-CN'))), JSON.parse(JSON.stringify(result)));
    assert.deepEqual(translated.deductions.map(item => item.points), result.deductions.map(item => item.points));
  }
});

test('quality interpolation preserves counts, thresholds and deductions and leaves unknown evidence unchanged', () => {
  const view = fixture();
  assert.equal(view.api.qualityReason('最近 14 次测活有 9 次失败（−19）', 'en'), '9 failures in the latest 14 probes (−19)');
  assert.equal(view.api.qualityReason('连续失败 100 次（−20）', 'en'), '100 consecutive failures (−20)');
  assert.equal(view.api.qualityReason('TCP 延迟超过 3000 ms（−35）', 'en'), 'TCP latency exceeds 3000 ms (−35)');
  assert.equal(view.api.qualityReason('private source failed <secret>', 'en'), 'private source failed <secret>');
  const original = { score: 50, label: '一般', reasons: ['最近 14 次测活有 9 次失败（−19）'], deductions: [{ points: 19, reason: '最近 14 次测活有 9 次失败（−19）' }] };
  const translated = view.api.translateQuality(original, 'en');
  assert.equal(translated.label, 'Fair'); assert.notEqual(translated, original); assert.equal(original.label, '一般');
});

test('trusted dynamic business states and templates preserve parameters as text', () => {
  const view = fixture();
  assert.equal(view.api.text('解析中…', 'en'), 'Parsing…');
  assert.equal(view.api.text('删除节点', 'en'), 'Delete node');
  assert.equal(view.api.text('分享链接包含连接凭证，请勿泄露。', 'en'), 'The share link contains connection credentials. Keep it private.');
  assert.equal(view.api.format('summary', { total: 10, alive: 5, dead: 3, unknown: 2 }, 'en'), '10 nodes · 5 alive · 3 unavailable · 2 untested');
  assert.equal(view.api.format('selected', { count: 0 }, 'en'), '0 nodes selected');
  assert.equal(view.api.format('results', { count: 3 }, 'zh-CN'), '当前结果 3 个');
  assert.equal(view.api.format('quality', { score: 90, grade: '<unsafe>', reasons: '<script>' }, 'en'), 'Quality: 90 · <unsafe>. <script>');
  assert.equal(view.api.format('results', { count: Infinity }, 'en'), '{count} current results');
  assert.equal(view.api.format('results', Object.create({ count: 3 }), 'en'), '{count} current results');
  assert.equal(view.api.format('constructor', {}, 'en'), 'constructor');
});
