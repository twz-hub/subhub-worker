import assert from 'node:assert/strict';
import test from 'node:test';
import { apiRateLimitAlertReportGroupPermissionsView, canReadApiRateLimitAlertReportGroup,
  exportApiRateLimitAlertReportGroupPermissionAudit, parseApiRateLimitAlertReportGroupPermissionAuditQuery,
  queryApiRateLimitAlertReportGroupPermissionAudit, readApiRateLimitAlertReportGroupPermissionState,
  updateApiRateLimitAlertReportGroupPermission } from '../src/api-rate-limit-alert-report-group-permissions.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

test('grant and revoke are idempotent, versioned, and recorded for a group/user pair', () => {
  const grant = updateApiRateLimitAlertReportGroupPermission(null,
    { action: 'grant', expectedRevision: 0, groupId: 'security', userId: 'user-1' }, 'admin-1', now);
  assert.equal(grant.changed, true);
  assert.deepEqual(grant.state.groups, [{ groupId: 'security', userIds: ['user-1'], updatedAt: now }]);
  assert.equal(grant.state.events[0]?.action, 'granted');
  assert.equal(canReadApiRateLimitAlertReportGroup(grant.state, 'security', 'user-1', now), true);
  assert.equal(canReadApiRateLimitAlertReportGroup(grant.state, 'security', 'user-2', now), false);
  assert.equal(updateApiRateLimitAlertReportGroupPermission(grant.state,
    { action: 'grant', expectedRevision: 1, groupId: 'security', userId: 'user-1' }, 'admin-1', now).changed, false);

  const revoke = updateApiRateLimitAlertReportGroupPermission(grant.state,
    { action: 'revoke', expectedRevision: 1, groupId: 'security', userId: 'user-1' }, 'admin-2', now + 1);
  assert.equal(revoke.state.revision, 2);
  assert.deepEqual(revoke.state.groups, []);
  assert.equal(revoke.state.events[1]?.action, 'revoked');
  assert.equal(canReadApiRateLimitAlertReportGroup(revoke.state, 'security', 'user-1', now + 1), false);
  assert.equal(readApiRateLimitAlertReportGroupPermissionState(JSON.parse(JSON.stringify(revoke.state)), now + 1).degraded, false);
});

test('permission audit is paginated, filterable, exportable, and rejects invalid state', () => {
  let state: unknown = null;
  for (const [groupId, userId] of [['ops', 'user-a'], ['ops', 'user-b'], ['security', 'user-a']] as const) {
    const current = readApiRateLimitAlertReportGroupPermissionState(state, now + 3).state;
    state = updateApiRateLimitAlertReportGroupPermission(current,
      { action: 'grant', expectedRevision: current.revision, groupId, userId }, 'admin-1', now + current.revision).state;
  }
  const query = parseApiRateLimitAlertReportGroupPermissionAuditQuery(new URLSearchParams('groupId=ops&limit=1'));
  const page = queryApiRateLimitAlertReportGroupPermissionAudit(state, query, now + 3);
  assert.equal(page.total, 2);
  assert.equal(page.entries[0]?.userId, 'user-b');
  assert.equal(page.nextBefore, 2);
  const previous = queryApiRateLimitAlertReportGroupPermissionAudit(state, { ...query, beforeId: page.nextBefore }, now + 3);
  assert.equal(previous.entries[0]?.userId, 'user-a');
  const csv = exportApiRateLimitAlertReportGroupPermissionAudit(previous, 'csv');
  assert.match(csv.text, /admin-1/);
  assert.match(csv.text, /granted/);
  const ndjson = exportApiRateLimitAlertReportGroupPermissionAudit(previous, 'ndjson');
  assert.equal(JSON.parse(ndjson.text.split('\n')[1]!).recordType, 'permission');
  assert.equal(apiRateLimitAlertReportGroupPermissionsView(state, now + 3).groups.length, 2);

  assert.throws(() => updateApiRateLimitAlertReportGroupPermission(state,
    { action: 'revoke', expectedRevision: 1, groupId: 'ops', userId: 'user-a' }, 'admin-1', now + 4), /版本冲突/);
  assert.throws(() => parseApiRateLimitAlertReportGroupPermissionAuditQuery(new URLSearchParams('groupId=Ops')), /参数无效/);
  const damaged = { ...(state as Record<string, unknown>), groups: [{ groupId: 'ops', userIds: ['user-a', 'user-a'], updatedAt: now }] };
  assert.equal(canReadApiRateLimitAlertReportGroup(damaged, 'ops', 'user-a', now + 3), false);
  assert.throws(() => updateApiRateLimitAlertReportGroupPermission(damaged,
    { action: 'grant', expectedRevision: 3, groupId: 'ops', userId: 'user-c' }, 'admin-1', now + 4), /状态损坏/);
});
