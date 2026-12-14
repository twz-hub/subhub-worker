import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseDrillArguments, runScheduledBackupDrill, scheduledDrillMain } from '../scripts/scheduled-backup-drill.mjs';

async function fixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'subhub-drill-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return { lockPath: join(directory, 'lock'), env: {} };
}

test('schedule arguments are bounded and never accept a database, secret or remote target', () => {
  assert.deepEqual(parseDrillArguments([]), { runs: 1, intervalSeconds: 86400, stateFile: null });
  for (const args of [['--url', 'https://private.invalid'], ['--runs', '0'], ['--runs', '101'], ['--interval-seconds', '299'],
    ['--runs', '1', '--runs', '2'], ['--database', 'production'], ['--state-file'], ['--state-file', '--runs']]) assert.throws(() => parseDrillArguments(args));
});

test('exclusive lock prevents overlapping runs and never removes another owner lock', async context => {
  const options = await fixture(context);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const first = runScheduledBackupDrill({ ...options, run: async () => { started(); await held; return { healthy: true }; } });
  await entered;
  const overlap = await runScheduledBackupDrill({ ...options, run: () => assert.fail('overlapping drill') });
  assert.equal(overlap.error, 'DRILL_ALREADY_RUNNING');
  await writeFile(options.lockPath, 'another-owner');
  release();
  assert.equal((await first).healthy, true);
  assert.equal(await readFile(options.lockPath, 'utf8'), 'another-owner');
});

test('stale dead-owner lock is reclaimed but live-owner and malformed locks fail closed', async context => {
  const options = await fixture(context);
  await writeFile(options.lockPath, JSON.stringify({ token: 'dead', pid: 2_000_000_000, startedAt: Date.now() }));
  const recovered = await runScheduledBackupDrill({ ...options, run: () => ({ healthy: true }) });
  assert.equal(recovered.healthy, true);
  await writeFile(options.lockPath, JSON.stringify({ token: 'bad', pid: process.pid, startedAt: Date.now() }));
  const live = await runScheduledBackupDrill({ ...options, run: () => assert.fail('live lock must not run') });
  assert.equal(live.error, 'DRILL_ALREADY_RUNNING');
  await writeFile(options.lockPath, '{malformed');
  const malformed = await runScheduledBackupDrill({ ...options, run: () => assert.fail('malformed lock must not run') });
  assert.equal(malformed.error, 'DRILL_ALREADY_RUNNING');
});

test('reports strip child output and webhook is opt-in, bounded and redirect-free', async context => {
  const options = await fixture(context);
  const report = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_URL: 'https://private.invalid/secret' },
    run: () => ({ healthy: true, stdout: 'PRIVATE_DATA' }), fetch: () => assert.fail('webhook default off') });
  assert.equal(report.healthy, true);
  assert.equal(report.notification, 'disabled');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|secret|private\.invalid/);
  const failed = await runScheduledBackupDrill({ ...options, run: () => { throw new Error('PRIVATE_ERROR'); } });
  assert.equal(failed.error, 'RECOVERY_DRILL_FAILED');
  let sent;
  const sentReport = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true', SUBHUB_DRILL_WEBHOOK_URL: 'https://hook.invalid/redacted' },
    run: () => ({ healthy: true }), fetch: async (_url, request) => { sent = request; return new Response(null, { status: 204 }); } });
  assert.equal(sentReport.notification, 'sent');
  assert.equal(sent.redirect, 'manual');
  assert.ok(sent.signal instanceof AbortSignal);
  const invalid = await runScheduledBackupDrill({ ...options, run: () => ({ healthy: true }),
    env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true', SUBHUB_DRILL_WEBHOOK_URL: 'http://hook.invalid' } });
  assert.equal(invalid.healthy, false);
  assert.equal(invalid.notification, 'invalid_configuration');
});

test('scheduler emits one safe report per run and preserves any failure in its exit status', async context => {
  const options = await fixture(context), reports = [], waits = [];
  let count = 0;
  const status = await scheduledDrillMain(['--runs', '2', '--interval-seconds', '300'], { ...options,
    run: () => ({ healthy: ++count === 2 }), emit: value => reports.push(JSON.parse(value)), delay: async value => waits.push(value) });
  assert.equal(status, 1);
  assert.equal(reports.length, 2);
  assert.deepEqual(waits, [300000]);
  assert.equal(reports[1].healthy, true);
});

test('webhook retries transient failures with a stable idempotency key and stops on permanent errors', async context => {
  const options = await fixture(context), requests = [], waits = [];
  let attempt = 0;
  const report = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true',
    SUBHUB_DRILL_WEBHOOK_URL: 'https://hook.invalid/drill' }, run: () => ({ healthy: false }),
  delay: async value => waits.push(value), fetch: async (_url, request) => {
    requests.push(request);
    attempt++;
    return new Response(null, { status: attempt < 3 ? 503 : 204 });
  } });
  assert.equal(report.notification, 'sent');
  assert.equal(report.notificationAttempts, 3);
  assert.deepEqual(waits, [100, 200]);
  assert.equal(new Set(requests.map(request => request.headers['Idempotency-Key'])).size, 1);
  assert.match(requests[0].headers['Idempotency-Key'], /^[a-f0-9]{64}$/);
  let permanentAttempts = 0;
  const permanent = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true',
    SUBHUB_DRILL_WEBHOOK_URL: 'https://hook.invalid/drill' }, run: () => ({ healthy: false }),
  fetch: async () => { permanentAttempts++; return new Response(null, { status: 400 }); } });
  assert.equal(permanent.notification, 'failed');
  assert.equal(permanent.notificationAttempts, 1);
  assert.equal(permanentAttempts, 1);
});

test('persistent schedule checkpoints survive restart and suppress runs before their due time', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'drill-state.json');
  const reports = [];
  let runs = 0;
  const first = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 1000, run: () => ({ healthy: ++runs === 1, validation: { tests: 5, passed: 5, failed: 0, cancelled: 0, skipped: 0 } }),
    emit: value => reports.push(JSON.parse(value)) });
  assert.equal(first, 0);
  assert.equal(reports[0].healthy, true);
  const skipped = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => assert.fail('not due'), emit: value => reports.push(JSON.parse(value)) });
  assert.equal(skipped, 0);
  assert.equal(reports[1].due, false);
  assert.equal(reports[1].completedRuns, 1);
  const resumed = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 301000, run: () => ({ healthy: true }), emit: value => reports.push(JSON.parse(value)) });
  assert.equal(resumed, 0);
  assert.equal(reports[2].healthy, true);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).completedRuns, 2);
});

test('persisted unsuccessful report keeps scheduler failed until the next due run', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'failed-drill-state.json'), reports = [];
  const first = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 1000, run: () => ({ healthy: false }), emit: value => reports.push(JSON.parse(value)) });
  assert.equal(first, 1);
  const notYetDue = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => assert.fail('not due'), emit: value => reports.push(JSON.parse(value)) });
  assert.equal(notYetDue, 1);
  assert.equal(reports[1].healthy, false);
});

test('corrupt persistent scheduler state fails closed without running a drill', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'drill-state.json'), reports = [];
  await writeFile(stateFile, '{malformed');
  const status = await scheduledDrillMain(['--state-file', stateFile], { ...options,
    run: () => assert.fail('invalid state must not trigger a drill'), emit: value => reports.push(JSON.parse(value)) });
  assert.equal(status, 1);
  assert.equal(reports[0].error, 'DRILL_STATE_INVALID');
});
