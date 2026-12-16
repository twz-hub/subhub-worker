import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const modules = ['api', 'auth', 'subscription-access', 'account-security', 'health-analytics', 'subscription-tools', 'user-portal'];

test('API documentation inventories every composed route exactly once with its access class', () => {
  const routes = modules.flatMap(name => [...read('src/' + name + '.ts').matchAll(/^  '(GET|POST) (\/api\/[^']+)':/gm)]
    .map(match => match[1] + ' ' + match[2]));
  const documented = [...read('docs/api-reference.md').matchAll(/^\| (GET|POST) \| (\/api\/[^ |]+) \| (public|session|user|admin) \|/gm)];
  const keys = documented.map(match => match[1] + ' ' + match[2]);
  assert.equal(new Set(routes).size, routes.length);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys.sort(), routes.sort());
  const publicPaths = new Set(['/api/panel/status', '/api/me', '/api/login', '/api/setup', '/api/register']);
  const sessionPaths = new Set(['/api/logout', '/api/me/password', '/api/me/sessions/revoke-all', '/api/me/sessions', '/api/me/sessions/revoke']);
  const userPaths = new Set(['/api/my/subscription', '/api/my/subscription/request', '/api/my/overview', '/api/my/nodes',
    '/api/my/subscription/check', '/api/my/subscription/rotate', '/api/audit/export-templates/execute']);
  for (const match of documented) {
    const access = publicPaths.has(match[2]) ? 'public' : sessionPaths.has(match[2]) ? 'session' : userPaths.has(match[2]) ? 'user' : 'admin';
    assert.equal(match[3], access, match[2]);
  }
  const application = read('src/application.ts');
  for (const source of ['apiRoutes', 'authRoutes', 'subscriptionAccessRoutes', 'accountSecurityRoutes', 'healthAnalyticsRoutes', 'subscriptionToolRoutes', 'userPortalRoutes']) {
    assert.ok(application.includes('...' + source));
  }
});

test('centralized internal signal mappings are documented without claiming a public code envelope', () => {
  const source = read('src/error-response.ts');
  const signals = [...new Set([...source.matchAll(/'([A-Z][A-Z0-9_]+)'/g)].map(match => match[1]))].sort();
  const documented = [...read('docs/api-errors.md').matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map(match => match[1]).sort();
  assert.deepEqual(documented, signals);
  assert.match(read('docs/api-errors.md'), /没有为所有 API 提供统一公开 `code`/);
});
