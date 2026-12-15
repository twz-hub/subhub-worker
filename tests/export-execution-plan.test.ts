import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExportExecutionPlan, executeExportExecutionPlan, parseExportExecutionIntent } from '../src/export-execution-plan';
import type { NodeRecord } from '../src/types';

const settings = { exclude_dead_in_sub: true, clash_dns: false };

function node(id: string, detail: Record<string, unknown>, overrides: Partial<NodeRecord> = {}): NodeRecord {
  return { id, name: `Private ${id}`, detail, type: String(detail.type), server: String(detail.server ?? ''),
    port: Number(detail.port ?? 0), country: 'JP', disabled: false, pinned: false, status: 'unknown', node_group: '',
    ...overrides } as NodeRecord;
}

const trojan = (password = 'private-password') => ({ type: 'trojan', server: `${password}.example.invalid`, port: 443,
  password, tls: true });

test('execution plans page the filtered inventory and serialize only after fresh validation', async () => {
  const inventory = [
    node('first', trojan()),
    node('disabled', trojan(), { disabled: true }),
    node('dead', trojan(), { status: 'dead' }),
    node('last', trojan('another-password')),
  ];
  const plan = await buildExportExecutionPlan(inventory, { format: 'singbox', limit: 1, offset: 0 }, settings);
  assert.equal(plan.outcome, 'ready');
  assert.equal(plan.executable, true);
  assert.equal(plan.inventoryCount, 4);
  assert.equal(plan.selectedCount, 2);
  assert.deepEqual(plan.selectedNodeIds, ['first']);
  assert.equal(plan.nextOffset, 1);
  assert.match(plan.snapshot, /^[a-f0-9]{64}$/);
  assert.equal(plan.nextCursor, `${plan.snapshot}.1`);
  assert.equal(plan.steps.find(step => step.id === 'serialize')?.status, 'pending');
  assert.doesNotMatch(JSON.stringify(plan), /private-password|example\.invalid|Private first/);

  const exported = await executeExportExecutionPlan(inventory, plan, settings);
  const parsed = JSON.parse(exported.text) as { outbounds: Array<Record<string, unknown>> };
  assert.equal(exported.filename, 'subhub-singbox.json');
  assert.equal(exported.contentType, 'application/json');
  assert.equal(exported.bytes, new TextEncoder().encode(exported.text).byteLength);
  assert.match(exported.sha256, /^[a-f0-9]{64}$/);
  assert.equal(exported.plan.steps.find(step => step.id === 'serialize')?.status, 'complete');
  assert.ok(parsed.outbounds.some(outbound => outbound.server === 'private-password.example.invalid'));

  const secondPage = await buildExportExecutionPlan(inventory,
    { format: 'singbox', limit: 1, offset: 1, cursor: plan.nextCursor }, settings);
  assert.deepEqual(secondPage.selectedNodeIds, ['last']);
  assert.equal(secondPage.nextOffset, null);
  assert.equal(secondPage.nextCursor, null);
  await assert.rejects(buildExportExecutionPlan(inventory,
    { format: 'singbox', limit: 1, offset: 0, cursor: plan.nextCursor }, settings), /续页位置已变化/);
});

test('lossy conversion requires explicit review and safe plans exclude issue detail', async () => {
  const lossy = node('lossy', { type: 'vless', server: 'lossy.example.invalid', port: 443,
    uuid: '11111111-1111-4111-8111-111111111111', udp: false });
  const inventory = [lossy];
  const needsReview = await buildExportExecutionPlan(inventory, { format: 'links', limit: 5, offset: 0 }, settings);
  assert.equal(needsReview.outcome, 'review_required');
  assert.equal(needsReview.executable, false);
  assert.equal(needsReview.checks[0].status, 'lossy');
  assert.equal(needsReview.steps.find(step => step.id === 'review_loss')?.status, 'pending');
  await assert.rejects(executeExportExecutionPlan(inventory, needsReview, settings), /需要确认有损字段/);

  const reviewed = await buildExportExecutionPlan(inventory,
    { format: 'links', limit: 5, offset: 0, acceptLossy: true }, settings);
  assert.equal(reviewed.outcome, 'ready');
  assert.equal(reviewed.steps.find(step => step.id === 'review_loss')?.status, 'complete');
  const output = await executeExportExecutionPlan(inventory, reviewed, settings);
  assert.equal(output.filename, 'subhub-links.txt');
  assert.match(output.text, /^vless:\/\//);
  assert.doesNotMatch(JSON.stringify(reviewed), /lossy\.example\.invalid|11111111/);
});

test('blocked, empty, and stale plans fail closed before producing bytes', async () => {
  const missingCredential = node('missing', { type: 'trojan', server: 'private.example.invalid', port: 443,
    password: '' });
  const blocked = await buildExportExecutionPlan([missingCredential],
    { format: 'links', limit: 5, offset: 0 }, { ...settings, exclude_dead_in_sub: false });
  assert.equal(blocked.outcome, 'blocked');
  assert.equal(blocked.executable, false);
  assert.equal(blocked.checks[0].status, 'blocked');
  await assert.rejects(executeExportExecutionPlan([missingCredential], blocked,
    { ...settings, exclude_dead_in_sub: false }), /不能安全序列化/);

  const one = node('one', trojan());
  const empty = await buildExportExecutionPlan([one], { format: 'clash', limit: 1, offset: 1 }, settings);
  assert.equal(empty.outcome, 'empty');
  await assert.rejects(executeExportExecutionPlan([one], empty, settings), /没有可导出的节点/);

  const original = await buildExportExecutionPlan([one], { format: 'links', limit: 5, offset: 0 }, settings);
  const changed = node('one', trojan('updated-password'));
  await assert.rejects(executeExportExecutionPlan([changed], original, settings), /计划已过期/);
  await assert.rejects(executeExportExecutionPlan([one], { ...original, format: 'clash' }, settings), /参数无效/);
});

test('continuation cursors reject changed membership or ordering before building the next page', async () => {
  const inventory = [node('first', trojan()), node('disabled', trojan(), { disabled: true }), node('last', trojan('third'))];
  const first = await buildExportExecutionPlan(inventory, { format: 'links', limit: 1, offset: 0 }, settings);
  assert.equal(first.nextCursor, `${first.snapshot}.1`);

  const enabled = inventory.map(row => row.id === 'disabled' ? { ...row, disabled: false } : row);
  await assert.rejects(buildExportExecutionPlan(enabled,
    { format: 'links', limit: 1, offset: first.nextOffset!, cursor: first.nextCursor }, settings), /库存或续页位置已变化/);

  await assert.rejects(buildExportExecutionPlan([inventory[2], inventory[0], inventory[1]],
    { format: 'links', limit: 1, offset: first.nextOffset!, cursor: first.nextCursor }, settings), /库存或续页位置已变化/);

  const changedContents = inventory.map(row => row.id === 'last' ? { ...row, detail: trojan('updated') } : row);
  const secondPage = await buildExportExecutionPlan(inventory,
    { format: 'links', limit: 1, offset: first.nextOffset!, cursor: first.nextCursor }, settings);
  await assert.rejects(executeExportExecutionPlan(changedContents, secondPage, settings), /计划已过期/);
  assert.doesNotMatch(first.nextCursor!, /password|example\.invalid|third/);
});

test('execution intent accepts only bounded formats and explicit lossy acknowledgement', () => {
  assert.deepEqual(parseExportExecutionIntent({ format: 'mihomo', limit: 50, offset: 4999 }),
    { format: 'mihomo', limit: 50, offset: 4999, acceptLossy: false, cursor: null });
  for (const invalid of [
    { format: 'unknown', limit: 1, offset: 0 },
    { format: 'links', limit: 0, offset: 0 },
    { format: 'links', limit: 51, offset: 0 },
    { format: 'links', limit: 1, offset: 5000 },
    { format: 'links', limit: 1, offset: 0, acceptLossy: 'yes' },
    { format: 'links', limit: 1, offset: 0, cursor: 'password' },
    { format: 'links', limit: 1, offset: 0, raw: true },
  ]) assert.throws(() => parseExportExecutionIntent(invalid), /计划参数无效/);
});
