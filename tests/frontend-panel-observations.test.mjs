import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/panel-observations.js', import.meta.url), 'utf8');
class Element {
  children = []; events = {}; attributes = {}; hidden = false; value = ''; text = '';
  className = ''; disabled = false; type = ''; focused = false; focusCalls = 0; focusOptions = null; validity = { badInput: false };
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren() { this.children = []; this.text = ''; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, handler) { this.events[name] = handler; }
  focus(options) { if (this.disabled) return; this.focused = true; this.focusCalls++; this.focusOptions = options; }
  remove() { this.removed = true; }
}
const audit = () => ({ scope: 'this_coordinator_admin_operations', entries: [{ id: 1, at: new Date().toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success', token: 'PRIVATE' }], nextCursor: 'PRIVATE_CURSOR' });
function walk(node, output = []) {
  for (const child of node?.children || []) { output.push(child); walk(child, output); }
  return output;
}
function control(root, key) {
  return walk(root).find(node => node.getAttribute?.('data-observation-control') === key);
}
function tableRows(root) {
  return walk(root).filter(node => node.tag === 'tr' && node.children?.length && node.children[0].tag === 'td');
}
function fixture() {
  let admin = true, epoch = 1, handler = async () => audit(), exportHandler = async () => true, clock = Date.now();
  const requests = [], saved = [], window = {};
  class Clock extends Date { static now() { return clock; } }
  runInNewContext(source, { window, Date: Clock, document: { createElement: tag => new Element(tag) }, setInterval() { assert.fail('no polling'); } });
  const api = window.SubHubPanelObservations;
  api.bind({
    authorized: () => admin,
    epoch: () => epoch,
    api: path => { requests.push(path); return handler(); },
    getNodes: () => [{ id: 'PRIVATE_NODE' }],
    exportFile: (name, content, type) => { saved.push({ name, content, type }); return exportHandler(name, content, type); },
  });
  const root = api.mount(new Element('main'));
  const select = root.children[1].children[0].children[0];
  return { api, root, requests, saved, select, clock: () => clock, handler(value) { handler = value; }, exportHandler(value) { exportHandler = value; }, logout() { admin = false; epoch++; api.sync(); }, login() { admin = true; epoch++; api.sync(); }, advance(value) { clock += value; } };
}

test('manual audit reads cache and strict projection hides arbitrary payload fields', async () => {
  const view = fixture(); assert.equal(view.requests.length, 0);
  assert.equal(await view.api.refresh(), true); assert.deepEqual(view.requests, ['/api/audit?limit=50']);
  assert.match(view.root.textContent, /POST \/api\/settings/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  assert.match(view.root.textContent, /HTTP 成功不保证/);
  await view.api.refresh(); assert.equal(view.requests.length, 1);
  view.advance(60001); await view.api.refresh(); assert.equal(view.requests.length, 2);
});

test('audit unknown actions and contradictory outcomes reject without exposing data', async () => {
  for (const change of [value => { value.entries[0].action = 'POST /PRIVATE'; }, value => { value.entries[0].outcome = 'failed'; }]) {
    const view = fixture(), value = audit(); change(value); view.handler(async () => value);
    assert.equal(await view.api.refresh(), false); assert.match(view.root.textContent, /暂不可用/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  }
});

test('labels show safe free text with anonymous numbers and reject credential-like URLs', async () => {
  const view = fixture(); view.select.value = 'labels'; view.select.events.change();
  view.handler(async () => ({ labels: [{ id: 'PRIVATE', group: '<img onerror=x>', tags: ['生产'], updatedAt: Date.now() - 1000 }] }));
  assert.equal(await view.api.refresh(), true); assert.match(view.root.textContent, /<img onerror=x>/); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  assert.deepEqual(view.requests, ['/api/subs/labels']);
  view.api.clear(); view.handler(async () => ({ labels: [{ group: 'https://PRIVATE/token', tags: [], updatedAt: null }] }));
  assert.equal(await view.api.refresh(), false); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
});

test('regional observations remain explicitly unverified and unknown is not failure', async () => {
  const view = fixture(); view.select.value = 'regional'; view.select.events.change();
  view.handler(async () => ({ version: 1, scope: 'admin_reported_unverified_regional_observations', generatedAt: new Date().toISOString(), nodes: [{ nodeId: 'PRIVATE', regions: [{ region: 'jp', samples: 1, measuredSamples: 0, unknownSamples: 1, successRatePercent: null, latestAt: new Date().toISOString(), latestStatus: 'unknown', latestLatencyMs: null, stale: true }] }] }));
  assert.equal(await view.api.refresh(), true); assert.match(view.requests[0], /^\/api\/health\/regional\?ids=/);
  assert.match(view.root.textContent, /不是 Cloudflare 多地区实测/); assert.match(view.root.textContent, /过期，当前未知/); assert.doesNotMatch(view.root.textContent, /PRIVATE|0%/);
});

test('missing endpoint errors and late requests never leak or cross accounts', async () => {
  const view = fixture(); view.handler(async () => { throw new Error('PRIVATE upstream 404'); });
  assert.equal(await view.api.refresh(), false); assert.doesNotMatch(view.root.textContent, /PRIVATE/);
  let finish; view.handler(() => new Promise(resolve => { finish = resolve; })); const pending = view.api.refresh();
  view.logout(); finish(audit()); assert.equal(await pending, false); assert.equal(view.root.hidden, true); assert.equal(view.root.children[3].textContent, '');
  view.login(); assert.equal(view.root.hidden, false); assert.equal(view.requests.length, 2);
});

test('keyword, date and outcome filters remain local and restore focus after rerender', async () => {
  const view = fixture(), now = view.clock();
  view.handler(async () => ({ scope: 'this_coordinator_admin_operations', entries: [
    { at: new Date(now - 3_600_000).toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success' },
    { at: new Date(now - 26 * 3_600_000).toISOString(), actor: 'admin', action: 'POST /api/nodes/delete', status: 404, outcome: 'rejected' },
    { at: new Date(now - 50 * 3_600_000).toISOString(), actor: 'admin', action: 'POST /api/restore', status: 500, outcome: 'failed' },
  ] }));
  assert.equal(await view.api.refresh(), true);
  const query = control(view.root, 'query'); query.value = 'nodes'; query.events.input();
  assert.equal(control(view.root, 'query').focused, true); assert.equal(control(view.root, 'query').focusOptions.preventScroll, true); assert.match(view.root.textContent, /1 \/ 3/); assert.match(view.root.textContent, /POST \/api\/nodes\/delete/); assert.doesNotMatch(view.root.textContent, /POST \/api\/settings/);
  const mode = control(view.root, 'mode'); mode.value = 'rejected'; mode.events.change(); assert.equal(control(view.root, 'mode').focused, true); assert.match(view.root.textContent, /1 \/ 3/);
  const reset = control(view.root, 'reset'); reset.events.click(); assert.equal(control(view.root, 'query').focused, true); assert.match(view.root.textContent, /3 \/ 3/); assert.match(view.root.textContent, /已清除本地筛选/);
  const date = control(view.root, 'date'); date.value = new Date(now - 26 * 3_600_000).toISOString().slice(0, 10); date.events.change(); assert.match(view.root.textContent, /1 \/ 3/); assert.equal(control(view.root, 'date').focused, true);
  const invalidDate = control(view.root, 'date'); invalidDate.value = ''; invalidDate.validity.badInput = true; invalidDate.events.change();
  assert.equal(control(view.root, 'date').value, new Date(now - 26 * 3_600_000).toISOString().slice(0, 10)); assert.equal(control(view.root, 'date').focused, true); assert.match(view.root.textContent, /日期格式不完整或无效/); assert.match(view.root.textContent, /1 \/ 3/);
  assert.deepEqual(view.api.filteredRows('audit', { rows: [['2026-01-01T00:00:00.000Z', 'x', '200', 'success']] }, 'x', '', 'all').length, 1);
});

test('sort order is deterministic and does not mutate the cached snapshot', async () => {
  const view = fixture(), now = view.clock();
  const entries = [
    { at: new Date(now - 1_000).toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success' },
    { at: new Date(now - 3_000).toISOString(), actor: 'admin', action: 'POST /api/nodes/delete', status: 404, outcome: 'rejected' },
  ];
  view.handler(async () => ({ scope: 'this_coordinator_admin_operations', entries })); await view.api.refresh();
  const sort = control(view.root, 'sort'); sort.value = 'oldest'; sort.events.change();
  assert.equal(control(view.root, 'sort').focused, true); assert.match(tableRows(view.root)[0].textContent, /POST \/api\/nodes\/delete/);
  sort.value = 'newest'; sort.events.change(); assert.match(tableRows(view.root)[0].textContent, /POST \/api\/settings/);
  assert.equal(entries[0].action, 'POST /api/settings'); assert.equal(view.api.sortRows('audit', [['bad', 'b'], ['2026-01-01T00:00:00Z', 'a']], 'newest')[0][1], 'a');
  const missingDateRows = [['1', 'Missing timestamp', '—', '—'], ['2', 'Available timestamp', '—', '2026-01-01T00:00:00.000Z']];
  for (const order of ['newest', 'oldest']) assert.equal(view.api.sortRows('labels', missingDateRows, order).at(-1)[1], 'Missing timestamp');
});

test('CSV and JSON exports use an allowlist, escape cells and enforce the row bound', async () => {
  const view = fixture(), now = view.clock();
  view.handler(async () => ({ scope: 'this_coordinator_admin_operations', entries: Array.from({ length: 50 }, (_, index) => ({
    at: new Date(now - index * 1_000).toISOString(), actor: 'admin', action: 'POST /api/settings', status: 200, outcome: 'success', token: 'PRIVATE', cursor: 'PRIVATE_CURSOR', nodeId: 'PRIVATE_NODE',
  })) }));
  await view.api.refresh();
  const csv = view.api.exportText('audit', [['2026-01-01T00:00:00.000Z', 'a"b', '200', 'success']], 'csv');
  assert.match(csv, /"a""b"/); assert.doesNotMatch(csv, /PRIVATE/);
  const formulaCsv = view.api.exportText('labels', [['=1', '+SUM(A1:A2)', '-1+1', '@SUM(A1:A2)']], 'csv');
  assert.match(formulaCsv, /"'=1/); assert.match(formulaCsv, /"'\+SUM/); assert.match(formulaCsv, /"'-1\+1"/); assert.match(formulaCsv, /"'@SUM/);
  const formulaJson = JSON.parse(view.api.exportText('labels', [['1', '=2+2', '+3', '-4', '@5']], 'json'));
  assert.equal(formulaJson.rows[0][1], '=2+2');
  const json = JSON.parse(view.api.exportText('audit', Array.from({ length: 60 }, () => ['2026-01-01T00:00:00.000Z', 'POST /api/settings', '200', 'success']), 'json'));
  assert.equal(json.rows.length, 50); assert.deepEqual(json.columns, ['utc', 'action', 'status', 'outcome']);
  const exportButton = control(view.root, 'export-csv'); const pending = exportButton.events.click();
  assert.equal(exportButton.focused, false); assert.equal(exportButton.getAttribute('aria-disabled'), 'true'); assert.match(view.root.textContent, /正在准备导出/);
  await pending;
  assert.equal(view.saved.length, 1); assert.equal(view.saved[0].name, 'observations-audit.csv'); assert.match(view.root.textContent, /导出已生成/); assert.equal(control(view.root, 'export-csv').focused, true);
});

test('export status is not written back after account or epoch changes', async () => {
  const view = fixture();
  view.handler(async () => audit()); await view.api.refresh();
  let finishExport; view.exportHandler(() => new Promise(resolve => { finishExport = resolve; }));
  const pending = control(view.root, 'export-json').events.click();
  assert.match(view.root.textContent, /正在准备导出/);
  view.logout(); view.login();
  view.handler(async () => ({ scope: 'this_coordinator_admin_operations', entries: [{ at: new Date().toISOString(), actor: 'admin', action: 'POST /api/restore', status: 200, outcome: 'success' }] }));
  await view.api.refresh();
  finishExport(true); assert.equal(await pending, true);
  assert.equal(view.root.hidden, false); assert.match(view.root.textContent, /POST \/api\/restore/); assert.doesNotMatch(view.root.textContent, /导出已生成/);
});

test('export helper rejects unauthorized, unsupported and empty requests', async () => {
  const view = fixture();
  assert.equal(await view.api.exportRows('audit', { rows: [] }, 'csv'), false);
  assert.equal(await view.api.exportRows('audit', { rows: [['utc', 'action', '200', 'success']] }, 'xml'), false);
  view.logout(); assert.equal(await view.api.exportRows('audit', { rows: [['utc', 'action', '200', 'success']] }, 'csv'), false);
});

test('Escape clears one local control and bounded helpers normalize hostile filter arguments', async () => {
  const view = fixture(); view.handler(async () => audit()); await view.api.refresh();
  const query = control(view.root, 'query'); query.value = 'settings'; query.events.input();
  const currentQuery = control(view.root, 'query'); currentQuery.events.keydown({ key: 'Escape' });
  assert.match(view.root.textContent, /已清除关键词筛选/); assert.match(view.root.textContent, /1 \/ 1/);
  assert.equal(view.api.filteredRows('audit', { rows: [['2026-01-01T00:00:00.000Z', 'x', '200', 'success']] }, 'x' + ' '.repeat(400), 'not-a-date', 'bogus').length, 1);
  assert.equal(view.api.sortRows('audit', [['bad', 'b'], ['2026-01-01T00:00:00.000Z', 'a']], 'bogus')[0][1], 'a');
});

test('large filtered snapshots disclose the export cap without hiding table rows', async () => {
  const view = fixture(); view.select.value = 'labels'; view.select.events.change();
  view.handler(async () => ({ labels: Array.from({ length: 60 }, (_, index) => ({ group: 'group-' + index, tags: ['tag'], updatedAt: null })) }));
  await view.api.refresh(); assert.match(view.root.textContent, /导出最多保留当前排序下前 50 条/); assert.equal(tableRows(view.root).length, 60);
});
