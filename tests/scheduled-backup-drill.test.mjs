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
  assert.deepEqual(parseDrillArguments([]), { runs: 1, intervalSeconds: 86400 });
  for (const args of [['--url', 'https://private.invalid'], ['--runs', '0'], ['--runs', '101'], ['--interval-seconds', '299'],
    ['--runs', '1', '--runs', '2'], ['--database', 'production']]) assert.throws(() => parseDrillArguments(args));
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
