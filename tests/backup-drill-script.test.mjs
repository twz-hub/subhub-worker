import assert from 'node:assert/strict';
import test from 'node:test';
import { runRecoveryDrill } from '../scripts/backup-recovery-drill.mjs';

test('recovery drill launches only isolated synthetic fixtures and emits no child output', () => {
  let invocation;
  const report = runRecoveryDrill({ spawn: (...args) => { invocation = args; return { status: 0,
    stdout: 'ℹ tests 19\nℹ suites 0\nℹ pass 19\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nPRIVATE_DATA', stderr: 'PRIVATE_DATA' }; } });
  assert.equal(report.healthy, true);
  assert.equal(report.scope, 'synthetic_isolated_memory_sqlite');
  assert.deepEqual(report.validation, { tests: 19, passed: 19, failed: 0, cancelled: 0, skipped: 0 });
  assert.ok(invocation[1].includes('--test-isolation=none'));
  assert.ok(invocation[1].includes('--test-reporter=spec'));
  assert.ok(invocation[1].includes('tests/backup-recovery-drill.test.ts'));
  assert.equal(invocation[2].env.SUBHUB_BACKUP_PASSPHRASE, undefined);
  assert.equal(invocation[2].env.SUBHUB_MONITOR_COOKIE, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_DATA/);
  const inconsistent = runRecoveryDrill({ spawn: () => ({ status: 0,
    stdout: 'ℹ tests 19\nℹ suites 0\nℹ pass 18\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0' }) });
  assert.equal(inconsistent.healthy, false);
  assert.equal(inconsistent.validation.failed, 1);
  for (const stdout of [
    'ℹ tests 0\nℹ suites 0\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0',
    'ℹ tests 18\nℹ suites 0\nℹ pass 18\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0',
    'ℹ tests 20\nℹ suites 0\nℹ pass 20\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0',
    'ℹ tests 1\nℹ suites 0\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0',
    'ℹ tests 19\nℹ suites 0\nℹ pass 18\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 1',
    'ℹ tests 19\nℹ suites 0\nℹ pass 19\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0',
  ]) {
    const falseGreen = runRecoveryDrill({ spawn: () => ({ status: 0, stdout }) });
    assert.equal(falseGreen.healthy, false);
  }
  for (const result of [{ status: 1 }, { status: null, error: new Error('PRIVATE_DATA') },
    { status: 0, stdout: 'PRIVATE_DATA' }]) {
    const failure = runRecoveryDrill({ spawn: () => result });
    assert.equal(failure.healthy, false);
    assert.equal(failure.error, 'RECOVERY_DRILL_FAILED');
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE_DATA/);
  }
});
