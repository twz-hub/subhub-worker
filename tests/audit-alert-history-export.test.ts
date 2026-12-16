import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditAlertHistory } from '../src/audit-alert-history';
import { auditAlertHistoryDownload } from '../src/audit-alert-history-export';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const alerts = [
  { code: 'REPEATED_ADMIN_FAILURES', severity: 'alert', count: 5, threshold: 5, windowMs: 3_600_000 },
  { code: 'REPEATED_DESTRUCTIVE_OPERATIONS', severity: 'notice', count: 3, threshold: 3, windowMs: 3_600_000 },
  { code: 'FAILED_RATE_SPIKE', severity: 'alert', windowMs: 60_000, previousEntries: 10, currentEntries: 10,
    previousFailed: 1, currentFailed: 6, previousRatePercentage: 10, currentRatePercentage: 60,
    increasePercentagePoints: 50, thresholdPercentagePoints: 20 },
  { code: 'ACTION_FAILURE_THRESHOLD', severity: 'notice', ruleId: 'restore-errors', action: 'POST /api/restore',
    outcome: 'failed', count: 3, threshold: 2, windowMs: 120_000 },
];

function history() {
  let state: unknown = null;
  alerts.forEach((alert, index) => { state = appendAuditAlertHistory(state, [alert], now + index * 1000).state; });
  return state;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index++; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') { row.push(cell); cell = ''; }
    else if (character === '\r' && text[index + 1] === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; index++;
    } else cell += character;
  }
  return rows;
}

test('JSON, NDJSON and CSV export the same complete retained projection across every alert shape', () => {
  const state = history();
  const filters = { code: null, fromAt: null, throughAt: null } as const;
  const json = auditAlertHistoryDownload(state, filters, 'json', now + 5000);
  const view = JSON.parse(json.text);
  assert.equal(view.total, 4);
  assert.deepEqual(view.entries.map((entry: { id: number }) => entry.id), [1, 2, 3, 4]);
  assert.deepEqual(view.entries.map((entry: { alert: { code: string } }) => entry.alert.code), alerts.map(alert => alert.code));
  assert.equal(view.generatedAt, now + 5000);
  assert.equal(view.partial, false);

  const ndjson = auditAlertHistoryDownload(state, filters, 'ndjson', now + 5000);
  const lines = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].type, 'metadata');
  assert.equal(Object.hasOwn(lines[0], 'entries'), false);
  assert.equal(lines[0].total, 4);
  assert.deepEqual(lines.slice(1).map(line => ({ id: line.id, at: line.at, alert: line.alert })), view.entries);
  assert.equal(ndjson.text.endsWith('\n'), true);

  const csv = auditAlertHistoryDownload(state, filters, 'csv', now + 5000);
  assert.equal(csv.text.startsWith('\uFEFF'), true);
  assert.equal(csv.text.endsWith('\r\n'), true);
  const rows = parseCsv(csv.text);
  const columns = rows[0];
  assert.equal(new Set(columns).size, columns.length);
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => row.length === columns.length));
  assert.equal(rows[1][columns.indexOf('record_type')], 'metadata');
  assert.equal(rows[1][columns.indexOf('total')], '4');
  assert.equal(rows[2][columns.indexOf('alert_code')], 'REPEATED_ADMIN_FAILURES');
  assert.equal(rows[3][columns.indexOf('alert_code')], 'REPEATED_DESTRUCTIVE_OPERATIONS');
  assert.equal(rows[4][columns.indexOf('increase_percentage_points')], '50');
  assert.equal(rows[5][columns.indexOf('action')], 'POST /api/restore');
  assert.equal(rows[5][columns.indexOf('rule_id')], 'restore-errors');
});

test('export filters apply to the whole retained set and do not use page cursors', () => {
  const state = history();
  const filtered = auditAlertHistoryDownload(state, { code: 'ACTION_FAILURE_THRESHOLD', fromAt: now + 3000,
    throughAt: now + 3000 }, 'json', now + 5000);
  const view = JSON.parse(filtered.text);
  assert.equal(view.total, 1);
  assert.deepEqual(view.entries.map((entry: { id: number }) => entry.id), [4]);
  assert.deepEqual(view.filters, { code: 'ACTION_FAILURE_THRESHOLD', fromAt: now + 3000, throughAt: now + 3000 });

  const empty = auditAlertHistoryDownload(state, { code: null, fromAt: now + 10_000, throughAt: now + 20_000 }, 'ndjson', now + 5000);
  const lines = empty.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].total, 0);
});

test('exports refuse malformed filters, invalid clocks, unsupported formats and damaged history', () => {
  const state = history();
  assert.throws(() => auditAlertHistoryDownload(state, { code: null, fromAt: now + 1, throughAt: now }, 'json', now + 5000), /参数无效/);
  assert.throws(() => auditAlertHistoryDownload(state, { code: null, fromAt: null, throughAt: null, beforeId: null } as never,
    'json', now + 5000), /参数无效/);
  assert.throws(() => auditAlertHistoryDownload(state, { code: null, fromAt: null, throughAt: null }, 'xml' as never,
    now + 5000), /参数无效/);
  assert.throws(() => auditAlertHistoryDownload(state, { code: null, fromAt: null, throughAt: null }, 'json', -1), /参数无效/);
  assert.throws(() => auditAlertHistoryDownload({ version: 1, sequence: 1, entries: [], injected: true },
    { code: null, fromAt: null, throughAt: null }, 'json', now), /状态损坏/);
});
