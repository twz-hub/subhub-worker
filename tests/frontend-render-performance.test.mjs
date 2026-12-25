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

test('relative time distinguishes impossible dates from actual Shanghai check times', () => {
  const application = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  const context = { Date: class extends Date { static now() { return Date.parse('2026-03-02T04:00:00Z'); } } };
  runInNewContext(readFileSync(new URL('../static/node-quality.js', import.meta.url), 'utf8'), context);
  const timeAgo = runInNewContext(application.slice(application.indexOf('function timeAgo('), application.indexOf('async function api(')) + ';timeAgo', context);
  assert.equal(timeAgo('2026-03-02 12:00:00'), '刚刚');
  assert.equal(timeAgo('2026-02-30 12:00:00'), '时间暂不可用');
});

test('large-list appends stay within a bounded frame budget', () => {
  const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
  assert.match(app, /state\.renderLimit \+ 50/);
  assert.match(app, /start \+ 300/);
  assert.match(app, /requestAnimationFrame/);
  assert.match(app, /button\.disabled = true/);
});

test('5000-node continuous scroll keeps rendered row count bounded and traverses every node', () => {
  const window = {};
  runInNewContext(readFileSync(new URL('../static/node-window.js', import.meta.url), 'utf8'), {
    window, fetch() { assert.fail('virtual scrolling must not request resources'); },
  });
  const seen = new Set();
  let maxRows = 0;
  const heights = Array.from({ length: 5001 }, (_, index) => index * 160);
  for (let scroll = 0; scroll < 5000 * 160; scroll += 500) {
    const range = window.SubHubNodeWindow.range(5000, scroll, 800, 160, 8, heights);
    maxRows = Math.max(maxRows, range.end - range.start);
    for (let index = range.start; index < range.end; index++) seen.add(index);
  }
  assert.equal(seen.size, 5000);
  assert.ok(maxRows <= 22);
  assert.match(readFileSync(new URL('../static/app.js', import.meta.url), 'utf8'), /node-window-spacer/);
});
