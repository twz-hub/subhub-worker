import assert from 'node:assert/strict';
import test from 'node:test';
import { canTokenReadTarget, normalizeTokenTier, tokenAllowedTargets } from '../src/token-permissions.ts';

test('legacy and invalid token tiers fail open only to backwards-compatible full access', () => {
  assert.equal(normalizeTokenTier(undefined), 'full');
  assert.equal(normalizeTokenTier(null), 'full');
  assert.equal(normalizeTokenTier('unknown'), 'full');
  assert.deepEqual(tokenAllowedTargets(undefined), ['clash', 'base64', 'links', 'singbox']);
});

test('permission tiers enforce explicit subscription format boundaries', () => {
  assert.deepEqual(tokenAllowedTargets('basic'), ['clash']);
  assert.deepEqual(tokenAllowedTargets('standard'), ['clash', 'base64', 'links']);
  assert.equal(canTokenReadTarget('basic', 'clash'), true);
  assert.equal(canTokenReadTarget('basic', 'singbox'), false);
  assert.equal(canTokenReadTarget('standard', 'base64'), true);
  assert.equal(canTokenReadTarget('standard', 'singbox'), false);
  assert.equal(canTokenReadTarget('full', 'singbox'), true);
  assert.equal(canTokenReadTarget('full', 'unknown'), false);
  assert.equal(canTokenReadTarget('full', null), false);
});
