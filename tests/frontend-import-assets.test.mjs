import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('let importPreviewEnhancementsRequest = null;');
const end = app.indexOf('\nfunction classifyPasteContent(', start);
assert.ok(start >= 0 && end > start);
const source = app.slice(start, end);

class Element {
  constructor(tag) { this.tagName = tag; this.dataset = {}; this.children = []; this.events = {}; this.removed = false; }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  remove() { this.removed = true; if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(item => item !== this); }
}

function fixture({ behavior = () => 'success' } = {}) {
  const assets = new Map();
  const timers = new Map();
  const resources = [];
  let timerId = 0;
  const document = {
    head: { appendChild(element) {
      resources.push(element);
      assets.set(element.tagName + ':' + element.dataset.importPreviewAsset, element);
      queueMicrotask(() => {
        const result = behavior(element, resources.length);
        if (result === 'error') element.onerror?.();
        else if (result === 'success') {
          if (element.tagName === 'script') {
            if (element.src.includes('panel-components')) context.SubHubPanelComponents = {};
            if (element.src.includes('import-preview-v2')) context.SubHubImportPreviewV2 = {};
          }
          element.onload?.();
        } else if (result === 'missing-api') element.onload?.();
      });
      return element;
    }, },
    createElement(tag) {
      const element = new Element(tag);
      element.remove = () => {
        element.removed = true;
        assets.delete(tag + ':' + element.dataset.importPreviewAsset);
        if (element.parentNode) element.parentNode.children = element.parentNode.children.filter(item => item !== element);
      };
      return element;
    },
    querySelector(selector) {
      const match = selector.match(/^\[data-import-preview-asset="([^"]+)"\]$/);
      return match ? assets.get(match[1] + ':' + match[1]) || null : null;
    },
  };
  const context = {
    document,
    globalThis: null,
    setTimeout(callback, milliseconds) { const id = ++timerId; timers.set(id, { callback, milliseconds }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  context.globalThis = context;
  const api = runInNewContext(`(() => { ${source}; return { loadImportPreviewEnhancements }; })()`, context);
  return { api, context, assets, timers, resources, fireTimeout() { const [id, timer] = timers.entries().next().value || []; assert.ok(timer); timers.delete(id); timer.callback(); } };
}

test('concurrent enhancement requests share one stylesheet and script load', async () => {
  const view = fixture();
  const first = view.api.loadImportPreviewEnhancements();
  const second = view.api.loadImportPreviewEnhancements();
  assert.equal(first, second);
  assert.equal(await first, true);
  assert.deepEqual(view.resources.map(asset => asset.href || asset.src), ['/import-preview-v2.css', '/import-preview-v2.js']);
  assert.equal(await view.api.loadImportPreviewEnhancements(), true);
  assert.equal(view.resources.length, 2);
});

test('a failed enhancement asset returns false so callers can retain the legacy preview', async () => {
  const view = fixture({ behavior: element => element.href?.includes('import-preview-v2') ? 'error' : 'success' });
  assert.equal(await view.api.loadImportPreviewEnhancements(), false);
  assert.equal(view.resources.length, 1);
  assert.equal(view.context.SubHubImportPreviewV2, undefined);
});

test('script load without its global API is removed and a later attempt can retry', async () => {
  let componentAttempts = 0;
  const view = fixture({ behavior: element => {
    if (element.tagName === 'script' && element.src.includes('import-preview-v2') && componentAttempts++ === 0) return 'missing-api';
    return 'success';
  } });
  assert.equal(await view.api.loadImportPreviewEnhancements(), false);
  assert.equal(view.resources[1].removed, true);
  assert.equal(await view.api.loadImportPreviewEnhancements(), true);
  assert.equal(view.resources.length, 3);
});

test('a stalled asset times out, cleans up and resolves false', async () => {
  const view = fixture({ behavior: () => 'stall' });
  const pending = view.api.loadImportPreviewEnhancements();
  assert.equal(view.timers.size, 1);
  assert.equal(view.timers.values().next().value.milliseconds, 5000);
  view.fireTimeout();
  assert.equal(await pending, false);
  assert.equal(view.resources[0].removed, true);
  assert.equal(view.timers.size, 0);
});
