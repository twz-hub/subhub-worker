import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../static/' + name, import.meta.url), 'utf8');
const app = read('app.js'), html = read('index.html'), loader = read('panel-deferred-assets.js');

test('fourteenth-block tools are deferred and cleared on session and role changes', () => {
  for (const [key, global, file, mount] of [
    ['nodeMap', 'SubHubPanelNodeMap', 'panel-node-map', 'panelNodeMapMount'],
    ['subHealth', 'SubHubPanelSubHealth', 'panel-sub-health', 'panelSubHealthMount'],
    ['nodeTags', 'SubHubPanelNodeTags', 'panel-node-tags', 'panelNodeTagsMount'],
    ['pwa', 'SubHubPanelPwa', 'panel-pwa', 'panelPwaMount'],
  ]) {
    assert.ok(loader.includes(`script: '${file}'`));
    assert.ok(html.includes(`id="${mount}"`));
    assert.ok(!html.includes(`src="/${file}.js"`));
    assert.ok(!html.includes(`href="/${file}.css"`));
    assert.equal(app.split(`${global}?.clear()`).length - 1, 2);
    const callbacks = new Map(); let binding, mounted = false;
    const context = { state: { nodes: ['node'], subs: ['sub'], me: { id: 'account' }, selected: new Set(['node']) },
      authEpoch: 2, isAdmin: () => true, showNodeResults() {},
      SubHubPanelDeferredAssets: { register(name, callback, guard) { callbacks.set(name, { callback, guard }); } },
      [global]: { bind(value) { binding = value; }, mount() { mounted = true; } } };
    const start = app.indexOf(`globalThis.SubHubPanelDeferredAssets?.register('${key}'`);
    const end = app.indexOf('}, { authorized: isAdmin, epoch: () => authEpoch });', start) + '}, { authorized: isAdmin, epoch: () => authEpoch });'.length;
    runInNewContext(app.slice(start, end), context);
    assert.equal(mounted, false);
    callbacks.get(key).callback({});
    assert.equal(mounted, true);
    assert.equal(binding.authorized(), true);
    context.authEpoch++;
    assert.equal(binding.epoch(), 3);
    if (binding.getUser) assert.equal(binding.getUser(), 'account');
    if (binding.getNodes) assert.equal(binding.getNodes(), context.state.nodes);
    if (binding.getSubs) assert.equal(binding.getSubs(), context.state.subs);
  }
});

test('language changes redraw translated tools without fetching business data', () => {
  const change = app.slice(app.indexOf('globalThis.SubHubI18n?.bind({ onChange:'));
  assert.match(change, /SubHubPanelAccountSwitch\?\.mount\(\$\('#topUserChip'\)\)/);
  assert.match(change, /SubHubPanelKeyboardMacros\?\.mount/);
  assert.match(change, /querySelector\('\.panel-batch-speed'\)/);
  assert.doesNotMatch(change, /\bapi\(|\bpost\(|\.ensure\(/);
});
