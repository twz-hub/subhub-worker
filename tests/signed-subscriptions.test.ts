import assert from 'node:assert/strict';
import test from 'node:test';
import { isSignedLinkActive, normalizeSignedLinks, previewSignedLinkRevocation, registerSignedLink,
  revokeSignedLink, revokeSignedLinksForToken, SIGNED_LINK_CAPACITY, SignedLinksStorageCorruptionError } from '../src/signed-link-state.ts';
import { issueSignedSubscription, verifySignedSubscription } from '../src/signed-subscriptions.ts';

const secret = 'synthetic-session-signing-secret-for-tests-only';
const token = 'sk-' + 'a'.repeat(32);
const now = Date.UTC(2026, 11, 12, 12);

test('signed URL binds token, format, expiry and nonce while preserving ordinary bearer URLs', async () => {
  const issued = await issueSignedSubscription(secret, token, 'singbox', 600, now);
  const url = new URL(issued.urlPath, 'https://panel.invalid');
  const claims = await verifySignedSubscription(secret, token, url, now);
  assert.deepEqual(claims, { nonce: issued.nonce, expiresAt: issued.expiresAt, target: 'singbox' });
  assert.equal(await verifySignedSubscription(secret, 'sk-' + 'b'.repeat(32), url, now), null);
  url.searchParams.set('target', 'clash');
  assert.equal(await verifySignedSubscription(secret, token, url, now), null);
  url.searchParams.set('target', 'singbox');
  url.searchParams.append('exp', url.searchParams.get('exp')!);
  assert.equal(await verifySignedSubscription(secret, token, url, now), null);
  assert.equal((await verifySignedSubscription(secret, token, new URL('https://panel.invalid/sub/' + token), now)), null);
});

test('expiry, TTL boundaries, query shape and signature tampering fail closed', async () => {
  await assert.rejects(issueSignedSubscription(secret, token, 'clash', 59, now), /签名订阅参数无效/);
  await assert.rejects(issueSignedSubscription(secret, token, 'clash', 86_401, now), /签名订阅参数无效/);
  await assert.rejects(issueSignedSubscription(secret, 'wrong', 'clash', 60, now), /签名订阅参数无效/);
  const issued = await issueSignedSubscription(secret, token, 'base64', 60, now);
  const url = new URL(issued.urlPath, 'https://panel.invalid');
  assert.equal(await verifySignedSubscription(secret, token, url, issued.expiresAt), null);
  url.searchParams.set('sig', '0'.repeat(64));
  assert.equal(await verifySignedSubscription(secret, token, url, now), null);
  url.searchParams.set('extra', '1');
  assert.equal(await verifySignedSubscription(secret, token, url, now), null);
});

test('durable bounded nonce registry requires explicit registration and supports revoke and expiry', async () => {
  const issued = await issueSignedSubscription(secret, token, 'clash', 600, now);
  const claims = { nonce: issued.nonce, expiresAt: issued.expiresAt, target: issued.target };
  let state = normalizeSignedLinks(undefined, now);
  assert.equal(isSignedLinkActive(state, claims, now), false);
  state = registerSignedLink(state, claims, 'a'.repeat(64), now);
  assert.equal(isSignedLinkActive(state, claims, now), true);
  assert.equal(state.revision, 1);
  assert.equal(isSignedLinkActive(state, claims, issued.expiresAt), false);
  state = revokeSignedLink(state, issued.nonce, now);
  assert.equal(isSignedLinkActive(state, claims, now), false);
  assert.equal(state.revision, 2);
  assert.deepEqual(Object.keys(state.active), []);
});

test('expired state is pruned, malicious oversize state fails closed and capacity cannot evict live links', async () => {
  const expiredNonce = 'a'.repeat(32);
  const expired = normalizeSignedLinks({ version: 1, active: { [expiredNonce]: now - 1 } }, now);
  assert.deepEqual(expired.active, Object.create(null));
  assert.equal(expired.revision, 1);
  const active = Object.create(null) as Record<string, number>;
  for (let index = 0; index <= SIGNED_LINK_CAPACITY; index++) active[index.toString(16).padStart(32, '0')] = now + 60_000;
  assert.throws(() => normalizeSignedLinks({ version: 1, active }, now), SignedLinksStorageCorruptionError);
  let state = normalizeSignedLinks(undefined, now);
  for (let index = 0; index < SIGNED_LINK_CAPACITY; index++) {
    const issued = await issueSignedSubscription(secret, token, 'links', 600, now);
    state = registerSignedLink(state, { nonce: index.toString(16).padStart(32, '0'), expiresAt: issued.expiresAt, target: 'links' },
      'a'.repeat(64), now);
  }
  const next = await issueSignedSubscription(secret, token, 'links', 600, now);
  assert.throws(() => registerSignedLink(state, { nonce: next.nonce, expiresAt: next.expiresAt, target: 'links' },
    'a'.repeat(64), now), /容量已满/);
  assert.equal(Object.keys(state.active).length, SIGNED_LINK_CAPACITY);
});

test('expired v2 entries advance the state revision and invalidate an old preview', () => {
  const nonce = 'e'.repeat(32), tokenDigest = 'f'.repeat(64);
  const state = normalizeSignedLinks({ version: 2, revision: 9, active: { [nonce]: {
    expiresAt: now, target: 'clash', tokenSha256: tokenDigest, issuedAt: now - 600_000,
  } } }, now);
  assert.equal(state.revision, 10);
  assert.deepEqual(Object.keys(state.active), []);
  const preview = previewSignedLinkRevocation(state, tokenDigest, now);
  assert.equal(preview.stateRevision, 10);
  assert.equal(preview.activeCount, 0);

  const active = normalizeSignedLinks({ version: 2, revision: 4, active: { [nonce]: {
    expiresAt: now + 600_000, target: 'clash', tokenSha256: tokenDigest, issuedAt: now,
  } } }, now);
  const beforeExpiry = previewSignedLinkRevocation(active, tokenDigest, now);
  const afterExpiry = revokeSignedLinksForToken(active, tokenDigest, beforeExpiry.stateRevision, beforeExpiry.activeCount, now + 600_000);
  assert.equal(afterExpiry.conflict, true);
  if (afterExpiry.conflict) assert.equal(afterExpiry.preview.stateRevision, beforeExpiry.stateRevision + 1);
});

test('each newly expired entry advances revision even when the selected count stays unchanged', () => {
  const tokenDigest = '1'.repeat(64), otherDigest = '2'.repeat(64);
  const link = (expiresAt: number, digest: string, nonce: string): [string, {
    expiresAt: number; target: 'clash'; tokenSha256: string; issuedAt: number;
  }] => [nonce, { expiresAt, target: 'clash', tokenSha256: digest, issuedAt: expiresAt - 600_000 }];
  const state = normalizeSignedLinks({ version: 2, revision: 5, active: Object.fromEntries([
    link(now + 1_000, otherDigest, '3'.repeat(32)),
    link(now + 2_000, otherDigest, '4'.repeat(32)),
    link(now + 3_000, tokenDigest, '5'.repeat(32)),
  ]) }, now);
  const beforeSecondExpiry = previewSignedLinkRevocation(state, tokenDigest, now + 1_500);
  assert.equal(beforeSecondExpiry.stateRevision, 6);
  assert.equal(beforeSecondExpiry.activeCount, 1);
  const afterSecondExpiry = revokeSignedLinksForToken(state, tokenDigest,
    beforeSecondExpiry.stateRevision, beforeSecondExpiry.activeCount, now + 2_500);
  assert.equal(afterSecondExpiry.conflict, true);
  if (afterSecondExpiry.conflict) {
    assert.equal(afterSecondExpiry.preview.stateRevision, 7);
    assert.equal(afterSecondExpiry.preview.activeCount, 1);
  }
});

test('version-one links remain valid but unattributed and version-two revocation is revision-bound', async () => {
  const legacyNonce = 'b'.repeat(32);
  const legacy = normalizeSignedLinks({ version: 1, active: { [legacyNonce]: now + 600_000 } }, now);
  assert.equal(legacy.version, 2);
  assert.equal(legacy.revision, 0);
  assert.equal(isSignedLinkActive(legacy, { nonce: legacyNonce, expiresAt: now + 600_000, target: 'clash' }, now), true);

  const tokenDigest = 'c'.repeat(64), otherDigest = 'd'.repeat(64);
  const first = { nonce: '1'.repeat(32), expiresAt: now + 600_000, target: 'clash' as const };
  const second = { nonce: '2'.repeat(32), expiresAt: now + 1200_000, target: 'singbox' as const };
  let state = registerSignedLink(legacy, first, tokenDigest, now);
  state = registerSignedLink(state, second, tokenDigest, now);
  state = registerSignedLink(state, { nonce: '3'.repeat(32), expiresAt: now + 600_000, target: 'links' }, otherDigest, now);
  const preview = previewSignedLinkRevocation(state, tokenDigest, now);
  assert.equal(preview.stateRevision, 3);
  assert.equal(preview.activeCount, 2);
  assert.deepEqual(preview.byTarget, { clash: 1, singbox: 1, base64: 0, links: 0 });
  assert.equal(preview.unattributedLegacyActiveCount, 1);
  assert.equal('tokenSha256' in preview, false);
  assert.equal('nonce' in preview, false);

  const stale = revokeSignedLinksForToken(state, tokenDigest, preview.stateRevision - 1, preview.activeCount, now);
  assert.equal(stale.conflict, true);
  const applied = revokeSignedLinksForToken(state, tokenDigest, preview.stateRevision, preview.activeCount, now);
  assert.equal(applied.conflict, false);
  if (!applied.conflict) {
    assert.equal(applied.revoked, 2);
    assert.equal(applied.state.revision, 4);
    assert.equal(applied.preview.activeCount, 0);
    assert.equal(Object.keys(applied.state.active).length, 2);
    assert.equal(isSignedLinkActive(applied.state, { ...first }, now), false);
    assert.equal(isSignedLinkActive(applied.state, { nonce: '3'.repeat(32), expiresAt: now + 600_000, target: 'links' }, now), true);
  }
});

test('malformed signed-link persistence fails closed rather than dropping entries', () => {
  assert.throws(() => normalizeSignedLinks({ version: 2, revision: 1, active: { ['a'.repeat(32)]: {
    expiresAt: now + 600_000, target: 'clash', tokenSha256: 'invalid', issuedAt: now,
  } } }, now), SignedLinksStorageCorruptionError);
  assert.throws(() => normalizeSignedLinks({ version: 1, extra: true, active: {} }, now), SignedLinksStorageCorruptionError);
});
