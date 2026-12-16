import assert from 'node:assert/strict';
import test from 'node:test';
import { appendChainedAuditEntry, AUDIT_CHAIN_GENESIS, AUDIT_CHAIN_VERIFY_SEGMENT_SIZE, verifyAuditChain,
  verifyAuditChainRange, type ChainedAuditEntry } from '../src/audit-chain.ts';
import { appendAuditLog } from '../src/audit-log.ts';

test('audit chain binds ordered sanitized audit events and detects event edits or deletion', async () => {
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 });
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 });
  let chain: ChainedAuditEntry[] = [];
  for (const entry of state.entries) chain.push(await appendChainedAuditEntry(chain, entry));
  const head = chain.at(-1)!.hash;
  assert.equal(chain[0].previousHash, AUDIT_CHAIN_GENESIS);
  assert.equal(await verifyAuditChain(chain, head), true);
  assert.equal(await verifyAuditChain(chain.slice(1), head), false);
  const edited = structuredClone(chain);
  edited[0].status = 500;
  assert.equal(await verifyAuditChain(edited), false);
  const reordered = [...chain].reverse();
  assert.equal(await verifyAuditChain(reordered), false);
  assert.equal(await verifyAuditChain(chain, 'f'.repeat(64)), false);
});

test('audit chain refuses malformed predecessor hashes', async () => {
  const entry = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }).entries[0];
  await assert.rejects(appendChainedAuditEntry([{ ...entry, hash: 'invalid', previousHash: 'invalid' }], entry), /head/);
});

test('retention-trimmed chain verifies from persisted anchor and detects anchor tampering', async () => {
  let chain: ChainedAuditEntry[] = [];
  for (let status = 200; status < 204; status++) {
    const event = appendAuditLog(null, { action: 'POST /api/settings', status }).entries[0];
    chain.push(await appendChainedAuditEntry(chain, { ...event, id: status - 199 }));
  }
  const anchor = chain[0].hash;
  const retained = chain.slice(1);
  assert.equal(await verifyAuditChain(retained, chain.at(-1)!.hash, anchor), true);
  assert.equal(await verifyAuditChain(retained, chain.at(-1)!.hash), false);
  assert.equal(await verifyAuditChain(retained, chain.at(-1)!.hash, 'f'.repeat(64)), false);
  const appended = await appendChainedAuditEntry(retained, { ...retained.at(-1)!, id: 5, status: 204 }, anchor);
  assert.equal(appended.previousHash, retained.at(-1)!.hash);
  assert.equal(await verifyAuditChain([...retained, appended], appended.hash, anchor), true);
});

test('legacy sanitized events can be migrated into a fresh chain deterministically', async () => {
  const legacy = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }).entries;
  const chain = [] as ChainedAuditEntry[];
  for (const event of legacy) chain.push(await appendChainedAuditEntry(chain, event));
  assert.equal(await verifyAuditChain(chain, chain.at(-1)!.hash), true);
  const repaired = [] as ChainedAuditEntry[];
  for (const event of legacy) repaired.push(await appendChainedAuditEntry(repaired, event));
  assert.deepEqual(repaired, chain);
});

test('large audit chains verify in segments and detect segment-boundary edits and tail truncation', async () => {
  const chain: ChainedAuditEntry[] = [];
  const count = AUDIT_CHAIN_VERIFY_SEGMENT_SIZE * 16 + 7;
  for (let id = 1; id <= count; id++) {
    chain.push(await appendChainedAuditEntry(chain, { id, at: new Date(id * 1000).toISOString(),
      action: 'POST /api/settings', status: 200, actor: 'admin', outcome: 'success' }));
  }
  const head = chain.at(-1)!.hash;
  assert.equal(await verifyAuditChain(chain, head), true);
  assert.equal(await verifyAuditChain(chain.slice(0, -1), head), false);
  assert.equal(await verifyAuditChain([], head), false);

  const tailTampered = structuredClone(chain);
  tailTampered[tailTampered.length - 1].status = 403;
  assert.equal(await verifyAuditChain(tailTampered, head), false);

  const boundaryTampered = structuredClone(chain);
  boundaryTampered[AUDIT_CHAIN_VERIFY_SEGMENT_SIZE].outcome = 'failed';
  assert.equal(await verifyAuditChain(boundaryTampered, head), false);
});

test('range verification anchors the prefix and distinguishes a verified range from the unchecked global tail', async () => {
  const chain: ChainedAuditEntry[] = [];
  for (let id = 1; id <= 4; id++) chain.push(await appendChainedAuditEntry(chain, {
    id, at: new Date(id * 1000).toISOString(), action: 'POST /api/settings', status: 200,
    actor: 'admin', outcome: 'success',
  }));

  const selected = await verifyAuditChainRange(chain, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 2, 3, 4);
  assert.deepEqual(selected, { fromIndex: 1, throughIndex: 2, prefixVerified: true,
    globalHeadChecked: false, globalHeadMatches: false, selectedEntries: 2, verifiedPrefixEntries: 3 });

  const tailTampered = structuredClone(chain);
  tailTampered[3].status = 500;
  const partial = await verifyAuditChainRange(tailTampered, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 2, 3, 4);
  assert.equal(partial?.prefixVerified, true);
  assert.equal(partial?.globalHeadChecked, false);

  tailTampered[0].status = 500;
  const invalidPrefix = await verifyAuditChainRange(tailTampered, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 3, 3, 4);
  assert.equal(invalidPrefix?.prefixVerified, false);

  const checkedHead = await verifyAuditChainRange(chain, 'f'.repeat(64), AUDIT_CHAIN_GENESIS, 4, 4, 4);
  assert.equal(checkedHead?.prefixVerified, true);
  assert.equal(checkedHead?.globalHeadChecked, true);
  assert.equal(checkedHead?.globalHeadMatches, false);
  assert.equal(await verifyAuditChainRange(chain, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 5, 5, 4), null);
  assert.equal(await verifyAuditChainRange(chain, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 3, 2, 4), null);
  assert.equal((await verifyAuditChainRange(chain, chain.at(-1)!.hash, AUDIT_CHAIN_GENESIS, 1, 4, 3))?.prefixVerified, false);
});
