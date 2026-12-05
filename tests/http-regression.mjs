import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { parse as parseYAML } from 'yaml';

let TARGET = 'http://127.0.0.1:8798';
const QA_NAME = 'subhub-security-qa';
const MIB = 1024 * 1024;
const SOURCE_MARKER = 'DEMO_QA_ONLY_NOT_SECRET';
const SOURCE_URL = `https://provider.example.invalid/sub?token=${SOURCE_MARKER}`;
const NODE_PASSWORD = 'synthetic-node-password-no-real-service';
const UUID = '11111111-1111-4111-8111-111111111111';
const TIMESTAMP = '2026-11-18T00:00:00.000Z';
const checks = [];
const startedAt = new Date().toISOString();
let qaDirectory;

function requireCondition(condition, code) {
  if (!condition) throw new Error(code);
}

// Only controlled error codes reach the console/result file, never response bodies or credentials.
function errorCode(error) {
  return error instanceof Error && /^[A-Z][A-Z0-9_]{2,90}$/.test(error.message)
    ? error.message : 'UNEXPECTED_REGRESSION_ERROR';
}

async function check(name, action) {
  const started = performance.now();
  try {
    const metrics = await action();
    checks.push({ name, status: 'passed', duration_ms: Math.round(performance.now() - started), ...(metrics ? { metrics } : {}) });
  } catch (error) {
    checks.push({ name, status: 'failed', duration_ms: Math.round(performance.now() - started), code: errorCode(error) });
    throw error;
  }
}

async function request(path, { cookie, data, rawBody, expected = 200, timeout = 60_000 } = {}) {
  const url = new URL(path, TARGET);
  requireCondition(url.origin === TARGET && url.pathname.startsWith('/api/'), 'UNSAFE_REQUEST_TARGET');
  const headers = new Headers({ Accept: 'application/json' });
  if (cookie) headers.set('Cookie', cookie);
  const body = rawBody ?? (data === undefined ? undefined : JSON.stringify(data));
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    headers.set('Origin', TARGET);
  }
  let response;
  try {
    response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body,
      redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  } catch { throw new Error('LOCAL_QA_REQUEST_FAILED'); }
  const text = await response.text();
  requireCondition(response.status === expected, 'UNEXPECTED_HTTP_STATUS');
  return { response, text, bytes: Buffer.byteLength(text) };
}

async function jsonRequest(path, options) {
  const result = await request(path, options);
  let data;
  try { data = JSON.parse(result.text); } catch { throw new Error('INVALID_JSON_RESPONSE'); }
  if ((options?.expected ?? 200) === 200) requireCondition(data?.ok === true, 'API_REPORTED_FAILURE');
  return { ...result, data };
}

async function rejectOversizedBeforeUpload(path, body, cookie, expected = 413) {
  const url = new URL(path, TARGET);
  requireCondition(url.origin === TARGET && url.pathname.startsWith('/api/'), 'UNSAFE_REQUEST_TARGET');
  const bytes = Buffer.byteLength(body);
  const result = await new Promise((resolve, reject) => {
    let settled = false;
    let responseStatus;
    let responseText = '';
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const fail = error => {
      // When the server rejects on headers (413) before sending 100 Continue,
      // workerd can reset the client request after the response is available.
      // The response status is the assertion; a later ECONNRESET is transport
      // cleanup, not an application failure.
      if (settled) return;
      reject(error);
    };
    const req = httpRequest(url, { method: 'POST', headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Origin: TARGET,
      Cookie: cookie, 'Content-Length': String(bytes), Expect: '100-continue',
    } }, response => {
      responseStatus = response.statusCode;
      response.setEncoding('utf8');
      response.on('data', chunk => { if (responseText.length < 4096) responseText += chunk; });
      response.on('end', () => finish({ status: responseStatus, text: responseText }));
      response.on('aborted', () => {
        if (responseStatus === expected) finish({ status: responseStatus, text: responseText });
        else fail(new Error('OVERSIZED_RESPONSE_ABORTED'));
      });
    });
    req.setTimeout(60_000, () => req.destroy(new Error('OVERSIZED_REQUEST_TIMEOUT')));
    req.on('continue', () => req.end(body));
    req.on('error', error => {
      if (responseStatus === expected) finish({ status: responseStatus, text: responseText });
      else fail(error);
    });
    req.flushHeaders();
  });
  requireCondition(result.status === expected, 'UNEXPECTED_HTTP_STATUS');
  return { bytes, status: result.status };
}

function sessionCookie(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie() : [response.headers.get('Set-Cookie') || ''];
  const value = values.find(item => item.startsWith('__Host-subhub_panel=') || item.startsWith('subhub_panel='));
  requireCondition(Boolean(value), 'MISSING_SESSION_COOKIE');
  return value.split(';')[0];
}

const settings = { check_interval_min: 0, auto_sync_min: 0, auto_backup: false, clash_sync_min: 0,
  exclude_dead_in_sub: false, clash_api_url: '', clash_api_secret: '' };
function node(id, name, detail, source = 'text') {
  return { id, name, detail, source, status: 'alive', country: 'OTHER', created: TIMESTAMP,
    history: [{ t: TIMESTAMP, ok: 1, ms: 42 }], disabled: false, pinned: false, group: 'QA synthetic' };
}
function initialBackup() {
  return {
    version: 3, exported_at: TIMESTAMP,
    nodes: [
      node('qa-legacy-ss', 'QA HK SS', { type: 'ss', server: 'ss.example.invalid', port: 443, cipher: 'aes-128-gcm', password: NODE_PASSWORD }, 'sub:' + SOURCE_URL),
      node('qa-legacy-vless', 'QA JP VLESS clear', { type: 'vless', server: 'vless.example.invalid', port: 443, uuid: UUID, tls: false }, 'sub:' + SOURCE_URL),
      node('qa-obfs', 'QA SG obfs', { type: 'ss', server: 'obfs.example.invalid', port: 443, cipher: 'aes-128-gcm', password: NODE_PASSWORD,
        plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'obfs-host.example.invalid' } }),
    ],
    tokens: [],
    subs: [{ id: 'qa-subscription', name: 'QA synthetic subscription', url: SOURCE_URL,
      node_ids: ['qa-legacy-ss', 'qa-legacy-vless'], created: TIMESTAMP, traffic: {} }],
    settings,
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function inventoryIdentity(backup) {
  const byId = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(canonical({ nodes: byId(backup.nodes), tokens: byId(backup.tokens), subs: byId(backup.subs) }));
}
async function downloadBackup(cookie) {
  const result = await request('/api/backup', { cookie });
  let backup;
  try { backup = JSON.parse(result.text); } catch { throw new Error('INVALID_DOWNLOADED_BACKUP'); }
  requireCondition(Array.isArray(backup.nodes) && Array.isArray(backup.subs) && Array.isArray(backup.tokens), 'BACKUP_COLLECTIONS_MISSING');
  requireCondition(!Object.hasOwn(backup, 'users'), 'BACKUP_INCLUDED_LOGIN_ACCOUNTS');
  return { backup, bytes: result.bytes };
}

async function run() {
  const args = process.argv.slice(2);
  requireCondition(args.length >= 1 && args.length <= 2 && (args.length === 1 || args[1] === '--large'), 'USAGE_ABSOLUTE_QA_DIRECTORY_AND_OPTIONAL_LARGE');
  requireCondition(isAbsolute(args[0]), 'QA_DIRECTORY_MUST_BE_ABSOLUTE');
  qaDirectory = await realpath(args[0]);
  const runtimePath = join(qaDirectory, 'runtime.json');
  const runtimeStat = await stat(runtimePath);
  requireCondition(runtimeStat.isFile() && runtimeStat.size <= 64 * 1024, 'INVALID_QA_RUNTIME_FILE');
  let runtime;
  try { runtime = JSON.parse(await readFile(runtimePath, 'utf8')); } catch { throw new Error('INVALID_QA_RUNTIME_JSON'); }
  requireCondition(runtime?.name === QA_NAME && /^http:\/\/127\.0\.0\.1:(8798|88\d{2})$/.test(runtime?.baseUrl), 'REFUSING_NON_QA_TARGET');
  TARGET = runtime.baseUrl;
  requireCondition(typeof runtime.setupToken === 'string' && runtime.setupToken.length >= 32, 'INVALID_QA_SETUP_CONFIGURATION');
  for (const value of [runtime.adminPassword, runtime.readerPassword]) {
    requireCondition(typeof value === 'string' && value.length >= 12 && value.length <= 256, 'INVALID_QA_PASSWORD_CONFIGURATION');
  }

  await check('fresh isolated QA database guard', async () => {
    const { data } = await jsonRequest('/api/panel/status');
    requireCondition(data.protected === true && data.setup_required === true, 'REFUSING_DATABASE_WITH_EXISTING_ACCOUNTS');
    await jsonRequest('/api/summary', { expected: 401 });
  });

  let adminCookie, readerCookie;
  await check('setup admin and self-register ordinary user', async () => {
    const setup = await jsonRequest('/api/setup', { data: { setup_token: runtime.setupToken, username: 'qa_admin', password: runtime.adminPassword } });
    requireCondition(setup.data.role === 'admin', 'SETUP_DID_NOT_CREATE_ADMIN');
    adminCookie = sessionCookie(setup.response);
    const created = await jsonRequest('/api/register', {
      data: { username: 'qa_reader', password: runtime.readerPassword, role: 'admin' }, expected: 202 });
    requireCondition(!created.response.headers.has('Set-Cookie'), 'REGISTRATION_ESTABLISHED_SESSION');
    const readerLogin = await jsonRequest('/api/login', { data: { username: 'qa_reader', password: runtime.readerPassword } });
    requireCondition(readerLogin.data.role === 'user', 'REGISTERED_USER_ROLE_ESCALATION');
    readerCookie = sessionCookie(readerLogin.response);
    const status = await jsonRequest('/api/panel/status');
    requireCondition(status.data.setup_required === false, 'SETUP_STATE_NOT_UPDATED');
  });

  await check('restore legacy synthetic sources and subscription membership', async () => {
    const restored = await jsonRequest('/api/restore', { cookie: adminCookie, data: initialBackup() });
    requireCondition(restored.data.restored_nodes === 3 && restored.data.skipped_bad === 0, 'INITIAL_RESTORE_COUNT_MISMATCH');
    const subs = await jsonRequest('/api/subs', { cookie: adminCookie });
    requireCondition(subs.data.subs?.length === 1 && subs.data.subs[0].node_count === 2, 'RESTORED_SUBSCRIPTION_MEMBERSHIP_MISMATCH');
    return { restored_nodes: restored.data.restored_nodes, subscriptions: 1 };
  });

  await check('new user has no subscription token or inventory access', async () => {
    const { data } = await jsonRequest('/api/my/subscription', { cookie: readerCookie });
    requireCondition(data.subscription?.status === 'none' && !data.subscription.token, 'REGISTRATION_GRANTED_SUBSCRIPTION');
    for (const path of ['/api/nodes', '/api/summary', '/api/countries', '/api/subscription-requests']) {
      await jsonRequest(path, { cookie: readerCookie, expected: 403 });
    }
  });

  await check('reader cannot use full node and management export interfaces', async () => {
    const denied = ['/api/nodes/full?id=qa-legacy-ss', '/api/nodes/link?id=qa-legacy-ss',
      '/api/export/yaml', '/api/export/singbox', '/api/export/links', '/api/export/links?format=base64',
      '/api/backup', '/api/subs', '/api/settings', '/api/users'];
    for (const path of denied) await jsonRequest(path, { cookie: readerCookie, expected: 403 });
    return { denied_routes: denied.length };
  });

  await check('administrator full node retains detail with safe persisted source', async () => {
    const { data } = await jsonRequest('/api/nodes/full?id=qa-legacy-ss', { cookie: adminCookie });
    requireCondition(data.node?.detail?.password === NODE_PASSWORD, 'ADMIN_NODE_DETAIL_MISSING');
    requireCondition(data.node.source === 'sub:qa-subscription', 'LEGACY_SOURCE_NOT_MIGRATED_TO_INTERNAL_ID');
  });

  await check('TLS changes import as a separate node and repeated import deduplicates', async () => {
    const data = { mode: 'text', value: JSON.stringify({ proxies: [{ name: 'QA JP VLESS TLS', type: 'vless',
      server: 'vless.example.invalid', port: 443, uuid: UUID, tls: true }] }) };
    const preview = await jsonRequest('/api/nodes/preview-import', { cookie: adminCookie, data });
    requireCondition(preview.data.new_count === 1 && preview.data.dup_count === 0, 'TLS_VARIANT_PREVIEW_WRONGLY_DEDUPLICATED');
    const imported = await jsonRequest('/api/nodes/import', { cookie: adminCookie, data });
    requireCondition(imported.data.added === 1 && imported.data.skipped === 0, 'TLS_VARIANT_WRONGLY_DEDUPLICATED');
    const repeated = await jsonRequest('/api/nodes/import', { cookie: adminCookie, data });
    requireCondition(repeated.data.added === 0 && repeated.data.skipped === 1, 'IDENTICAL_NODE_NOT_DEDUPLICATED');
    const listed = await jsonRequest('/api/nodes', { cookie: adminCookie });
    requireCondition(listed.data.nodes.length === 4, 'TLS_VARIANT_TOTAL_MISMATCH');
    return { nodes_after_variant_import: 4, repeated_import_added: 0 };
  });

  await check('Clash YAML and sing-box exports preserve protocol and obfs options', async () => {
    const yaml = await request('/api/export/yaml', { cookie: adminCookie });
    let clash;
    try { clash = parseYAML(yaml.text); } catch { throw new Error('INVALID_CLASH_YAML_EXPORT'); }
    requireCondition(clash?.proxies?.length === 4, 'CLASH_EXPORT_NODE_COUNT_MISMATCH');
    const obfs = clash.proxies.find(item => item.name === 'QA SG obfs');
    requireCondition(obfs?.plugin === 'obfs' && obfs['plugin-opts']?.mode === 'http', 'CLASH_OBFS_OPTIONS_INVALID');
    const singboxResponse = await request('/api/export/singbox', { cookie: adminCookie });
    let singbox;
    try { singbox = JSON.parse(singboxResponse.text); } catch { throw new Error('INVALID_SINGBOX_EXPORT'); }
    const outbound = singbox.outbounds?.find(item => item.tag === 'QA SG obfs');
    const pluginOptions = outbound?.plugin_opts?.split(';') || [];
    requireCondition(outbound?.plugin === 'obfs-local' && pluginOptions.includes('obfs=http')
      && pluginOptions.includes('obfs-host=obfs-host.example.invalid'), 'SINGBOX_OBFS_OPTIONS_INVALID');
    requireCondition(singbox.outbounds.filter(item => item.server).length === 4, 'SINGBOX_EXPORT_NODE_COUNT_MISMATCH');
    return { clash_proxies: 4, singbox_proxies: 4 };
  });

  await check('plain and base64 link exports agree and preserve SIP003 plugin options', async () => {
    const links = await request('/api/export/links', { cookie: adminCookie });
    const encoded = await request('/api/export/links?format=base64', { cookie: adminCookie });
    requireCondition(Buffer.from(encoded.text, 'base64').toString('utf8') === links.text, 'BASE64_LINK_EXPORT_MISMATCH');
    const lines = links.text.trim().split('\n');
    requireCondition(lines.length === 4, 'LINK_EXPORT_NODE_COUNT_MISMATCH');
    const obfs = lines.find(line => line.includes('obfs.example.invalid'));
    requireCondition(Boolean(obfs), 'OBFS_LINK_MISSING');
    const plugin = new URL(obfs).searchParams.get('plugin')?.split(';') || [];
    requireCondition(plugin.includes('obfs-local') && plugin.includes('obfs=http')
      && plugin.includes('obfs-host=obfs-host.example.invalid'), 'SIP003_OBFS_OPTIONS_INVALID');
    return { exported_links: 4 };
  });

  let baseline;
  await check('downloaded backup restores inventory and preserves login accounts', async () => {
    const downloaded = await downloadBackup(adminCookie);
    baseline = downloaded.backup;
    requireCondition(baseline.nodes.length === 4 && baseline.subs.length === 1, 'BACKUP_INVENTORY_MISMATCH');
    requireCondition(baseline.nodes.every(item => !String(item.source).includes(SOURCE_MARKER)), 'BACKUP_PERSISTED_LEGACY_SOURCE_URL');
    const restored = await jsonRequest('/api/restore', { cookie: adminCookie, data: baseline });
    requireCondition(restored.data.restored_nodes === 4 && restored.data.skipped_bad === 0, 'BACKUP_ROUND_TRIP_RESTORE_COUNT_MISMATCH');
    const again = await downloadBackup(adminCookie);
    requireCondition(inventoryIdentity(again.backup) === inventoryIdentity(baseline), 'BACKUP_ROUND_TRIP_CHANGED_INVENTORY');
    const admin = await jsonRequest('/api/me', { cookie: adminCookie });
    const reader = await jsonRequest('/api/me', { cookie: readerCookie });
    requireCondition(admin.data.role === 'admin' && reader.data.role === 'user', 'RESTORE_CHANGED_LOGIN_ACCOUNTS');
    return { round_trip_nodes: 4, backup_bytes: downloaded.bytes };
  });

  if (args.includes('--large')) {
    let largeRestoreAttempted = false;
    try {
      await check('ordinary API still rejects JSON bodies above eight MiB', async () => {
        const rawBody = JSON.stringify({ mode: 'text', value: ' '.repeat(8 * MIB + 128) });
        const rejected = await rejectOversizedBeforeUpload('/api/nodes/preview-import', rawBody, adminCookie, 413);
        return { request_bytes: rejected.bytes, expected_status: rejected.status, body_uploaded_only_if_requested: true };
      });
      await check('legal backup above eight MiB restores and downloads within the backup budget', async () => {
        const padding = 'x'.repeat(60 * 1024);
        const large = { version: 3, exported_at: TIMESTAMP, settings, tokens: [], subs: [],
          nodes: Array.from({ length: 145 }, (_, index) => node(`qa-large-${index}`, `QA large synthetic ${index}`,
            { type: 'ss', server: `large-${index}.example.invalid`, port: 443, cipher: 'aes-128-gcm',
              password: NODE_PASSWORD, 'qa-padding': padding })) };
        const rawBody = JSON.stringify(large), bytes = Buffer.byteLength(rawBody);
        requireCondition(bytes > 8 * MIB && bytes < 10 * MIB, 'LARGE_FIXTURE_OUTSIDE_BOUNDED_SIZE');
        largeRestoreAttempted = true;
        const restored = await jsonRequest('/api/restore', { cookie: adminCookie, rawBody, timeout: 120_000 });
        requireCondition(restored.data.restored_nodes === 145 && restored.data.skipped_bad === 0, 'LARGE_BACKUP_RESTORE_COUNT_MISMATCH');
        const downloaded = await downloadBackup(adminCookie);
        requireCondition(downloaded.bytes > 8 * MIB && downloaded.bytes <= 32 * MIB, 'LARGE_BACKUP_DOWNLOAD_SIZE_MISMATCH');
        requireCondition(downloaded.backup.nodes.length === 145 && downloaded.backup.nodes.every(item => item.detail?.['qa-padding']?.length === padding.length), 'LARGE_BACKUP_DATA_TRUNCATED');
        const again = await jsonRequest('/api/restore', { cookie: adminCookie, data: downloaded.backup, timeout: 120_000 });
        requireCondition(again.data.restored_nodes === 145 && again.data.skipped_bad === 0, 'LARGE_BACKUP_ROUND_TRIP_FAILED');
        return { nodes: 145, request_bytes: bytes, downloaded_bytes: downloaded.bytes };
      });
    } finally {
      if (largeRestoreAttempted && baseline) {
        await check('restore small synthetic fixture after large-body verification', async () => {
          const result = await jsonRequest('/api/restore', { cookie: adminCookie, data: baseline, timeout: 120_000 });
          requireCondition(result.data.restored_nodes === 4 && result.data.skipped_bad === 0, 'QA_FIXTURE_RECOVERY_FAILED');
          const final = await downloadBackup(adminCookie);
          requireCondition(inventoryIdentity(final.backup) === inventoryIdentity(baseline), 'QA_FIXTURE_RECOVERY_CHANGED_DATA');
          return { retained_nodes_for_browser_qa: 4 };
        });
      }
    }
  }

  await check('subscription approval grants personal links and disable revokes cached downloads', async () => {
    const me = await jsonRequest('/api/me', { cookie: readerCookie });
    const userId = me.data.id;
    const apply = await jsonRequest('/api/my/subscription/request', { cookie: readerCookie, data: { note: 'Synthetic QA application', user_id: 'forged-id' } });
    requireCondition(apply.data.subscription.status === 'pending' && !apply.data.subscription.token, 'PENDING_APPLICATION_HAS_ACCESS');
    await jsonRequest('/api/my/subscription/request', { cookie: readerCookie, data: { note: 'duplicate' }, expected: 409 });
    const list = await jsonRequest('/api/subscription-requests', { cookie: adminCookie });
    requireCondition(list.data.requests.length === 1 && list.data.requests[0].user_id === userId, 'APPLICATION_OWNER_MISMATCH');
    requireCondition(!Object.hasOwn(list.data.requests[0], 'token'), 'ADMIN_LIST_EXPOSED_PERSONAL_TOKEN');
    await jsonRequest('/api/subscription-requests/review', { cookie: readerCookie, data: { user_id: userId, action: 'approve' }, expected: 403 });
    await jsonRequest('/api/subscription-requests/review', { cookie: adminCookie, data: { user_id: userId, action: 'approve' } });
    const approved = await jsonRequest('/api/my/subscription', { cookie: readerCookie });
    const token = approved.data.subscription.token;
    requireCondition(/^uk-[a-f0-9]{48}$/.test(token), 'PERSONAL_TOKEN_MISSING');
    async function download(value, target, expected = 200) {
      const response = await fetch(new URL('/sub/' + value + '?target=' + target, TARGET), { signal: AbortSignal.timeout(15000) });
      requireCondition(response.status === expected, 'PERSONAL_SUBSCRIPTION_STATUS_MISMATCH');
      return response.text();
    }
    const clash = parseYAML(await download(token, 'clash'));
    requireCondition(clash.proxies?.length === 4 && clash['proxy-groups'].length >= 2, 'PERSONAL_CLASH_EXPORT_INVALID');
    const singbox = JSON.parse(await download(token, 'singbox'));
    requireCondition(singbox.outbounds.filter(item => item.server).length === 4, 'PERSONAL_SINGBOX_EXPORT_INVALID');
    requireCondition(Buffer.from(await download(token, 'base64'), 'base64').toString('utf8').trim().split('\n').length === 4, 'PERSONAL_BASE64_EXPORT_INVALID');
    const backup = await downloadBackup(adminCookie);
    requireCondition(!JSON.stringify(backup.backup).includes(token) && !Object.hasOwn(backup.backup, 'user_subscriptions'), 'BACKUP_EXPOSED_PERSONAL_GRANT');
    await jsonRequest('/api/restore', { cookie: adminCookie, data: backup.backup });
    requireCondition((await jsonRequest('/api/my/subscription', { cookie: readerCookie })).data.subscription.token === token, 'RESTORE_CHANGED_PERSONAL_GRANT');
    await jsonRequest('/api/subscription-requests/review', { cookie: adminCookie, data: { user_id: userId, action: 'disable', note: 'QA revocation' } });
    for (const target of ['clash', 'singbox', 'base64']) await download(token, target, 403);
    const disabled = await jsonRequest('/api/my/subscription', { cookie: readerCookie });
    requireCondition(disabled.data.subscription.status === 'disabled' && !disabled.data.subscription.token, 'DISABLED_GRANT_EXPOSED_TOKEN');
    await jsonRequest('/api/my/subscription/request', { cookie: readerCookie, data: {} });
    await jsonRequest('/api/subscription-requests/review', { cookie: adminCookie, data: { user_id: userId, action: 'reject', note: 'QA rejection' } });
    requireCondition((await jsonRequest('/api/my/subscription', { cookie: readerCookie })).data.subscription.status === 'rejected', 'APPLICATION_REJECTION_FAILED');
    await jsonRequest('/api/my/subscription/request', { cookie: readerCookie, data: {} });
    await jsonRequest('/api/subscription-requests/review', { cookie: adminCookie, data: { user_id: userId, action: 'approve' } });
    const renewed = (await jsonRequest('/api/my/subscription', { cookie: readerCookie })).data.subscription.token;
    requireCondition(renewed !== token, 'REAPPROVAL_REUSED_REVOKED_TOKEN');
    await download(token, 'clash', 403);
    await download(renewed, 'clash');
    await jsonRequest('/api/users/delete', { cookie: adminCookie, data: { id: userId } });
    await download(renewed, 'clash', 403);
    await jsonRequest('/api/my/subscription', { cookie: readerCookie, expected: 401 });
    return { formats_verified: 3, token_rotated: true, deletion_revoked: true };
  });
}

let failure;
try { await run(); } catch (error) { failure = errorCode(error); process.exitCode = 1; }
const result = { schema_version: 1, kind: 'isolated-local-http-regression', target: TARGET,
  started_at: startedAt, finished_at: new Date().toISOString(), passed: !failure,
  passed_checks: checks.filter(item => item.status === 'passed').length,
  failed_checks: checks.filter(item => item.status === 'failed').length,
  ...(failure ? { code: failure } : {}), checks };
if (qaDirectory) {
  try { await writeFile(join(qaDirectory, 'http-regression-result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8'); }
  catch { process.exitCode = 1; console.error('QA_RESULT_WRITE_FAILED'); }
}
console.log(JSON.stringify(result, null, 2));
