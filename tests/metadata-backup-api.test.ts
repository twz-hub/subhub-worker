import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator.ts');

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  readonly queries: string[] = [];
  constructor() {
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash',
      '0005_backup_integrity', '0006_backup_chunk_integrity', '0012_backup_retention_protections', '0014_backup_recovery_point_page_index']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    const statement = { sql, values: [] as any[],
      bind(...values: any[]) { statement.values = values; return statement; },
      async all() { return database.execute(statement); },
      async run() { return database.execute(statement); },
      async first() { return database.execute(statement).results[0] ?? null; },
    };
    return statement;
  }
  execute(statement: { sql: string; values: any[] }) {
    this.queries.push(statement.sql);
    const before = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
    const results = this.sqlite.prepare(statement.sql).all(...statement.values);
    const changes = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n) - before;
    return { results, success: true, meta: { changes, rows_read: results.length, rows_written: changes } };
  }
  async batch(statements: Array<{ sql: string; values: any[] }>) {
    this.sqlite.exec('BEGIN');
    try { const results = statements.map(statement => this.execute(statement)); this.sqlite.exec('COMMIT'); return results; }
    catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }
}

function fixture(context: TestContext, overrides: Partial<Env> = {}) {
  const db = new MemoryD1();
  context.after(() => db.sqlite.close());
  const secret = 'synthetic-metadata-backup-secret-at-least-32-characters';
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin', 'admin', 'unused', 'admin', '2026-12-12', 'v1');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  db.sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run('source-a', 'Source', 'https://provider.example.invalid/sub', '2026-12-12');
  db.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created) VALUES(?,?,?,?,?,?,?,?)')
    .run('node-a', 'Node', JSON.stringify({ type: 'trojan', server: 'node.example.invalid', port: 443, password: 'synthetic-password' }),
      'trojan', 'node.example.invalid', 443, 'synthetic-fingerprint', '2026-12-12');
  const timestamp = Date.now() - 1000;
  const labels = { version: 1, entries: { 'source-a': { group: 'Original', tags: ['backup'], updatedAt: timestamp } } };
  const regional = { version: 1, observations: [{ nodeId: 'node-a', region: 'ap-east', observedAt: timestamp, status: 'alive', latencyMs: 42 }] };
  const stored = new Map<string, unknown>([['source-labels', labels], ['regional-probes', regional],
    ['signed-links', { version: 1, active: { ['ab'.repeat(16)]: Date.now() + 60_000 } }],
    ['private-operational-state', { session: 'DO_PRIVATE_SENTINEL', nonce: 'DO_PRIVATE_SENTINEL' }]]);
  let failNextStoragePut = false;
  let mutateTargetBeforeStorageFailure = false;
  let mutateMetadataBeforeNextTransaction = false;
  let alarm: number | null = null;
  const writeStorage = async (values: Record<string, unknown>) => {
    if (failNextStoragePut && (Object.hasOwn(values, 'source-labels') || Object.hasOwn(values, 'regional-probes'))) {
      failNextStoragePut = false;
      if (mutateTargetBeforeStorageFailure) {
        mutateTargetBeforeStorageFailure = false;
        db.sqlite.prepare("UPDATE nodes SET name='Concurrent change' WHERE id='node-a'").run();
      }
      throw new Error('synthetic DO storage failure');
    }
    for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value));
  };
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: writeStorage,
    transaction: async (work: (transaction: { get: (keys: string | string[]) => Promise<unknown>; put: typeof writeStorage }) => Promise<unknown>) => {
      if (mutateMetadataBeforeNextTransaction) {
        mutateMetadataBeforeNextTransaction = false;
        stored.set('source-labels', { version: 1, entries: { 'source-a': { group: 'Concurrent', tags: ['new'], updatedAt: Date.now() } } });
      }
      const writes: Record<string, unknown> = {};
      const result = await work({
        get: async keys => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
          new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
        put: async values => { Object.assign(writes, structuredClone(values)); },
      });
      if (Object.keys(writes).length) await writeStorage(writes);
      return result;
    },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false', ...overrides } as unknown as Env;
  const payload = Buffer.from(JSON.stringify({ id: 'admin', version: 'v1', exp: Date.now() + 600_000 })).toString('base64url');
  const cookie = '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  const expiredPayload = Buffer.from(JSON.stringify({ id: 'admin', version: 'v1', exp: Date.now() - 1 })).toString('base64url');
  const expiredCookie = cookie.slice(0, cookie.indexOf(payload)) + expiredPayload + '.' +
    createHmac('sha256', secret).update(expiredPayload).digest('hex');
  let coordinator = new SubHubCoordinator(state, env);
  return { db, env, stored, labels, regional, failNextStoragePut(mutateTarget = false) {
    failNextStoragePut = true;
    mutateTargetBeforeStorageFailure = mutateTarget;
  },
    mutateMetadataBeforeNextTransaction() { mutateMetadataBeforeNextTransaction = true; },
    restart() { coordinator = new SubHubCoordinator(state, env); },
    async callAs(path: string, session: 'anonymous' | 'expired') {
      const requestCookie = session === 'expired' ? expiredCookie : null;
      return coordinator.fetch(new Request('https://subhub.test' + path, {
        headers: requestCookie ? { Cookie: requestCookie } : {},
      }));
    },
    async call(path: string, body?: unknown) {
      return coordinator.fetch(new Request('https://panel.example.invalid' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'https://panel.example.invalid' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
    },
  };
}

test('backup and export reads reject anonymous and expired sessions without writes or data leakage', async context => {
  const view = fixture(context);
  const paths = ['/api/backup', '/api/backup?download=1', '/api/backups/download?name=subhub-test.json',
    '/api/backups', '/api/export/yaml'];
  const before = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  for (const session of ['anonymous', 'expired'] as const) {
    for (const path of paths) {
      const response = await view.callAs(path, session);
      assert.equal(response.status, 401, `${session} ${path}`);
      const body = await response.text();
      assert.doesNotMatch(body, /node-a|source-a|https:\/\/|password|token/i, `${session} ${path}`);
    }
  }
  const after = Number(view.db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  assert.equal(after, before);
});

test('backup downloads keep fixed JSON headers and reject injected filenames', async context => {
  const view = fixture(context);
  const ordinary = await view.call('/api/backup');
  assert.equal(ordinary.status, 200);
  assert.equal(ordinary.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(ordinary.headers.get('Content-Disposition'), null);
  const directDownload = await view.call('/api/backup?download=1');
  assert.equal(directDownload.status, 200);
  assert.equal(directDownload.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.match(directDownload.headers.get('Content-Disposition') || '',
    /^attachment; filename="subhub-backup-\d{4}-\d{2}-\d{2}\.json"$/);

  const storedBody = await ordinary.text();
  const name = 'subhub-test-backup.json';
  const digest = createHash('sha256').update(storedBody).digest('hex');
  view.db.sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
    .run(name, Buffer.byteLength(storedBody), '2026-12-27', digest);
  view.db.sqlite.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
    .run(name, 0, storedBody, digest);
  const download = await view.call('/api/backups/download?name=' + name);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('Content-Type'), 'application/json; charset=utf-8');
  assert.equal(download.headers.get('Content-Disposition'), `attachment; filename="${name}"`);
  assert.equal(await download.text(), storedBody);

  const injected = await view.call('/api/backups/download?name=subhub-test%22%0D%0AX-Injected%3Ayes.json');
  assert.equal(injected.status, 400);
  assert.equal(injected.headers.get('Content-Disposition'), null);
  assert.equal(injected.headers.get('X-Injected'), null);
});

test('real coordinator backups require opt-in and export only whitelisted DO metadata', async context => {
  const view = fixture(context);
  const legacy = await view.call('/api/backup');
  assert.equal(legacy.status, 200);
  assert.equal(Object.hasOwn(await legacy.json() as object, 'metadata'), false);
  const response = await view.call('/api/backup?metadata=1');
  assert.equal(response.status, 200);
  const backup = await response.json() as any;
  assert.deepEqual(backup.metadata, { version: 1, sourceLabels: view.labels, regionalProbes: view.regional });
  assert.deepEqual(Object.keys(backup.metadata), ['version', 'sourceLabels', 'regionalProbes']);
  assert.doesNotMatch(JSON.stringify(backup.metadata), /DO_PRIVATE_SENTINEL|password|session|nonce|audit|scheduler|usage|budget/);
  assert.equal(JSON.stringify(backup).includes('ab'.repeat(16)), false);
  assert.ok(Object.keys((view.stored.get('signed-links') as { active: object }).active).length);
  assert.ok(view.stored.has('audit-log'));
  assert.equal(view.stored.has('private-operational-state'), true);
});

test('backup comparison API is admin-only, preview-only and supports integrity-checked downloads', async context => {
  const view = fixture(context);
  const backupResponse = await view.call('/api/backup');
  const body = await backupResponse.text();
  const digest = createHash('sha256').update(body).digest('hex');
  for (const [name, created] of [['subhub-left.json', '2026-12-17'], ['subhub-right.json', '2026-12-18']] as const) {
    view.db.sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
      .run(name, Buffer.byteLength(body), created, digest);
    view.db.sqlite.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
      .run(name, 0, body, digest);
  }
  const json = await view.call('/api/backups/compare', { left: 'subhub-left.json', right: 'subhub-right.json' });
  assert.equal(json.status, 200);
  const report = await json.json() as any;
  assert.equal(report.ok, true);
  assert.equal(report.dryRun, true);
  assert.equal(report.mutationsPerformed, false);
  assert.equal(report.identicalContent, true);
  assert.equal(JSON.stringify(report).includes('password'), false);
  const csv = await view.call('/api/backups/compare?format=csv', { left: 'subhub-left.json', right: 'subhub-right.json' });
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('Content-Disposition'), 'attachment; filename="subhub-backup-comparison.csv"');
  assert.match(csv.headers.get('X-Subhub-Backup-Comparison-SHA256') || '', /^[a-f0-9]{64}$/);
  assert.match(csv.headers.get('X-Subhub-Backup-Comparison-Bytes') || '', /^\d+$/);
  assert.match(await csv.text(), /^section,left_count,right_count/m);
  const ordinary = await view.call('/api/backups/compare', { left: 'subhub-left.json', right: 'subhub-right.json' });
  assert.equal(ordinary.status, 200);
  assert.equal(digest.length, 64);
  view.db.sqlite.prepare('UPDATE backup_chunks SET body=? WHERE name=?').run('{}', 'subhub-left.json');
  const damaged = await view.call('/api/backups/compare', { left: 'subhub-left.json', right: 'subhub-right.json' });
  assert.equal(damaged.status, 503);
});

test('backup comparison evidence revalidates preview sources and persists only bounded aggregates', async context => {
  const view = fixture(context);
  view.env.ALERT_CHANNEL_POLICY_JSON = JSON.stringify({ version: 1, enabled: true, channels: [{ id: 'compare', kind: 'log',
    enabled: true, priority: 1, codes: ['BACKUP_COMPARISON_ANOMALY', 'BACKUP_COMPARISON_RECOVERED'],
    dedupeSeconds: 60, suppressSeconds: 0, endpoint: null }] });
  const backupResponse = await view.call('/api/backup');
  const body = await backupResponse.text();
  const digest = createHash('sha256').update(body).digest('hex');
  for (const [name, created] of [['subhub-left.json', '2026-12-17'], ['subhub-right.json', '2026-12-18']] as const) {
    view.db.sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
      .run(name, Buffer.byteLength(body), created, digest);
    view.db.sqlite.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
      .run(name, 0, body, digest);
  }
  const source = { left: 'subhub-left.json', right: 'subhub-right.json' };
  const previewResponse = await view.call('/api/backups/compare/evidence/preview', source);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as any;
  const plan = preview.plan;
  assert.equal(plan.expectedRevision, 0);
  assert.equal(plan.entry.sequence, 1);
  assert.ok(plan.entry.anomalies.includes('empty_history'));

  const changedPayload = JSON.parse(body);
  changedPayload.settings ??= {};
  changedPayload.settings.auto_backup = !Boolean(changedPayload.settings.auto_backup);
  const changedBody = JSON.stringify(changedPayload);
  const changedDigest = createHash('sha256').update(changedBody).digest('hex');
  view.db.sqlite.prepare('UPDATE backup_chunks SET body=?,sha256=? WHERE name=? AND part=0')
    .run(changedBody, changedDigest, source.right);
  view.db.sqlite.prepare('UPDATE backups SET size=?,sha256=? WHERE name=?')
    .run(Buffer.byteLength(changedBody), changedDigest, source.right);
  const stale = await view.call('/api/backups/compare/evidence/apply', { ...source, action: 'apply', confirmed: true,
    expectedRevision: plan.expectedRevision, expectedChainRevision: plan.expectedChainRevision,
    expectedChainHead: plan.expectedChainHead, fingerprint: plan.fingerprint, entry: plan.entry });
  assert.equal(stale.status, 409);
  assert.equal(view.stored.has('backup-comparison-evidence'), false);

  view.db.sqlite.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)')
    .run('subhub-third.json', Buffer.byteLength(body), '2026-12-18', digest);
  view.db.sqlite.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)')
    .run('subhub-third.json', 0, body, digest);
  const emptyPreview = await view.call('/api/backups/compare/evidence/preview',
    { left: source.left, right: 'subhub-third.json' });
  const emptyPlan = (await emptyPreview.json() as any).plan;
  const anomalous = await view.call('/api/backups/compare/evidence/apply', { left: source.left, right: 'subhub-third.json',
    action: 'apply', confirmed: true, expectedRevision: emptyPlan.expectedRevision,
    expectedChainRevision: emptyPlan.expectedChainRevision, expectedChainHead: emptyPlan.expectedChainHead,
    fingerprint: emptyPlan.fingerprint, entry: emptyPlan.entry });
  assert.equal(anomalous.status, 200);
  const anomalyResponse = await anomalous.json() as any;
  assert.ok(anomalyResponse.entry.anomalies.includes('empty_history'));
  assert.equal(anomalyResponse.channelRouting.routes[0].code, 'BACKUP_COMPARISON_ANOMALY');

  const recoveryPreview = await view.call('/api/backups/compare/evidence/preview', source);
  const recoveryPlan = (await recoveryPreview.json() as any).plan;
  const recovered = await view.call('/api/backups/compare/evidence/apply', { ...source, action: 'apply', confirmed: true,
    expectedRevision: recoveryPlan.expectedRevision, expectedChainRevision: recoveryPlan.expectedChainRevision,
    expectedChainHead: recoveryPlan.expectedChainHead, fingerprint: recoveryPlan.fingerprint, entry: recoveryPlan.entry });
  assert.equal(recovered.status, 200);
  const recoveryResponse = await recovered.json() as any;
  assert.ok(recoveryResponse.channelRouting.routes.some((route: any) => route.code === 'BACKUP_COMPARISON_RECOVERED'));

  const obsoleteEntry = { ...plan.entry, at: 0 };
  const obsoleteFingerprint = createHash('sha256').update(JSON.stringify({ schema: plan.schema, version: plan.version,
    operation: plan.operation, expectedRevision: plan.expectedRevision, expectedChainRevision: plan.expectedChainRevision,
    expectedChainHead: plan.expectedChainHead, entry: obsoleteEntry })).digest('hex');
  const staleRevision = await view.call('/api/backups/compare/evidence/apply', { ...source, action: 'apply', confirmed: true,
    expectedRevision: plan.expectedRevision, expectedChainRevision: plan.expectedChainRevision,
    expectedChainHead: plan.expectedChainHead, fingerprint: obsoleteFingerprint, entry: obsoleteEntry });
  assert.equal(staleRevision.status, 409);

  const persisted = view.stored.get('backup-comparison-evidence') as any;
  assert.equal(persisted.revision, 2);
  assert.equal(persisted.chainVersion, 1);
  assert.equal(persisted.entries.length, 2);
  assert.doesNotMatch(JSON.stringify(persisted), /subhub-left|subhub-right|auto_backup|password|example\.invalid/);

  const verified = await (await view.call('/api/backups/compare/evidence/verify')).json() as any;
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.revision, 2);
  assert.equal(verified.verifiedEntries, 2);
  const history = await view.call('/api/backups/compare/evidence?limit=10');
  assert.equal(history.status, 200);
  const historyBody = await history.json() as any;
  assert.equal(historyBody.integrity, 'verified');
  assert.equal(historyBody.partial, false);
  assert.equal(historyBody.rows.length, 2);
  const download = await view.call('/api/backups/compare/evidence?format=csv');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('X-Subhub-Backup-Comparison-Evidence-Sequence'), '2');
  assert.match(download.headers.get('X-Subhub-Backup-Comparison-Evidence-SHA256') || '', /^[a-f0-9]{64}$/);
  const downloadBody = await download.text();
  assert.match(downloadBody, /^record_type,schema,version,sequence/m);
  assert.match(downloadBody, /,verified,/);

  const attestationResponse = await view.call('/api/backups/compare/evidence/attestation');
  assert.equal(attestationResponse.status, 200);
  assert.equal(attestationResponse.headers.get('X-Subhub-Backup-Comparison-Attestation-Integrity'), 'verified');
  assert.match(attestationResponse.headers.get('X-Subhub-Backup-Comparison-Attestation-SHA256') || '', /^[a-f0-9]{64}$/);
  const attestationText = await attestationResponse.text();
  assert.equal(attestationResponse.headers.get('X-Subhub-Backup-Comparison-Attestation-Bytes'), String(Buffer.byteLength(attestationText)));
  const attestation = JSON.parse(attestationText);
  assert.equal(attestation.evidence.revision, attestation.seal.head.revision);
  assert.equal(attestation.evidence.entries.at(-1).sequence, attestation.seal.chain.records.at(-1).sequence);
  const persistedEvidenceBeforeVerify = structuredClone(view.stored.get('backup-comparison-evidence'));
  const persistedChainBeforeVerify = structuredClone(view.stored.get('backup-comparison-evidence-chain'));
  const attestationVerification = await view.call('/api/backups/compare/evidence/attestation/verify', { attestation });
  assert.equal(attestationVerification.status, 200);
  assert.equal((await attestationVerification.json() as any).integrity, 'verified');
  assert.deepEqual(view.stored.get('backup-comparison-evidence'), persistedEvidenceBeforeVerify);
  assert.deepEqual(view.stored.get('backup-comparison-evidence-chain'), persistedChainBeforeVerify);
  const invalidRequest = await view.call('/api/backups/compare/evidence/attestation/verify', { attestation, extra: true });
  assert.equal(invalidRequest.status, 400);
  const invalidAttestation = structuredClone(attestation);
  invalidAttestation.seal.head.digest = 'f'.repeat(64);
  const invalidAttestationResponse = await view.call('/api/backups/compare/evidence/attestation/verify',
    { attestation: invalidAttestation });
  assert.equal(invalidAttestationResponse.status, 200);
  assert.equal((await invalidAttestationResponse.json() as any).integrity, 'invalid');

  const sealKeys = ['backup-comparison-evidence-chain', 'backup-comparison-evidence-head',
    'backup-comparison-evidence-chain-marker'];
  const savedSeal = new Map(sealKeys.map(key => [key, structuredClone(view.stored.get(key))]));
  const legacyState = structuredClone(persisted);
  delete legacyState.chainVersion;
  view.stored.set('backup-comparison-evidence', legacyState);
  for (const key of sealKeys) view.stored.delete(key);
  const legacyHistory = await view.call('/api/backups/compare/evidence');
  assert.equal(legacyHistory.status, 200);
  const legacyBody = await legacyHistory.json() as any;
  assert.equal(legacyBody.integrity, 'partial');
  assert.deepEqual(legacyBody.integrityReasons, ['legacy_unsealed']);
  assert.equal(legacyBody.partial, true);
  const legacyDownload = await view.call('/api/backups/compare/evidence?format=ndjson');
  assert.equal(legacyDownload.status, 200);
  assert.equal(JSON.parse((await legacyDownload.text()).split('\n')[0]!).integrity, 'partial');
  const legacyAttestation = await view.call('/api/backups/compare/evidence/attestation');
  assert.equal(legacyAttestation.status, 200);
  assert.equal(legacyAttestation.headers.get('X-Subhub-Backup-Comparison-Attestation-Integrity'), 'partial');
  const legacyVerify = await view.call('/api/backups/compare/evidence/attestation/verify',
    { attestation: await legacyAttestation.json() });
  assert.equal((await legacyVerify.json() as any).integrity, 'partial');
  view.stored.set('backup-comparison-evidence', persisted);
  for (const [key, value] of savedSeal) view.stored.set(key, value);

  for (const key of sealKeys) view.stored.delete(key);
  assert.equal((await view.call('/api/backups/compare/evidence')).status, 503);
  assert.equal((await view.call('/api/backups/compare/evidence?format=ndjson')).status, 503);
  assert.equal((await view.call('/api/backups/compare/evidence/attestation')).status, 503);
  for (const [key, value] of savedSeal) view.stored.set(key, value);

  const evidence = structuredClone(view.stored.get('backup-comparison-evidence')) as any;
  evidence.entries[0].at++;
  view.stored.set('backup-comparison-evidence', evidence);
  const invalid = await (await view.call('/api/backups/compare/evidence/verify')).json() as any;
  assert.equal(invalid.integrity, 'invalid');
  assert.equal(invalid.firstInvalidSequence, 1);
  assert.deepEqual(invalid.reasons, ['entry_digest_mismatch']);
  assert.equal((await view.call('/api/backups/compare/evidence/preview', source)).status, 503);
  assert.equal((await view.call('/api/backups/compare/evidence')).status, 503);
  assert.equal((await view.call('/api/backups/compare/evidence?format=csv')).status, 503);

  view.stored.set('backup-comparison-evidence', persisted);
  view.restart();
  const afterRestart = await view.call('/api/backups/compare/evidence');
  assert.equal((await afterRestart.json() as any).sequence, 2);
  const corrupt = { schema: 'subhub.backup-comparison-evidence.v1', version: 1, revision: 5, entries: [] };
  view.stored.set('backup-comparison-evidence', corrupt);
  assert.equal((await view.call('/api/backups/compare/evidence')).status, 503);
  assert.deepEqual(view.stored.get('backup-comparison-evidence'), corrupt);
});

test('restore without opt-in validates but ignores metadata and legacy backup preserves DO state', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.metadata.sourceLabels.entries['source-a'].group = 'Ignored';
  assert.equal((await view.call('/api/restore', backup)).status, 200);
  view.restart();
  let exported = await (await view.call('/api/backup?metadata=1')).json() as any;
  assert.equal(exported.metadata.sourceLabels.entries['source-a'].group, 'Original');
  delete backup.metadata;
  assert.equal((await view.call('/api/restore', backup)).status, 200);
  view.restart();
  exported = await (await view.call('/api/backup?metadata=1')).json() as any;
  assert.equal(exported.metadata.sourceLabels.entries['source-a'].group, 'Original');
  assert.equal((await view.call('/api/restore?metadata=1', backup)).status, 400);
});

test('restore accounts for every input node once without exposing rejected values', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup')).json() as any;
  const original = backup.nodes[0];
  backup.subs[0].node_ids = ['INVALID_PRIVATE_NODE'];
  backup.nodes.push({ ...original, id: 'duplicate' },
    { ...original, detail: { ...original.detail, port: 8443 } }, { name: 'INVALID_PRIVATE_NODE' }, null,
    { ...original, detail: { type: 'ss', password: 'INVALID_PRIVATE_NODE' } });
  const response = await view.call('/api/restore', backup);
  assert.equal(response.status, 200);
  const result = await response.json() as any;
  assert.equal(result.restored_nodes, 1);
  assert.equal(result.skipped_invalid_nodes, 3);
  assert.deepEqual(result.skipped_invalid_node_reasons, { malformed_record: 1, missing_required_fields: 1, invalid_detail: 1 });
  assert.equal(result.skipped_id_conflicts, 1);
  assert.deepEqual(result.skipped_id_conflict_reasons, { backup_id_reused_with_different_identity: 1 });
  assert.equal(result.merged_duplicate_nodes, 1);
  assert.equal(result.skipped_bad, result.skipped_invalid_nodes + result.skipped_id_conflicts + result.merged_duplicate_nodes);
  assert.equal(result.restored_nodes + result.skipped_bad, backup.nodes.length);
  assert.equal(result.subscription_node_references.total,
    result.subscription_node_references.restored + result.subscription_node_references.missing_nodes +
    result.subscription_node_references.duplicates_removed);
  assert.doesNotMatch(JSON.stringify(result.subscription_node_references), /PRIVATE|node-us|private/);
  assert.deepEqual(result.subscription_reference_coverage, {
    total: 1, empty_input: 0, fully_resolved: 0, partially_missing: 0, all_missing: 1,
  });
  assert.deepEqual(result.restored_node_subscription_coverage, {
    unreferenced: 1, one_subscription: 0, multiple_subscriptions: 0, max_subscriptions_per_node: 0,
  });
  assert.doesNotMatch(JSON.stringify(result), /INVALID_PRIVATE_NODE|synthetic-password|node\.example/);
  view.restart();
  const exported = await (await view.call('/api/backup')).json() as any;
  assert.deepEqual(exported.nodes.map((row: any) => row.detail.port), [443]);
  assert.deepEqual(exported.subs[0].node_ids, []);
});

test('opt-in restore persists DO metadata across restart and filters non-restored business IDs', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.metadata.sourceLabels.entries['source-a'].group = 'Restored';
  backup.metadata.sourceLabels.entries.missing = { ...backup.metadata.sourceLabels.entries['source-a'] };
  backup.metadata.regionalProbes.observations.push({ ...backup.metadata.regionalProbes.observations[0], nodeId: 'missing' });
  const response = await view.call('/api/restore?metadata=1', backup);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as any).metadataApplied, true);
  view.restart();
  const exported = await (await view.call('/api/backup?metadata=1')).json() as any;
  assert.deepEqual(Object.keys(exported.metadata.sourceLabels.entries), ['source-a']);
  assert.equal(exported.metadata.sourceLabels.entries['source-a'].group, 'Restored');
  assert.deepEqual(exported.metadata.regionalProbes.observations.map((row: any) => row.nodeId), ['node-a']);
});

async function checkRestoredAccess(view: ReturnType<typeof fixture>) {
  const created = await view.call('/api/tokens/create', { permissionTier: 'standard' });
  assert.equal(created.status, 200);
  const { token } = await created.json() as { token: { token: string } };
  return async (expected: 'basic' | 'standard') => {
    view.restart();
    const download = (target: string) => view.call('/sub/' + token.token + '?target=' + target);
    assert.equal((await download('clash')).status, 200);
    assert.equal((await download('base64')).status, expected === 'standard' ? 200 : 403);
    assert.equal((await download('singbox')).status, 403);
  };
}

test('a failed D1 restore transaction leaves the original token tier intact', async context => {
  const view = fixture(context);
  const assertAccess = await checkRestoredAccess(view);
  const backup = await (await view.call('/api/backup')).json() as any;
  backup.tokens = [];
  view.db.sqlite.exec("CREATE TRIGGER fail_restore BEFORE DELETE ON settings BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END;");
  assert.equal((await view.call('/api/restore', backup)).status, 503);
  await assertAccess('standard');
});

for (const stored of [false, true]) {
  test(`${stored ? 'stored' : 'uploaded'} restore reports committed data when post-commit sync cleanup fails`, async context => {
    const view = fixture(context);
    const assertAccess = await checkRestoredAccess(view);
    let path = '/api/restore', body: unknown;
    if (stored) {
      const { name } = await (await view.call('/api/backups/refresh', { confirmed: true })).json() as any;
      const preview = await (await view.call('/api/backups/restore-preview', { name })).json() as any;
      path = '/api/backups/restore';
      body = { name, confirmed: true, expectedSha256: preview.contentSha256, expectedTargetSha256: preview.targetSha256 };
    } else {
      body = await (await view.call('/api/backup')).json();
    }
    view.stored.set('staged-sync:job', { invalid: true });
    const response = await view.call(path, body);
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.restored_nodes, 1);
    assert.deepEqual(result.warnings, ['恢复已提交，但分片同步状态未能清理；请检查同步任务。']);
    view.stored.delete('staged-sync:job');
    await assertAccess('basic');
  });
}

test('opt-in restore compensates D1 business changes when DO metadata persistence fails', async context => {
  const view = fixture(context);
  const assertAccess = await checkRestoredAccess(view);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.nodes[0].name = 'Replacement';
  backup.metadata.sourceLabels.entries['source-a'].group = 'Replacement';
  const originalNode = view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get('node-a') as { name: string };
  view.failNextStoragePut();
  const response = await view.call('/api/restore?metadata=1', backup);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: '元数据未能持久化，业务数据已回滚',
    businessRestored: false, metadataApplied: false, rollbackComplete: true });
  assert.deepEqual(view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get('node-a'), originalNode);
  assert.deepEqual(view.stored.get('source-labels'), view.labels);
  assert.deepEqual(view.stored.get('regional-probes'), view.regional);
  await assertAccess('standard');
});

test('metadata restore rollback ignores bounded historical health jobs', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.nodes[0].name = 'Replacement';
  for (let index = 0; index < 120; index++) {
    view.db.sqlite.prepare('INSERT INTO health_jobs(id,state,reason,created,updated_at,total) VALUES(?,?,?,?,?,?)')
      .run(`historical-${index}`, 'done', 'manual', '2026-12-12', 1, 0);
  }
  const originalBatch = view.db.batch.bind(view.db);
  view.db.batch = async statements => {
    assert.ok(statements.length <= 100, `D1 batch statement limit exceeded: ${statements.length}`);
    return originalBatch(statements);
  };
  view.failNextStoragePut();

  const response = await view.call('/api/restore?metadata=1', backup);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: '元数据未能持久化，业务数据已回滚',
    businessRestored: false, metadataApplied: false, rollbackComplete: true });
  assert.equal(view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get('node-a')!.name, 'Node');
  assert.equal(view.db.sqlite.prepare('SELECT COUNT(*) AS n FROM health_jobs').get()!.n, 120);
});

test('metadata failure compensation preserves a target changed after the restore commit', async context => {
  const view = fixture(context);
  const assertAccess = await checkRestoredAccess(view);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.tokens[0].id = '';
  backup.nodes[0].name = 'Replacement';
  backup.metadata.sourceLabels.entries['source-a'].group = 'Replacement';
  view.failNextStoragePut(true);

  const response = await view.call('/api/restore?metadata=1', backup);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false,
    error: '元数据未能持久化，业务回滚也未完成；请立即检查状态',
    businessRestored: true, metadataApplied: false, rollbackComplete: false });
  assert.equal(view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get('node-a')!.name, 'Concurrent change');
  assert.deepEqual(view.stored.get('source-labels'), view.labels);
  assert.deepEqual(view.stored.get('regional-probes'), view.regional);
  await assertAccess('basic');
});

test('metadata restore compares its DO target revision before applying and compensates D1 on drift', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.nodes[0].name = 'Replacement';
  backup.metadata.sourceLabels.entries['source-a'].group = 'Replacement';
  view.mutateMetadataBeforeNextTransaction();

  const response = await view.call('/api/restore?metadata=1', backup);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false,
    error: '元数据未能持久化，业务数据已回滚', businessRestored: false, metadataApplied: false, rollbackComplete: true });
  assert.equal(view.db.sqlite.prepare('SELECT name FROM nodes WHERE id=?').get('node-a')!.name, 'Node');
  assert.equal((view.stored.get('source-labels') as any).entries['source-a'].group, 'Concurrent');
  assert.deepEqual(view.stored.get('regional-probes'), view.regional);
});

test('unknown metadata versions and invalid opt-in parameters fail before business D1 mutations', async context => {
  const view = fixture(context);
  const backup = await (await view.call('/api/backup?metadata=1')).json() as any;
  backup.metadata.version = 999;
  for (const path of ['/api/restore', '/api/restore?metadata=1', '/api/restore?metadata=0', '/api/restore?metadata=1&metadata=1']) {
    view.db.queries.length = 0;
    assert.equal((await view.call(path, backup)).status, 400);
    assert.equal(view.db.queries.some(sql => /^(DELETE FROM (nodes|tokens|subscriptions|settings)|INSERT INTO (nodes|tokens|subscriptions|settings)|UPDATE health_jobs)/i.test(sql)), false);
  }
  assert.deepEqual(view.stored.get('source-labels'), view.labels);
  assert.equal(view.db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
});

test('evidence attestation download signs with Worker secret and online verification reports rotation state', async context => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const keyConfig = JSON.stringify({ version: 1, current: { id: 'evidence-api-2026',
    privateKeyPkcs8: Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64'),
    publicKeySpki: Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64') }, grace: [] });
  const view = fixture(context, { BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS: keyConfig });
  const download = await view.call('/api/backups/compare/evidence/attestation');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('X-Subhub-Backup-Comparison-Attestation-Authenticity'), 'signed');
  const attestation = await download.json() as any;
  assert.equal(attestation.signature.keyId, 'evidence-api-2026');
  assert.doesNotMatch(JSON.stringify(attestation), /privateKeyPkcs8/u);

  const keyResponse = await view.call('/api/backups/compare/evidence/attestation/keys');
  assert.equal(keyResponse.status, 200);
  const keyBody = await keyResponse.json() as any;
  assert.equal(keyBody.configured, true);
  assert.equal(keyBody.manifest.keys[0].disposition, 'current');
  assert.doesNotMatch(JSON.stringify(keyBody), /privateKeyPkcs8/u);
  const verified = await view.call('/api/backups/compare/evidence/attestation/verify', { attestation });
  assert.equal(verified.status, 200);
  const verification = await verified.json() as any;
  assert.equal(verification.integrity, 'verified');
  assert.equal(verification.authenticity, 'verified');
  assert.equal(verification.signerKeyDisposition, 'current');

  const corrupted = structuredClone(attestation);
  corrupted.signature.signature = (corrupted.signature.signature[0] === 'A' ? 'B' : 'A') + corrupted.signature.signature.slice(1);
  const invalid = await view.call('/api/backups/compare/evidence/attestation/verify', { attestation: corrupted });
  assert.equal((await invalid.json() as any).authenticity, 'invalid');
});

test('attestation remains backward compatible when signing is disabled and bad key config fails closed', async context => {
  const unsignedView = fixture(context);
  const unsignedDownload = await unsignedView.call('/api/backups/compare/evidence/attestation');
  assert.equal(unsignedDownload.status, 200);
  assert.equal(unsignedDownload.headers.get('X-Subhub-Backup-Comparison-Attestation-Authenticity'), 'unsigned_legacy');
  const unsigned = await unsignedDownload.json() as any;
  assert.equal(Object.hasOwn(unsigned, 'signature'), false);
  const unsignedVerification = await unsignedView.call('/api/backups/compare/evidence/attestation/verify', { attestation: unsigned });
  assert.equal((await unsignedVerification.json() as any).authenticity, 'unsigned_legacy');
  assert.deepEqual(await (await unsignedView.call('/api/backups/compare/evidence/attestation/keys')).json(),
    { configured: false, manifest: null, ok: true });

  const invalidConfigView = fixture(context, { BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS: '{"version":1}' });
  const failedDownload = await invalidConfigView.call('/api/backups/compare/evidence/attestation');
  assert.equal(failedDownload.status, 503);
  assert.equal(JSON.stringify(await failedDownload.json()).includes('privateKey'), false);
  const failedManifest = await invalidConfigView.call('/api/backups/compare/evidence/attestation/keys');
  assert.equal(failedManifest.status, 503);
});
