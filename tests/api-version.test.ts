import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalApiPath, canonicalApiRequest } from '../src/api-version';

test('v1 aliases normalize only bounded API paths and preserve query/body', async () => {
  assert.equal(canonicalApiPath('/api/v1/me'), '/api/me');
  assert.equal(canonicalApiPath('/api/v2/me'), null);
  assert.equal(canonicalApiPath('/api/v1/me%2Fpassword'), null);
  const request = new Request('https://panel.invalid/api/v1/me?x=1', { method: 'POST', body: '{}' });
  const normalized = canonicalApiRequest(request);
  assert.ok(normalized instanceof Request);
  assert.equal(new URL(normalized.url).pathname, '/api/me');
  assert.equal(new URL(normalized.url).search, '?x=1');
  assert.equal(await normalized.text(), '{}');
});

test('unsupported versions return fixed 404 without reflecting path', async () => {
  const response = canonicalApiRequest(new Request('https://panel.invalid/api/v3/private-token')) as Response;
  assert.equal(response.status, 404);
  assert.match(response.headers.get('X-Subhub-API-Version') || '', /^1$/);
  assert.doesNotMatch(await response.text(), /private-token/);
});

test('version aliases cannot normalize into a second version alias', () => {
  for (const path of ['/api/v1/v1/login', '/api/v1/v2/me', '/api/v1/V1/setup']) {
    assert.equal(canonicalApiPath(path), null, path);
  }
});
