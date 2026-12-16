import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import type { Env } from '../src/types';
import { auditExport } from '../src/audit-export';
import { appendAuditLog, auditLogPage, type AdminAuditEvent } from '../src/audit-log';
import { applyAuditFilterPreset, auditFilterPresetBundleDownload, auditFilterPresetStatistics,
  auditFilterPresetStatisticsDownload, exportAuditFilterPresetBundle, filterAuditFilterPresets, importAuditFilterPresetBundle,
  readAuditFilterPresetHistory, readAuditFilterPresets, restoreAuditFilterPresetRevision,
  updateAuditFilterPresets } from '../src/audit-filter-presets';
import { auditFilterPresetShareListing, createAuditFilterPresetShare, listAuditFilterPresetShares, parseAuditFilterPresetShareListQuery,
  auditFilterPresetShareStatisticsDownload, redeemAuditFilterPresetShare,
  revokeAuditFilterPresetShare, updateAuditFilterPresetShares } from '../src/audit-filter-preset-shares';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application');

const secret = 'synthetic-audit-presets-secret-at-least-32-characters';
const now = Date.now() - 60_000;
function fixture(role: 'admin' | 'user') {
  let state: unknown;
  let shareState: unknown;
  let log = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 422 }, now - 1000);
  const events: AdminAuditEvent[] = [];
  const env = { SESSION_SECRET: secret, CLOUD: {
    auditFilterPresets: async (query?: Parameters<typeof filterAuditFilterPresets>[1]) => query
      ? filterAuditFilterPresets(state, query, now) : readAuditFilterPresets(state, now),
    auditFilterPresetHistory: async (id: string) => readAuditFilterPresetHistory(state, id, now),
    auditFilterPresetStatistics: async (query?: Parameters<typeof auditFilterPresetStatistics>[3]) =>
      auditFilterPresetStatistics(state, log, now, query),
    downloadAuditFilterPresetStatistics: async (query: Parameters<typeof auditFilterPresetStatisticsDownload>[2]) =>
      auditFilterPresetStatisticsDownload(state, log, query, now),
    updateAuditFilterPresets: async (command: unknown) => {
      const change = updateAuditFilterPresets(state, command, now);
      if (change) state = structuredClone(change.state);
      return change;
    },
    restoreAuditFilterPresetRevision: async (command: unknown) => {
      const change = restoreAuditFilterPresetRevision(state, command, now);
      if (change) state = structuredClone(change.state);
      return change;
    },
    exportAuditFilterPresetBundle: async () => exportAuditFilterPresetBundle(state, now),
    downloadAuditFilterPresetBundle: async (query: Parameters<typeof auditFilterPresetBundleDownload>[1]) =>
      auditFilterPresetBundleDownload(state, query, now),
    importAuditFilterPresetBundle: async (command: unknown) => {
      const change = importAuditFilterPresetBundle(state, command, now);
      state = structuredClone(change.state);
      return change.result;
    },
    adminAuditLog: async (url: URL) => {
      const page = auditLogPage(log, applyAuditFilterPreset(url, state, now), now);
      return { entries: page.entries, filters: page.filters };
    },
    exportAdminAudit: async (url: URL) => auditExport(log, applyAuditFilterPreset(url, state, now), now),
    recordAdminAudit: (event: AdminAuditEvent) => { events.push(event); log = appendAuditLog(log, event, now); },
    auditFilterPresetShares: async (query?: Parameters<typeof listAuditFilterPresetShares>[2]) =>
      auditFilterPresetShareListing(shareState, now, query),
    downloadAuditFilterPresetShareStatistics: async (query: Parameters<typeof auditFilterPresetShareStatisticsDownload>[1]) =>
      auditFilterPresetShareStatisticsDownload(shareState, query, now),
    createAuditFilterPresetShare: async (command: unknown) => {
      const change = await createAuditFilterPresetShare(shareState, command, now);
      shareState = structuredClone(change.state);
      return change;
    },
    updateAuditFilterPresetShare: async (command: unknown) => {
      const change = await updateAuditFilterPresetShares(shareState, command, now);
      shareState = structuredClone(change.state);
      return change;
    },
    revokeAuditFilterPresetShare: async (command: unknown) => {
      const change = revokeAuditFilterPresetShare(shareState, command, now);
      if (change.state) shareState = structuredClone(change.state);
      return change;
    },
    redeemAuditFilterPresetShare: async (token: string) => {
      const change = await redeemAuditFilterPresetShare(shareState, token, now);
      shareState = structuredClone(change.state);
      return change;
    },
  }, DB: { prepare(sql: string) {
    const statement = { bind(..._values: unknown[]) { return statement; }, async first() {
      if (sql.startsWith('SELECT id,username,role,session_version FROM users')) return { id: 'private-id', username: 'private-user', role, session_version: 'v1' };
      if (sql === 'SELECT value FROM settings WHERE key=?') return { value: JSON.stringify(FINGERPRINT_VERSION) };
      if (sql === 'SELECT 1 FROM users LIMIT 1') return { '1': 1 };
      throw new Error('UNEXPECTED_D1');
    } }; return statement;
  } } } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'private-id', version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
  const cookie = `__Host-subhub_panel=${payload}.${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const request = (path: string, data: unknown, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://panel.invalid', ...(authenticated ? { Cookie: cookie } : {}) },
    body: JSON.stringify(data),
  }), env);
  const read = (path: string, authenticated = true) => applicationFetch(new Request('https://panel.invalid' + path, {
    headers: authenticated ? { Cookie: cookie } : {},
  }), env);
  return { env, events, request, read };
}

test('audit filter presets are admin-managed and apply to audit queries and attachments', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  assert.equal((await admin.read('/api/audit/filter-presets', false)).status, 401);
  assert.equal((await user.read('/api/audit/filter-presets')).status, 403);
  assert.equal((await user.request('/api/audit/filter-presets', {})).status, 403);

  const create = { action: 'create', expectedStateRevision: 0, id: 'failed-imports', name: 'Failed imports',
    filters: { action: 'POST /api/nodes/import', outcome: 'rejected', status: 422, lookbackDays: 2 } };
  const created = await admin.request('/api/v1/audit/filter-presets', create);
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.state.revision, 1);
  assert.equal(createdBody.result.preset.revision, 1);
  assert.equal((await admin.read('/api/audit/filter-presets')).status, 200);
  assert.deepEqual(admin.events, [{ action: 'POST /api/audit/filter-presets', status: 200 }]);
  const filteredPresets = await admin.read('/api/audit/filter-presets?q=FAILED%20IMPORTS&status=422');
  assert.deepEqual((await filteredPresets.json() as any).state.presets.map((preset: any) => preset.id), ['failed-imports']);
  const byDimensions = await admin.read('/api/audit/filter-presets?requires=action,status');
  assert.deepEqual((await byDimensions.json() as any).state.presets.map((preset: any) => preset.id), ['failed-imports']);
  assert.equal((await admin.read('/api/audit/filter-presets?status=422&status=422')).status, 400);
  assert.equal((await admin.read('/api/audit/filter-presets?requires=action&excludes=action')).status, 400);

  assert.equal((await admin.read('/api/audit/filter-presets/export', false)).status, 401);
  const bundleResponse = await admin.read('/api/audit/filter-presets/export');
  assert.equal(bundleResponse.status, 200);
  assert.match(bundleResponse.headers.get('Content-Disposition') || '', /subhub-audit-filter-presets-v1\.json/);
  assert.equal(bundleResponse.headers.get('X-Subhub-Preset-Bundle-Bytes'), String(Buffer.byteLength(await bundleResponse.clone().text())));
  const bundle = await bundleResponse.json() as any;
  assert.deepEqual(bundle.presets[0].filters, { ...create.filters, actionPrefix: null, statusClass: null });
  assert.equal('revision' in bundle.presets[0], false);
  const selectedCsv = await admin.read('/api/audit/filter-presets/export?id=failed-imports&action=POST%20%2Fapi%2Fnodes%2Fimport&status=422&format=csv');
  assert.equal(selectedCsv.status, 200);
  assert.match(await selectedCsv.text(), /^"preset_id","preset_name","action"/);
  assert.match(selectedCsv.headers.get('Content-Disposition') || '', /subhub-audit-filter-presets\.csv/);
  assert.equal((await admin.read('/api/audit/filter-presets/export?id=failed-imports&id=failed-imports')).status, 400);
  const dimensionExport = await admin.read('/api/audit/filter-presets/export?requires=action,status');
  assert.deepEqual((await dimensionExport.json() as any).presets.map((preset: any) => preset.id), ['failed-imports']);

  const imported = await admin.request('/api/v1/audit/filter-presets/import', { mode: 'merge', expectedStateRevision: 1,
    bundle: { version: 1, presets: [{ id: 'service-errors', name: 'Service errors', filters: { status: 503 } }] } });
  assert.equal(imported.status, 200);
  assert.deepEqual((await imported.json() as any).result, { action: 'import', mode: 'merge', imported: 1 });
  const conflict = await admin.request('/api/audit/filter-presets/import', { mode: 'merge', expectedStateRevision: 1,
    bundle: { version: 1, presets: [{ id: 'other', name: 'Other', filters: { status: 500 } }] } });
  assert.equal(conflict.status, 409);

  const pageResponse = await admin.read('/api/audit?presetId=failed-imports');
  assert.equal(pageResponse.status, 200);
  const page = await pageResponse.json() as any;
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].action, create.filters.action);
  assert.equal(page.entries[0].status, 422);
  assert.equal(page.entries[0].outcome, 'rejected');
  assert.equal(page.filters.since, new Date(now - 2 * 86_400_000).toISOString());
  assert.equal((await admin.read('/api/audit?presetId=failed-imports&status=500')).status, 400);
  const statsResponse = await admin.read('/api/audit/filter-presets/statistics');
  assert.equal(statsResponse.status, 200);
  const presetStats = (await statsResponse.json() as any).statistics[0];
  assert.equal(presetStats.id, 'failed-imports');
  assert.equal(presetStats.matchingEntries, 1);
  assert.equal(presetStats.lastMatch.status, 422);
  assert.deepEqual(presetStats.window, { from: new Date(now - 2 * 86_400_000).toISOString(), through: new Date(now).toISOString() });
  const exactStatusStatistics = await admin.read('/api/audit/filter-presets/statistics?status=422&minStatusEntries=1');
  assert.equal(exactStatusStatistics.status, 200);
  const exactStatusReport = await exactStatusStatistics.json() as any;
  assert.deepEqual(exactStatusReport.statistics.map((row: any) => row.id), ['failed-imports']);
  assert.equal(exactStatusReport.filters.minStatusEntries, 1);
  const minStatusEmpty = await admin.read('/api/audit/filter-presets/statistics?status=422&minStatusEntries=2');
  assert.equal(((await minStatusEmpty.json() as any).matchedPresets), 0);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?minStatusEntries=1')).status, 400);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?status=422&statusClass=5xx')).status, 400);
  const statisticsDownload = await admin.read('/api/audit/filter-presets/statistics?format=ndjson');
  assert.equal(statisticsDownload.status, 200);
  assert.match(statisticsDownload.headers.get('Content-Disposition') || '', /subhub-audit-filter-preset-statistics\.ndjson/);
  assert.match(statisticsDownload.headers.get('X-Subhub-Preset-Statistics-SHA256') || '', /^[0-9a-f]{64}$/);
  assert.match(statisticsDownload.headers.get('X-Subhub-Preset-Statistics-Bytes') || '', /^\d+$/);
  const statisticsLines = (await statisticsDownload.text()).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(statisticsLines[0].type, 'metadata');
  assert.ok(statisticsLines.length > 1 && statisticsLines.slice(1).every(line => line.type === 'statistic'));
  assert.ok(statisticsLines.slice(1).some(line => line.id === 'failed-imports' && line.matchingEntries === 1));
  const compareParams = new URLSearchParams({ since: new Date(now - 1000).toISOString(), until: new Date(now).toISOString(),
    compare: 'previous' });
  const comparedStatistics = await admin.read(`/api/audit/filter-presets/statistics?${compareParams}`);
  assert.equal(comparedStatistics.status, 200);
  const comparedReport = await comparedStatistics.json() as any;
  assert.equal(comparedReport.filters.compare, 'previous');
  assert.equal(comparedReport.statistics[0].comparison.complete, true);
  assert.deepEqual(comparedReport.statistics[0].comparison.delta, { matchingEntries: 1,
    byOutcome: { success: 0, rejected: 1, failed: 0 } });
  const comparedCsv = await admin.read(`/api/audit/filter-presets/statistics?${new URLSearchParams({
    since: new Date(now - 1000).toISOString(), until: new Date(now).toISOString(), compare: 'previous', format: 'csv' })}`);
  assert.equal(comparedCsv.status, 200);
  assert.match(await comparedCsv.text(), /"comparison"/);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?compare=previous')).status, 400);
  assert.equal((await user.read('/api/audit/filter-presets/statistics')).status, 403);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?unexpected=1')).status, 400);

  const attachment = await admin.read('/api/audit/export?format=json&presetId=failed-imports');
  assert.equal(attachment.status, 200);
  const exported = JSON.parse(await attachment.text());
  assert.equal(exported.count, 1);
  assert.equal(exported.entries[0].status, 422);

  const stale = await admin.request('/api/audit/filter-presets', { ...create, id: 'another' });
  assert.equal(stale.status, 409);
  const updated = await admin.request('/api/audit/filter-presets', { action: 'update', expectedStateRevision: 2,
    expectedRevision: 1, id: 'failed-imports', name: 'Recent rejected imports',
    filters: { action: 'POST /api/nodes/import', outcome: 'rejected', lookbackDays: 1 } });
  assert.equal(updated.status, 200);
  assert.equal((await user.read('/api/audit/filter-presets/history?id=failed-imports')).status, 403);
  assert.equal((await admin.read('/api/audit/filter-presets/history')).status, 400);
  assert.equal((await admin.read('/api/audit/filter-presets/history?id=failed-imports&id=failed-imports')).status, 400);
  const historyResponse = await admin.read('/api/audit/filter-presets/history?id=failed-imports');
  assert.equal(historyResponse.status, 200);
  const history = await historyResponse.json() as any;
  const earlierRevision = history.history.find((entry: any) => entry.preset?.filters.lookbackDays === 2);
  assert.ok(earlierRevision);
  const restoreCommand = { action: 'restore', id: 'failed-imports', expectedStateRevision: history.stateRevision,
    expectedRevision: history.currentRevision, targetStateRevision: earlierRevision.stateRevision };
  const restored = await admin.request('/api/audit/filter-presets/restore', restoreCommand);
  assert.equal(restored.status, 200);
  const restoredBody = await restored.json() as any;
  assert.equal(restoredBody.result.action, 'restore');
  assert.equal(restoredBody.result.restoredFromStateRevision, earlierRevision.stateRevision);
  assert.equal(restoredBody.result.preset.filters.lookbackDays, 2);
  assert.equal((await admin.request('/api/audit/filter-presets/restore', restoreCommand)).status, 409);
  assert.equal((await admin.read('/api/audit?presetId=failed-imports')).status, 200);

  const shareCreated = await admin.request('/api/audit/filter-presets/shares', {
    action: 'create', expectedStateRevision: 0, bundle, ttlMinutes: 60, maxUses: 1,
  });
  assert.equal(shareCreated.status, 200);
  const shareBody = await shareCreated.json() as any;
  assert.match(shareBody.token, /^[0-9a-f]{64}$/);
  assert.equal('state' in shareBody, false);
  assert.equal('tokenHash' in shareBody.share, false);
  const updatedShare = await admin.request('/api/audit/filter-presets/shares/update', {
    action: 'update', expectedStateRevision: 1, expectedRevision: 1, shareId: shareBody.share.shareId,
    expiresAt: now + 2 * 60 * 60_000, maxUses: 2,
  });
  assert.equal(updatedShare.status, 200);
  const updatedShareBody = await updatedShare.json() as any;
  assert.equal(updatedShareBody.stateRevision, 2);
  assert.equal(updatedShareBody.share.expiresAt, now + 2 * 60 * 60_000);
  assert.equal(updatedShareBody.share.maxUses, 2);
  assert.doesNotMatch(JSON.stringify(updatedShareBody), /"(?:token|tokenHash|bundle|filters)"\s*:/);
  assert.equal((await admin.request('/api/audit/filter-presets/shares/update', {
    action: 'update', expectedStateRevision: 1, expectedRevision: 1, shareId: shareBody.share.shareId,
    maxUses: 3,
  })).status, 409);
  const updatedShares = await admin.request('/api/audit/filter-presets/shares/update', {
    action: 'update-many', expectedStateRevision: 2, confirmed: true,
    shares: [{ shareId: shareBody.share.shareId, expectedRevision: 2, expiresAt: now + 3 * 60 * 60_000 }],
  });
  assert.equal(updatedShares.status, 200);
  const updatedSharesBody = await updatedShares.json() as any;
  assert.equal(updatedSharesBody.stateRevision, 3);
  assert.equal(updatedSharesBody.updated, true);
  assert.equal(updatedSharesBody.shares.length, 1);
  assert.equal(updatedSharesBody.shares[0].revision, 3);
  assert.equal(updatedSharesBody.shares[0].expiresAt, now + 3 * 60 * 60_000);
  assert.doesNotMatch(JSON.stringify(updatedSharesBody), /"(?:token|tokenHash|bundle|filters)"\s*:/);
  assert.equal((await admin.request('/api/audit/filter-presets/shares/update', {
    action: 'update-many', expectedStateRevision: 2, confirmed: true,
    shares: [{ shareId: shareBody.share.shareId, expectedRevision: 2, maxUses: 4 }],
  })).status, 409);
  const shareList = await admin.read('/api/audit/filter-presets/shares');
  assert.equal((await shareList.json() as any).shares.length, 1);
  const filteredShareList = await admin.read(`/api/audit/filter-presets/shares?q=${shareBody.share.shareId.slice(0, 8)}&status=active&minRemainingUses=1`);
  assert.equal((await filteredShareList.json() as any).shares.length, 1);
  assert.equal((await admin.read('/api/audit/filter-presets/shares?status=active&status=revoked')).status, 400);
  assert.equal((await user.read('/api/audit/filter-presets/shares/export')).status, 403);
  const shareExportJson = await admin.read(`/api/audit/filter-presets/shares/export?q=${shareBody.share.shareId.slice(0, 8)}&status=active`);
  assert.equal(shareExportJson.status, 200);
  const shareExport = await shareExportJson.json() as any;
  assert.equal(shareExport.schema, 'subhub.audit-filter-preset-shares.v1');
  assert.equal(shareExport.shares.length, 1);
  assert.doesNotMatch(JSON.stringify(shareExport), /tokenHash|"bundle"|"token"/);
  assert.match(shareExportJson.headers.get('X-Subhub-Share-Export-SHA256') || '', /^[0-9a-f]{64}$/);
  assert.match(shareExportJson.headers.get('X-Subhub-Share-Export-Bytes') || '', /^\d+$/);
  const shareExportCsv = await admin.read('/api/audit/filter-presets/shares/export?status=active&format=csv');
  assert.equal(shareExportCsv.status, 200);
  assert.match(shareExportCsv.headers.get('Content-Disposition') || '', /subhub-audit-filter-preset-shares\.csv/);
  assert.match(await shareExportCsv.text(), /"share_id","status","created_at_utc","expires_at_utc"/);
  assert.equal((await admin.read('/api/audit/filter-presets/shares/export?format=xml')).status, 400);
  const redeemed = await admin.request('/api/audit/filter-presets/shares/redeem', { token: shareBody.token });
  assert.equal(redeemed.status, 200);
  assert.equal((await redeemed.json() as any).bundle.presets[0].id, 'failed-imports');
  assert.equal((await admin.request('/api/audit/filter-presets/shares/redeem', { token: shareBody.token })).status, 200);
  assert.equal((await admin.read('/api/audit/filter-presets/shares?status=exhausted')).status, 200);
  assert.equal(((await (await admin.read('/api/audit/filter-presets/shares?status=exhausted')).json() as any).shares).length, 1);
  const shareStatisticsPath = `/api/audit/filter-presets/shares/statistics?days=1&shareId=${shareBody.share.shareId}&format=csv`;
  assert.equal((await user.read('/api/audit/filter-presets/shares/statistics')).status, 403);
  const shareStatistics = await admin.read(shareStatisticsPath);
  assert.equal(shareStatistics.status, 200);
  assert.match(shareStatistics.headers.get('Content-Disposition') || '', /subhub-audit-filter-preset-share-statistics\.csv/);
  assert.match(shareStatistics.headers.get('X-Subhub-Share-Statistics-SHA256') || '', /^[0-9a-f]{64}$/);
  assert.match(shareStatistics.headers.get('X-Subhub-Share-Statistics-Bytes') || '', /^\d+$/);
  assert.match(await shareStatistics.text(), /"share".*"1","2","0","2"/);
  assert.equal((await admin.read('/api/audit/filter-presets/shares/statistics?days=0')).status, 400);
  const shareComparisonResponse = await admin.read('/api/audit/filter-presets/shares/statistics?days=1&compare=previous&format=json');
  assert.equal(shareComparisonResponse.status, 200);
  const shareComparison = JSON.parse(await shareComparisonResponse.text());
  assert.deepEqual(shareComparison.comparison.delta, { created: 1, redeemed: 2, revoked: 0, updated: 2 });
  assert.equal(shareComparison.comparison.partial, false);
  assert.equal((await admin.request('/api/audit/filter-presets/shares/redeem', { token: shareBody.token })).status, 404);
  assert.ok(admin.events.some(event => event.action === 'POST /api/audit/filter-presets/shares/update' && event.status === 200));
});

test('preset batch deletion requires admin confirmation and uses one optimistic state revision', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  for (const [index, id] of ['delete-alpha', 'delete-beta'].entries()) {
    const created = await admin.request('/api/audit/filter-presets', { action: 'create', expectedStateRevision: index,
      id, name: `Delete ${id}`, filters: { statusClass: '5xx' } });
    assert.equal(created.status, 200);
  }
  const updated = await admin.request('/api/audit/filter-presets', { action: 'update-many', expectedStateRevision: 2,
    confirmed: true, presets: [{ id: 'delete-beta', expectedRevision: 1, name: 'Updated beta' },
      { id: 'delete-alpha', expectedRevision: 1, filters: { status: 503 } }] });
  assert.equal(updated.status, 200);
  const updatedBody = await updated.json() as any;
  assert.equal(updatedBody.state.revision, 3);
  assert.deepEqual(updatedBody.result.updated.map((preset: any) => [preset.id, preset.revision]), [
    ['delete-beta', 2], ['delete-alpha', 2],
  ]);
  const command = { action: 'delete-many', expectedStateRevision: 3, confirmed: true,
    presets: [{ id: 'delete-beta', expectedRevision: 2 }, { id: 'delete-alpha', expectedRevision: 2 }] };
  assert.equal((await user.request('/api/audit/filter-presets', command)).status, 403);
  const deleted = await admin.request('/api/v1/audit/filter-presets', command);
  assert.equal(deleted.status, 200);
  const body = await deleted.json() as any;
  assert.equal(body.state.revision, 4);
  assert.equal(body.result.stateRevision, 4);
  assert.deepEqual(body.result.deleted.map((preset: any) => preset.id), ['delete-beta', 'delete-alpha']);
  assert.deepEqual((await (await admin.read('/api/audit/filter-presets')).json() as any).state.presets, []);
  assert.equal((await admin.request('/api/audit/filter-presets', command)).status, 409);
  assert.equal((await admin.request('/api/audit/filter-presets', { action: 'delete-many', expectedStateRevision: 4,
    confirmed: true, presets: [{ id: 'missing', expectedRevision: 1 }] })).status, 404);
  assert.equal((await admin.request('/api/audit/filter-presets', { ...command, expectedStateRevision: 4,
    confirmed: false })).status, 400);
});

test('preset batch creation is confirmed, admin-only and filters statistics by selected IDs and dimensions', async () => {
  const admin = fixture('admin');
  const user = fixture('user');
  const presets = [
    { id: 'server-errors', name: 'Server errors', filters: { statusClass: '5xx' } },
    { id: 'window-errors', name: 'Window errors', filters: { outcome: 'failed', lookbackDays: 2 } },
  ];
  const command = { action: 'create-many', expectedStateRevision: 0, confirmed: true, presets };
  assert.equal((await user.request('/api/audit/filter-presets', command)).status, 403);
  assert.equal((await admin.request('/api/audit/filter-presets', { ...command, confirmed: false })).status, 400);
  const created = await admin.request('/api/audit/filter-presets', command);
  assert.equal(created.status, 200);
  const createdBody = await created.json() as any;
  assert.equal(createdBody.state.revision, 1);
  assert.deepEqual(createdBody.result.created.map((preset: any) => [preset.id, preset.revision]), [
    ['server-errors', 1], ['window-errors', 1],
  ]);
  const duplicate = await admin.request('/api/audit/filter-presets', { action: 'create-many',
    expectedStateRevision: 1, confirmed: true, presets: [presets[0], { ...presets[1], id: 'server-errors' }] });
  assert.equal(duplicate.status, 400);
  const afterDuplicate = await (await admin.read('/api/audit/filter-presets')).json() as any;
  assert.equal(afterDuplicate.state.revision, 1);
  assert.deepEqual(afterDuplicate.state.presets.map((preset: any) => preset.id), ['server-errors', 'window-errors']);

  const selected = await admin.read('/api/audit/filter-presets/statistics?presetId=server-errors&presetId=window-errors&requires=status&excludes=window');
  assert.equal(selected.status, 200);
  const report = await selected.json() as any;
  assert.deepEqual(report.statistics.map((item: any) => item.id), ['server-errors']);
  assert.deepEqual(report.filters.presetIds, ['server-errors', 'window-errors']);
  assert.deepEqual(report.filters.requires, ['status']);
  assert.deepEqual(report.filters.excludes, ['window']);
  const selectedCsv = await admin.read('/api/audit/filter-presets/statistics?presetId=server-errors&presetId=window-errors&requires=status&excludes=window&format=csv');
  assert.equal(selectedCsv.status, 200);
  const selectedCsvText = await selectedCsv.text();
  assert.match(selectedCsvText, /server-errors/);
  assert.doesNotMatch(selectedCsvText, /failed-imports/);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?presetId=server-errors&presetId=server-errors')).status, 400);
  assert.equal((await admin.read('/api/audit/filter-presets/statistics?requires=action&excludes=action')).status, 400);
});

test('share management enforces confirmed all-target revisions, returns sanitized metadata and audits batch changes', async () => {
  const admin = fixture('admin');
  const path = '/api/audit/filter-presets/shares';
  const bundle = { version: 1, presets: [{ id: 'errors', name: 'Errors', filters: { status: 500 } }] };
  const first = await (await admin.request(path, { action: 'create', expectedStateRevision: 0,
    bundle, ttlMinutes: 60, maxUses: 2 })).json() as any;
  const second = await (await admin.request(path, { action: 'create', expectedStateRevision: 1,
    bundle, ttlMinutes: 60, maxUses: 2 })).json() as any;
  assert.equal(first.stateRevision, 1);
  assert.equal(second.stateRevision, 2);
  const snapshot = await (await admin.read(path)).json() as any;
  assert.equal(snapshot.stateRevision, 2);
  assert.equal(snapshot.degraded, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /token|"bundle"|"filters"/);
  const command = { action: 'revoke-many', expectedStateRevision: snapshot.stateRevision, confirmed: true,
    shares: snapshot.shares.map((share: any) => ({ shareId: share.shareId, expectedRevision: share.revision })) };
  assert.equal((await admin.request(path + '/revoke', command, false)).status, 401);
  assert.equal((await fixture('user').request(path + '/revoke', command)).status, 403);
  assert.equal((await admin.request(path + '/revoke', { ...command, confirmed: false })).status, 400);
  assert.equal((await admin.request(path + '/revoke?unsafe=1', command)).status, 400);
  assert.equal((await admin.request(path + '/revoke', { ...command, shares: [command.shares[0],
    { ...command.shares[1], expectedRevision: 99 }] })).status, 409);
  assert.equal((await admin.request(path + '/revoke', { ...command, shares: [command.shares[0],
    { ...command.shares[1], shareId: '0'.repeat(32) }] })).status, 404);
  const unchanged = await (await admin.read(path)).json() as any;
  assert.equal(unchanged.stateRevision, 2);
  assert.equal(unchanged.shares.every((share: any) => !share.revoked), true);
  const response = await admin.request('/api/v1/audit/filter-presets/shares/revoke', command);
  assert.equal(response.status, 200);
  const change = await response.json() as any;
  assert.equal(change.stateRevision, 3);
  assert.equal(change.revoked, true);
  assert.equal(change.shares.every((share: any) => share.revoked && share.revision === 2), true);
  assert.doesNotMatch(JSON.stringify(change), /token|"bundle"|"filters"|"state"/);
  assert.equal((await admin.request(path + '/revoke', command)).status, 409);
  const acknowledged = { ...command, expectedStateRevision: 3,
    shares: change.shares.map((share: any) => ({ shareId: share.shareId, expectedRevision: share.revision })) };
  const replay = await admin.request(path + '/revoke', acknowledged);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json() as any).revoked, false);
  for (const token of [first.token, second.token]) {
    assert.equal((await admin.request(path + '/redeem', { token })).status, 404);
  }
  assert.ok(admin.events.some(event => event.action === 'POST /api/audit/filter-presets/shares/revoke' && event.status === 200));
  assert.doesNotMatch(JSON.stringify(admin.events), /token|shareId|bundle/);
});

test('single-share revocation does not return the persisted bundle or token hashes', async () => {
  const admin = fixture('admin');
  const path = '/api/audit/filter-presets/shares';
  const created = await (await admin.request(path, { action: 'create', expectedStateRevision: 0,
    bundle: { version: 1, presets: [{ id: 'errors', name: 'Errors', filters: { status: 500 } }] },
    ttlMinutes: 60, maxUses: 2 })).json() as any;
  const revoked = await admin.request(path + '/revoke', { action: 'revoke', expectedStateRevision: 1,
    expectedRevision: 1, shareId: created.share.shareId });
  assert.equal(revoked.status, 200);
  const body = await revoked.json() as any;
  assert.equal(body.stateRevision, 2);
  assert.equal(body.share.revoked, true);
  assert.doesNotMatch(JSON.stringify(body), /token|"bundle"|"filters"|"state"/);
});
