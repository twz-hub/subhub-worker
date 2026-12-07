import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { BlockList } from 'node:net';
import test from 'node:test';
import {
  EGRESS_BLOCK_EXPRESSION, EGRESS_RULE_NAME, EGRESS_DNS_BLOCK_EXPRESSION, EGRESS_DNS_RULE_NAME,
  NONPUBLIC_CIDRS, inspectGatewayPolicy as inspectGateway, inspectRemoteEgress,
} from '../scripts/deploy-egress-check.mjs';
import { inspectEgressBinding } from '../scripts/deploy-readiness.mjs';
import { deploy } from '../scripts/deploy.mjs';

const accountId = '00000000000000000000000000000021';
const token = 'synthetic-private-gateway-token';
const settings = { gateway_proxy_enabled: true };
const environment = { CLOUDFLARE_GATEWAY_API_TOKEN: token };
const rule = (overrides = {}) => ({
  id: '00000000-0000-4000-8000-000000000021', name: EGRESS_RULE_NAME,
  action: 'block', enabled: true, filters: ['l4'], precedence: 1,
  traffic: EGRESS_BLOCK_EXPRESSION, ...overrides,
});
const dnsRule = (overrides = {}) => rule({ id: 'dns-rule', name: EGRESS_DNS_RULE_NAME,
  filters: ['dns'], traffic: EGRESS_DNS_BLOCK_EXPRESSION,
  rule_settings: { block_page_enabled: false }, ...overrides });
const inspectGatewayPolicy = (proxy, rules) => inspectGateway(proxy, Array.isArray(rules) ? [...rules, dnsRule()] : rules);
const apiResponse = (result, extra = {}) => Response.json({ success: true, result, ...extra });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'subhub-deploy-egress-'));
  mkdirSync(join(root, 'migrations'));
  const migration = '-- synthetic';
  writeFileSync(join(root, 'migrations', '0001_initial.sql'), migration);
  writeFileSync(join(root, 'migrations', 'checksums.json'), JSON.stringify({
    schemaVersion: 1,
    sha256: { '0001_initial.sql': createHash('sha256').update(migration).digest('hex') },
  }));
  const config = {
    account_id: accountId, vars: { REMOTE_HTTP_ENABLED: 'true' },
    vpc_networks: [{ binding: 'EGRESS', network_id: 'cf1:network', remote: true }],
    d1_databases: [{ binding: 'DB', database_name: 'synthetic',
      database_id: '00000000-0000-4000-8000-000000000021', migrations_dir: 'migrations' }],
  };
  const configure = (overrides = {}) => writeFileSync(join(root, 'wrangler.jsonc'), JSON.stringify({ ...config, ...overrides }));
  configure();
  return { root, config, configure, close() {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-deploy-egress-/);
    rmSync(root, { recursive: true, force: true });
  } };
}

test('remote HTTP requires the exact public Gateway binding and an explicit account', () => {
  const view = fixture();
  try {
    assert.deepEqual(inspectEgressBinding(view.config, {}), []);
    for (const binding of [undefined, [], [{ binding: 'OTHER', network_id: 'cf1:network', remote: true }],
      [{ binding: 'EGRESS', network_id: 'cf1:network' }],
      [{ binding: 'EGRESS', network_id: 'cf1:network', remote: false }],
      [{ binding: 'EGRESS', network_id: 'private-network', remote: true }],
      [{ binding: 'EGRESS', network_id: 'cf1:network', remote: true, tunnel_id: 'another-target' }],
      [...view.config.vpc_networks, ...view.config.vpc_networks]]) {
      assert.ok(inspectEgressBinding({ ...view.config, vpc_networks: binding }, {}).length > 0);
    }
    for (const account_id of [undefined, '', 'not-an-account']) {
      assert.ok(inspectEgressBinding({ ...view.config, account_id }, {}).length > 0);
    }
    for (const env of [{ CLOUDFLARE_ACCOUNT_ID: 'another-account' }, { CF_ACCOUNT_ID: 'another-account' },
      { CLOUDFLARE_API_BASE_URL: 'https://untrusted.invalid' }, { CF_API_BASE_URL: 'https://untrusted.invalid' },
      { CLOUDFLARE_BASE_URL: 'https://untrusted.invalid' }]) {
      assert.ok(inspectEgressBinding(view.config, env).length > 0);
    }
  } finally { view.close(); }
});

test('disabled remote HTTP needs no binding, account or API credential and does not query the network', async () => {
  const view = fixture();
  try {
    for (const vars of [undefined, {}, { REMOTE_HTTP_ENABLED: 'false' }]) {
      view.configure({ vars, account_id: undefined, vpc_networks: undefined });
      const result = await inspectRemoteEgress(view.root, { environment: {}, request() { assert.fail('no API request expected'); } });
      assert.deepEqual(result, { issues: [], ruleId: null, skipped: true });
    }
  } finally { view.close(); }
});

test('public-fetch remains blocked until connection-level DNS-rebinding evidence exists', async () => {
  const view = fixture();
  try {
    const config = { ...view.config, account_id: undefined, vpc_networks: undefined,
      vars: { REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'public-fetch' },
      compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'] };
    assert.match(inspectEgressBinding(config, {}).join(' '), /尚未通过云端 DNS 重绑定/);
    view.configure(config);
    const result = await inspectRemoteEgress(view.root, {
      environment: {}, request() { assert.fail('public fetch must not contact Gateway APIs'); },
    });
    assert.match(result.issues.join(' '), /尚未通过云端 DNS 重绑定/);
  } finally { view.close(); }
});

test('public fetch rejects absent, conflicting or malformed flags and every named EGRESS binding before an API call', async () => {
  const view = fixture();
  try {
    const config = { vpc_networks: undefined,
      vars: { REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'public-fetch' },
      compatibility_flags: ['global_fetch_strictly_public'] };
    for (const overrides of [
      { compatibility_flags: undefined }, { compatibility_flags: [] },
      { compatibility_flags: 'global_fetch_strictly_public' },
      { compatibility_flags: ['global_fetch_strictly_public', 'global_fetch_private_origin'] },
      { vpc_networks: view.config.vpc_networks },
      { services: [{ binding: 'EGRESS', service: 'private-service' }] },
      { durable_objects: { bindings: [{ name: 'EGRESS', class_name: 'PrivateService' }] } },
      { unsafe: { bindings: [{ name: 'EGRESS', type: 'service', service: 'private-service' }] } },
      { vars: { ...config.vars, EGRESS: 'untrusted' } },
      { vars: { REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'unknown' } },
    ]) {
      view.configure({ ...config, ...overrides });
      const result = await inspectRemoteEgress(view.root, {
        environment: {}, request() { assert.fail('invalid local configuration must not contact Gateway APIs'); },
      });
      assert.ok(result.issues.length > 0, JSON.stringify(overrides));
      assert.equal(result.skipped, false);
    }
  } finally { view.close(); }
});

test('deployment gate blocks unverified public-fetch before Worker upload', async t => {
  const view = fixture();
  try {
    view.configure({ vpc_networks: undefined,
      vars: { REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'public-fetch' },
      compatibility_flags: ['global_fetch_strictly_public'] });
    t.mock.method(globalThis, 'fetch', async () => { assert.fail('deployment must not contact Gateway APIs'); });
    const steps = [];
    const code = await deploy(view.root, [], {
      environment: {}, log: { error() {} },
      inspectSource: () => ({ ok: true, head: 'a'.repeat(40) }),
      run(_command, args) {
        if (args[1] === 'd1') {
          steps.push('schema');
          return { status: 0, stdout: JSON.stringify([{ success: true, results: [{ name: '0001_initial.sql' }] }]) };
        }
        steps.push(args[1] === 'deploy' ? 'upload' : 'local');
        return { status: 0 };
      },
    });
    assert.equal(code, 1);
    assert.deepEqual(steps, ['local', 'schema']);
  } finally { view.close(); }
});

test('invalid or ambiguous local egress configuration fails before an API request', async () => {
  const view = fixture();
  try {
    for (const overrides of [{ vars: { REMOTE_HTTP_ENABLED: true } }, { vpc_networks: [] },
      { account_id: undefined }, { env: { production: {} } }]) {
      view.configure(overrides);
      const result = await inspectRemoteEgress(view.root, { environment, request() { assert.fail('local error must precede API'); } });
      assert.ok(result.issues.length > 0);
      assert.equal(result.skipped, false);
    }
    view.configure();
    assert.ok((await inspectRemoteEgress(view.root, { environment: { CLOUDFLARE_ENV: 'other' } })).issues.length > 0);
    assert.ok((await inspectRemoteEgress(view.root, { environment: {} })).issues.length > 0);
  } finally { view.close(); }
});

test('a permanent actual-IP block passes while a later default network allow remains usable', () => {
  const result = inspectGatewayPolicy(settings, [
    rule(), rule({ id: 'other-rule', name: 'Default allow', precedence: 100, action: 'allow', traffic: 'true' }),
  ]);
  assert.deepEqual(result, { issues: [], ruleId: rule().id, dnsRuleId: dnsRule().id });
  assert.deepEqual(inspectGatewayPolicy(settings, [rule({ traffic: `\n ${EGRESS_BLOCK_EXPRESSION}\n` })]), result);
});

test('gateway proxy must be explicitly enabled in the device-settings API evidence', () => {
  for (const value of [undefined, null, {}, { gateway_proxy_enabled: false },
    { gateway_proxy_enabled: 'true' }, { settings: { proxy: { enabled: true } } }]) {
    assert.ok(inspectGatewayPolicy(value, [rule()]).issues.length > 0);
  }
});

test('missing, disabled, weakened or temporary egress rules fail closed', () => {
  for (const rules of [[], [rule(), rule({ id: 'duplicate' })], [rule({ name: 'unrelated' })],
    [rule({ enabled: false })], [rule({ action: 'allow' })], [rule({ filters: ['http'] })],
    [rule({ filters: ['l4', 'http'] })], [rule({ traffic: EGRESS_BLOCK_EXPRESSION.replace('10.0.0.0/8', '') })],
    [rule({ identity: 'identity.email == "admin@example.test"' })],
    [rule({ device_posture: 'any(device_posture.checks.passed[*] in {"example"})' })],
    [rule({ expiration: { expires_at: '2099-01-01T00:00:00Z' } })],
    [rule({ schedule: { mon: '09:00-17:00' } })], [rule({ precedence: undefined })],
    [rule({ precedence: -1 })], [rule({ precedence: 1.5 })], [rule({ id: '' })],
    [rule({ rule_settings: { bypass_parent_rule: true } })]]) {
    const result = inspectGatewayPolicy(settings, rules);
    assert.ok(result.issues.length > 0, JSON.stringify(rules));
    assert.equal(result.ruleId, null);
  }
});

test('earlier network allows, shared bypasses, ambiguous ordering and IP overrides are rejected', () => {
  for (const before of [
    { precedence: 0, action: 'allow' }, { precedence: 1, action: 'block' },
    { precedence: undefined, action: 'block' }, { precedence: -1, action: 'block' },
    { precedence: 50, action: 'allow', read_only: true },
    { precedence: 50, action: 'l4_override' },
  ]) {
    const result = inspectGatewayPolicy(settings, [rule(), rule({ id: 'another', name: 'Other rule', ...before })]);
    assert.ok(result.issues.length > 0);
  }
  assert.deepEqual(inspectGatewayPolicy(settings, [rule(),
    rule({ id: 'another', name: 'Earlier block', precedence: 0 }),
    rule({ id: 'disabled', name: 'Disabled allow', enabled: false, precedence: 0, action: 'allow' }),
    rule({ id: 'http', name: 'HTTP policy', filters: ['http'], precedence: 0, action: 'allow' }),
  ]).issues, []);
});

test('malformed gateway rule evidence is never treated as an empty safe policy', () => {
  for (const rules of [undefined, null, {}, [null], [rule({ filters: null })], [rule({ enabled: 'true' })],
    [rule({ filters: [null] })], [rule({ id: undefined })], [rule({ action: null })],
    [rule({ read_only: 'false' })], [rule({ rule_settings: [] })],
    [rule({ rule_settings: { allow_child_bypass: 'false' } })]]) {
    assert.ok(inspectGatewayPolicy(settings, rules).issues.length > 0);
  }
});

test('the required shared block cannot permit child-account bypasses', () => {
  const result = inspectGatewayPolicy(settings, [rule({
    read_only: true, rule_settings: { allow_child_bypass: true },
  })]);
  assert.ok(result.issues.length > 0);
  assert.equal(result.ruleId, null);
});

test('an enabled child bypass fails even when its numeric precedence follows the block', () => {
  const bypass = rule({ id: 'child-bypass', name: 'Local bypass', action: 'allow', precedence: 100,
    rule_settings: { bypass_parent_rule: true } });
  const result = inspectGatewayPolicy(settings, [rule({ read_only: true }), bypass]);
  assert.ok(result.issues.length > 0);
  assert.equal(result.ruleId, null);
  assert.deepEqual(inspectGatewayPolicy(settings, [rule(), { ...bypass, enabled: false }]).issues, []);
});

test('both permanent DNS response and network blocks are required for connection protection', () => {
  assert.ok(inspectGateway(settings, [rule()]).issues.length > 0);
  assert.ok(inspectGateway(settings, [dnsRule()]).issues.length > 0);
  assert.deepEqual(inspectGateway(settings, [rule(), dnsRule()]), {
    issues: [], ruleId: rule().id, dnsRuleId: dnsRule().id,
  });
  for (const overrides of [{ enabled: false }, { action: 'allow' }, { filters: ['l4'] },
    { traffic: EGRESS_DNS_BLOCK_EXPRESSION.replace('::/3', '') },
    { expiration: { expires_at: '2099-01-01T00:00:00Z' } },
    { identity: 'identity.email == "specific@example.test"' },
    { rule_settings: {} }, { rule_settings: { block_page_enabled: true } },
    { rule_settings: { block_page_enabled: false, block_page: { target_uri: 'https://untrusted.invalid' } } },
    { rule_settings: { block_page_enabled: false, override_ips: ['10.0.0.1'] } },
    { rule_settings: { block_page_enabled: false, override_host: 'internal.invalid' } },
    { rule_settings: { block_page_enabled: false, allow_child_bypass: true } },
    { rule_settings: { block_page_enabled: false, bypass_parent_rule: true } }]) {
    const result = inspectGateway(settings, [rule(), dnsRule(overrides)]);
    assert.ok(result.issues.length > 0, JSON.stringify(overrides));
    assert.equal(result.dnsRuleId, null);
  }
});

test('DNS query-phase actions are rejected even when numerically after the resolved-address block', () => {
  for (const action of ['allow', 'override', 'safesearch', 'ytrestricted']) {
    const result = inspectGateway(settings, [rule(), dnsRule(), dnsRule({
      id: 'bypass', name: 'Query-phase bypass', action, precedence: 100,
    })]);
    assert.ok(result.issues.length > 0, action);
  }
  for (const rule_settings of [{ bypass_parent_rule: true }, { allow_child_bypass: true },
    { block_page_enabled: true }, { override_ips: ['127.0.0.1'] }]) {
    assert.ok(inspectGateway(settings, [rule(), dnsRule(), dnsRule({
      id: 'other', name: 'Other DNS block', precedence: 100, rule_settings,
    })]).issues.length > 0);
  }
  assert.deepEqual(inspectGateway(settings, [rule(), dnsRule(), dnsRule({
    id: 'other', name: 'Other DNS block', precedence: 100,
  }), dnsRule({ id: 'disabled', name: 'Disabled override', action: 'override', enabled: false })]).issues, []);
});

test('DNS CIDRs block any special address in mixed answers while preserving public IPv6 exceptions', () => {
  const ipv4 = new BlockList(), ipv6 = new BlockList();
  for (const cidr of NONPUBLIC_CIDRS) {
    const [address, length] = cidr.split('/');
    if (address.includes(':')) ipv6.addSubnet(address, Number(length), 'ipv6');
    else ipv4.addSubnet(address, Number(length), 'ipv4');
  }
  // BlockList normalizes IPv4 to IPv4-mapped IPv6 internally. Separate lists
  // preserve DNS address families while still testing mapped IPv6 explicitly.
  const denies = address => address.includes(':') ? ipv6.check(address, 'ipv6') : ipv4.check(address, 'ipv4');
  const privateAddresses = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1',
    '169.254.1.2', '172.16.0.1', '172.31.255.255', '192.0.0.9', '192.0.2.1', '192.88.99.1', '192.168.1.1',
    '198.18.0.42', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '64:ff9b::101:101', '100::1', '1fff::1', '2001::1', '2001:2::1',
    '2001:4:111::1', '2001:4:113::1', '2001:20::1', '2001:40::1', '2001:1ff::1', '2001:db8::1',
    '2002::1', '3fff::1', '3fff:fff::1', '4000::1', '5f00::1', '8000::1', 'fc00::1', 'fe80::1', 'ff02::1'];
  const publicAddresses = ['1.1.1.1', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.255.255',
    '172.32.0.1', '192.0.1.1', '198.17.255.255', '198.20.0.1', '2000::1', '2001:3::1', '2001:4:112::1',
    '2001:30::1', '2001:3f:ffff::1', '2001:200::1', '2606:4700:4700::1111', '3ffe::1', '3fff:1000::1'];
  for (const address of privateAddresses) assert.equal(denies(address), true, address);
  for (const address of publicAddresses) assert.equal(denies(address), false, address);
  for (const answers of [['1.1.1.1', 'fc00::1'], ['2001:3::1', '2001:2::1'], ['8.8.8.8', '10.0.0.1']]) {
    assert.equal(answers.some(denies), true, answers.join(', '));
  }
  assert.equal(publicAddresses.some(denies), false);
  assert.equal(EGRESS_DNS_BLOCK_EXPRESSION, `any(dns.resolved_ips[*] in {${NONPUBLIC_CIDRS.join(' ')}})`);
});

test('remote inspection uses only the fixed account GET endpoints, never follows redirects or returns credentials', async () => {
  const view = fixture();
  const calls = [];
  try {
    const result = await inspectRemoteEgress(view.root, { environment, request: async (url, options) => {
      calls.push(url);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.signal.aborted, false);
      return apiResponse(url.endsWith('/devices/settings') ? settings : [rule(), dnsRule()]);
    } });
    assert.deepEqual(calls, [
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/devices/settings`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/gateway/rules`,
    ]);
    assert.deepEqual(result, { issues: [], ruleId: rule().id, dnsRuleId: dnsRule().id, skipped: false });
    assert.equal(JSON.stringify(result).includes(token), false);
  } finally { view.close(); }
});

test('API permission errors, network failures and malformed evidence stop deployment without exposing responses', async () => {
  const view = fixture();
  try {
    const responses = [
      () => new Response('private-api-message', { status: 403 }),
      () => new Response('private-api-message', { status: 302, headers: { Location: 'https://untrusted.invalid' } }),
      () => new Response('private-api-message', { status: 500 }),
      () => new Response('private-api-message'),
      () => Response.json({ success: false, result: settings, errors: [{ message: 'private-api-message' }] }),
      () => Response.json({ success: true }),
      () => { throw new Error(`private-api-message ${token}`); },
    ];
    for (const response of responses) {
      const result = await inspectRemoteEgress(view.root, { environment, request: response });
      assert.ok(result.issues.length > 0);
      assert.equal(result.ruleId, null);
      assert.equal(JSON.stringify(result).includes('private-api-message'), false);
      assert.equal(JSON.stringify(result).includes(token), false);
    }
  } finally { view.close(); }
});

test('partial rule lists are rejected because an unseen earlier allow could bypass the IP boundary', async () => {
  const view = fixture();
  try {
    for (const result_info of [{ total_pages: 2 }, { total_count: 3 }, { cursors: { after: 'another-page' } }, { cursor: 'another-page' },
      [], 'private-malformed-pagination', 0, { total_pages: '1' }, { total_count: '2' }]) {
      const result = await inspectRemoteEgress(view.root, { environment,
        request: async url => apiResponse(url.endsWith('/devices/settings') ? settings : [rule(), dnsRule()],
          url.endsWith('/gateway/rules') ? { result_info } : {}),
      });
      assert.ok(result.issues.length > 0);
    }
  } finally { view.close(); }
});

test('oversized API evidence is cancelled while reading rather than buffered without a limit', async () => {
  const view = fixture();
  let cancelled = false;
  try {
    const result = await inspectRemoteEgress(view.root, { environment, request: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
      cancel() { cancelled = true; return new Promise(() => {}); },
    })) });
    assert.ok(result.issues.length > 0);
    assert.equal(cancelled, true);
  } finally { view.close(); }
});

test('stalled API response streams share the request deadline and cannot hang the deployment gate', async () => {
  const view = fixture();
  let cancelled = false;
  try {
    const started = Date.now();
    const result = await inspectRemoteEgress(view.root, { environment, timeoutMs: 10, request: async () => new Response(new ReadableStream({
      pull() { return new Promise(() => {}); },
      cancel() { cancelled = true; return new Promise(() => {}); },
    })) });
    assert.ok(result.issues.length > 0);
    assert.ok(Date.now() - started < 2000);
    assert.equal(cancelled, true);
  } finally { view.close(); }
});

test('normal deployment awaits local checks, schema and the live egress gate before Worker upload', async () => {
  const view = fixture();
  try {
    for (const passing of [true, false]) {
      const steps = [];
      const code = await deploy(view.root, [], {
        environment, log: { error() {} },
        inspectSource: () => ({ ok: true, head: 'a'.repeat(40) }),
        run(_command, args) {
          if (args[1] === 'd1') {
            steps.push('schema');
            return { status: 0, stdout: JSON.stringify([{ success: true, results: [{ name: '0001_initial.sql' }] }]) };
          }
          steps.push(args[1] === 'deploy' ? 'upload' : 'local');
          return { status: 0 };
        },
        async inspectEgress(projectRoot, options) {
          assert.equal(projectRoot, view.root);
          assert.equal(options.environment, environment);
          await Promise.resolve();
          steps.push('egress');
          return { issues: passing ? [] : ['blocked'] };
        },
      });
      assert.equal(code, passing ? 0 : 1);
      assert.deepEqual(steps, passing ? ['local', 'schema', 'egress', 'upload'] : ['local', 'schema', 'egress']);
    }
  } finally { view.close(); }
});
