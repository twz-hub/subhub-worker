import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Element { constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.disabled = false; this.parentNode = null; } append(...items) { items.forEach(item => { item.parentNode = this; this.children.push(item); }); } appendChild(item) { item.parentNode = this; this.children.push(item); return item; } replaceChildren(...items) { this.children = []; this.append(...items); } addEventListener(name, fn) { this.events[name] = fn; } setAttribute(name, value) { this.attributes[name] = String(value); } click() { return this.events.click?.(); } remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); } }
const findButton = node => {
  if (!node) return null;
  if (node.tag === 'button') return node;
  for (const child of node.children || []) {
    const found = findButton(child);
    if (found) return found;
  }
  return null;
};
function fixture(options = {}) {
  const urls = [], revoked = [], downloads = [], observers = [];
  const chartMounts = new Map(['#healthAnalyticsMount', '#healthTrendsMount'].map(selector => [selector, new Element('div')]));
  const document = {
    querySelector(selector) { return chartMounts.get(selector) || chartMounts.get(selector.replace(/ svg$/, ''))?.svg || null; },
    createElement(tag) { if (tag === 'canvas') return Object.assign(new Element(tag), { getContext: () => options.noContext ? null : ({ fillRect() {}, drawImage() { if (options.drawError) throw new Error('tainted'); } }), toBlob(callback) { if (options.blobError) throw new Error('encoding'); callback(options.nullBlob ? null : { type: 'image/png' }); } }); if (tag === 'a') return Object.assign(new Element(tag), { click() { if (options.clickError) throw new Error('download'); downloads.push(this.download); } }); return new Element(tag); },
  };
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(target, settings) { this.targets.push({ target, settings }); }
    disconnect() { this.disconnected = true; }
  }
  class FakeImage { set src(value) { this.url = value; queueMicrotask(() => options.imageError ? this.onerror?.() : this.onload?.()); } }
  const fakeURL = { createObjectURL() { const value = 'blob:' + (urls.length + 1); urls.push(value); return value; }, revokeObjectURL(value) { revoked.push(value); } };
  const context = { window: {}, document, URL: fakeURL, Image: options.unsupported ? undefined : FakeImage, Blob, queueMicrotask,
    MutationObserver: options.observe ? FakeMutationObserver : undefined, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    fetch() { assert.fail('chart observation must not fetch'); }, SubHubI18n: { getLang: () => 'zh-CN' } };
  runInNewContext(readFileSync(new URL('../static/panel-chart-png.js', import.meta.url), 'utf8'), context);
  context.SubHubPanelChartPng.bind({ authorized: () => true, epoch: () => 1 });
  return { api: context.SubHubPanelChartPng, urls, revoked, downloads, document, Element, observers, chartMounts,
    setChart(selector, source) {
      const parent = chartMounts.get(selector);
      const graphic = { outerHTML: source, querySelectorAll: () => [], setAttribute() {}, cloneNode() { return { ...this }; } };
      parent.svg = source ? graphic : null;
      observers.filter(observer => !observer.disconnected && observer.targets.some(entry => entry.target === parent))
        .forEach(observer => observer.callback([{ type: 'childList', target: parent }]));
    },
  };
}
const svg = '<svg viewBox="0 0 120 60"><path d="M0 0L10 10" fill="#fff"/></svg>';

test('sanitizes charts, dimensions and filenames without mutating source', async () => { const view = fixture(), source = svg; assert.ok(view.api.sanitize(source)); assert.equal(view.api.safeFilename('../secret chart'), 'secret_chart.png'); assert.equal(view.api.sanitize('<svg viewBox="0 0 10 10"><script>x</script></svg>'), null); assert.equal(view.api.sanitize('<svg viewBox="0 0 5000 10"></svg>'), null); assert.equal(view.api.sanitize('<svg><path/></svg>'), null); assert.equal(source, svg); assert.equal(await view.api.download(source, '../x'), true); assert.deepEqual(view.downloads, ['x.png']); assert.equal(view.revoked.length, 2); });
test('mounted explicit action exports and clear/update restores usable controls', async () => {
  const view = fixture(); let authorized = true;
  view.api.bind({ authorized: () => authorized, epoch: () => 1, getCharts: () => [{ svg, label: '健康', filename: 'health' }] });
  const root = view.api.mount(view.document.createElement('main'));
  assert.deepEqual(view.downloads, []);
  await findButton(root).click();
  assert.deepEqual(view.downloads, ['health.png']);
  view.api.clear(); assert.equal(root.hidden, true);
  await findButton(root).click(); assert.equal(view.downloads.length, 1);
  view.api.update(); assert.equal(root.hidden, false);
  await findButton(root).click(); assert.equal(view.downloads.length, 2);
  authorized = false; view.api.update(); assert.equal(root.hidden, true);
});
test('empty or invalid charts hide unusable controls and restore them when evidence arrives', () => {
  const view = fixture(); let charts = [];
  view.api.bind({ authorized: () => true, epoch: () => 1, getCharts: () => charts });
  const root = view.api.mount(view.document.createElement('main'));
  const body = root.children[1], label = body.children[0], button = findButton(root);
  assert.equal(root.hidden, false);
  assert.equal(label.hidden, true);
  assert.equal(button.hidden, true);
  assert.match(body.children[2].textContent, /当前没有可导出的图表/);
  assert.equal(label.children[0].disabled, true);
  charts = [{ svg }]; view.api.update();
  assert.equal(label.hidden, false);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(label.children[0].disabled, true);
  charts = [{ svg }, { svg, label: '趋势' }]; view.api.update();
  assert.equal(label.children[0].disabled, false);
  charts = [{ svg: 'invalid' }]; view.api.update();
  assert.equal(label.hidden, true);
  assert.equal(button.hidden, true);
  assert.equal(label.children[0].disabled, true);
});
test('chart selection restores only lost focus to an available target as chart options shrink', () => {
  const view = fixture(); let charts = [{ svg }, { svg, label: '趋势' }];
  view.api.bind({ authorized: () => true, epoch: () => 1, getCharts: () => charts });
  const parent = view.document.createElement('main'), root = view.api.mount(parent);
  const heading = root.children[0], select = root.children[1].children[0].children[0], button = findButton(root);
  const outside = view.document.createElement('button');
  view.document.body = view.document.createElement('body');
  view.document.documentElement = view.document.createElement('html');
  root.closest = () => parent.hidden ? parent : null;
  for (const control of [heading, button, outside]) control.focus = () => {
    if (!control.disabled) view.document.activeElement = control;
  };
  let disabled = select.disabled;
  Object.defineProperty(select, 'disabled', {
    get: () => disabled,
    set(value) {
      disabled = value;
      if (value && view.document.activeElement === select) view.document.activeElement = view.document.body;
    },
  });
  view.document.activeElement = select;
  charts = [{ svg }]; view.api.update();
  assert.equal(select.disabled, true);
  assert.equal(button.disabled, false);
  assert.equal(view.document.activeElement, button);
  charts = [{ svg }, { svg, label: '趋势' }]; view.api.update();
  assert.equal(select.disabled, false);
  view.document.activeElement = select;
  charts = []; view.api.update();
  assert.equal(heading.tabIndex, -1);
  assert.equal(view.document.activeElement, heading);
  charts = [{ svg }, { svg, label: '趋势' }]; view.api.update();
  outside.focus();
  charts = [{ svg }]; view.api.update();
  assert.equal(view.document.activeElement, outside);
  charts = [{ svg }, { svg, label: '趋势' }]; view.api.update();
  view.document.activeElement = select;
  parent.hidden = true;
  charts = [{ svg }]; view.api.update();
  assert.equal(view.document.activeElement, view.document.body);
});
test('existing chart mounts automatically refresh an initially empty export list without observing the export panel', () => {
  const view = fixture({ observe: true });
  const root = view.api.mount(view.document.createElement('main'));
  const label = root.children[1].children[0], button = findButton(root);
  assert.equal(label.hidden, true);
  assert.equal(button.hidden, true);
  assert.equal(view.observers.length, 1);
  assert.deepEqual(view.observers[0].targets.map(entry => entry.target), [...view.chartMounts.values()]);
  assert.ok(view.observers[0].targets.every(entry => entry.settings.subtree && entry.settings.childList));
  view.setChart('#healthTrendsMount', svg);
  assert.equal(label.hidden, false);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(label.children[0].children.length, 1);
  assert.equal(label.children[0].disabled, true);
  view.setChart('#healthAnalyticsMount', svg);
  assert.equal(label.children[0].children.length, 2);
  assert.equal(label.children[0].disabled, false);
  view.setChart('#healthTrendsMount', null);
  assert.equal(label.children[0].children.length, 1);
  assert.equal(label.children[0].disabled, true);
  view.setChart('#healthAnalyticsMount', null);
  assert.equal(label.hidden, true);
  assert.equal(button.hidden, true);
  assert.equal(button.disabled, true);
  assert.match(root.children[1].children[2].textContent, /当前没有可导出的图表/);
});
test('chart refreshes keep an active export busy and reconcile disappearing charts on completion', async () => {
  const view = fixture({ observe: true });
  let finishDownload, calls = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, download: () => { calls++; return new Promise(resolve => { finishDownload = resolve; }); } });
  view.setChart('#healthAnalyticsMount', svg);
  const root = view.api.mount(view.document.createElement('main')), button = findButton(root), status = root.children[1].children[2];
  const pending = button.click();
  view.setChart('#healthTrendsMount', svg);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /正在生成 PNG/);
  await button.click();
  assert.equal(calls, 1);
  view.setChart('#healthTrendsMount', null);
  view.setChart('#healthAnalyticsMount', null);
  finishDownload(true); await pending;
  assert.equal(button.hidden, true);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /当前没有可导出的图表/);
});
test('clear, remount and account changes disconnect observers and reject queued old callbacks', () => {
  const view = fixture({ observe: true }); let epoch = 1;
  view.api.bind({ authorized: () => true, epoch: () => epoch });
  const first = view.api.mount(view.document.createElement('main')), oldObserver = view.observers[0];
  view.setChart('#healthAnalyticsMount', svg);
  view.api.clear();
  assert.equal(oldObserver.disconnected, true);
  oldObserver.callback([]);
  assert.equal(first.hidden, true);
  assert.equal(findButton(first).disabled, true);
  view.setChart('#healthAnalyticsMount', null);
  const second = view.api.mount(view.document.createElement('main'));
  assert.equal(view.observers.filter(observer => !observer.disconnected).length, 1);
  oldObserver.callback([]);
  assert.equal(findButton(second).hidden, true);
  epoch++;
  view.setChart('#healthTrendsMount', svg);
  assert.equal(second.hidden, true);
  assert.equal(findButton(second).disabled, true);
  assert.equal(view.observers.every(observer => observer.disconnected), true);
});
test('invalid browser capabilities fail safely and revoke source URLs on image errors', async () => {
  const unsupported = fixture({ unsupported: true });
  assert.equal(await unsupported.api.download(svg, 'chart'), false);
  assert.equal(unsupported.urls.length, 0);
  const failed = fixture({ imageError: true });
  assert.equal(await failed.api.download(svg, 'chart'), false);
  assert.deepEqual(failed.revoked, failed.urls);
});
test('session changes before image loading abort a pending download and release its URL', async () => {
  const view = fixture(); let epoch = 1;
  view.api.bind({ authorized: () => true, epoch: () => epoch });
  const pending = view.api.download(svg, 'chart'); epoch++;
  assert.equal(await pending, false);
  assert.equal(view.downloads.length, 0);
  assert.deepEqual(view.revoked, view.urls);
});
test('canvas and output failures return false and release every created URL', async () => {
  for (const options of [{ noContext: true }, { drawError: true }, { blobError: true }, { nullBlob: true }, { clickError: true }]) {
    const view = fixture(options);
    assert.equal(await view.api.download(svg), false);
    assert.equal(view.downloads.length, 0);
    assert.deepEqual([...view.revoked].sort(), [...view.urls].sort());
  }
});

test('SVG sanitization rejects active, external, encoded and unknown content', () => {
  const view = fixture();
  for (const content of ['<image href="//evil"/>', '<style>path{fill:red}</style>', '<animateTransform/>', '<path style="fill:red"/>', '<path fill="u&#114;l(//evil)"/>', '<unknown/>', '<!DOCTYPE svg>']) {
    assert.equal(view.api.sanitize('<svg viewBox="0 0 10 10">' + content + '</svg>'), null, content);
  }
});

test('rejected injected download is actionable and old mount clicks are ignored', async () => {
  const view = fixture(); let calls = 0;
  view.api.bind({ authorized: () => true, epoch: () => 1, getCharts: () => [{ svg }], download: async () => { calls++; throw new Error('private'); } });
  const parent = view.document.createElement('main'), first = view.api.mount(parent), old = findButton(first);
  await old.click(); assert.equal(old.disabled, false);
  assert.match(first.children[1].children[2].textContent, /无法导出/);
  view.api.mount(parent); await old.click(); assert.equal(calls, 1);
});
