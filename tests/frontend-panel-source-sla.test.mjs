import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/panel-source-sla.js', import.meta.url), 'utf8');

class Element {
  constructor(tag = 'div', ownerDocument = null) {
    this.tagName = tag;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.events = {};
    this.hidden = false;
    this.disabled = false;
    this.parentNode = null;
    this.value = '';
    this.textContent = '';
  }
  append(...items) { items.forEach(item => this.appendChild(item)); }
  appendChild(item) {
    if (item.parentNode) item.parentNode.children.splice(item.parentNode.children.indexOf(item), 1);
    item.parentNode = this;
    this.children.push(item);
    return item;
  }
  replaceChildren(...items) { this.children.forEach(item => { item.parentNode = null; }); this.children = []; this.textContent = ''; this.append(...items); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(name, callback) { this.events[name] = callback; }
  click() { this.clicked = true; return this.events.click?.({ target: this }); }
  focus() { this.focused = true; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  remove() {
    this.removed = true;
    if (this.parentNode) {
      const index = this.parentNode.children.indexOf(this);
      if (index >= 0) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    }
  }
  insertBefore(item, before) {
    item.parentNode = this;
    const index = this.children.indexOf(before);
    this.children.splice(index < 0 ? this.children.length : index, 0, item);
  }
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function fixture({ admin = true } = {}) {
  const calls = [];
  const downloads = [];
  const downloadUrls = new Map();
  const storedValues = new Map();
  let nextUrl = 1;
  let allowed = admin;
  let owner = 4;
  let accountId = 'admin-1';
  const document = { activeElement: null };
  document.body = new Element('body', document);
  document.createElement = tag => new Element(tag, document);
  const parent = new Element('main', document);
  const URL = {
    createObjectURL(blob) {
      const url = `blob:source-sla-${nextUrl++}`;
      downloads.push({ blob, url });
      downloadUrls.set(url, blob);
      return url;
    },
    revokeObjectURL(url) { downloadUrls.delete(url); },
  };
  const localStorage = {
    getItem(key) { return storedValues.has(key) ? storedValues.get(key) : null; },
    setItem(key, value) { storedValues.set(key, String(value)); },
  };
  const context = { globalThis: null, document, Date, Blob, URL, localStorage, setTimeout(callback) { callback(); } };
  context.globalThis = context;
  runInNewContext(script, context);
  const panel = context.SubHubPanelSourceSla;
  panel.bind({
    authorized: () => allowed,
    epoch: () => owner,
    getUser: () => accountId,
    api(path, options) {
      const task = deferred();
      calls.push({ path, options, ...task });
      return task.promise;
    },
  });
  let root = panel.mount(parent);
  const all = () => [root, ...root.children.flatMap(walkChildren)];
  return {
    panel, parent, document, get root() { return root; }, calls, all,
    downloads, downloadUrls,
    control(name) { return all().find(item => item.dataset.sourceSlaInput === name); },
    filter(name) { return all().find(item => item.dataset.sourceSlaFilter === name); },
    action(name) { return all().find(item => item.dataset.sourceSlaAction === name); },
    button(label) { return all().find(item => item.tagName === 'button' && item.textContent === label); },
    setAuth(value) { allowed = value; owner++; },
    setOwner(value) { owner = value; },
    setUser(value) { accountId = value; owner++; },
    storage: storedValues,
    storageKey(user = accountId) { return `subhub.source-sla.views.v1.${encodeURIComponent(user)}`; },
    remount(nextParent = parent) { root = panel.mount(nextParent); return root; },
  };
}

function walkChildren(node) { return [node, ...(node.children || []).flatMap(walkChildren)]; }
const walk = node => [node.textContent, ...(node.children || []).map(walk)].join(' ');
function tableRows(view, captionText) {
  const caption = view.all().find(item => item.tagName === 'caption' && item.textContent.includes(captionText));
  const body = caption?.parentNode?.children.find(item => item.tagName === 'tbody');
  return body?.children.map(row => row.children[0]?.textContent) || [];
}
function pagerButton(view, label, action) {
  const nav = view.all().find(item => item.tagName === 'nav' && item.getAttribute('aria-label') === label);
  return nav?.children.find(item => item.textContent === action);
}

const policy = { version: 1, staleAfterMs: 7 * 86400000, minimumAttempts: 5, maximumFailureRate: 0.5 };
const rawReport = {
  version: 1,
  generatedAt: Date.parse('2026-12-18T00:00:00.000Z'),
  policy,
  sources: [
    { sourceId: 'opaque-a', enabled: true, status: 'within_sla', unknownReason: null, attempts: 10, successes: 9,
      successAgeMs: 60000, staleInMs: 7 * 86400000 - 60000, findings: [] },
    { sourceId: 'opaque-b', enabled: true, status: 'breached', unknownReason: null, attempts: 10, successes: 2,
      successAgeMs: 2 * 86400000, staleInMs: 5 * 86400000,
      findings: [{ code: 'SLA_SYNC_FAILURE_RATE_EXCEEDED', severity: 'breach' }] },
    { sourceId: 'opaque-c', enabled: false, status: 'unknown', unknownReason: 'disabled', attempts: 0, successes: 0,
      successAgeMs: null, staleInMs: null, findings: [] },
  ],
  summary: { sourceCount: 3, enabledSources: 2, withinSla: 1, breached: 1, unknown: 1 },
};

function rawPreview(candidatePolicy = { ...policy, maximumFailureRate: 0.25 }) {
  return {
    version: 1,
    dryRun: true,
    sourceCount: 3,
    baseline: { policy, withinSla: 1, breached: 1, unknown: 1 },
    candidate: { policy: candidatePolicy, withinSla: 1, breached: 2, unknown: 0 },
    changes: [{ sourceId: 'opaque-c', before: { status: 'unknown', unknownReason: 'disabled', findingCodes: [] },
      after: { status: 'breached', unknownReason: null, findingCodes: ['SLA_SYNC_SUCCESS_STALE'] },
      introducedFindings: ['SLA_SYNC_SUCCESS_STALE'], clearedFindings: [], relevantPolicyDimensions: ['staleAfterMs'] }],
  };
}

function reportWithSources(count) {
  const sources = Array.from({ length: count }, (_, index) => {
    const ordinal = index + 1;
    const attempts = ordinal;
    const successes = Math.max(0, attempts - ordinal % 4);
    const status = ordinal % 3 === 0 ? 'unknown' : ordinal % 2 === 0 ? 'breached' : 'within_sla';
    const finding = ordinal % 2 === 0 ? 'SLA_SYNC_FAILURE_RATE_EXCEEDED'
      : ordinal % 5 === 0 ? 'SLA_SYNC_SUCCESS_STALE' : null;
    return {
      sourceId: `source-${String(ordinal).padStart(3, '0')}`,
      enabled: status !== 'unknown',
      status,
      unknownReason: status === 'unknown' ? 'insufficient_attempts' : null,
      attempts,
      successes,
      successAgeMs: ordinal * 60_000,
      staleInMs: Math.max(0, policy.staleAfterMs - ordinal * 60_000),
      findings: finding ? [{ code: finding, severity: status === 'breached' ? 'breach' : 'warning' }] : [],
    };
  });
  const counts = sources.reduce((summary, source) => {
    summary[source.status]++;
    if (source.enabled) summary.enabledSources++;
    return summary;
  }, { within_sla: 0, breached: 0, unknown: 0, enabledSources: 0 });
  return {
    version: 1,
    generatedAt: Date.parse('2026-12-18T00:00:00.000Z'),
    policy,
    sources,
    summary: {
      sourceCount: count,
      enabledSources: counts.enabledSources,
      withinSla: counts.within_sla,
      breached: counts.breached,
      unknown: counts.unknown,
    },
  };
}

function previewForSources(report, count = report.sources.length) {
  const baseline = { policy, withinSla: report.summary.withinSla, breached: report.summary.breached, unknown: report.summary.unknown };
  const candidate = { ...baseline, policy: { ...policy, maximumFailureRate: 0.25 } };
  return {
    version: 1,
    dryRun: true,
    sourceCount: report.summary.sourceCount,
    baseline,
    candidate,
    changes: report.sources.slice(0, count).map((source, index) => ({
      sourceId: source.sourceId,
      before: { status: source.status, unknownReason: source.unknownReason, findingCodes: source.findings.map(finding => finding.code) },
      after: { status: source.status === 'unknown' ? 'breached' : 'within_sla', unknownReason: null,
        findingCodes: source.status === 'unknown' ? ['SLA_SYNC_SUCCESS_STALE'] : [] },
      introducedFindings: source.status === 'unknown' ? ['SLA_SYNC_SUCCESS_STALE'] : [],
      clearedFindings: source.findings.map(finding => finding.code),
      relevantPolicyDimensions: [index % 2 ? 'minimumAttempts' : 'maximumFailureRate'],
    })),
  };
}

test('mount is administrator gated and performs no implicit API request', async () => {
  const member = fixture({ admin: false });
  assert.equal(member.calls.length, 0);
  assert.equal(member.root.hidden, true);
  assert.equal(await member.panel.refresh(), false);
  assert.equal(await member.panel.preview(), false);
});

test('manual evidence load renders anonymous, bounded and accessible source rows', async () => {
  const view = fixture();
  assert.equal(view.calls.length, 0);
  const refresh = view.button('读取当前证据');
  assert.ok(refresh);
  const loading = refresh.events.click();
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].path, '/api/subs/sla');
  view.calls[0].resolve(rawReport);
  assert.equal(await loading, true);
  const output = walk(view.root);
  assert.match(output, /累计保留的来源同步观察/);
  assert.match(output, /门槛内/);
  assert.match(output, /超出门槛/);
  assert.match(output, /同步停用，保持未知/);
  assert.match(output, /来源 1/);
  assert.match(output, /9 \/ 10 次成功/);
  assert.match(output, /最近成功 1 分钟前/);
  assert.match(output, /最近成功时间未知/);
  assert.match(output, /首次保留记录以来的累计值/);
  assert.doesNotMatch(output, /opaque-a|opaque-b|opaque-c/);
  assert.equal(view.root.getAttribute('aria-labelledby'), 'panel-source-sla-title');
  const headings = view.all().find(item => item.id === 'panel-source-sla-title');
  assert.equal(headings.textContent, '同步证据门槛预演台');
  const feedback = view.all().find(item => item.getAttribute('aria-live') === 'polite');
  assert.equal(feedback.getAttribute('role'), 'status');
});

test('candidate inputs send no request until explicit preview and show row-level changes', async () => {
  const view = fixture();
  const read = view.button('读取当前证据');
  const reading = read.events.click();
  view.calls[0].resolve(rawReport);
  await reading;
  view.control('maximumFailureRate').value = '25';
  view.control('maximumFailureRate').events.input();
  assert.equal(view.calls.length, 1, 'editing is local and cannot call the rate-limited preview endpoint');
  const previewButton = view.button('手动预演');
  const loading = previewButton.events.click();
  assert.equal(view.calls.length, 2);
  assert.equal(view.control('staleAfterHours').disabled, true, 'candidate inputs stay fixed while the preview request is in flight');
  assert.equal(view.calls[1].path, '/api/subs/sla/preview');
  assert.deepEqual(JSON.parse(view.calls[1].options.body), {
    version: 1, staleAfterMs: 7 * 86400000, minimumAttempts: 5, maximumFailureRate: 0.25,
  });
  view.calls[1].resolve(rawPreview());
  assert.equal(await loading, true);
  assert.equal(view.control('staleAfterHours').disabled, false);
  const output = walk(view.root);
  assert.match(output, /候选门槛/);
  assert.match(output, /来源 3/);
  assert.match(output, /未知.*超出门槛/);
  assert.match(output, /最近成功时间超过候选新鲜度门槛/);
  assert.doesNotMatch(output, /opaque-c/);
});

test('preview completion preserves focus moved outside the panel on success or failure', async () => {
  for (const failed of [false, true]) {
    const view = fixture();
    const reading = view.button('读取当前证据').events.click();
    view.calls[0].resolve(rawReport);
    await reading;
    const previewButton = view.button('手动预演');
    previewButton.focus();
    const loading = previewButton.events.click();
    const outside = new Element('button', view.document);
    outside.focus();
    if (failed) view.calls[1].reject(new Error('preview unavailable')); else view.calls[1].resolve(rawPreview());
    assert.equal(await loading, failed ? false : true);
    assert.equal(view.document.activeElement, outside);
  }
});

test('preview completion restores focus when the initiating focus was released', async () => {
  const view = fixture();
  const reading = view.button('读取当前证据').events.click();
  view.calls[0].resolve(rawReport);
  await reading;
  const previewButton = view.button('手动预演');
  previewButton.focus();
  const loading = previewButton.events.click();
  view.document.activeElement = view.document.body;
  view.calls[1].resolve(rawPreview());
  assert.equal(await loading, true);
  assert.equal(view.document.activeElement, previewButton);
  assert.equal(previewButton.focused, true);
});

test('editing a candidate threshold clears stale previews and invalid inputs do not POST', async () => {
  const view = fixture();
  const reading = view.button('读取当前证据').events.click();
  view.calls[0].resolve(rawReport);
  await reading;
  const run = view.button('手动预演');
  const previewing = run.events.click();
  view.calls[1].resolve(rawPreview());
  assert.equal(await previewing, true);
  const before = view.calls.length;
  view.control('minimumAttempts').value = '101';
  view.control('minimumAttempts').events.input();
  assert.equal(view.calls.length, before);
  assert.match(walk(view.root), /旧预演已清除/);
  const invalid = await view.button('手动预演').events.click();
  assert.equal(invalid, false);
  assert.equal(view.calls.length, before);
  view.control('minimumAttempts').value = '5';
  view.control('maximumFailureRate').value = '';
  assert.equal(await view.button('手动预演').events.click(), false);
  assert.equal(view.calls.length, before, 'an empty zero-capable field must not silently become a zero-percent threshold');
  assert.equal(view.control('maximumFailureRate').focused, true, 'invalid numeric input receives focus');
});

test('malformed replies and network errors never leak raw errors or stale output', async () => {
  const view = fixture();
  const first = view.button('读取当前证据').events.click();
  view.calls[0].resolve({ ...rawReport, sources: [{ ...rawReport.sources[0], sourceId: 'https://secret.invalid/token' }] });
  assert.equal(await first, false);
  assert.match(walk(view.root), /响应不完整或请求失败/);
  assert.doesNotMatch(walk(view.root), /secret\.invalid|token/);
  const retry = view.button('读取当前证据').events.click();
  view.calls[1].reject(new Error('https://secret.invalid/token'));
  assert.equal(await retry, false);
  assert.doesNotMatch(walk(view.root), /secret\.invalid|token/);
});

test('logout invalidates late source and preview replies and clears private data', async () => {
  const view = fixture();
  const first = view.button('读取当前证据').events.click();
  view.setAuth(false);
  view.panel.clear();
  view.calls[0].resolve(rawReport);
  assert.equal(await first, false);
  assert.doesNotMatch(walk(view.root), /来源 1|opaque-a/);

  view.setAuth(true);
  view.panel.bind({ authorized: () => true, epoch: () => 6,
    api(path, options) { const task = deferred(); view.calls.push({ path, options, ...task }); return task.promise; } });
  view.remount(new Element('main'));
  const reading = view.button('读取当前证据').events.click();
  view.calls.at(-1).resolve(rawReport);
  await reading;
  const previewing = view.button('手动预演').events.click();
  view.setOwner(7);
  view.panel.clear();
  view.calls.at(-1).resolve(rawPreview());
  assert.equal(await previewing, false);
  assert.doesNotMatch(walk(view.root), /候选门槛：|来源 3/);
});

test('source evidence supports stable anonymous filtering, sorting, paging and safe filtered exports', async () => {
  const view = fixture();
  const largeReport = reportWithSources(32);
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(largeReport);
  assert.equal(await loading, true);
  let rowNames = tableRows(view, '当前各来源状态');
  assert.equal(rowNames.length, 25);
  assert.ok(rowNames.includes('来源 1'));
  assert.ok(rowNames.includes('来源 25'));
  assert.ok(!rowNames.includes('来源 26'));
  assert.match(view.all().map(item => item.textContent).join(' '), /显示 1–25 \/ 32 个来源/);

  assert.equal(view.button('下一页').click(), undefined);
  rowNames = tableRows(view, '当前各来源状态');
  assert.equal(rowNames.length, 7);
  assert.ok(rowNames.includes('来源 26'));
  assert.ok(rowNames.includes('来源 32'));
  assert.match(view.all().map(item => item.textContent).join(' '), /显示 26–32 \/ 32 个来源/);

  const sort = view.filter('current-sort');
  sort.value = 'failure_rate';
  sort.events.change();
  rowNames = tableRows(view, '当前各来源状态');
  assert.equal(rowNames[0], '来源 1');
  assert.equal(rowNames[1], '来源 2');
  assert.match(view.all().map(item => item.textContent).join(' '), /显示 1–25 \/ 32 个来源/);
  assert.equal(view.button('导出筛选结果 JSON').click(), true);
  const allEvidence = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(allEvidence.matchingSourceCount, 32, 'export includes every filtered match, not only the visible page');
  assert.equal(allEvidence.records.at(-1).source, '来源 32');

  view.filter('current-status').value = 'breached';
  view.filter('current-status').events.change();
  view.filter('current-finding').value = 'SLA_SYNC_FAILURE_RATE_EXCEEDED';
  view.filter('current-finding').events.change();
  assert.equal(view.button('下一页').disabled, true);
  assert.equal(view.button('下一页').getAttribute('aria-label'), '来源证据分页：下一页');
  view.filter('current-search').value = '来源 999';
  view.filter('current-search').events.input();
  assert.equal(tableRows(view, '当前各来源状态').length, 0);
  assert.match(view.all().map(item => item.textContent).join(' '), /没有来源符合当前搜索和筛选条件/);
  assert.equal(view.button('导出筛选结果 CSV').disabled, true);
  view.filter('current-search').value = '来源 10';
  view.filter('current-search').events.input();
  rowNames = tableRows(view, '当前各来源状态');
  assert.deepEqual(rowNames, ['来源 10']);

  assert.equal(view.button('导出筛选结果 JSON').click(), true);
  const json = await view.downloads.at(-1).blob.text();
  const model = JSON.parse(json);
  assert.equal(model.schema, 'subhub.source-sync-evidence.v1');
  assert.equal(model.matchingSourceCount, 1);
  assert.equal(model.filters.status, 'breached');
  assert.deepEqual(model.records.map(record => record.source), ['来源 10']);
  assert.doesNotMatch(json, /source-010|opaque-a|opaque-b/);

  assert.equal(view.button('导出筛选结果 CSV').click(), true);
  const csvBlob = view.downloads.at(-1).blob;
  assert.deepEqual([...new Uint8Array(await csvBlob.arrayBuffer()).slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = await csvBlob.text();
  assert.match(csv, /^"evidence_at","source","status"/);
  assert.match(csv, /"来源 10","breached"/);
  assert.doesNotMatch(csv, /source-010|opaque-a|opaque-b/);
  assert.equal(view.calls.length, 1, 'filters, paging and exports never issue another API request');
});

test('account-scoped saved triage views persist, restore, update and require deliberate deletion', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(reportWithSources(3));
  assert.equal(await loading, true);
  assert.equal(view.filter('saved-view').disabled, true, 'an empty saved-view selector is not an action target');

  view.filter('current-search').value = '来源 2';
  view.filter('current-search').events.input();
  view.filter('current-status').value = 'breached';
  view.filter('current-status').events.change();
  view.filter('current-finding').value = 'SLA_SYNC_FAILURE_RATE_EXCEEDED';
  view.filter('current-finding').events.change();
  view.filter('current-sort').value = 'attempts';
  view.filter('current-sort').events.change();
  view.filter('current-page-size').value = '10';
  view.filter('current-page-size').events.change();
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  name.value = '失败证据优先';
  assert.equal(view.button('保存当前筛选').click(), true);
  const key = view.storageKey();
  const stored = view.storage.get(key);
  const payload = JSON.parse(stored);
  assert.equal(payload.version, 1);
  assert.equal(payload.views.length, 1);
  assert.equal(view.filter('saved-view').disabled, false, 'saving the first view restores the selector');
  assert.deepEqual(payload.views[0].filters, {
    query: '来源 2', status: 'breached', finding: 'SLA_SYNC_FAILURE_RATE_EXCEEDED', sort: 'attempts', pageSize: 10,
  });
  assert.doesNotMatch(stored, /admin-1|source-002|opaque-/);
  assert.deepEqual(tableRows(view, '当前各来源状态'), ['来源 2']);

  view.filter('current-search').value = '';
  view.filter('current-search').events.input();
  view.filter('current-status').value = 'all';
  view.filter('current-status').events.change();
  const selector = view.filter('saved-view');
  selector.value = payload.views[0].id;
  selector.events.change();
  assert.equal(view.button('应用所选视图').click(), true);
  assert.equal(view.filter('current-search').value, '来源 2');
  assert.equal(view.filter('current-status').value, 'breached');
  assert.deepEqual(tableRows(view, '当前各来源状态'), ['来源 2']);

  name.value = '失败证据-复核';
  view.filter('current-search').value = '来源 2';
  view.filter('current-search').events.input();
  assert.equal(view.button('更新所选视图').click(), true);
  assert.equal(JSON.parse(view.storage.get(key)).views[0].name, '失败证据-复核');

  view.remount();
  const remountedLoad = view.button('读取当前证据').click();
  view.calls.at(-1).resolve(reportWithSources(3));
  assert.equal(await remountedLoad, true);
  const restored = JSON.parse(view.storage.get(key)).views[0];
  assert.equal(restored.name, '失败证据-复核');
  const restoredSelect = view.filter('saved-view');
  restoredSelect.value = restored.id;
  restoredSelect.events.change();
  assert.equal(view.button('应用所选视图').click(), true);
  assert.equal(view.filter('current-search').value, '来源 2');
  assert.deepEqual(tableRows(view, '当前各来源状态'), ['来源 2']);

  assert.equal(view.button('删除所选视图').click(), false);
  assert.equal(view.button('确认删除所选视图').textContent, '确认删除所选视图');
  assert.equal(view.button('确认删除所选视图').click(), true);
  assert.equal(JSON.parse(view.storage.get(key)).views.length, 0);
  assert.equal(view.filter('saved-view').disabled, true, 'deleting the last view disables the empty selector');
  assert.equal(view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称').focused, true,
    'deleting the last view restores focus to its usable name field');
  assert.equal(view.filter('current-search').value, '来源 2', 'deleting a view does not change active filters');
  assert.match(walk(view.root), /0 \/ 8 个账号隔离的本机筛选预设/);
});

test('saved triage views are isolated by account and survive invalid storage without overwrite', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(rawReport);
  await loading;
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  name.value = '账号甲视图';
  assert.equal(view.button('保存当前筛选').click(), true);
  const firstKey = view.storageKey('admin-1');
  const firstSnapshot = view.storage.get(firstKey);

  view.setUser('admin-2');
  view.panel.sync();
  assert.notEqual(view.storageKey('admin-2'), firstKey);
  const secondAccountLoad = view.button('读取当前证据').click();
  view.calls.at(-1).resolve(rawReport);
  await secondAccountLoad;
  assert.doesNotMatch(walk(view.root), /账号甲视图/);
  assert.match(walk(view.root), /0 \/ 8 个账号隔离的本机筛选预设/);
  assert.equal(view.storage.get(firstKey), firstSnapshot);

  view.setUser('admin-1');
  view.panel.sync();
  const firstAccountLoad = view.button('读取当前证据').click();
  view.calls.at(-1).resolve(rawReport);
  await firstAccountLoad;
  assert.match(walk(view.root), /账号甲视图/);

  const malicious = '{"version":1,"views":[{"id":"view-1","name":"bad","createdAt":0,"updatedAt":0,"filters":{},"account":"admin-1"}]}';
  view.storage.set(firstKey, malicious);
  view.remount();
  const invalidLoad = view.button('读取当前证据').click();
  view.calls.at(-1).resolve(rawReport);
  await invalidLoad;
  const status = view.all().find(item => item.getAttribute('aria-live') === 'polite' && item.className === 'panel-source-sla-saved-view-status');
  assert.match(status.textContent, /存档无效/);
  assert.equal(view.button('保存当前筛选').disabled, true);
  assert.equal(view.storage.get(firstKey), malicious, 'invalid local data is preserved byte-for-byte');

  const oversized = ' '.repeat(8193);
  view.storage.set(firstKey, oversized);
  view.remount();
  const oversizedLoad = view.button('读取当前证据').click();
  view.calls.at(-1).resolve(rawReport);
  await oversizedLoad;
  const oversizedStatus = view.all().find(item => item.className === 'panel-source-sla-saved-view-status');
  assert.match(oversizedStatus.textContent, /超过容量上限/);
  assert.equal(view.storage.get(firstKey), oversized);
});

test('saved triage view writes detect cross-tab changes and enforce bounded unique names', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(rawReport);
  await loading;
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  const save = view.button('保存当前筛选');
  name.value = '视图 1';
  assert.equal(save.click(), true);
  const key = view.storageKey();
  const baseline = JSON.parse(view.storage.get(key));

  name.value = '视图 1';
  const unchanged = view.storage.get(key);
  assert.equal(save.click(), false, 'duplicate names are never silently overwritten');
  assert.equal(view.storage.get(key), unchanged);
  assert.match(walk(view.root), /明确点击“更新所选视图”覆盖/);

  const external = JSON.stringify({ version: 1, views: [...baseline.views, {
    id: 'vexternal', name: '其他标签视图', createdAt: 10, updatedAt: 10,
    filters: { query: '', status: 'all', finding: 'all', sort: 'alias', pageSize: 25 },
  }] });
  view.storage.set(key, external);
  assert.equal(view.button('更新所选视图').click(), false);
  assert.equal(view.storage.get(key), external, 'a stale tab does not overwrite a newer local snapshot');
  assert.match(walk(view.root), /本次修改已取消/);

  for (let index = 2; index <= 7; index++) {
    name.value = `视图 ${index}`;
    assert.equal(save.click(), true);
  }
  assert.equal(JSON.parse(view.storage.get(key)).views.length, 8);
  assert.equal(save.disabled, true);
  const full = view.storage.get(key);
  name.value = '视图 9';
  assert.equal(save.click(), false);
  assert.equal(view.storage.get(key), full);
});

test('saved triage view backups require privacy acknowledgement and round-trip without account or evidence data', async () => {
  const source = fixture();
  const loading = source.button('读取当前证据').click();
  source.calls[0].resolve(rawReport);
  await loading;
  source.filter('current-search').value = '来源 2';
  source.filter('current-search').events.input();
  const name = source.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  name.value = '过期成功复核';
  assert.equal(source.button('保存当前筛选').click(), true);

  const download = source.button('下载筛选视图 JSON');
  assert.equal(download.disabled, true);
  assert.equal(download.click(), false, 'download is blocked until sensitive-name consent is explicit');
  assert.equal(source.downloads.length, 0);
  const consent = source.all().find(item => item.getAttribute('aria-label') ===
    '我已检查并同意导出可能敏感的筛选视图名称和搜索词');
  consent.checked = true;
  consent.events.change();
  assert.equal(download.disabled, false);
  assert.equal(download.click(), true);
  const backup = await source.downloads[0].blob.text();
  const packageData = JSON.parse(backup);
  assert.equal(packageData.schema, 'subhub.source-sla-filter-views.v1');
  assert.deepEqual(packageData.views, [{ name: '过期成功复核', filters: {
    query: '来源 2', status: 'all', finding: 'all', sort: 'alias', pageSize: 25,
  } }]);
  assert.doesNotMatch(backup, /admin-1|opaque-|source-00\d|createdAt|updatedAt/);

  const target = fixture();
  target.setUser('admin-2');
  target.panel.sync();
  const targetLoad = target.button('读取当前证据').click();
  target.calls[0].resolve(rawReport);
  await targetLoad;
  const importText = target.all().find(item => item.getAttribute('aria-label') === '粘贴筛选视图备份 JSON');
  importText.value = backup;
  importText.events.input();
  assert.equal(target.button('预览备份差异').click(), true);
  assert.match(walk(target.root), /1 个新增/);
  assert.equal(target.button('确认导入筛选视图').disabled, false);
  assert.equal(target.button('确认导入筛选视图').click(), true);
  const imported = JSON.parse(target.storage.get(target.storageKey()));
  assert.equal(imported.views.length, 1);
  assert.equal(imported.views[0].name, '过期成功复核');
  assert.equal(imported.views[0].filters.query, '来源 2');
  assert.equal(target.storage.has(target.storageKey('admin-1')), false);
  assert.equal(target.storage.has(target.storageKey('admin-2')), true);
  assert.equal(target.filter('current-search').value, '', 'import never applies a view implicitly');
  assert.equal(target.calls.length, 1, 'import and view filtering never create business API calls');
  assert.match(walk(target.root), /已导入 1 个/);
});

test('saved triage view import previews per-name conflict choices and enforces the eight-view limit', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(rawReport);
  await loading;
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  for (let index = 0; index < 8; index++) {
    name.value = index === 0 ? 'shared' : `Local ${index}`;
    assert.equal(view.button('保存当前筛选').click(), true);
  }
  const before = JSON.parse(view.storage.get(view.storageKey()));
  const backup = JSON.stringify({ schema: 'subhub.source-sla-filter-views.v1', views: [
    { name: 'shared', filters: { query: '来源 2', status: 'breached', finding: 'all', sort: 'attempts', pageSize: 10 } },
    { name: 'Local 1', filters: { query: '', status: 'all', finding: 'none', sort: 'freshness', pageSize: 50 } },
    { name: 'Portable', filters: { query: '', status: 'all', finding: 'all', sort: 'alias', pageSize: 10 } },
  ] });
  const text = view.all().find(item => item.getAttribute('aria-label') === '粘贴筛选视图备份 JSON');
  text.value = backup;
  text.events.input();
  assert.equal(view.button('预览备份差异').click(), true);
  assert.equal(view.button('确认导入筛选视图').disabled, true, 'a new item cannot exceed the eight-view bound');
  const portable = view.all().find(item => item.getAttribute('aria-label') === '导入“Portable”');
  portable.checked = false;
  portable.events.change();
  assert.equal(view.button('确认导入筛选视图').disabled, true, 'skipping every imported item produces no write');
  const conflict = view.all().find(item => item.getAttribute('aria-label') === '“shared”的同名冲突处理');
  conflict.value = 'replace';
  conflict.events.change();
  assert.equal(view.button('确认导入筛选视图').disabled, false);
  const renameChoice = view.all().find(item => item.getAttribute('aria-label') === '“shared”的同名冲突处理');
  renameChoice.value = 'rename';
  renameChoice.events.change();
  assert.equal(view.button('确认导入筛选视图').disabled, true, 'renaming a conflict cannot exceed the eight-view bound');
  assert.match(walk(view.root), /超过 8 个视图上限/);
  const replaceChoice = view.all().find(item => item.getAttribute('aria-label') === '“shared”的同名冲突处理');
  replaceChoice.value = 'replace';
  replaceChoice.events.change();
  const replacement = view.all().find(item => item.getAttribute('aria-label') === '“shared”的同名冲突处理');
  assert.equal(replacement.focused, true);
  assert.equal(view.button('确认导入筛选视图').disabled, false);
  assert.equal(view.button('确认导入筛选视图').click(), true);
  const after = JSON.parse(view.storage.get(view.storageKey()));
  assert.equal(after.views.length, 8);
  assert.equal(after.views[0].id, before.views[0].id);
  assert.equal(after.views[0].createdAt, before.views[0].createdAt);
  assert.equal(after.views[0].filters.query, '来源 2');
  assert.deepEqual(after.views[1], before.views[1], 'skipped conflicts preserve their original metadata and conditions');
  assert.equal(after.views.some(item => item.name === 'Portable'), false, 'unchecked non-conflict items are skipped');
});

test('saved triage view import can preserve same-name views as a unique renamed copy', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(rawReport);
  await loading;
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  name.value = 'Shared';
  assert.equal(view.button('保存当前筛选').click(), true);
  const text = view.all().find(item => item.getAttribute('aria-label') === '粘贴筛选视图备份 JSON');
  text.value = JSON.stringify({ schema: 'subhub.source-sla-filter-views.v1', views: [
    { name: 'shared', filters: { query: '来源 3', status: 'unknown', finding: 'none', sort: 'alias', pageSize: 10 } },
  ] });
  text.events.input();
  assert.equal(view.button('预览备份差异').click(), true);
  const choice = view.all().find(item => item.getAttribute('aria-label') === '“shared”的同名冲突处理');
  choice.value = 'rename';
  choice.events.change();
  assert.equal(view.button('确认导入筛选视图').click(), true);
  const imported = JSON.parse(view.storage.get(view.storageKey()));
  assert.deepEqual(imported.views.map(item => item.name), ['Shared', 'shared（导入）']);
  assert.equal(imported.views[0].filters.query, '');
  assert.equal(imported.views[1].filters.query, '来源 3');
});

test('invalid, oversized and stale saved-view imports leave the original or newer account snapshot untouched', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(rawReport);
  await loading;
  const name = view.all().find(item => item.getAttribute('aria-label') === '筛选视图名称');
  name.value = '保留视图';
  assert.equal(view.button('保存当前筛选').click(), true);
  const key = view.storageKey();
  const baseline = view.storage.get(key);
  const text = view.all().find(item => item.getAttribute('aria-label') === '粘贴筛选视图备份 JSON');
  const malformed = JSON.stringify({ schema: 'subhub.source-sla-filter-views.v1', views: [
    { name: '坏字段', account: 'admin-1', filters: { query: '', status: 'all', finding: 'all', sort: 'alias', pageSize: 25 } },
  ] });
  text.value = malformed;
  text.events.input();
  assert.equal(view.button('预览备份差异').click(), false);
  assert.match(walk(view.root), /JSON 无效/);
  assert.equal(view.button('确认导入筛选视图').click(), false);
  assert.equal(view.storage.get(key), baseline);

  text.value = 'x'.repeat(8193);
  text.events.input();
  assert.equal(view.button('预览备份差异').click(), false);
  assert.equal(view.storage.get(key), baseline);

  const valid = JSON.stringify({ schema: 'subhub.source-sla-filter-views.v1', views: [
    { name: '新增视图', filters: { query: '来源 1', status: 'all', finding: 'all', sort: 'alias', pageSize: 25 } },
  ] });
  text.value = valid;
  text.events.input();
  assert.equal(view.button('预览备份差异').click(), true);
  const external = JSON.stringify({ version: 1, views: [...JSON.parse(baseline).views, {
    id: 'vexternal', name: '外部标签变更', createdAt: 10, updatedAt: 10,
    filters: { query: '', status: 'all', finding: 'all', sort: 'alias', pageSize: 25 },
  }] });
  view.storage.set(key, external);
  assert.equal(view.button('确认导入筛选视图').click(), false);
  assert.equal(view.storage.get(key), external, 'stale preview must not overwrite a newer cross-tab snapshot');
  assert.match(walk(view.root), /没有导入，请重新预览/);
});

test('preview differences can be triaged, paged and exported without source identifiers', async () => {
  const view = fixture();
  const largeReport = reportWithSources(32);
  const reading = view.button('读取当前证据').click();
  view.calls[0].resolve(largeReport);
  assert.equal(await reading, true);

  const previewing = view.button('手动预演').click();
  assert.equal(view.calls[1].path, '/api/subs/sla/preview');
  view.calls[1].resolve(previewForSources(largeReport));
  assert.equal(await previewing, true);
  let rowNames = tableRows(view, '当前与候选门槛的差异');
  assert.equal(rowNames.length, 25);
  assert.ok(rowNames.includes('来源 1'));
  assert.ok(rowNames.includes('来源 25'));
  assert.ok(!rowNames.includes('来源 26'));
  assert.equal(view.button('导出差异 JSON').click(), true);
  const allDiffs = JSON.parse(await view.downloads.at(-1).blob.text());
  assert.equal(allDiffs.matchingChangeCount, 32, 'preview export includes filtered matches across every page');
  assert.equal(allDiffs.records.at(-1).source, '来源 32');
  view.filter('preview-page-size').value = '10';
  view.filter('preview-page-size').events.change();
  rowNames = tableRows(view, '当前与候选门槛的差异');
  assert.equal(rowNames.length, 10);
  assert.match(view.all().map(item => item.textContent).join(' '), /第 1 \/ 4 页/);
  pagerButton(view, '门槛差异分页', '下一页').click();
  rowNames = tableRows(view, '当前与候选门槛的差异');
  assert.equal(rowNames.length, 10);
  assert.equal(rowNames[0], '来源 11');
  assert.equal(rowNames.at(-1), '来源 20');

  view.filter('preview-finding').value = 'introduced';
  view.filter('preview-finding').events.change();
  rowNames = tableRows(view, '当前与候选门槛的差异');
  assert.equal(rowNames.length, 10);
  assert.ok(rowNames.includes('来源 3'));
  assert.ok(!rowNames.includes('来源 1'));
  assert.match(view.all().map(item => item.textContent).join(' '), /显示 1–10 \/ 10 个差异/);

  view.filter('preview-search').value = '来源 99';
  view.filter('preview-search').events.input();
  assert.equal(tableRows(view, '当前与候选门槛的差异').length, 0);
  assert.equal(view.button('导出差异 JSON').disabled, true);
  view.filter('preview-search').value = '来源 6';
  view.filter('preview-search').events.input();
  rowNames = tableRows(view, '当前与候选门槛的差异');
  assert.deepEqual(rowNames, ['来源 6']);
  assert.equal(view.button('导出差异 JSON').click(), true);
  const json = await view.downloads.at(-1).blob.text();
  const model = JSON.parse(json);
  assert.equal(model.schema, 'subhub.source-sync-preview-diff.v1');
  assert.equal(model.matchingChangeCount, 1);
  assert.deepEqual(model.records.map(record => record.source), ['来源 6']);
  assert.doesNotMatch(json, /source-006/);

  assert.equal(view.button('导出差异 CSV').click(), true);
  const csvBlob = view.downloads.at(-1).blob;
  assert.deepEqual([...new Uint8Array(await csvBlob.arrayBuffer()).slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = await csvBlob.text();
  assert.match(csv, /^"reference_evidence_at","source","before_status"/);
  assert.match(csv, /"来源 6"/);
  assert.doesNotMatch(csv, /source-006/);
  assert.equal(view.calls.length, 2, 'preview filters and exports remain local');
});

test('refresh and authorization changes reset triage state and disable private exports', async () => {
  const view = fixture();
  const first = view.button('读取当前证据').click();
  view.calls[0].resolve(reportWithSources(32));
  assert.equal(await first, true);
  view.filter('current-search').value = '来源 32';
  view.filter('current-search').events.input();
  assert.equal(tableRows(view, '当前各来源状态').length, 1);
  const exportJson = view.button('导出筛选结果 JSON');

  const refresh = view.button('读取当前证据').click();
  assert.equal(exportJson.disabled, true);
  view.calls[1].resolve(rawReport);
  assert.equal(await refresh, true);
  assert.equal(view.filter('current-search').value, '');
  assert.equal(view.filter('current-status').value, 'all');
  assert.equal(tableRows(view, '当前各来源状态').length, 3);

  view.setAuth(false);
  view.panel.clear();
  const count = view.downloads.length;
  assert.equal(exportJson.disabled, true);
  assert.equal(exportJson.click(), false);
  assert.equal(view.downloads.length, count);
  assert.doesNotMatch(walk(view.root), /source-001|来源 1/);
});

test('empty evidence reports show a distinct no-data state and no downloadable rows', async () => {
  const view = fixture();
  const loading = view.button('读取当前证据').click();
  view.calls[0].resolve(reportWithSources(0));
  assert.equal(await loading, true);
  assert.match(walk(view.root), /当前没有可评估的订阅来源/);
  assert.equal(view.button('导出筛选结果 CSV').disabled, true);
  assert.equal(view.button('导出筛选结果 JSON').disabled, true);
  assert.equal(view.all().some(item => item.tagName === 'button' && item.textContent === '下一页' && !item.disabled), false);
});
