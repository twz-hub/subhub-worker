import assert from 'node:assert/strict';
import test from 'node:test';
import { isSignedLinkActive, normalizeSignedLinks, registerSignedLink, revokeSignedLink, SIGNED_LINK_CAPACITY } from '../src/signed-link-state.ts';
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
  await assert.rejects(issueSignedSubscription(secret, token, 'clash', 59, now));
  await assert.rejects(issueSignedSubscription(secret, token, 'clash', 86_401, now));
  await assert.rejects(issueSignedSubscription(secret, 'wrong', 'clash', 60, now));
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
  state = registerSignedLink(state, claims, now);
  assert.equal(isSignedLinkActive(state, claims, now), true);
  assert.equal(isSignedLinkActive(state, claims, issued.expiresAt), false);
  state = revokeSignedLink(state, issued.nonce, now);
  assert.equal(isSignedLinkActive(state, claims, now), false);
  assert.deepEqual(Object.keys(state.active), []);
});

test('expired state is pruned, malicious oversize state fails closed and capacity cannot evict live links', async () => {
  const expiredNonce = 'a'.repeat(32);
  assert.deepEqual(normalizeSignedLinks({ version: 1, active: { [expiredNonce]: now - 1 } }, now).active, Object.create(null));
  const active = Object.create(null) as Record<string, number>;
  for (let index = 0; index <= SIGNED_LINK_CAPACITY; index++) active[index.toString(16).padStart(32, '0')] = now + 60_000;
  assert.deepEqual(Object.keys(normalizeSignedLinks({ version: 1, active }, now).active), []);
  let state = normalizeSignedLinks(undefined, now);
  for (let index = 0; index < SIGNED_LINK_CAPACITY; index++) {
    const issued = await issueSignedSubscription(secret, token, 'links', 600, now);
    state = registerSignedLink(state, { nonce: index.toString(16).padStart(32, '0'), expiresAt: issued.expiresAt, target: 'links' }, now);
  }
  const next = await issueSignedSubscription(secret, token, 'links', 600, now);
  assert.throws(() => registerSignedLink(state, { nonce: next.nonce, expiresAt: next.expiresAt, target: 'links' }, now), /容量已满/);
  assert.equal(Object.keys(state.active).length, SIGNED_LINK_CAPACITY);
});
