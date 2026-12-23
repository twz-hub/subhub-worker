import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

const read = file => readFileSync(new URL('../static/' + file, import.meta.url));
const index = read('index.html').toString('utf8');
const scriptUrls = [...index.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)].map(match => match[1]);
const stylesheetUrls = [...index.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"[^>]*>/g)].map(match => match[1]);
const initialUrls = [...scriptUrls, ...stylesheetUrls];

test('initial panel resources stay inside a measured gzip and request-count budget', () => {
  for (const url of initialUrls) {
    assert.match(url, /^\/[\w-]+\.(?:js|css)$/, 'initial resources must be local files without queries');
  }
  assert.equal(new Set(scriptUrls).size, scriptUrls.length, 'duplicate scripts execute twice and spend the initial budget twice');
  assert.equal(new Set(stylesheetUrls).size, stylesheetUrls.length, 'duplicate stylesheet requests are not budgeted twice');
  const files = ['index.html', ...initialUrls.map(url => url.slice(1))];
  const compressedBytes = files.reduce((sum, file) => sum + gzipSync(read(file)).length, 0);
  assert.ok(files.length <= 50, `initial resource count ${files.length} exceeds the 50-file budget`);
  assert.ok(compressedBytes <= 193000, `initial gzip ${compressedBytes} bytes exceeds the 193000-byte budget`);
});

test('application orchestration stays within its own compressed size allowance', () => {
  const bytes = gzipSync(read('app.js')).length;
  assert.ok(bytes <= 46000, `app.js gzip ${bytes} bytes exceeds the 46000-byte allowance; split optional features into deferred modules`);
});

test('every declared optional tool remains outside the initial script and stylesheet set', () => {
  const loader = read('panel-deferred-assets.js').toString('utf8');
  const definitions = [...loader.matchAll(/script:\s*'([\w-]+)',\s*style:\s*'([\w-]+)'/g)];
  assert.ok(definitions.length >= 20, 'the deferred tool registry must remain represented');
  const initial = new Set(initialUrls);
  for (const [, script, style] of definitions) {
    assert.ok(!initial.has('/' + script + '.js'), `${script} must load only when requested`);
    assert.ok(!initial.has('/' + style + '.css'), `${style} styles must load only when requested`);
  }
  const app = read('app.js').toString('utf8');
  assert.match(loader, /subscriptionTools: \{[^}]*script: 'subscription-tools', style: 'subscription-tools'/);
  assert.match(app, /function ensureSubscriptionTools\(\)[\s\S]*?loadAsset\('subscriptionTools'\)/);
  assert.match(app, /if \(page === 'import'\) \{ ensureSubscriptionTools\(\); loadSubs\(\); \}/);
});
