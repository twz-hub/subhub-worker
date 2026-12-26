import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseDrillArguments, runScheduledBackupDrill, scheduledDrillMain } from '../scripts/scheduled-backup-drill.mjs';

async function fixture(context) {
  const directory = await mkdtemp(join(tmpdir(), 'subhub-drill-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return { lockPath: join(directory, 'lock'), env: {} };
}

function passingDrill() {
  return { healthy: true, validation: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0 } };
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
  const first = runScheduledBackupDrill({ ...options, run: async () => { started(); await held; return passingDrill(); } });
  await entered;
  let overlapRuns = 0;
  const overlap = await runScheduledBackupDrill({ ...options, run: () => { overlapRuns++; return passingDrill(); } });
  assert.equal(overlap.error, 'DRILL_ALREADY_RUNNING');
  assert.equal(overlapRuns, 0);
  await writeFile(options.lockPath, 'another-owner');
  release();
  assert.equal((await first).healthy, true);
  assert.equal(await readFile(options.lockPath, 'utf8'), 'another-owner');
});

test('stale dead-owner lock is reclaimed but live-owner and malformed locks fail closed', async context => {
  const options = await fixture(context);
  await writeFile(options.lockPath, JSON.stringify({ token: 'dead', pid: 2_000_000_000, startedAt: Date.now() }));
  const recovered = await runScheduledBackupDrill({ ...options, run: passingDrill });
  assert.equal(recovered.healthy, true);
  await writeFile(options.lockPath, JSON.stringify({ token: 'bad', pid: process.pid, startedAt: Date.now() }));
  let blockedRuns = 0;
  const live = await runScheduledBackupDrill({ ...options, run: () => { blockedRuns++; return passingDrill(); } });
  assert.equal(live.error, 'DRILL_ALREADY_RUNNING');
  await writeFile(options.lockPath, '{malformed');
  const malformed = await runScheduledBackupDrill({ ...options, run: () => { blockedRuns++; return passingDrill(); } });
  assert.equal(malformed.error, 'DRILL_ALREADY_RUNNING');
  assert.equal(blockedRuns, 0);
});

test('reports strip child output and webhook is opt-in, bounded and redirect-free', async context => {
  const options = await fixture(context);
  const report = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_URL: 'https://private.invalid/secret' },
    run: () => ({ ...passingDrill(), stdout: 'PRIVATE_DATA' }), fetch: () => assert.fail('webhook default off') });
  assert.equal(report.healthy, true);
  assert.equal(report.notification, 'disabled');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|secret|private\.invalid/);
  const failed = await runScheduledBackupDrill({ ...options, run: () => { throw new Error('PRIVATE_ERROR'); } });
  assert.equal(failed.error, 'RECOVERY_DRILL_FAILED');
  let sent;
  const sentReport = await runScheduledBackupDrill({ ...options, env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true', SUBHUB_DRILL_WEBHOOK_URL: 'https://hook.invalid/redacted' },
    run: passingDrill, fetch: async (_url, request) => { sent = request; return new Response(null, { status: 204 }); } });
  assert.equal(sentReport.notification, 'sent');
  assert.equal(sent.redirect, 'manual');
  assert.ok(sent.signal instanceof AbortSignal);
  const invalid = await runScheduledBackupDrill({ ...options, run: passingDrill,
    env: { SUBHUB_DRILL_WEBHOOK_ENABLED: 'true', SUBHUB_DRILL_WEBHOOK_URL: 'http://hook.invalid' } });
  assert.equal(invalid.healthy, false);
  assert.equal(invalid.notification, 'invalid_configuration');
});

test('scheduler emits one safe report per run and preserves any failure in its exit status', async context => {
  const options = await fixture(context), reports = [], waits = [];
  let count = 0;
  const status = await scheduledDrillMain(['--runs', '2', '--interval-seconds', '300'], { ...options,
    run: () => ++count === 2 ? passingDrill() : { healthy: false }, emit: value => reports.push(JSON.parse(value)), delay: async value => waits.push(value) });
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
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(skipped, 0);
  assert.equal(reports[1].due, false);
  assert.equal(reports[1].completedRuns, 1);
  assert.equal(runs, 1);
  const resumed = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 301000, run: passingDrill, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(resumed, 0);
  assert.equal(reports[2].healthy, true);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).completedRuns, 2);
});

test('persisted unsuccessful report keeps scheduler failed until the next due run', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'failed-drill-state.json'), reports = [];
  let runs = 0;
  const first = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 1000, run: () => { runs++; return { healthy: false, validation: { tests: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 1 } }; },
    emit: value => reports.push(JSON.parse(value)) });
  assert.equal(first, 1);
  const notYetDue = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(notYetDue, 1);
  assert.equal(reports[1].healthy, false);
  assert.equal(runs, 1);
  const resumed = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 301000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(resumed, 0);
  assert.equal(runs, 2);
  assert.equal(reports[2].healthy, true);
});

test('inconsistent persistent success reports fail closed before the due-time shortcut', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'inconsistent-drill-state.json'), reports = [];
  const invalidStates = [
    { version: 1, nextRunAt: 301000, completedRuns: 1, lastReport: { healthy: true, error: 'RECOVERY_DRILL_FAILED', validation: null } },
    { version: 1, nextRunAt: 301000, completedRuns: 1, lastReport: { healthy: true, error: null, notification: 'disabled', validation: null } },
    { version: 1, nextRunAt: 301000, completedRuns: 1, lastReport: { healthy: true, error: null, notification: 'disabled' } },
    { version: 1, nextRunAt: 301000, completedRuns: 1, lastReport: { healthy: true, error: null,
      notification: 'disabled', validation: { tests: 1, passed: 0, failed: 1, cancelled: 0, skipped: 0 } } },
    { version: 1, nextRunAt: 301000, completedRuns: 1, lastReport: { healthy: true, error: null,
      notification: 'disabled', validation: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 1 } } },
    { version: 1, nextRunAt: 301000, completedRuns: 0, lastReport: { healthy: true, error: null, notification: 'disabled', validation: null } },
  ];
  let runs = 0;
  for (const state of invalidStates) {
    await writeFile(stateFile, JSON.stringify(state));
    const status = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
      now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
    assert.equal(status, 1);
    assert.equal(reports.at(-1).error, 'DRILL_STATE_INVALID');
  }
  assert.equal(runs, 0);
});

test('lock contention does not persist a completed schedule or suppress the next attempt', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'held-drill-state.json'), reports = [];
  let runs = 0;
  await writeFile(options.lockPath, JSON.stringify({ token: 'test-token-xxx', pid: process.pid, startedAt: Date.now() }));
  const held = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(held, 1);
  assert.equal(reports[0].error, 'DRILL_ALREADY_RUNNING');
  assert.equal(runs, 0);
  await assert.rejects(readFile(stateFile), { code: 'ENOENT' });
  await unlink(options.lockPath);
  const retried = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(retried, 0);
  assert.equal(runs, 1);
  assert.equal(reports[1].healthy, true);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).completedRuns, 1);
});

test('stale schedule reclamation fails closed while another reclaimer holds the gate', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'stale-schedule-state.json'), reports = [];
  const scheduleLock = stateFile + '.schedule.lock';
  const reclaimLock = scheduleLock + '.reclaim';
  const staleLock = JSON.stringify({ token: 'test-token-stale-schedule', pid: 2_000_000_000, startedAt: Date.now() });
  const heldReclaimLock = JSON.stringify({ token: 'test-token-active-reclaimer', pid: process.pid, startedAt: Date.now() });
  let runs = 0;
  await writeFile(scheduleLock, staleLock);
  await writeFile(reclaimLock, heldReclaimLock);
  const blocked = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(blocked, 1);
  assert.equal(reports[0].error, 'DRILL_ALREADY_RUNNING');
  assert.equal(runs, 0);
  assert.equal(await readFile(scheduleLock, 'utf8'), staleLock);
  assert.equal(await readFile(reclaimLock, 'utf8'), heldReclaimLock);
  await assert.rejects(readFile(stateFile), { code: 'ENOENT' });

  await unlink(reclaimLock);
  const retried = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(retried, 0);
  assert.equal(runs, 1);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).completedRuns, 1);
});

test('scheduled lock covers notification and state commit before rechecking due time', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'notification-lock-state.json'), reports = [];
  let releaseNotification;
  const notificationHeld = new Promise(resolve => { releaseNotification = resolve; });
  let notificationStarted;
  const notificationEntered = new Promise(resolve => { notificationStarted = resolve; });
  let runs = 0, notifications = 0;
  const shared = { ...options, now: 1000,
    run: () => { runs++; return passingDrill(); },
    notify: async () => { notifications++; notificationStarted(); await notificationHeld; return { status: 'sent', attempts: 1 }; } };
  const first = scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...shared,
    emit: value => reports.push(JSON.parse(value)) });
  await notificationEntered;
  const overlap = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...shared,
    emit: value => reports.push(JSON.parse(value)) });
  assert.equal(overlap, 1);
  assert.equal(reports[0].error, 'DRILL_ALREADY_RUNNING');
  assert.equal(runs, 1);
  await assert.rejects(readFile(stateFile), { code: 'ENOENT' });
  releaseNotification();
  assert.equal(await first, 0);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).completedRuns, 1);
  const dueCheck = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...shared,
    emit: value => reports.push(JSON.parse(value)) });
  assert.equal(dueCheck, 0);
  assert.equal(reports.at(-1).due, false);
  assert.equal(runs, 1);
  assert.equal(notifications, 1);
});

test('stateful multi-run scheduling releases its lock before sleeping', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'sleep-lock-state.json'), reports = [], waits = [];
  let runs = 0;
  const status = await scheduledDrillMain(['--runs', '2', '--interval-seconds', '300', '--state-file', stateFile], { ...options,
    now: 1000, run: () => { runs++; return passingDrill(); },
    emit: value => reports.push(JSON.parse(value)),
    delay: async value => { waits.push(value); await assert.rejects(readFile(options.lockPath), { code: 'ENOENT' }); } });
  assert.equal(status, 0);
  assert.deepEqual(waits, [300000]);
  assert.equal(reports.length, 2);
  assert.equal(reports[1].due, false);
  assert.equal(runs, 1);
});

test('schedule lock cleanup errors remain separate from persisted drill health', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'schedule-cleanup-state.json'), reports = [];
  const scheduleLock = stateFile + '.schedule.lock';
  const status = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 1000, run: async () => {
      await unlink(scheduleLock);
      await mkdir(scheduleLock);
      return passingDrill();
    }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(status, 1);
  assert.equal(reports[0].healthy, true);
  assert.equal(reports[0].coordinationError, 'DRILL_SCHEDULE_LOCK_CLEANUP_FAILED');
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).lastReport.healthy, true);
  await rm(scheduleLock, { recursive: true, force: true });
  const notYetDue = await scheduledDrillMain(['--state-file', stateFile, '--interval-seconds', '300'], { ...options,
    now: 2000, run: () => assert.fail('persisted success should retain drill health'),
    emit: value => reports.push(JSON.parse(value)) });
  assert.equal(notYetDue, 0);
  assert.equal(reports.at(-1).due, false);
  assert.equal(reports.at(-1).healthy, true);
});

test('corrupt persistent scheduler state fails closed without running a drill', async context => {
  const options = await fixture(context), stateFile = join(options.lockPath, '..', 'drill-state.json'), reports = [];
  let runs = 0;
  await writeFile(stateFile, '{malformed');
  const status = await scheduledDrillMain(['--state-file', stateFile], { ...options,
    run: () => { runs++; return passingDrill(); }, emit: value => reports.push(JSON.parse(value)) });
  assert.equal(status, 1);
  assert.equal(reports[0].error, 'DRILL_STATE_INVALID');
  assert.equal(runs, 0);
});
