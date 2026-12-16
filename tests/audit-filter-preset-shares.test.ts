import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIT_FILTER_PRESET_SHARE_LIMITS,
  auditFilterPresetShareCsv,
  auditFilterPresetShareListDownload,
  auditFilterPresetShareListing,
  auditFilterPresetShareStatistics,
  auditFilterPresetShareStatisticsDownload,
  createAuditFilterPresetShare,
  isAuditFilterPresetShareBundle,
  listAuditFilterPresetShares,
  parseAuditFilterPresetShareListQuery,
  parseAuditFilterPresetShareExportQuery,
  parseAuditFilterPresetShareStatisticsQuery,
  readAuditFilterPresetShares,
  redeemAuditFilterPresetShare,
  revokeAuditFilterPresetShare,
  shareAuditFilterPresetBundle,
  updateAuditFilterPresetShare,
  updateAuditFilterPresetSharesMany,
} from '../src/audit-filter-preset-shares';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const bundle = { version: 1 as const, presets: [{ id: 'failed-imports', name: 'Failed imports',
  filters: { action: 'POST /api/nodes/import', outcome: 'rejected' as const, status: 422, lookbackDays: 3 } }] };
const normalizedBundle = { version: 1 as const, presets: [{ id: 'failed-imports', name: 'Failed imports',
  filters: { ...bundle.presets[0].filters, actionPrefix: null, statusClass: null } }] };

async function created(overrides: Record<string, unknown> = {}) {
  return createAuditFilterPresetShare(null, {
    action: 'create', expectedStateRevision: 0, bundle, ttlMinutes: 60, maxUses: 2, ...overrides,
  }, now);
}

function shareStatisticsCsvRows(text: string): string[][] {
  return text.replace(/^\uFEFF/, '').trimEnd().split('\r\n').map(line =>
    [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replaceAll('""', '"')));
}

test('missing share state defaults empty and list exposes metadata only', () => {
  assert.deepEqual(readAuditFilterPresetShares(null, now), { state: { version: 2, revision: 0, shares: [], events: [],
    historyTruncatedThrough: null }, degraded: false, expired: 0 });
  assert.deepEqual(listAuditFilterPresetShares(null, now), []);
});

test('share list export applies existing filters and contains only deterministic sanitized metadata', async () => {
  const first = await created();
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1, bundle,
    ttlMinutes: 60, maxUses: 2 }, now + 1);
  const third = await createAuditFilterPresetShare(second.state, { action: 'create', expectedStateRevision: 2, bundle,
    ttlMinutes: 60, maxUses: 2 }, now + 2);
  const redeemedOnce = await redeemAuditFilterPresetShare(third.state, first.token, now + 3);
  const exhausted = await redeemAuditFilterPresetShare(redeemedOnce.state, first.token, now + 4);
  const revoked = revokeAuditFilterPresetShare(exhausted.state, { action: 'revoke', expectedStateRevision: 5,
    expectedRevision: 1, shareId: second.share.shareId }, now + 5);
  const query = parseAuditFilterPresetShareExportQuery(new URLSearchParams('status=active&minRemainingUses=2&format=json'), now + 5);
  const download = auditFilterPresetShareListDownload(revoked.state, query, now + 5);
  assert.equal(download.filename, 'subhub-audit-filter-preset-shares.json');
  assert.equal(download.contentType, 'application/json; charset=utf-8');
  assert.equal(download.text, auditFilterPresetShareListDownload(revoked.state, query, now + 5).text);
  const report = JSON.parse(download.text);
  assert.equal(report.schema, 'subhub.audit-filter-preset-shares.v1');
  assert.deepEqual(report.shares.map((share: any) => share.shareId), [third.share.shareId]);
  assert.equal(report.shares[0].status, 'active');
  assert.deepEqual(Object.keys(report.shares[0]), ['shareId', 'status', 'createdAt', 'expiresAt', 'maxUses', 'usedCount',
    'remainingUses', 'bundlePresetCount', 'revision']);
  assert.doesNotMatch(download.text, /tokenHash|"token"|"bundle"|Failed imports|failed-imports/);

  const csvQuery = parseAuditFilterPresetShareExportQuery(new URLSearchParams('status=exhausted&format=csv'), now + 5);
  const csv = auditFilterPresetShareListDownload(revoked.state, csvQuery, now + 5);
  assert.equal(csv.filename, 'subhub-audit-filter-preset-shares.csv');
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  const records = shareStatisticsCsvRows(csv.text);
  assert.equal(records.length, 2);
  assert.equal(records[1][0], first.share.shareId);
  assert.equal(records[1][1], 'exhausted');
  assert.ok(records.every(row => row.length === records[0].length));
  const empty = auditFilterPresetShareListDownload(revoked.state,
    parseAuditFilterPresetShareExportQuery(new URLSearchParams('q=ffffffffffffffffffffffffffffffff&format=csv'), now + 5), now + 5);
  assert.equal(shareStatisticsCsvRows(empty.text).length, 1);
});

test('share CSV quotes fields and neutralizes formula-leading cells; export query rejects invalid formats', () => {
  const malicious = { shareId: '=HYPERLINK("https://invalid")', createdAt: now, expiresAt: now + 60_000,
    maxUses: 1, usedCount: 0, remainingUses: 1, revoked: false, bundlePresetCount: 1, revision: 1 } as any;
  const rows = shareStatisticsCsvRows(auditFilterPresetShareCsv([malicious]));
  assert.equal(rows[1][0], "'=HYPERLINK(\"https://invalid\")");
  assert.equal(rows[1][1], 'active');
  for (const value of ['format=xml', 'format=csv&format=json', 'unknown=1']) {
    assert.throws(() => parseAuditFilterPresetShareExportQuery(new URLSearchParams(value), now), /查询参数无效|导出格式无效/);
  }
});

test('create stores only a token hash and returns one-time bearer token separately', async () => {
  const result = await created();
  assert.match(result.token, /^[0-9a-f]{64}$/);
  assert.equal(result.state.shares.length, 1);
  assert.equal(Object.hasOwn(result.state.shares[0], 'token'), false);
  assert.match(result.state.shares[0].tokenHash, /^[0-9a-f]{64}$/);
  assert.notEqual(result.state.shares[0].tokenHash, result.token);
  assert.deepEqual(result.share, { shareId: result.state.shares[0].shareId,
    createdAt: now, expiresAt: now + 60 * 60_000, maxUses: 2, usedCount: 0, remainingUses: 2,
    revoked: false, bundlePresetCount: 1, revision: 1 });
  assert.deepEqual(listAuditFilterPresetShares(result.state, now), [result.share]);
});

test('bundle normalization is portable and excludes source metadata or audit content', async () => {
  const result = await created();
  const portable = shareAuditFilterPresetBundle(result.state.shares[0].bundle);
  assert.deepEqual(portable, normalizedBundle);
  assert.notEqual(portable, result.state.shares[0].bundle);
  assert.equal(isAuditFilterPresetShareBundle(portable), true);
  assert.equal(JSON.stringify(result.state).includes('AuditEntry'), false);
  assert.throws(() => shareAuditFilterPresetBundle({ version: 1, presets: [{ id: 'secret', name: 'x',
    filters: { status: 500 }, audit: { password: 'private' } }] }), /导入包无效/);
  assert.equal(isAuditFilterPresetShareBundle({ version: 9, presets: [] }), false);
});

test('redeem atomically increments use count and returns a cloned bundle', async () => {
  const result = await created();
  const first = await redeemAuditFilterPresetShare(result.state, result.token, now + 1);
  assert.equal(first.state.revision, 2);
  assert.equal(first.share.usedCount, 1);
  assert.equal(first.share.remainingUses, 1);
  assert.deepEqual(first.bundle, normalizedBundle);
  assert.notEqual(first.bundle, result.state.shares[0].bundle);
  first.bundle.presets[0].name = 'mutated local copy';
  assert.equal(first.state.shares[0].bundle.presets[0].name, 'Failed imports');
  const second = await redeemAuditFilterPresetShare(first.state, result.token, now + 2);
  assert.equal(second.share.usedCount, 2);
  assert.equal(second.share.remainingUses, 0);
  await assert.rejects(() => redeemAuditFilterPresetShare(second.state, result.token, now + 3), /无效或已失效/);
});

test('shared bundles round-trip action prefixes and status classes through creation and redemption', async () => {
  const richBundle = { version: 1 as const, presets: [{ id: 'node-import-errors', name: 'Node import errors',
    filters: { action: 'POST /api/nodes/import', actionPrefix: 'POST /api/nodes', outcome: 'rejected' as const,
      status: 422, statusClass: '4xx' as const, lookbackDays: 3 } }] };
  const result = await created({ bundle: richBundle });
  assert.deepEqual(shareAuditFilterPresetBundle(result.state.shares[0].bundle), richBundle);
  const redeemed = await redeemAuditFilterPresetShare(result.state, result.token, now + 1);
  assert.deepEqual(redeemed.bundle, richBundle);

  const invalidBundles = [
    { ...richBundle, presets: [{ ...richBundle.presets[0], filters: { ...richBundle.presets[0].filters,
      actionPrefix: 'POST /api/not-audited-route' } }] },
    { ...richBundle, presets: [{ ...richBundle.presets[0], filters: { ...richBundle.presets[0].filters,
      actionPrefix: 'GET /api/nodes' } }] },
    { ...richBundle, presets: [{ ...richBundle.presets[0], filters: { ...richBundle.presets[0].filters,
      statusClass: '6xx' } }] },
    { ...richBundle, presets: [{ ...richBundle.presets[0], filters: { ...richBundle.presets[0].filters,
      statusClass: '5xx' } }] },
    { ...richBundle, presets: [{ ...richBundle.presets[0], filters: { ...richBundle.presets[0].filters,
      unexpected: true } }] },
  ];
  for (const invalidBundle of invalidBundles) {
    assert.equal(isAuditFilterPresetShareBundle(invalidBundle), false);
    await assert.rejects(() => created({ bundle: invalidBundle }), /导入包无效/);
  }
});

test('legacy v1 bundles and persisted share states normalize newly added filter fields', async () => {
  const legacyBundle = { version: 1 as const, presets: [{ id: 'legacy-node-errors', name: 'Legacy errors',
    filters: { action: 'POST /api/nodes/import', outcome: 'rejected' as const, status: 422, lookbackDays: 3 } }] };
  const createdLegacy = await created({ bundle: legacyBundle });
  const expected = { version: 1 as const, presets: [{ id: 'legacy-node-errors', name: 'Legacy errors',
    filters: { ...legacyBundle.presets[0].filters, actionPrefix: null, statusClass: null } }] };
  assert.deepEqual(createdLegacy.state.shares[0].bundle, expected);

  const oldShare = structuredClone(createdLegacy.state.shares[0]);
  const oldFilters = oldShare.bundle.presets[0].filters as Record<string, unknown>;
  delete oldFilters.actionPrefix;
  delete oldFilters.statusClass;
  const oldState = { version: 1, revision: createdLegacy.state.revision, shares: [oldShare] };
  const migrated = readAuditFilterPresetShares(oldState, now + 1);
  assert.equal(migrated.degraded, false);
  assert.deepEqual(migrated.state.shares[0].bundle, expected);
  const redeemed = await redeemAuditFilterPresetShare(migrated.state, createdLegacy.token, now + 2);
  assert.deepEqual(redeemed.bundle, expected);
});

test('redeem rejects malformed, unknown, revoked, expired and replayed tokens', async () => {
  const result = await created({ maxUses: 1 });
  for (const token of ['', 'not-a-token', 'a'.repeat(64)]) {
    await assert.rejects(() => redeemAuditFilterPresetShare(result.state, token, now), /无效或已失效/);
  }
  const revoked = revokeAuditFilterPresetShare(result.state, { action: 'revoke', expectedStateRevision: 1,
    expectedRevision: 1, shareId: result.share.shareId }, now + 1);
  assert.ok(revoked.state);
  await assert.rejects(() => redeemAuditFilterPresetShare(revoked.state, result.token, now + 2), /无效或已失效/);
  const short = await created({ ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes });
  await assert.rejects(() => redeemAuditFilterPresetShare(short.state, short.token,
    now + AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes * 60_000), /无效或已失效/);
});

test('revoke uses both state and item revisions and is idempotently observable', async () => {
  const result = await created();
  assert.throws(() => revokeAuditFilterPresetShare(result.state, { action: 'revoke', expectedStateRevision: 0,
    expectedRevision: 1, shareId: result.share.shareId }, now), /状态版本冲突/);
  assert.throws(() => revokeAuditFilterPresetShare(result.state, { action: 'revoke', expectedStateRevision: 1,
    expectedRevision: 2, shareId: result.share.shareId }, now), /版本冲突/);
  const revoked = revokeAuditFilterPresetShare(result.state, { action: 'revoke', expectedStateRevision: 1,
    expectedRevision: 1, shareId: result.share.shareId }, now + 1);
  assert.ok(revoked.state);
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.share?.revoked, true);
  assert.equal(revoked.state?.revision, 2);
  const again = revokeAuditFilterPresetShare(revoked.state, { action: 'revoke', expectedStateRevision: 2,
    expectedRevision: 2, shareId: result.share.shareId }, now + 2);
  assert.equal(again.state, null);
  assert.equal(again.revoked, false);
});

test('share updates atomically revise expiry and usage cap without exposing bearer data', async () => {
  const first = await created({ maxUses: 3 });
  const redeemed = await redeemAuditFilterPresetShare(first.state, first.token, now + 1);
  const nextExpiry = first.share.expiresAt + 60 * 60_000;
  const update = updateAuditFilterPresetShare(redeemed.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, shareId: first.share.shareId, expiresAt: nextExpiry, maxUses: 2 }, now + 2);

  assert.equal(update.state.revision, 3);
  assert.deepEqual(update.share, { ...redeemed.share, expiresAt: nextExpiry, maxUses: 2,
    remainingUses: 1, revision: 3 });
  assert.deepEqual(update.state.events.at(-1), { action: 'updated', shareId: first.share.shareId, at: now + 2,
    expiresAt: nextExpiry, maxUses: 2, remainingUses: 1 });
  assert.equal(readAuditFilterPresetShares(update.state, now + 2).degraded, false);
  assert.doesNotMatch(JSON.stringify({ share: update.share, event: update.state.events.at(-1) }),
    /tokenHash|"token"|"bundle":|password|Failed imports/);
  const redeemedAgain = await redeemAuditFilterPresetShare(update.state, first.token, now + 4);
  assert.equal(redeemedAgain.share.usedCount, 2);
  assert.equal(redeemedAgain.share.remainingUses, 0);
  await assert.rejects(() => redeemAuditFilterPresetShare(redeemedAgain.state, first.token, now + 5), /无效或已失效/);
});

test('share update-many revises several rows once and emits sanitized per-share events', async () => {
  const first = await created({ maxUses: 3 });
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 3 }, now + 1);
  const redeemed = await redeemAuditFilterPresetShare(second.state, first.token, now + 2);
  const originalState = structuredClone(redeemed.state);
  const nextExpiry = first.share.expiresAt + 60_000;
  const result = updateAuditFilterPresetSharesMany(redeemed.state, { action: 'update-many',
    expectedStateRevision: 3, confirmed: true, shares: [
      { shareId: first.share.shareId, expectedRevision: 2, expiresAt: nextExpiry, maxUses: 2 },
      { shareId: second.share.shareId, expectedRevision: 1, maxUses: 4 },
    ] }, now + 3);

  assert.equal(result.updated, true);
  assert.equal(result.stateRevision, 4);
  assert.equal(result.state.revision, 4);
  assert.deepEqual(result.shares, [
    { ...redeemed.share, expiresAt: nextExpiry, maxUses: 2, remainingUses: 1, revision: 3 },
    { ...second.share, maxUses: 4, remainingUses: 4, revision: 2 },
  ]);
  assert.deepEqual(result.state.events.slice(-2), [
    { action: 'updated', shareId: first.share.shareId, at: now + 3, expiresAt: nextExpiry,
      maxUses: 2, remainingUses: 1 },
    { action: 'updated', shareId: second.share.shareId, at: now + 3, expiresAt: second.share.expiresAt,
      maxUses: 4, remainingUses: 4 },
  ]);
  assert.deepEqual(redeemed.state, originalState);
  assert.equal(readAuditFilterPresetShares(result.state, now + 3).degraded, false);
  assert.doesNotMatch(JSON.stringify({ shares: result.shares, events: result.state.events.slice(-2) }),
    /tokenHash|"token"|"bundle"|Failed imports|failed-imports/);
});

test('share update-many rejects stale revisions and malformed or unchanged targets without partial writes', async () => {
  const first = await created();
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 1);
  const originalState = structuredClone(second.state);
  const command = { action: 'update-many', expectedStateRevision: 2, confirmed: true,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1, expiresAt: first.share.expiresAt + 60_000 },
      { shareId: second.share.shareId, expectedRevision: 1, expiresAt: second.share.expiresAt + 60_000 }] };

  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [command.shares[0], { ...command.shares[1], expectedRevision: 2 }] }, now + 2), /版本冲突/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command, expectedStateRevision: 1 }, now + 2),
    /状态版本冲突/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command, confirmed: false }, now + 2), /无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command, shares: [] }, now + 2), /无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [command.shares[0], { ...command.shares[1], shareId: first.share.shareId }] }, now + 2), /无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1 }] }, now + 2), /无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expiresAt: first.share.expiresAt + 60_000 }] }, now + 2), /无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1, expiresAt: first.share.expiresAt }] }, now + 2),
  /没有任何变更/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1, expiresAt: first.share.expiresAt + 1 }] }, now + 2),
  /期限/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1, expiresAt: now + 4 * 60_000 }] }, now + 2), /期限/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1,
      expiresAt: first.share.createdAt + (AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes + 1) * 60_000 }] }, now + 2),
  /期限/);
  assert.throws(() => updateAuditFilterPresetSharesMany(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1, maxUses: 0 }] }, now + 2), /无效/);
  assert.deepEqual(second.state, originalState);
});

test('share update-many rejects exhausted, revoked, expired and overused shares atomically', async () => {
  const active = await created({ maxUses: 3 });
  const firstUse = await redeemAuditFilterPresetShare(active.state, active.token, now + 1);
  const secondUse = await redeemAuditFilterPresetShare(firstUse.state, active.token, now + 2);
  const exhaustedCreated = await createAuditFilterPresetShare(secondUse.state, { action: 'create', expectedStateRevision: 3,
    bundle, ttlMinutes: 60, maxUses: 1 }, now + 3);
  const exhausted = await redeemAuditFilterPresetShare(exhaustedCreated.state, exhaustedCreated.token, now + 4);
  const revokedCreated = await createAuditFilterPresetShare(exhausted.state, { action: 'create', expectedStateRevision: 5,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 5);
  const revoked = revokeAuditFilterPresetShare(revokedCreated.state, { action: 'revoke', expectedStateRevision: 6,
    expectedRevision: 1, shareId: revokedCreated.share.shareId }, now + 6);
  assert.ok(revoked.state);
  const expiredCreated = await createAuditFilterPresetShare(revoked.state, { action: 'create', expectedStateRevision: 7,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes, maxUses: 2 }, now + 7);
  const originalState = structuredClone(expiredCreated.state);
  const expiresAt = now + AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes * 60_000 + 7;
  const command = (shareId: string, expectedRevision: number, maxUses?: number) => ({ action: 'update-many',
    expectedStateRevision: 8, confirmed: true,
    shares: [{ shareId, expectedRevision, ...(maxUses === undefined ? { expiresAt: active.share.expiresAt + 60_000 } : { maxUses }) }] });

  assert.throws(() => updateAuditFilterPresetSharesMany(expiredCreated.state,
    command(active.share.shareId, 3, 1), now + 8), /使用上限无效/);
  assert.throws(() => updateAuditFilterPresetSharesMany(expiredCreated.state,
    command(exhaustedCreated.share.shareId, 2), now + 8), /已撤销或已耗尽/);
  assert.throws(() => updateAuditFilterPresetSharesMany(expiredCreated.state,
    command(revokedCreated.share.shareId, 2), now + 8), /已撤销或已耗尽/);
  assert.throws(() => updateAuditFilterPresetSharesMany(expiredCreated.state,
    command(expiredCreated.share.shareId, 1), expiresAt), /不存在或已过期/);
  assert.deepEqual(expiredCreated.state, originalState);
});

test('share update-many truncates old events safely after appending every update event', async () => {
  const first = await created({ maxUses: 2 });
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 1);
  const createdEvent = second.state.events[0];
  const fullHistory = { ...second.state,
    events: Array.from({ length: AUDIT_FILTER_PRESET_SHARE_LIMITS.events }, () => ({ ...createdEvent })) };
  const updated = updateAuditFilterPresetSharesMany(fullHistory, { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, shares: [
      { shareId: first.share.shareId, expectedRevision: 1, expiresAt: first.share.expiresAt + 60_000 },
      { shareId: second.share.shareId, expectedRevision: 1, expiresAt: second.share.expiresAt + 60_000 },
    ] }, now + 2);

  assert.equal(updated.state.events.length, AUDIT_FILTER_PRESET_SHARE_LIMITS.events);
  assert.equal(updated.state.historyTruncatedThrough, now);
  assert.deepEqual(updated.state.events.slice(-2).map(event => [event.action, event.shareId]), [
    ['updated', first.share.shareId], ['updated', second.share.shareId],
  ]);
  assert.equal(readAuditFilterPresetShares(updated.state, now + 2).degraded, false);
  assert.doesNotMatch(JSON.stringify(updated.state.events), /tokenHash|bundle|password|Failed imports/);
});

test('share updates require a current state and item revision and reject no-op or malformed commands', async () => {
  const first = await created();
  const originalState = structuredClone(first.state);
  const nextExpiry = first.share.expiresAt - 60_000;
  const command = { action: 'update', expectedStateRevision: 1, expectedRevision: 1,
    shareId: first.share.shareId, expiresAt: nextExpiry };

  assert.throws(() => updateAuditFilterPresetShare(first.state, { ...command, expectedStateRevision: 0 }, now + 1),
    /状态版本冲突/);
  assert.throws(() => updateAuditFilterPresetShare(first.state, { ...command, expectedRevision: 2 }, now + 1),
    /版本冲突/);
  for (const invalid of [
    { ...command, extra: true },
    { ...command, expiresAt: undefined },
    { ...command, expiresAt: first.share.expiresAt },
    { ...command, expiresAt: first.share.expiresAt + 1 },
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, shareId: first.share.shareId },
    { ...command, maxUses: 0 },
    { ...command, maxUses: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses + 1 },
    { ...command, expiresAt: now },
  ]) {
    assert.throws(() => updateAuditFilterPresetShare(first.state, invalid, now + 1), /无效|任何变更/);
  }
  assert.deepEqual(first.state, originalState);
});

test('share updates preserve lifetime limits and reject used-count reductions and terminal shares', async () => {
  const first = await created({ maxUses: 3 });
  const firstUse = await redeemAuditFilterPresetShare(first.state, first.token, now + 1);
  const secondUse = await redeemAuditFilterPresetShare(firstUse.state, first.token, now + 2);
  assert.throws(() => updateAuditFilterPresetShare(secondUse.state, { action: 'update', expectedStateRevision: 3,
    expectedRevision: 3, shareId: first.share.shareId, maxUses: 1 }, now + 3), /使用上限无效/);

  assert.throws(() => updateAuditFilterPresetShare(first.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, shareId: first.share.shareId,
    expiresAt: first.share.createdAt + (AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes + 1) * 60_000 }, now + 1), /期限或使用上限无效/);

  const exhaustedCreated = await created({ maxUses: 1 });
  const exhausted = await redeemAuditFilterPresetShare(exhaustedCreated.state, exhaustedCreated.token, now + 1);
  assert.throws(() => updateAuditFilterPresetShare(exhausted.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, shareId: exhaustedCreated.share.shareId, expiresAt: exhaustedCreated.share.expiresAt - 1 }, now + 2),
  /已撤销或已耗尽/);

  const revokedCreated = await created();
  const revoked = revokeAuditFilterPresetShare(revokedCreated.state, { action: 'revoke', expectedStateRevision: 1,
    expectedRevision: 1, shareId: revokedCreated.share.shareId }, now + 1);
  assert.ok(revoked.state);
  assert.throws(() => updateAuditFilterPresetShare(revoked.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, shareId: revokedCreated.share.shareId, expiresAt: revokedCreated.share.expiresAt - 1 }, now + 2),
  /已撤销或已耗尽/);

  const expiredCreated = await created({ ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.minTtlMinutes });
  assert.throws(() => updateAuditFilterPresetShare(expiredCreated.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, shareId: expiredCreated.share.shareId, expiresAt: now + 6 * 60_000 }, now + 5 * 60_000),
  /不存在或已过期/);
});

test('share update events remain bounded and truncate oldest lifecycle evidence', async () => {
  const first = await created();
  let state = first.state;
  for (let index = 0; index <= AUDIT_FILTER_PRESET_SHARE_LIMITS.events; index++) {
    const nextExpiry = first.share.expiresAt + (index + 1) * 60_000;
    const change = updateAuditFilterPresetShare(state, { action: 'update', expectedStateRevision: state.revision,
      expectedRevision: state.shares[0].revision, shareId: first.share.shareId, expiresAt: nextExpiry }, now + index);
    state = change.state;
  }

  assert.equal(state.events.length, AUDIT_FILTER_PRESET_SHARE_LIMITS.events);
  assert.equal(state.events.at(-1)?.action, 'updated');
  assert.equal(state.historyTruncatedThrough, now);
  assert.equal(readAuditFilterPresetShares(state, now + AUDIT_FILTER_PRESET_SHARE_LIMITS.events).degraded, false);
  assert.doesNotMatch(JSON.stringify(state.events), /tokenHash|bundle|password|Failed imports/);
});

test('create enforces bounded ttl, use count, bundle size and optimistic state revision', async () => {
  for (const overrides of [
    { ttlMinutes: 1 },
    { ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes + 1 },
    { maxUses: 0 },
    { maxUses: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxUses + 1 },
    { expectedStateRevision: 1 },
    { bundle: { version: 1, presets: [] } },
    { bundle: { version: 2, presets: [] } },
    { bundle: { version: 1, presets: [{ id: 'x', name: 'x', filters: { status: 500, secret: 'no' } }] } },
  ]) await assert.rejects(() => created(overrides), /无效|版本冲突|导入包/);
  const huge = { version: 1 as const, presets: [{ id: 'x', name: 'x'.repeat(AUDIT_FILTER_PRESET_SHARE_LIMITS.bundleBytes), filters: { status: 500 } }] };
  await assert.rejects(() => created({ bundle: huge }), /导入包无效/);
});

async function twoShares() {
  const first = await created();
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 1);
  const command = { action: 'revoke-many', expectedStateRevision: 2, confirmed: true,
    shares: [first.share, second.share].map(share => ({ shareId: share.shareId, expectedRevision: share.revision })) };
  return { first, second, command };
}

test('share management listing exposes the global revision even when filters match nothing', async () => {
  const result = await created();
  const listing = auditFilterPresetShareListing(result.state, now,
    parseAuditFilterPresetShareListQuery(new URLSearchParams('status=revoked')));
  assert.deepEqual(listing, { stateRevision: 1, degraded: false, expired: 0, historyPartial: false, shares: [] });
  assert.doesNotMatch(JSON.stringify(auditFilterPresetShareListing(result.state, now)), /token|"bundle"|"filters"/);
  const expired = auditFilterPresetShareListing(result.state, now + 60 * 60_000);
  assert.deepEqual(expired, { stateRevision: 1, degraded: false, expired: 1, historyPartial: false, shares: [] });
  assert.equal(auditFilterPresetShareListing({ version: 99 }, now).degraded, true);
});

test('batch revocation atomically updates targets and lifecycle events without mutating input', async () => {
  const { first, second, command } = await twoShares();
  const original = structuredClone(second.state);
  const change = revokeAuditFilterPresetShare(second.state, command, now + 2);
  assert.ok(change.state);
  assert.equal(change.state.revision, 3);
  assert.deepEqual(second.state, original);
  assert.deepEqual(change.state.shares.map(share => [share.revokedAt, share.revision]), [[now + 2, 2], [now + 2, 2]]);
  assert.deepEqual(change.state.events.filter(event => event.action === 'revoked').map(event => event.shareId).sort(),
    [first.share.shareId, second.share.shareId].sort());
  assert.equal(readAuditFilterPresetShares(change.state, now + 2).degraded, false);
  assert.doesNotMatch(JSON.stringify('shares' in change ? change.shares : null), /token|"bundle"|"filters"/);
  for (const token of [first.token, second.token]) {
    await assert.rejects(() => redeemAuditFilterPresetShare(change.state, token, now + 3), /无效或已失效/);
  }
});

test('batch revocation validates every target before changing any share', async () => {
  const { second, command } = await twoShares();
  const original = structuredClone(second.state);
  const invalidCommands = [
    { ...command, expectedStateRevision: 1 },
    { ...command, confirmed: false },
    { ...command, confirmed: undefined },
    { ...command, shares: [] },
    { ...command, shares: Array(33).fill(command.shares[0]) },
    { ...command, shares: [command.shares[0], command.shares[0]] },
    { ...command, shares: [command.shares[0], { ...command.shares[1], expectedRevision: 2 }] },
    { ...command, shares: [command.shares[0], { ...command.shares[1], shareId: 'f'.repeat(32) }] },
    { ...command, shares: [{ ...command.shares[0], expectedRevision: 0 }] },
    { ...command, shares: [{ ...command.shares[0], expectedRevision: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...command, shares: [{ ...command.shares[0], token: 'private' }] },
    { ...command, extra: true },
  ];
  for (const candidate of invalidCommands) {
    assert.throws(() => revokeAuditFilterPresetShare(second.state, candidate, now + 2), /无效|冲突|不存在/);
    assert.deepEqual(second.state, original);
  }
});

test('confirmed batch retries with current revisions are no-ops and mixed targets audit only new revocations', async () => {
  const { first, second, command } = await twoShares();
  const single = revokeAuditFilterPresetShare(second.state, { action: 'revoke', expectedStateRevision: 2,
    expectedRevision: 1, shareId: first.share.shareId }, now + 2);
  const batch = revokeAuditFilterPresetShare(single.state, { ...command, expectedStateRevision: 3,
    shares: command.shares.map(target => ({ ...target, expectedRevision: target.shareId === first.share.shareId ? 2 : 1 })) }, now + 3);
  assert.ok(batch.state);
  assert.deepEqual(batch.state.shares.map(share => share.revision), [2, 2]);
  assert.equal(batch.state.events.filter(event => event.action === 'revoked').length, 2);
  const replay = revokeAuditFilterPresetShare(batch.state, { ...command, expectedStateRevision: 4,
    shares: command.shares.map(target => ({ ...target, expectedRevision: 2 })) }, now + 4);
  assert.equal(replay.state, null);
  assert.equal(replay.revoked, false);
  assert.equal('stateRevision' in replay && replay.stateRevision, 4);
  assert.throws(() => revokeAuditFilterPresetShare(batch.state, command, now + 4), /状态版本冲突/);
});

test('batch revocation fails closed for corrupt, expired or overflowing state', async () => {
  const { first, second, command } = await twoShares();
  const corrupt = structuredClone(second.state);
  corrupt.shares[0].tokenHash = 'corrupt';
  assert.throws(() => revokeAuditFilterPresetShare(corrupt, command, now + 2), /存储/);
  const overflow = structuredClone(second.state);
  overflow.revision = Number.MAX_SAFE_INTEGER;
  overflow.shares[0].revision = Number.MAX_SAFE_INTEGER;
  assert.throws(() => revokeAuditFilterPresetShare(overflow, { ...command, expectedStateRevision: overflow.revision,
    shares: overflow.shares.map(share => ({ shareId: share.shareId, expectedRevision: share.revision })) }, now + 2), /上限/);
  assert.throws(() => revokeAuditFilterPresetShare(second.state, command, now + 60 * 60_000 + 1), /不存在或已过期/);
  assert.throws(() => revokeAuditFilterPresetShare(second.state, { ...command,
    shares: [{ shareId: first.share.shareId, expectedRevision: 1 }] }, Number.NaN), /无效/);
});

test('corrupted state is degraded for reads and cannot be overwritten', async () => {
  const result = await created();
  const corrupt = structuredClone(result.state);
  corrupt.shares[0].bundle.presets[0].filters = { status: 600 } as never;
  assert.equal(readAuditFilterPresetShares(corrupt, now).degraded, true);
  assert.throws(() => readAuditFilterPresetShares(corrupt, now, true), /存储版本/);
  await assert.rejects(() => createAuditFilterPresetShare(corrupt, {
    action: 'create', expectedStateRevision: 1, bundle, ttlMinutes: 60, maxUses: 1,
  }, now), /存储版本/);
});

test('expired rows are omitted from active state without exposing their bundle', async () => {
  const result = await created({ ttlMinutes: 5 });
  const atExpiry = now + 5 * 60_000;
  const read = readAuditFilterPresetShares(result.state, atExpiry);
  assert.equal(read.expired, 1);
  assert.deepEqual(read.state.shares, []);
  assert.deepEqual(listAuditFilterPresetShares(result.state, atExpiry), []);
});

test('share list filters status, ID prefix, remaining uses and expiry window without exposing private fields', async () => {
  const active = await created();
  const exhaustedCreated = await createAuditFilterPresetShare(active.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 1 }, now + 1);
  const exhausted = await redeemAuditFilterPresetShare(exhaustedCreated.state, exhaustedCreated.token, now + 2);
  const revokedCreated = await createAuditFilterPresetShare(exhausted.state, { action: 'create', expectedStateRevision: 3,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 3);
  const revoked = revokeAuditFilterPresetShare(revokedCreated.state, { action: 'revoke', expectedStateRevision: 4,
    expectedRevision: 1, shareId: revokedCreated.share.shareId }, now + 4);
  assert.ok(revoked.state);
  const query = (value: string) => parseAuditFilterPresetShareListQuery(new URLSearchParams(value));

  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5, query('status=active')).map(share => share.shareId),
    [active.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5, query('status=exhausted')).map(share => share.shareId),
    [exhaustedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5, query('status=revoked')).map(share => share.shareId),
    [revokedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5,
    query(`q=${active.share.shareId.slice(0, 8)}&status=active&minRemainingUses=2&expiresWithinMinutes=60`))
    .map(share => share.shareId), [active.share.shareId]);
  const result = listAuditFilterPresetShares(revoked.state, now + 5, query('status=revoked'))[0];
  assert.equal(Object.hasOwn(result, 'tokenHash'), false);
  assert.equal(Object.hasOwn(result, 'bundle'), false);
});

test('share list filters inclusive creation timestamps and use-count ranges in intersection with lifecycle status', async () => {
  const active = await created();
  const exhaustedCreated = await createAuditFilterPresetShare(active.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 1 }, now + 1);
  const exhausted = await redeemAuditFilterPresetShare(exhaustedCreated.state, exhaustedCreated.token, now + 2);
  const revokedCreated = await createAuditFilterPresetShare(exhausted.state, { action: 'create', expectedStateRevision: 3,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 3);
  const revoked = revokeAuditFilterPresetShare(revokedCreated.state, { action: 'revoke', expectedStateRevision: 4,
    expectedRevision: 1, shareId: revokedCreated.share.shareId }, now + 4);
  assert.ok(revoked.state);
  const query = (value: string) => parseAuditFilterPresetShareListQuery(new URLSearchParams(value), now + 5);
  const timestamps = `createdFrom=${encodeURIComponent(new Date(now + 1).toISOString())}` +
    `&createdThrough=${encodeURIComponent(new Date(now + 3).toISOString())}`;
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5,
    query(`${timestamps}&usedCountMin=1&usedCountMax=1&status=exhausted`)).map(share => share.shareId),
  [exhaustedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5,
    query(`createdFrom=${encodeURIComponent(new Date(now + 3).toISOString())}&createdThrough=${encodeURIComponent(new Date(now + 3).toISOString())}&usedCountMin=0&usedCountMax=0&status=revoked`))
    .map(share => share.shareId), [revokedCreated.share.shareId]);
  const listing = auditFilterPresetShareListing(revoked.state, now + 5,
    query(`${timestamps}&usedCountMin=0&usedCountMax=1`));
  assert.deepEqual(listing.shares.map(share => [share.createdAt, share.usedCount]), [
    [now + 3, 0], [now + 1, 1],
  ]);
  assert.doesNotMatch(JSON.stringify(listing), /token|"bundle"|"filters"/);

  const eventTimestamp = (at: number) => encodeURIComponent(new Date(at).toISOString());
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5,
    query(`lastAction=redeemed&lastActivityFrom=${eventTimestamp(now + 2)}&lastActivityThrough=${eventTimestamp(now + 2)}&status=exhausted`))
    .map(share => share.shareId), [exhaustedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5, query('lastAction=revoked'))
    .map(share => share.shareId), [revokedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(revoked.state, now + 5, query('lastAction=created'))
    .map(share => share.shareId), [active.share.shareId]);

  const truncated = { ...revoked.state, historyTruncatedThrough: now + 2 };
  const partialListing = auditFilterPresetShareListing(truncated, now + 5, query('lastAction=revoked'));
  assert.equal(partialListing.historyPartial, true);
  assert.deepEqual(partialListing.shares.map(share => share.shareId), [revokedCreated.share.shareId]);
  assert.deepEqual(listAuditFilterPresetShares(truncated, now + 5, query('lastAction=redeemed')), []);
});

test('share list query rejects duplicate, unknown, malformed and unbounded selectors', () => {
  for (const value of ['status=active&status=revoked', 'unknown=1', 'q=ABC', 'q=%20abc', 'status=expired',
    'minRemainingUses=33', 'minRemainingUses=01', 'expiresWithinMinutes=10081', 'expiresWithinMinutes=0',
    'createdFrom=', 'createdThrough=2026-02-30T12%3A00%3A00.000Z',
    'createdFrom=2026-12-16T12%3A00%3A01.000Z', 'createdFrom=2026-12-16T12%3A00%3A00Z',
    'createdFrom=2026-12-16T12%3A00%3A00.000Z&createdFrom=2026-12-16T12%3A00%3A00.000Z',
    'createdFrom=2026-12-16T12%3A00%3A01.000Z&createdThrough=2026-12-16T12%3A00%3A00.000Z',
    'usedCountMin=33', 'usedCountMax=33', 'usedCountMin=01', 'usedCountMax=-1',
    'usedCountMin=3&usedCountMax=2', 'usedCountMin=2&usedCountMin=2', 'lastAction=unknown',
    'lastAction=created&lastAction=updated', 'lastActivityFrom=', 'lastActivityThrough=2026-12-16T12%3A00%3A01.000Z',
    'lastActivityFrom=2026-12-16T12%3A00%3A01.000Z&lastActivityThrough=2026-12-16T12%3A00%3A00.000Z',
    'lastActivityFrom=2026-12-16T12%3A00%3A00Z']) {
    assert.throws(() => parseAuditFilterPresetShareListQuery(new URLSearchParams(value), now), /查询参数无效/);
  }
  assert.throws(() => listAuditFilterPresetShares(null, now, { q: null, status: 'expired' as never,
    minRemainingUses: null, expiresWithinMinutes: null, createdFrom: null, createdThrough: null,
    usedCountMin: null, usedCountMax: null }), /查询参数无效/);
});

test('share statistics persist bounded lifecycle events and export daily and per-share usage', async () => {
  const createdShare = await created({ ttlMinutes: 2 * 24 * 60 });
  const redeemed = await redeemAuditFilterPresetShare(createdShare.state, createdShare.token, now + 86_400_005);
  const updated = updateAuditFilterPresetShare(redeemed.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, shareId: createdShare.share.shareId, expiresAt: now + 4 * 86_400_000,
    maxUses: 3 }, now + 86_400_007);
  const revoked = revokeAuditFilterPresetShare(updated.state, { action: 'revoke', expectedStateRevision: 3,
    expectedRevision: 3, shareId: createdShare.share.shareId }, now + 86_400_010);
  assert.ok(revoked.state);
  assert.deepEqual(revoked.state.events.map(event => event.action), ['created', 'redeemed', 'updated', 'revoked']);
  assert.doesNotMatch(JSON.stringify(revoked.state.events), /token|bundle|password|Failed imports/);

  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    `days=2&shareId=${createdShare.share.shareId}&format=json`));
  const report = auditFilterPresetShareStatistics(revoked.state, query, now + 86_400_020);
  assert.equal(report.partial, false);
  assert.deepEqual(report.totals, { created: 1, redeemed: 1, revoked: 1, updated: 1 });
  assert.deepEqual(report.daily.map(row => [row.created, row.redeemed, row.revoked, row.updated]), [[1, 0, 0, 0], [0, 1, 1, 1]]);
  assert.deepEqual(report.shares, [{ shareId: createdShare.share.shareId, created: 1, redeemed: 1, revoked: 1, updated: 1,
    lastEventAt: now + 86_400_010 }]);
  assert.doesNotMatch(JSON.stringify(report), /tokenHash|bundle|Failed imports/);

  const updatedQuery = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    `days=2&shareId=${createdShare.share.shareId}&action=updated`));
  const updatedReport = auditFilterPresetShareStatistics(revoked.state, updatedQuery, now + 86_400_020);
  assert.equal(updatedReport.matchingEvents, 1);
  assert.deepEqual(updatedReport.totals, { created: 0, redeemed: 0, revoked: 0, updated: 1 });

  const csv = auditFilterPresetShareStatisticsDownload(revoked.state,
    { ...query, format: 'csv' }, now + 86_400_020);
  assert.match(csv.text, /^\uFEFF"record_type","day","share_id","created","redeemed","revoked","updated"/);
  assert.match(csv.text, /"share".*"1","1","1"/);
  const ndjson = auditFilterPresetShareStatisticsDownload(revoked.state,
    { ...query, format: 'ndjson' }, now + 86_400_020);
  assert.equal(ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line).type).join(','), 'metadata,daily,daily,share');
});

test('share statistics compare equal adjacent windows and export previous-window deltas', async () => {
  const previous = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: 2 * 24 * 60, maxUses: 2 }, now - 86_400_000);
  const current = await redeemAuditFilterPresetShare(previous.state, previous.token, now);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1&compare=previous'));
  const report = auditFilterPresetShareStatistics(current.state, query, now);
  assert.equal(report.partial, false);
  assert.deepEqual(report.totals, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
  assert.deepEqual(report.comparison, {
    window: { from: '2026-12-15', through: '2026-12-15', days: 1,
      fromAt: '2026-12-15T11:59:59.999Z', throughAt: '2026-12-15T23:59:59.999Z', durationMs: 43_200_001 },
    degraded: false, partial: false, matchingEvents: 1,
    totals: { created: 1, redeemed: 0, revoked: 0, updated: 0 },
    delta: { created: -1, redeemed: 1, revoked: 0, updated: 0 },
  });

  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(current.state,
    { ...query, format: 'json' }, now).text);
  assert.deepEqual(json.comparison, report.comparison);
  const ndjson = auditFilterPresetShareStatisticsDownload(current.state,
    { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].comparison, report.comparison);
  const csv = auditFilterPresetShareStatisticsDownload(current.state,
    { ...query, format: 'csv' }, now).text;
  assert.match(csv.split('\r\n')[0], /"comparison"/);
  assert.match(csv, /"metadata".*""delta"":\{""created"":-1,""redeemed"":1,""revoked"":0,""updated"":0\}/);

  const actionQuery = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1&action=redeemed&compare=previous'));
  const filtered = auditFilterPresetShareStatistics(current.state, actionQuery, now);
  assert.equal(filtered.comparison?.matchingEvents, 0);
  assert.deepEqual(filtered.comparison?.totals, { created: 0, redeemed: 0, revoked: 0, updated: 0 });
  assert.deepEqual(filtered.comparison?.delta, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
});

test('share statistics filter lifecycle actions and export bounded group breakdowns', async () => {
  const first = await created();
  const redeemed = await redeemAuditFilterPresetShare(first.state, first.token, now + 1);
  const revoked = revokeAuditFilterPresetShare(redeemed.state, { action: 'revoke', expectedStateRevision: 2,
    expectedRevision: 2, shareId: first.share.shareId }, now + 2);
  assert.ok(revoked.state);
  const second = await createAuditFilterPresetShare(revoked.state, { action: 'create', expectedStateRevision: 3,
    bundle, ttlMinutes: 60, maxUses: 2 }, now + 3);

  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    `days=1&action=redeemed&groupBy=shareId,action&shareId=${first.share.shareId}`));
  assert.equal(query.groupBy, 'action,shareId');
  const report = auditFilterPresetShareStatistics(second.state, query, now + 3);
  assert.equal(report.matchingEvents, 1);
  assert.deepEqual(report.totals, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
  assert.deepEqual(report.filters, { shareId: first.share.shareId, createdFrom: null, createdThrough: null,
    action: 'redeemed', groupBy: 'action,shareId' });
  assert.deepEqual(report.groups, [{ key: JSON.stringify({ action: 'redeemed', shareId: first.share.shareId }),
    dimensions: { action: 'redeemed', shareId: first.share.shareId }, created: 0, redeemed: 1, revoked: 0, updated: 0,
    lastEventAt: now + 1 }]);

  const ndjson = auditFilterPresetShareStatisticsDownload(second.state, { ...query, format: 'ndjson' }, now + 3);
  assert.equal(ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line).type).at(-1), 'group');
  const csv = auditFilterPresetShareStatisticsDownload(second.state, { ...query, format: 'csv' }, now + 3);
  assert.match(csv.text.split('\r\n')[0], /"group_key","group_dimensions"/);
  assert.match(csv.text, /"group".*"redeemed".*"shareId"/);
  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(second.state, { ...query, format: 'json' }, now + 3).text);
  assert.deepEqual(json.groups, report.groups);
});

test('share statistics filter event windows by an inclusive creation-time range in every format', async () => {
  const previous = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: 2 * 24 * 60, maxUses: 2 }, now - 86_400_000 + 10);
  const current = await redeemAuditFilterPresetShare(previous.state, previous.token, now);
  const createdAt = new Date(previous.share.createdAt).toISOString();
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    `days=1&compare=previous&createdFrom=${encodeURIComponent(createdAt)}&createdThrough=${encodeURIComponent(createdAt)}`));
  const report = auditFilterPresetShareStatistics(current.state, query, now);
  assert.equal(report.partial, false);
  assert.deepEqual(report.filters, { shareId: null, createdFrom: createdAt, createdThrough: createdAt, action: null });
  assert.deepEqual(report.totals, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
  assert.deepEqual(report.comparison?.totals, { created: 1, redeemed: 0, revoked: 0, updated: 0 });
  assert.deepEqual(report.comparison?.delta, { created: -1, redeemed: 1, revoked: 0, updated: 0 });

  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(current.state, { ...query, format: 'json' }, now).text);
  assert.deepEqual(json.filters, report.filters);
  const ndjson = auditFilterPresetShareStatisticsDownload(current.state, { ...query, format: 'ndjson' }, now)
    .text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].filters, report.filters);
  const csv = auditFilterPresetShareStatisticsDownload(current.state, { ...query, format: 'csv' }, now).text;
  const [columns, ...rows] = shareStatisticsCsvRows(csv);
  const metadata = Object.fromEntries(columns.map((column, index) => [column, rows[0][index]]));
  assert.deepEqual(JSON.parse(metadata.filters), report.filters);
});

test('share statistics preserve legacy direct queries and use identical action filters across windows', async () => {
  const first = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: 2 * 24 * 60, maxUses: 3 }, now - 86_400_000);
  const previous = await redeemAuditFilterPresetShare(first.state, first.token, now - 86_400_000 + 1);
  const current = await redeemAuditFilterPresetShare(previous.state, first.token, now);
  const revoked = revokeAuditFilterPresetShare(current.state, { action: 'revoke', expectedStateRevision: 3,
    expectedRevision: 3, shareId: first.share.shareId }, now + 1);
  assert.ok(revoked.state);
  const legacyQuery = { days: 1, shareId: null, format: 'json' as const, compare: 'previous' as const };
  const legacy = auditFilterPresetShareStatistics(revoked.state, legacyQuery, now + 1);
  const explicitUnfiltered = auditFilterPresetShareStatistics(revoked.state, { ...legacyQuery, action: null }, now + 1);
  assert.deepEqual(legacy, explicitUnfiltered);
  assert.deepEqual(legacy.totals, { created: 0, redeemed: 1, revoked: 1, updated: 0 });
  assert.deepEqual(legacy.comparison?.totals, { created: 1, redeemed: 1, revoked: 0, updated: 0 });

  const filtered = auditFilterPresetShareStatistics(revoked.state, { ...legacyQuery, action: 'redeemed' }, now + 1);
  assert.equal(filtered.matchingEvents, 1);
  assert.deepEqual(filtered.totals, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
  assert.equal(filtered.comparison?.matchingEvents, 1);
  assert.deepEqual(filtered.comparison?.totals, { created: 0, redeemed: 1, revoked: 0, updated: 0 });
  assert.deepEqual(filtered.comparison?.delta, { created: 0, redeemed: 0, revoked: 0, updated: 0 });
});

test('share statistics CSV preserves query metadata and identifies single-dimension group rows', async () => {
  const first = await created();
  const redeemed = await redeemAuditFilterPresetShare(first.state, first.token, now + 1);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    `days=1&action=redeemed&groupBy=action&compare=previous&shareId=${first.share.shareId}&format=csv`));
  const report = auditFilterPresetShareStatistics(redeemed.state, query, now + 1);
  const download = auditFilterPresetShareStatisticsDownload(redeemed.state, query, now + 1);
  const [columns, ...rows] = shareStatisticsCsvRows(download.text);
  for (const row of rows) assert.equal(row.length, columns.length);
  const records = rows.map(row => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
  const metadata = records.find(record => record.record_type === 'metadata');
  assert.ok(metadata);
  assert.deepEqual(JSON.parse(metadata.filters), report.filters);
  assert.equal(metadata.group_by, 'action');
  assert.deepEqual(JSON.parse(metadata.window), report.window);
  assert.deepEqual(JSON.parse(metadata.comparison), report.comparison);
  const group = records.find(record => record.record_type === 'group');
  assert.ok(group);
  assert.equal(group.group_by, 'action');
  assert.equal(group.group_key, 'redeemed');
  assert.equal(group.group_dimensions, '');
});

test('created cohorts count unique redeemed shares and compare only complete mature conversion rates', async () => {
  const dayMs = 86_400_000;
  const createdAt = now - 9 * dayMs;
  const first = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 3 }, createdAt);
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 2 }, createdAt + 1000);
  const firstRedeemed = await redeemAuditFilterPresetShare(second.state, first.token, createdAt + dayMs);
  const redeemedAgain = await redeemAuditFilterPresetShare(firstRedeemed.state, first.token, createdAt + 2 * dayMs);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=30&cohort=created'));
  const report = auditFilterPresetShareStatistics(redeemedAgain.state, query, now);
  const cohortDay = new Date(createdAt).toISOString().slice(0, 10);
  const expectedRow = { day: cohortDay, createdShares: 2, redeemedShares: 1, conversionRate: 0.5,
    firstRedemptionLatencyMs: { sampleCount: 1, p50: dayMs, p90: dayMs }, mature: true, partial: false };
  assert.deepEqual(report.cohort?.cohorts, [expectedRow]);
  assert.deepEqual(report.cohort?.comparable, { matureCohorts: 1, completeCohorts: 1, createdShares: 2,
    redeemedShares: 1, conversionRate: 0.5, partial: false });
  assert.equal(report.cohort?.partial, false);
  assert.equal(report.partial, false);

  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(redeemedAgain.state,
    { ...query, format: 'json' }, now).text);
  assert.deepEqual(json.cohort, report.cohort);
  const ndjson = auditFilterPresetShareStatisticsDownload(redeemedAgain.state,
    { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].cohort.comparable, report.cohort?.comparable);
  assert.deepEqual(ndjson.filter(line => line.type === 'cohort'), [{ type: 'cohort', ...expectedRow }]);
  const csv = auditFilterPresetShareStatisticsDownload(redeemedAgain.state,
    { ...query, format: 'csv' }, now).text;
  const [columns, ...rows] = shareStatisticsCsvRows(csv);
  assert.ok(rows.every(row => row.length === columns.length));
  const records = rows.map(row => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
  const metadata = records.find(record => record.record_type === 'metadata')!;
  assert.deepEqual(JSON.parse(metadata.cohort_report), { maturityDays: 7, partial: false,
    comparable: report.cohort?.comparable });
  const csvCohort = records.find(record => record.record_type === 'cohort')!;
  assert.equal(csvCohort.day, cohortDay);
  assert.equal(csvCohort.created, '2');
  assert.equal(csvCohort.redeemed, '1');
  assert.equal(csvCohort.cohort_conversion_rate, '0.5');
  assert.equal(csvCohort.cohort_mature, 'true');
  assert.equal(csvCohort.first_redemption_latency_sample_count, '1');
  assert.equal(csvCohort.first_redemption_latency_p50_ms, String(dayMs));
  assert.equal(csvCohort.first_redemption_latency_p90_ms, String(dayMs));
});

test('created cohort comparison uses adjacent complete UTC-day windows and exports its deltas', async () => {
  const dayMs = 86_400_000;
  const previousStart = now - 47 * dayMs;
  const previousRedeemed = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 2 }, previousStart);
  const redeemedPrevious = await redeemAuditFilterPresetShare(previousRedeemed.state, previousRedeemed.token,
    previousStart + dayMs);
  const previousNotRedeemed = await createAuditFilterPresetShare(redeemedPrevious.state,
    { action: 'create', expectedStateRevision: 2, bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes,
      maxUses: 2 }, previousStart + dayMs + 1000);
  const currentStart = now - 16 * dayMs;
  const current = await createAuditFilterPresetShare(previousNotRedeemed.state,
    { action: 'create', expectedStateRevision: 3, bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes,
      maxUses: 2 }, currentStart);
  const redeemedCurrent = await redeemAuditFilterPresetShare(current.state, current.token, currentStart + dayMs);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    'days=30&cohort=created&compare=previous'));
  const report = auditFilterPresetShareStatistics(redeemedCurrent.state, query, now);
  assert.deepEqual(report.cohort?.comparison, {
    window: {
      current: { from: '2026-11-17', through: '2026-12-16', days: 30 },
      previous: { from: '2026-10-18', through: '2026-11-16', days: 30 },
    },
    current: { matureCohorts: 1, completeCohorts: 1, createdShares: 1, redeemedShares: 1,
      conversionRate: 1, partial: false },
    previous: { matureCohorts: 2, completeCohorts: 2, createdShares: 2, redeemedShares: 1,
      conversionRate: 0.5, partial: false },
    partial: false,
    delta: { createdShares: -1, redeemedShares: 0, conversionRate: 0.5 },
  });

  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(redeemedCurrent.state,
    { ...query, format: 'json' }, now).text);
  assert.deepEqual(json.cohort.comparison, report.cohort?.comparison);
  const ndjson = auditFilterPresetShareStatisticsDownload(redeemedCurrent.state,
    { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].cohort.comparison, report.cohort?.comparison);
  const [columns, ...rows] = shareStatisticsCsvRows(auditFilterPresetShareStatisticsDownload(redeemedCurrent.state,
    { ...query, format: 'csv' }, now).text);
  assert.ok(rows.every(row => row.length === columns.length));
  const records = rows.map(row => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
  const metadata = records.find(record => record.record_type === 'metadata')!;
  assert.deepEqual(JSON.parse(metadata.cohort_report).comparison, report.cohort?.comparison);
});

test('created cohort comparison suppresses deltas for immature or truncated evidence', async () => {
  const immature = await created();
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(
    'days=1&cohort=created&compare=previous'));
  const immatureReport = auditFilterPresetShareStatistics(immature.state, query, now);
  assert.equal(immatureReport.cohort?.comparison?.partial, true);
  assert.equal(immatureReport.cohort?.comparison?.current.matureCohorts, 0);
  assert.equal(immatureReport.cohort?.comparison?.delta, null);

  const dayMs = 86_400_000;
  const previousStart = Math.floor(now / dayMs) * dayMs - dayMs;
  const previousShare = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 2 }, previousStart + 1000);
  const currentShare = await createAuditFilterPresetShare(previousShare.state,
    { action: 'create', expectedStateRevision: 1, bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes,
      maxUses: 2 }, now);
  const fromAt = Math.floor(now / dayMs) * dayMs;
  const truncated = { ...currentShare.state, historyTruncatedThrough: fromAt - dayMs };
  const truncatedReport = auditFilterPresetShareStatistics(truncated, query, now);
  assert.equal(truncatedReport.cohort?.comparison?.partial, true);
  assert.equal(truncatedReport.cohort?.comparison?.previous.partial, true);
  assert.equal(truncatedReport.cohort?.comparison?.delta, null);
});

test('mature cohort reports nearest-rank first-redemption latency once per share in every format', async () => {
  const dayMs = 86_400_000;
  const hourMs = 3_600_000;
  const createdAt = now - 10 * dayMs;
  const first = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 3 }, createdAt);
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 2 }, createdAt);
  const firstRedeemed = await redeemAuditFilterPresetShare(second.state, first.token, createdAt + 30 * 60_000);
  const firstRedeemedAgain = await redeemAuditFilterPresetShare(firstRedeemed.state, first.token, createdAt + 3 * hourMs);
  const secondRedeemed = await redeemAuditFilterPresetShare(firstRedeemedAgain.state, second.token, createdAt + 2 * dayMs);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=30&cohort=created'));
  const report = auditFilterPresetShareStatistics(secondRedeemed.state, query, now);
  const cohort = report.cohort?.cohorts[0];
  assert.ok(cohort);
  assert.equal(cohort.createdShares, 2);
  assert.equal(cohort.redeemedShares, 2);
  assert.deepEqual(cohort.firstRedemptionLatencyMs, { sampleCount: 2, p50: 30 * 60_000, p90: 2 * dayMs });
  assert.equal(cohort.partial, false);

  const json = JSON.parse(auditFilterPresetShareStatisticsDownload(secondRedeemed.state, query, now).text);
  assert.deepEqual(json.cohort.cohorts[0].firstRedemptionLatencyMs, cohort.firstRedemptionLatencyMs);
  const ndjson = auditFilterPresetShareStatisticsDownload(secondRedeemed.state, { ...query, format: 'ndjson' }, now)
    .text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson.find(row => row.type === 'cohort').firstRedemptionLatencyMs, cohort.firstRedemptionLatencyMs);
  const csv = auditFilterPresetShareStatisticsDownload(secondRedeemed.state, { ...query, format: 'csv' }, now).text;
  const [columns, ...rows] = shareStatisticsCsvRows(csv);
  assert.ok(rows.every(row => row.length === columns.length));
  const csvCohort = Object.fromEntries(columns.map((column, index) => [column,
    rows.find(row => row[columns.indexOf('record_type')] === 'cohort')![index]]));
  assert.equal(csvCohort.first_redemption_latency_sample_count, '2');
  assert.equal(csvCohort.first_redemption_latency_p50_ms, String(30 * 60_000));
  assert.equal(csvCohort.first_redemption_latency_p90_ms, String(2 * dayMs));

  const noRedemptions = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 1 }, now - 12 * dayMs);
  const emptyLatency = auditFilterPresetShareStatistics(noRedemptions.state, query, now).cohort?.cohorts[0]
    .firstRedemptionLatencyMs;
  assert.deepEqual(emptyLatency, { sampleCount: 0, p50: null, p90: null });
});

test('mature cohort suppresses latency samples for ambiguous, inconsistent, missing or truncated history', async () => {
  const dayMs = 86_400_000;
  const createdAt = now - 10 * dayMs;
  const first = await createAuditFilterPresetShare(null, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 3 }, createdAt);
  const second = await createAuditFilterPresetShare(first.state, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: AUDIT_FILTER_PRESET_SHARE_LIMITS.maxTtlMinutes, maxUses: 2 }, createdAt);
  const firstRedeemed = await redeemAuditFilterPresetShare(second.state, first.token, createdAt + 30 * 60_000);
  const firstRedeemedAgain = await redeemAuditFilterPresetShare(firstRedeemed.state, first.token, createdAt + 3 * 60 * 60_000);
  const secondRedeemed = await redeemAuditFilterPresetShare(firstRedeemedAgain.state, second.token, createdAt + 2 * dayMs);
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=30&cohort=created'));
  const expectedNullLatency = { sampleCount: null, p50: null, p90: null };
  const assertPartialLatency = (state: unknown) => {
    const report = auditFilterPresetShareStatistics(state, query, now);
    assert.equal(report.cohort?.partial, true);
    assert.ok(report.cohort?.cohorts.every(row => row.partial &&
      JSON.stringify(row.firstRedemptionLatencyMs) === JSON.stringify(expectedNullLatency)));
  };

  const createdEvent = secondRedeemed.state.events.find(event => event.action === 'created' &&
    event.shareId === first.share.shareId)!;
  const ambiguous = { ...secondRedeemed.state, events: secondRedeemed.state.events.map(event =>
    event.action === 'redeemed' && event.shareId === first.share.shareId && event.at === createdAt + 30 * 60_000
      ? { ...event, at: createdEvent.at } : event) };
  assertPartialLatency(ambiguous);

  let invalidTransition = false;
  const inconsistent = { ...secondRedeemed.state, events: secondRedeemed.state.events.map(event => {
    if (event.action === 'redeemed' && event.shareId === first.share.shareId && !invalidTransition) {
      invalidTransition = true;
      return { ...event, remainingUses: 1 };
    }
    return event;
  }) };
  assertPartialLatency(inconsistent);

  const missingCreation = { ...secondRedeemed.state, events: secondRedeemed.state.events.filter(event =>
    !(event.action === 'created' && event.shareId === first.share.shareId)) };
  assertPartialLatency(missingCreation);

  const truncated = { ...secondRedeemed.state, historyTruncatedThrough: createdAt };
  assertPartialLatency(truncated);
});

test('created cohorts mark missing, truncated and immature evidence as partial without inventing a rate', async () => {
  const immature = await created();
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=7&cohort=created'));
  const immatureReport = auditFilterPresetShareStatistics(immature.state, query, now + 1);
  assert.deepEqual(immatureReport.cohort?.cohorts, [{ day: new Date(now).toISOString().slice(0, 10),
    createdShares: 1, redeemedShares: 0, conversionRate: null,
    firstRedemptionLatencyMs: { sampleCount: null, p50: null, p90: null }, mature: false, partial: true }]);
  assert.equal(immatureReport.cohort?.comparable.conversionRate, null);
  assert.equal(immatureReport.partial, true);

  const missingCreation = { ...immature.state, events: [] };
  const missingReport = auditFilterPresetShareStatistics(missingCreation, query, now + 1);
  assert.deepEqual(missingReport.cohort?.cohorts, [{ day: new Date(now).toISOString().slice(0, 10),
    createdShares: null, redeemedShares: null, conversionRate: null,
    firstRedemptionLatencyMs: { sampleCount: null, p50: null, p90: null }, mature: false, partial: true }]);
  assert.equal(missingReport.cohort?.comparable.conversionRate, null);
  assert.equal(missingReport.partial, true);

  const truncated = { ...immature.state, historyTruncatedThrough: Math.floor(now / 86_400_000) * 86_400_000 };
  const truncatedReport = auditFilterPresetShareStatistics(truncated, query, now + 1);
  assert.equal(truncatedReport.cohort?.cohorts[0].partial, true);
  assert.equal(truncatedReport.cohort?.cohorts[0].createdShares, null);
  assert.equal(truncatedReport.cohort?.cohorts[0].redeemedShares, null);
  assert.equal(truncatedReport.cohort?.cohorts[0].conversionRate, null);
  assert.equal(truncatedReport.cohort?.comparable.partial, true);
  assert.equal(truncatedReport.cohort?.comparable.conversionRate, null);

  const corrupt = { ...immature.state, events: [{ ...immature.state.events[0], extra: 'invalid' }] };
  const corruptReport = auditFilterPresetShareStatistics(corrupt, query, now + 1);
  assert.equal(corruptReport.degraded, true);
  assert.equal(corruptReport.partial, true);
  assert.deepEqual(corruptReport.cohort?.cohorts, []);
  assert.equal(corruptReport.cohort?.comparable.createdShares, null);
  assert.equal(corruptReport.cohort?.comparable.redeemedShares, null);
  assert.equal(corruptReport.cohort?.comparable.conversionRate, null);
  assert.equal(corruptReport.cohort?.comparable.partial, true);
});

test('created cohort query rejects filters that would make the conversion denominator ambiguous', () => {
  for (const value of ['cohort=unknown', 'cohort=created&action=redeemed',
    'cohort=created&groupBy=day', 'cohort=created&cohort=created']) {
    assert.throws(() => parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(value)), /查询参数无效/);
  }
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1&cohort=created'));
  assert.throws(() => auditFilterPresetShareStatistics(null, { ...query, action: 'redeemed' }, now), /查询参数无效/);
  assert.throws(() => auditFilterPresetShareStatistics(null, { ...query, action: 'redeemed', compare: 'previous' }, now),
    /查询参数无效/);
  assert.throws(() => auditFilterPresetShareStatistics(null, { ...query, unrecognized: true } as never, now), /查询参数无效/);
});

test('share comparison suppresses deltas if either event window is truncated', async () => {
  const result = await created();
  const todayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const previousWindowTruncated = { ...result.state, historyTruncatedThrough: todayStart - 1 };
  const query = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1&compare=previous'));
  const report = auditFilterPresetShareStatistics(previousWindowTruncated, query, now);
  assert.equal(report.partial, false);
  assert.equal(report.comparison?.partial, true);
  assert.equal(report.comparison?.delta, null);

  const currentWindowTruncated = { ...result.state, historyTruncatedThrough: now };
  const incompleteCurrent = auditFilterPresetShareStatistics(currentWindowTruncated, query, now);
  assert.equal(incompleteCurrent.partial, true);
  assert.equal(incompleteCurrent.comparison?.delta, null);
});

test('share statistics mark legacy or truncated history partial and reject unsafe queries', async () => {
  const createdShare = await created();
  const legacy = { version: 1, revision: createdShare.state.revision, shares: createdShare.state.shares };
  const migrated = readAuditFilterPresetShares(legacy, now + 1);
  assert.equal(migrated.state.version, 2);
  assert.equal(migrated.state.historyTruncatedThrough, now + 1);
  const parsed = parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1'));
  const report = auditFilterPresetShareStatistics(legacy, parsed, now + 1);
  assert.equal(report.partial, true);

  for (const value of ['days=0', 'days=31', 'shareId=ABC', 'format=xml', 'days=1&days=2',
    'compare=current', 'compare=previous&compare=previous', 'action=expired', 'action=created&action=created',
    'groupBy=unknown', 'groupBy=action,action', 'groupBy=action,shareId,day,day',
    'createdFrom=2026-12-16', 'createdThrough=2026-12-16T00:00:00Z',
    'createdFrom=2026-12-16T12:00:00.000Z&createdFrom=2026-12-16T12:00:00.000Z',
    'createdFrom=2026-12-16T12:00:00.001Z&createdThrough=2026-12-16T12:00:00.000Z']) {
    assert.throws(() => parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams(value)), /查询参数无效/);
  }
  const corrupt = { ...createdShare.state, events: [{ ...createdShare.state.events[0], tokenHash: 'secret' }] };
  assert.throws(() => auditFilterPresetShareStatistics(createdShare.state, { ...parsed, groupBy: 1 as never }, now), /查询参数无效/);
  assert.equal(readAuditFilterPresetShares(corrupt, now).degraded, true);
  assert.equal(auditFilterPresetShareStatistics(corrupt, parsed, now).partial, true);
  const comparison = auditFilterPresetShareStatistics(corrupt,
    parseAuditFilterPresetShareStatisticsQuery(new URLSearchParams('days=1&compare=previous')), now).comparison;
  assert.equal(comparison?.degraded, true);
  assert.equal(comparison?.delta, null);
});
