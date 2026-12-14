import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../static/panel-ux-enhancements.js', import.meta.url), 'utf8');
function fixture() {
  const store = new Map();
  const context = { localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }, console };
  vm.runInNewContext(source, context);
  return { api: context.SubHubPanelUXEnhancements, store };
}
test('selection filters and CSV export remain bounded and escaped', () => {
  const { api } = fixture();
  api.select(['1', '2']); api.setFilter('query', 'edge');
  const nodes = [{ id: 1, name: 'Edge "One"', host: 'edge.test', status: 'up' }, { id: 2, name: 'Other', host: 'other.test' }];
  assert.equal(api.filterNodes(nodes).length, 1);
  assert.match(api.exportSelection(nodes), /"Edge ""One"""/);
  api.toggle(2); assert.equal(JSON.stringify(api.snapshot().selected.sort()), JSON.stringify(['1'])); api.clear(); assert.equal(api.snapshot().selected.length, 0);
});
test('recent actions persist and deduplicate', () => {
  const { api, store } = fixture(); api.init(); api.remember({ id: 'refresh', label: 'Refresh' }); api.remember({ id: 'import', label: 'Import' }); api.remember({ id: 'refresh', label: 'Refresh again' });
  assert.equal(JSON.stringify(api.snapshot().recent.map(item => item.id)), JSON.stringify(['refresh', 'import'])); assert.ok(store.get('subhub_panel_recent_actions'));
});
test('batch runner reports progress and undo redo', async () => {
  const { api } = fixture(); const progress = []; const off = api.subscribe(view => progress.push(view.progress));
  const result = await api.runBatch([1, 2, 3], async value => value * 2); off(); assert.equal(result.done, 3); assert.ok(progress.includes(100));
  let value = 1; api.pushUndo({ undo: async () => { value = 0; }, redo: async () => { value = 1; } }); await api.undo(); assert.equal(value, 0); await api.redo(); assert.equal(value, 1);
});
test('batch runner handles failures and aborts without wedging controls', async () => {
  const { api } = fixture(); const result = await api.runBatch([1, 2], async value => { if (value === 2) throw new Error('bad'); return value; });
  assert.equal(result.done, 1); assert.equal(result.failed, 1); assert.equal(api.snapshot().busy, false);
});
test('filters support status and group independently', () => {
  const { api } = fixture(); const nodes = [{ id: 1, status: 'up', group: 'a' }, { id: 2, status: 'down', group: 'a' }, { id: 3, status: 'up', group: 'b' }];
  api.setFilter('status', 'up'); assert.equal(api.filterNodes(nodes).length, 2); api.setFilter('group', 'b'); assert.equal(JSON.stringify(api.filterNodes(nodes).map(n => n.id)), JSON.stringify([3]));
});
test('toggle selection is idempotent and snapshot is immutable enough for callers', () => {
  const { api } = fixture(); api.toggle('x'); const view = api.snapshot(); view.selected.push('y'); assert.equal(JSON.stringify(api.snapshot().selected), JSON.stringify(['x'])); api.toggle('x'); assert.equal(api.snapshot().selected.length, 0);
});
test('grouping and summaries expose honest counts', () => {
  const { api } = fixture(); api.select(['1']); const nodes = [{ id: 1, status: 'up', group: 'x' }, { id: 2, status: 'down', group: 'x' }, { id: 3, group: '' }];
  assert.equal(JSON.stringify(api.summarize(nodes)), JSON.stringify({ total: 3, selected: 1, up: 1, down: 1, unknown: 1, groups: { x: 2, '未分组': 1 } })); assert.equal(api.groupSelected(nodes, 'y').length, 1);
});
test('formatting and labels clamp untrusted progress', () => { const { api } = fixture(); assert.equal(api.formatProgress(-4), '0%'); assert.equal(api.formatProgress(120), '100%'); assert.equal(api.statusLabel('up'), '在线'); assert.equal(api.statusLabel('other'), '未知'); });
test('reset clears all transient batch state', () => { const { api } = fixture(); api.select(['a']); api.setFilter('query', 'x'); api.reset(); assert.equal(api.snapshot().selected.length, 0); assert.equal(api.snapshot().filters.query, ''); });
test('aborted batch reports cancellation and releases busy state', async () => { const { api } = fixture(); const controller = new AbortController(); controller.abort(); const result = await api.runBatch([1, 2], async value => value, { signal: controller.signal }); assert.equal(result.cancelled, true); assert.equal(api.snapshot().busy, false); });
test('recent history is bounded to twelve entries', () => { const { api } = fixture(); for (let i = 0; i < 20; i++) api.remember({ id: String(i) }); assert.equal(api.snapshot().recent.length, 12); });
test('empty collections remain safe', () => { const { api } = fixture(); assert.equal(JSON.stringify(api.filterNodes(null)), JSON.stringify([])); assert.equal(JSON.stringify(api.summarize(null).groups), JSON.stringify({})); assert.equal(api.exportSelection(null).split('\n').length, 1); });
test('status changes are observable to subscribers', () => { const { api } = fixture(); const events = []; const off = api.subscribe(view => events.push(view)); api.setFilter('status', 'down'); api.toggle('7'); off(); assert.ok(events.length >= 3); assert.equal(events.at(-1).selected[0], '7'); });
test('undo stack rejects malformed entries without changing state', async () => { const { api } = fixture(); api.pushUndo(null); assert.equal(await api.undo(), false); assert.equal(await api.redo(), false); });
test('selection replacement does not retain stale ids', () => { const { api } = fixture(); api.select(['one', 'two']); api.select(['three']); assert.equal(JSON.stringify(api.snapshot().selected), JSON.stringify(['three'])); });
test('query matching spans safe node fields', () => { const { api } = fixture(); api.setFilter('query', 'HOST'); assert.equal(api.filterNodes([{ id: 1, host: 'my-host' }, { id: 2, name: 'other' }]).length, 1); });
test('group filter accepts unicode labels', () => { const { api } = fixture(); api.setFilter('group', '日本'); assert.equal(api.filterNodes([{ group: '日本' }, { group: 'us' }]).length, 1); });
test('batch progress never exceeds one hundred', async () => { const { api } = fixture(); const seen = []; const off = api.subscribe(v => seen.push(v.progress)); await api.runBatch(Array.from({ length: 4 }, (_, i) => i), async x => x); off(); assert.ok(seen.every(value => value >= 0 && value <= 100)); });
test('export respects selected filtered rows only', () => { const { api } = fixture(); api.select(['2']); const csv = api.exportSelection([{ id: 1, name: 'a' }, { id: 2, name: 'b' }]); assert.match(csv, /"b"/); assert.doesNotMatch(csv, /"a"/); });
test('remember accepts string shorthand', () => { const { api } = fixture(); api.remember('shortcut'); assert.equal(api.snapshot().recent[0].id, 'shortcut'); });
test('undo and redo preserve stack order', async () => { const { api } = fixture(); const log = []; api.pushUndo({ undo: async () => log.push('u1'), redo: async () => log.push('r1') }); api.pushUndo({ undo: async () => log.push('u2'), redo: async () => log.push('r2') }); await api.undo(); await api.undo(); await api.redo(); assert.deepEqual(log, ['u2', 'u1', 'r1']); });
test('filter keys outside schema are ignored', () => { const { api } = fixture(); const before = api.snapshot().filters; api.setFilter('unsafe', 'x'); assert.equal(JSON.stringify(api.snapshot().filters), JSON.stringify(before)); });
test('snapshot returns independent filters', () => { const { api } = fixture(); const view = api.snapshot(); view.filters.query = 'mutated'; assert.equal(api.snapshot().filters.query, ''); });
test('init reads malformed storage safely', () => { const { api } = fixture(); api.init({ storage: { getItem: () => '{bad' } }); assert.equal(JSON.stringify(api.snapshot().recent), JSON.stringify([])); });
