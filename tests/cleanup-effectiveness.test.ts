import assert from 'node:assert/strict';
import test from 'node:test';
import { capacityCleanupView, cleanupFailed, normalizeCapacityCleanup } from '../src/capacity-retries';
import { cleanupEffectQuery, cleanupEscalationComparison, cleanupEscalationComparisonCsv,
  cleanupEscalationEffect } from '../src/cleanup-effectiveness';
import { DAY_MS } from '../src/free-policy';
import { PublicError } from '../src/util';

const midnight = Date.parse('2026-12-15T00:00:00Z');
const now = midnight + 3_600_000;
const base = 'effectDays=1&compare=previous&format=csv';
const parse = (query: string) => cleanupEffectQuery(new URLSearchParams(query));
const metrics = normalizeCapacityCleanup(undefined, now);

test('cleanup metrics preserve epoch zero timestamps', () => {
  const restored = normalizeCapacityCleanup({ version: 1, lastSuccessAt: 0, lastFailureAt: 0 }, 0);
  assert.equal(restored.lastSuccessAt, 0);
  assert.equal(restored.lastFailureAt, 0);
});

function episode(at: number, recoveryDelay: number, revision = 0) {
  const policy = { ...metrics.escalationPolicy, revision };
  const opening = cleanupFailed(cleanupFailed(metrics, 'alarm', at), 'alarm', at).backlogEvents[0];
  const escalatedAt = at + policy.escalateAfterMinutes * 60_000;
  return [{ ...opening, policy },
    { ...opening, at: escalatedAt, ordinal: 1, transition: 'escalated' as const, policy: undefined,
      timer: { afterMinutes: policy.escalateAfterMinutes, policyRevision: revision, reminder: 0 } },
    { ...opening, at: escalatedAt + recoveryDelay, ordinal: 2, transition: 'recovered' as const, policy,
      indexValid: true, overdue: 0, oldestOverdueMs: null, consecutiveFailures: 0 }];
}

const previous = episode(midnight - DAY_MS, 2000);
const current = episode(midnight, 1000);

function download(params: string, events = [...previous, ...current]) {
  const query = parse(base + params)!;
  const view = capacityCleanupView(undefined, { ...metrics, backlogEvents: events }, now);
  const report = cleanupEscalationEffect(view, query.days);
  const comparison = cleanupEscalationComparison(view, report);
  const csv = cleanupEscalationComparisonCsv(report, comparison, query.metrics);
  const [header, ...lines] = csv.trimEnd().split('\r\n');
  const rows = lines.map(line => {
    const cells = line.slice(1, -1).split('","');
    assert.equal(cells.length, 18);
    return { scope: cells[0], status: cells[5], metric: cells[6], values: cells.slice(7, 10), line };
  });
  return { csv, header, rows };
}

test('comparison presets project unchanged rows for each scope and full is byte-identical to the default', () => {
  const full = download('');
  assert.equal(full.csv, download('&template=full').csv);
  assert.equal(full.rows.length, 68);
  const overview = download('&template=overview'), latency = download('&template=latency');
  assert.equal(overview.header, full.header);
  assert.equal(latency.header, full.header);
  assert.equal(latency.rows.length, 40);
  assert.deepEqual(latency.rows, full.rows.filter(row => row.metric.includes('Ms.')));
  for (const scope of ['overall', 'single']) {
    const selected = overview.rows.filter(row => row.scope === scope);
    assert.deepEqual(selected.map(row => row.metric), ['opened', 'active', 'recovered', 'timedEscalations',
      'thresholdEscalations', 'timers.reminders', 'timers.decided', 'timers.recoveryPercent']);
    assert.ok(selected.every(row => full.csv.includes(row.line)));
  }
});

test('custom metric order is stable and missing denominators appear once after the requested rows', () => {
  const names = ['timers.afterNoticeMs.p95', 'recovered', 'timers.recoveryPercent', 'timers.afterNoticeMs.max',
    'recoveryMs.samples', 'recoveryMs.p50'];
  const { rows } = download('&template=custom&metrics=' + names.join('%2C'));
  for (const scope of ['overall', 'single']) {
    const selected = rows.filter(row => row.scope === scope);
    assert.deepEqual(selected.map(row => row.metric), [...names, 'timers.afterNoticeMs.samples', 'timers.decided']);
    assert.deepEqual(selected[0].values, ['1000', '2000', '-1000']);
    assert.deepEqual(selected[2].values, ['100', '100', '0']);
    assert.deepEqual(selected[7].values, ['1', '1', '0']);
  }
  const original = download('').rows.filter(row => row.scope === 'overall');
  for (const row of original) {
    assert.deepEqual(download('&template=custom&metrics=' + row.metric).rows[0], row);
  }
});

test('custom projections preserve missing samples and withhold changes for unpaired policies and partial windows', () => {
  const template = '&template=custom&metrics=timers.recoveryPercent,recoveryMs.max';
  const empty = download(template, []);
  assert.deepEqual(empty.rows.map(row => row.values), [['', '', ''], ['', '', ''], ['0', '0', '0'], ['0', '0', '0']]);
  const changed = download(template, [...previous, ...episode(midnight, 1000, 1)]);
  const unpaired = changed.rows.filter(row => row.scope === 'single');
  assert.deepEqual(unpaired.filter(row => row.metric === 'timers.decided').map(row => [row.status, ...row.values]),
    [['current_only', '1', '', ''], ['previous_only', '', '1', '']]);
  assert.ok(unpaired.every(row => row.values[2] === ''));
  const partial = download(template, [...previous.slice(1), ...current]);
  assert.ok(partial.rows.every(row => row.status === 'partial' && row.values[2] === ''));
});

test('templates require a CSV comparison and custom lists are bounded, unique and closed to arbitrary text', () => {
  for (const query of ['effectDays=1&template=full', 'effectDays=1&compare=previous&template=overview',
    'effectDays=1&format=csv&template=latency', 'effectDays=1&compare=previous&template=custom&metrics=active']) {
    assert.throws(() => parse(query), PublicError);
  }
  const names = download('').rows.slice(0, 13).map(row => row.metric);
  const custom = base + '&template=custom&metrics=';
  assert.deepEqual(parse(custom + names.slice(0, 12).join(','))?.metrics, names.slice(0, 12));
  for (const suffix of ['template=', 'template=Custom', 'template=constructor', 'template=full&template=full',
    'template=custom', 'metrics=opened', 'template=overview&metrics=active', 'template=full&metrics=',
    'template=custom&metrics=opened&metrics=active', 'template=latency&unexpected=1']) {
    assert.throws(() => parse(base + '&' + suffix), PublicError);
  }
  for (const raw of ['', names.join(','), 'opened,', 'opened,opened', 'active,%61ctive', 'active,+opened', 'Opened',
    '__proto__', 'recoveryMs.average', 'timers.recoveryRate', 'active%0A%3D1', '%22new%22', 'x'.repeat(513)]) {
    assert.throws(() => parse(custom + raw), PublicError);
  }
});
