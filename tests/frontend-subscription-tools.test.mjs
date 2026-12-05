import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../static/subscription-tools.js', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
}

function fixture() {
  const elements = [];
  const downloads = [];
  const objectUrls = [];
  const requests = [];
  const signedOut = [];
  let session = { epoch: 1, id: 'admin-a', admin: true };
  let observer;
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.handlers = new Map(); this._value = ''; this.textContent = ''; this.disabled = false; this.hidden = false; }
    get value() { return this._value; }
    set value(value) { this._value = value; }
    append(...children) {
      this.children.push(...children);
      if (this.tag === 'select' && !this._value) this._value = children[0]?.value || '';
    }
    replaceChildren(...children) {
      this.children = children;
      if (this.tag === 'select') this._value = children[0]?.value || '';
    }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(type, callback) { this.handlers.set(type, callback); }
    click() {
      if (this.tag === 'a') downloads.push({ href: this.href, name: this.download });
      return this.handlers.get('click')?.({ target: this });
    }
    dispatch(type) { return this.handlers.get(type)?.({ target: this }); }
    remove() {}
  }
  const page = { hidden: true };
  const section = { before(panel) { this.panel = panel; } };
  const sourceList = { closest: () => section };
  const body = new Element('body');
  const window = {};
  runInNewContext(script, {
    window, AbortController, URLSearchParams,
    setTimeout: (callback, delay) => setTimeout(callback, delay === 1000 ? 0 : delay), clearTimeout,
    URL: { createObjectURL(blob) { objectUrls.push(blob); return 'blob:synthetic-' + objectUrls.length; }, revokeObjectURL() {} },
    MutationObserver: class {
      constructor(callback) { observer = callback; }
      observe() {}
    },
    document: {
      getElementById: id => id === 'subSourceList' ? sourceList : id === 'page-import' ? page : null,
      createElement(tag) { const node = new Element(tag); elements.push(node); return node; },
      body,
    },
    fetch(url, options) {
      const result = deferred();
      requests.push({ url, options, ...result });
      return result.promise;
    },
  });
  const tools = window.SubHubSubscriptionTools;
  tools.bind({
    getSession: () => session,
    signedOut(setup) { signedOut.push(setup); session = { epoch: session.epoch + 1, id: '', admin: false }; tools.clear(); },
  });
  const selects = elements.filter(item => item.tag === 'select');
  const buttons = elements.filter(item => item.tag === 'button');
  return { tools, requests, downloads, objectUrls, signedOut, panel: section.panel, page, observer,
    source: selects[0], target: selects[1], download: buttons[0], refresh: buttons[1],
    status: elements.find(item => item.tag === 'p'),
    setSession(value, synchronize = true) { session = value; if (synchronize) tools.sync(); },
  };
}

function sourceResponse(name = 'Source A', id = 'source-a') {
  return { ok: true, status: 200, json: async () => ({ ok: true, sources: [{ id, name, node_count: 2 }] }) };
}

async function load(view, name, id) {
  const promise = view.tools.refresh();
  view.requests.at(-1).resolve(sourceResponse(name, id));
  await promise;
}

test('source tools do not request or display data without an authenticated administrator', async () => {
  const view = fixture();
  view.setSession({ epoch: 2, id: '', admin: false });
  await view.tools.refresh();
  assert.equal(view.requests.length, 0);
  assert.equal(view.panel.hidden, true);
  assert.equal(view.download.disabled, true);
  view.setSession({ epoch: 2, id: 'member', admin: false });
  await view.tools.refresh();
  assert.equal(view.requests.length, 0);
});

test('source tools load and download the selected format in the current session', async () => {
  const view = fixture();
  await load(view, 'Safe <source>');
  assert.equal(view.source.children[0].textContent, 'Safe <source> · 2 节点');
  assert.equal(view.download.disabled, false);
  view.target.value = 'singbox';
  const exporting = view.download.click();
  assert.match(view.requests.at(-1).url, /target=singbox/);
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ synthetic: true }) });
  await exporting;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.downloads[0].name, 'subhub-source.json');
  assert.match(view.status.textContent, /已导出/);
  assert.equal(view.source.disabled, false);
});

test('logout aborts a pending source list and ignores its delayed JSON', async () => {
  const view = fixture();
  const body = deferred();
  const loading = view.tools.refresh();
  const request = view.requests[0];
  request.resolve({ ok: true, status: 200, json: () => body.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: '', admin: false });
  assert.equal(request.options.signal.aborted, true);
  body.resolve({ ok: true, sources: [{ id: 'old', name: 'Private old source', node_count: 1 }] });
  await loading;
  assert.equal(view.source.children.length, 0);
  assert.equal(view.status.textContent, '');
  assert.equal(view.panel.hidden, true);
});

test('an export blob delivered after session invalidation never creates or clicks a download', async () => {
  const view = fixture();
  await load(view);
  const body = deferred();
  const exporting = view.download.click();
  const request = view.requests.at(-1);
  request.resolve({ ok: true, status: 200, blob: () => body.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  assert.equal(request.options.signal.aborted, true);
  body.resolve({ private: 'old-account-config' });
  await exporting;
  assert.equal(view.downloads.length, 0);
  assert.equal(view.objectUrls.length, 0);
  assert.equal(view.source.children.length, 0);
});

test('old export finally cannot release controls or replace metadata owned by the next account', async () => {
  const view = fixture();
  await load(view);
  const oldBody = deferred();
  const oldExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: () => oldBody.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'Source B', 'source-b');
  const nextBody = deferred();
  const nextExport = view.download.click();
  view.requests.at(-1).resolve({ ok: true, status: 200, blob: () => nextBody.promise });
  await Promise.resolve();
  oldBody.resolve({ old: true });
  await oldExport;
  assert.equal(view.source.disabled, true);
  assert.equal(view.download.disabled, true);
  assert.equal(view.refresh.disabled, true);
  assert.equal(view.source.children[0].textContent, 'Source B · 2 节点');
  assert.equal(view.downloads.length, 0);
  nextBody.resolve({ next: true });
  await nextExport;
  assert.equal(view.downloads.length, 1);
  assert.equal(view.download.disabled, false);
});

test('a role or account change is checked after awaits even before the lifecycle hook runs', async () => {
  for (const next of [{ epoch: 1, id: 'admin-b', admin: true }, { epoch: 1, id: 'admin-a', admin: false }]) {
    const view = fixture();
    await load(view);
    const exporting = view.download.click();
    view.setSession(next, false);
    view.requests.at(-1).resolve({ ok: true, status: 200, blob: async () => ({ old: true }) });
    await exporting;
    assert.equal(view.downloads.length, 0);
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
  }
});

test('expired export authentication signs out and forbidden responses clear old source metadata', async () => {
  for (const status of [401, 403]) {
    const view = fixture();
    await load(view);
    const exporting = view.download.click();
    view.requests.at(-1).resolve({ ok: false, status, json: async () => ({ auth: true, setup_required: false, error: 'Denied' }) });
    await exporting;
    assert.equal(view.downloads.length, 0);
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
    assert.equal(view.signedOut.length, status === 401 ? 1 : 0);
  }
});

test('a delayed authentication failure from the previous account cannot sign out the next account', async () => {
  const view = fixture();
  await load(view);
  const oldError = deferred();
  const exporting = view.download.click();
  view.requests.at(-1).resolve({ ok: false, status: 401, json: () => oldError.promise });
  await Promise.resolve();
  view.setSession({ epoch: 2, id: 'admin-b', admin: true });
  await load(view, 'Source B', 'source-b');
  oldError.resolve({ auth: true });
  await exporting;
  assert.equal(view.signedOut.length, 0);
  assert.equal(view.source.children[0].textContent, 'Source B · 2 节点');
});

test('source-list authorization failures clear earlier data even when the body is not JSON', async () => {
  for (const status of [401, 403]) {
    const view = fixture();
    await load(view);
    const refreshing = view.tools.refresh();
    view.requests.at(-1).resolve({ ok: false, status, json: async () => { throw new Error('Invalid JSON'); } });
    await refreshing;
    assert.equal(view.source.children.length, 0);
    assert.equal(view.panel.hidden, true);
    assert.equal(view.signedOut.length, status === 401 ? 1 : 0);
  }
});
