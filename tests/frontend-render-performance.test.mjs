import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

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
