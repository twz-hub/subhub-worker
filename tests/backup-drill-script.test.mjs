import assert from 'node:assert/strict';
import test from 'node:test';
import { runRecoveryDrill } from '../scripts/backup-recovery-drill.mjs';

test('recovery drill launches only isolated synthetic fixtures and emits no child output', () => {
  let invocation;
  const report = runRecoveryDrill({ spawn: (...args) => { invocation = args; return { status: 0, stdout: 'PRIVATE_DATA', stderr: 'PRIVATE_DATA' }; } });
  assert.equal(report.healthy, true);
  assert.equal(report.scope, 'synthetic_isolated_memory_sqlite');
  assert.ok(invocation[1].includes('tests/backup-recovery-drill.test.ts'));
  assert.equal(invocation[2].env.SUBHUB_BACKUP_PASSPHRASE, undefined);
  assert.equal(invocation[2].env.SUBHUB_MONITOR_COOKIE, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_DATA/);
  for (const result of [{ status: 1 }, { status: null, error: new Error('PRIVATE_DATA') }]) {
    const failure = runRecoveryDrill({ spawn: () => result });
    assert.equal(failure.healthy, false);
    assert.equal(failure.error, 'RECOVERY_DRILL_FAILED');
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE_DATA/);
  }
});
