import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG_HISTORY_LIMITS, normalizeConfigHistory, recordConfigChange, rollbackConfig, configHistoryView, type ConfigPolicyBundle } from '../src/config-history';

const bundle = (enabled = false): ConfigPolicyBundle => ({
  distributionOrder: { version: 1, enabled: false, nodeAffinities: {} },
  smartGroups: { version: 1, enabled, dimension: 'country' },
  retention: { mode: 'standard' },
  exportTemplate: { version: 1, enabled: false, target: 'clash', includeCountries: [], includeProtocols: [], namePrefix: '' },
});

test('config history records actual changes and rollback creates a new optimistic revision', () => {
  const initial = normalizeConfigHistory(undefined);
  assert.deepEqual(recordConfigChange(initial, bundle(), bundle(), 1), initial);
  const state = recordConfigChange(initial, bundle(), bundle(true), 2);
  assert.equal(state.revision, 1);
  assert.deepEqual(state.entries.map(entry => entry.revision), [0, 1]);
  const restored = rollbackConfig(state, 0, 1, bundle(true), 3);
  assert.equal(JSON.stringify(restored.policies), JSON.stringify(bundle()));
  assert.equal(restored.state.revision, 2);
  assert.throws(() => rollbackConfig(restored.state, 1, 1, bundle(), 4));
  assert.throws(() => rollbackConfig(state, 0, 1, bundle(), 4));
  assert.deepEqual(configHistoryView(state), { version: 1, revision: 1, entries: [{ revision: 0, at: 2 }, { revision: 1, at: 2 }] });
});

test('config history bounds retention, clones snapshots and survives serialization', () => {
  let state = normalizeConfigHistory(undefined), current = bundle();
  for (let index = 1; index <= 35; index++) {
    const next = bundle(index % 2 === 1);
    state = recordConfigChange(state, current, next, index);
    current = next;
  }
  assert.equal(state.entries.length, CONFIG_HISTORY_LIMITS.entries);
  assert.equal(state.revision, 35);
  assert.deepEqual(normalizeConfigHistory(JSON.parse(JSON.stringify(state))), state);
  current.smartGroups.enabled = !current.smartGroups.enabled;
  assert.equal(state.entries.at(-1)?.policies.smartGroups.enabled, true);
  assert.throws(() => rollbackConfig(state, 0, 35, bundle(true), 36));
});

test('config history rejects secrets, malformed revisions and corrupted persistence', () => {
  const state = recordConfigChange(normalizeConfigHistory(null), bundle(), bundle(true), 1);
  assert.throws(() => recordConfigChange(state, bundle(true), { ...bundle(), password: 'secret' }));
  assert.throws(() => recordConfigChange(state, bundle(true), { ...bundle(), retention: { mode: 'standard', token: 'secret' } }));
  assert.throws(() => rollbackConfig(state, -1, 1, bundle(true)));
  assert.equal(normalizeConfigHistory({ ...state, version: 2 }).entries.length, 0);
  assert.equal(normalizeConfigHistory({ ...state, revision: 5 }).entries.length, 0);
  assert.equal(normalizeConfigHistory({ ...state, token: 'secret' }).entries.length, 0);
  assert.equal(normalizeConfigHistory({ ...state, entries: [...state.entries].reverse() }).entries.length, 0);
});
