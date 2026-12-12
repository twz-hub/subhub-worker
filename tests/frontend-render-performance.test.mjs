import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const index = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');

test('static application scripts defer parsing without changing dependency order', () => {
  const scripts = [...index.matchAll(/<script\b([^>]*?)\bsrc="([^"]+)"([^>]*)><\/script>/g)]
    .map(([, before, source, after]) => ({ attributes: before + after, source }));
  assert.ok(scripts.length >= 12, 'all static modules should remain represented');
  assert.ok(scripts.every(script => /\bdefer\b/.test(script.attributes)));
  assert.ok(scripts.every(script => !/\basync\b/.test(script.attributes)));

  const sources = scripts.map(script => script.source);
  assert.ok(sources.indexOf('/node-quality.js') < sources.indexOf('/node-workspace.js'));
  assert.ok(sources.indexOf('/node-workspace.js') < sources.indexOf('/app.js'));
  assert.ok(sources.indexOf('/app.js') < sources.indexOf('/node-batch.js'));
});

test('large-list appends stay within a bounded frame budget', () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  assert.match(app, /state\.renderLimit \+ 50/);
  assert.match(app, /start \+ 300/);
  assert.match(app, /requestAnimationFrame/);
  assert.match(app, /button\.disabled = true/);
});

test('paging a 5000-node inventory replaces controls and keeps each rendered range bounded', () => {
  const inventory = Array.from({ length: 5000 }, (_, index) => ({ id: 'node-' + index }));
  const createElement = () => ({
    children: [], dataset: {}, classList: { add() {} },
    setAttribute() {}, addEventListener() {},
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren() { this.children = []; },
  });
  const document = { createElement, activeElement: null }, window = {};
  const controls = createElement();
  runInNewContext(readFileSync(new URL('../static/node-window.js', import.meta.url), 'utf8'), {
    window, document, fetch() { assert.fail('paging must not request resources'); },
  });
  let rendered = 0;
  for (let offset = 0; offset < inventory.length; offset += 100) {
    const page = window.SubHubNodeWindow.renderControls(controls, { total: inventory.length, offset, size: 100 });
    const rows = inventory.slice(page.offset, page.end);
    assert.ok(rows.length <= 100, 'page ranges must not grow as the user advances');
    assert.equal(controls.children.length, 3, 'previous controls must be replaced rather than accumulated');
    assert.match(controls.children[2].textContent, /5000/);
    rendered += rows.length;
  }
  assert.equal(rendered, inventory.length);
  window.SubHubNodeWindow.clear(controls);
  assert.equal(controls.children.length, 0);
});
