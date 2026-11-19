import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { json, secureHeaders, SECURITY_CSP } from '../src/util.ts';

test('static, API, and gateway error responses share security headers', () => {
  const staticHeaders = readFileSync(new URL('../static/_headers', import.meta.url), 'utf8');
  const configuredStaticCsp = staticHeaders.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1];
  assert.equal(configuredStaticCsp, SECURITY_CSP);

  for (const response of [json({ ok: true }), new Response('ok', { headers: secureHeaders() })]) {
    assert.equal(response.headers.get('Content-Security-Policy'), SECURITY_CSP);
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  }

  assert.match(staticHeaders, /^\s*Referrer-Policy:\s*no-referrer$/m);
  assert.match(staticHeaders, /^\s*X-Robots-Tag:\s*noindex, nofollow$/m);
  assert.match(SECURITY_CSP, /script-src 'self'/);
  assert.match(SECURITY_CSP, /object-src 'none'/);
  assert.match(SECURITY_CSP, /style-src 'self' 'unsafe-inline'/);
  assert.doesNotMatch(SECURITY_CSP, /script-src[^;]*unsafe-inline/);
});
