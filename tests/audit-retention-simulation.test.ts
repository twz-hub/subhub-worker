import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log.ts';
import { exportAuditRetentionSimulation, previewAuditRetention } from '../src/audit-retention.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const day = 86_400_000;

test('retention preview simulates day-by-day expiry without mutating the retained audit log', () => {
  let log: unknown = null;
  for (const ageDays of [6, 3, 1]) {
    log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - ageDays * day);
  }
  const before = structuredClone(log);
  const preview = previewAuditRetention({ version: 1, revision: 4, maxAgeDays: 7 }, log, 3, now, 4);
  assert.deepEqual(log, before);
  assert.equal(preview.entriesToPrune, 2);
  assert.equal(preview.entriesRetainedAfterApply, 1);
  assert.deepEqual(preview.simulation, {
    mode: 'existing_entries_only', horizonDays: 4, proposedMaxAgeDays: 3, startingEntries: 3,
    projectedRetainedAtEnd: 0, projectedExpiredAtEnd: 3,
    points: [
      { elapsedDays: 0, at: new Date(now).toISOString(), projectedRetainedEntries: 1,
        newlyExpiredEntries: 2, cumulativeExpiredEntries: 2 },
      { elapsedDays: 1, at: new Date(now + day).toISOString(), projectedRetainedEntries: 1,
        newlyExpiredEntries: 0, cumulativeExpiredEntries: 2 },
      { elapsedDays: 2, at: new Date(now + 2 * day).toISOString(), projectedRetainedEntries: 0,
        newlyExpiredEntries: 1, cumulativeExpiredEntries: 3 },
      { elapsedDays: 3, at: new Date(now + 3 * day).toISOString(), projectedRetainedEntries: 0,
        newlyExpiredEntries: 0, cumulativeExpiredEntries: 3 },
      { elapsedDays: 4, at: new Date(now + 4 * day).toISOString(), projectedRetainedEntries: 0,
        newlyExpiredEntries: 0, cumulativeExpiredEntries: 3 },
    ],
  });
});

test('retention simulation never predicts recovery of rows removed under the current policy', () => {
  let log: unknown = null;
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - 6 * day);
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - day / 2);
  const currentOneDay = { version: 1, revision: 2, maxAgeDays: 1 };
  const sevenDayPreview = previewAuditRetention(currentOneDay, log, 7, now, 1);
  assert.equal(sevenDayPreview.currentEntries, 1);
  assert.equal(sevenDayPreview.entriesToPrune, 0);
  assert.equal(sevenDayPreview.simulation.mode, 'existing_entries_only');
  assert.equal(sevenDayPreview.simulation.startingEntries, 1);
  assert.equal(sevenDayPreview.simulation.projectedRetainedAtEnd, 1);
  assert.equal(sevenDayPreview.simulation.projectedExpiredAtEnd, 0);
});

test('retention simulation bounds horizon and rejects unsafe clocks or policies', () => {
  assert.throws(() => previewAuditRetention(undefined, null, 1, now, 0), /预览参数无效/);
  assert.throws(() => previewAuditRetention(undefined, null, 1, now, 31), /预览参数无效/);
  assert.throws(() => previewAuditRetention(undefined, null, 1, Number.MAX_SAFE_INTEGER, 1), /预览参数无效/);
  assert.throws(() => previewAuditRetention({ version: 2, revision: 0, maxAgeDays: 7 }, null, 1, now, 1), /存储损坏/);
});

test('retention simulation exports the same bounded projection as JSON, NDJSON and CSV', () => {
  let log: unknown = null;
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - 2 * day);
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - day / 2);
  const preview = { dryRun: true as const, ...previewAuditRetention(undefined, log, 1, now, 2) };
  const json = exportAuditRetentionSimulation(preview, 'json');
  const parsed = JSON.parse(json.text);
  assert.equal(parsed.scope, 'audit_retention_simulation');
  assert.equal(parsed.simulation.points.length, 3);
  const ndjson = exportAuditRetentionSimulation(preview, 'ndjson').text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].recordType, 'summary');
  assert.deepEqual(ndjson.slice(1).map(line => line.elapsedDays), [0, 1, 2]);
  const csv = exportAuditRetentionSimulation(preview, 'csv');
  const rows = csv.text.trim().split('\r\n');
  assert.equal(rows.length, 5);
  assert.match(rows[0], /projected_retained_entries/);
  assert.match(rows[1], /summary/);
  assert.equal(csv.filename, 'audit-retention-simulation.csv');
  assert.throws(() => exportAuditRetentionSimulation(preview, 'xml' as never), /导出参数无效/);
});
