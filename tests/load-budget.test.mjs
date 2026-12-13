import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetModel, runLoadBudget } from '../scripts/load-budget.mjs';

test('budget scenario distinguishes account limits from conservative application warnings', () => {
  const model = budgetModel({ workerRequests: 80000, d1ReadRows: 3200000, healthWriteRows: 20000, otherWriteRows: 16000 });
  assert.equal(model.platform.workers.warning, true);
  assert.equal(model.application.d1Read.warning, true);
  assert.equal(model.application.d1Write.warning, true);
  assert.equal(model.platform.d1Write.warning, false);
  for (const value of [-1, NaN, 1.5, Infinity, 1000000001]) assert.throws(() => budgetModel({ workerRequests: value }));
});

test('load runner executes only isolated fixtures and drops child diagnostics and extra fields', () => {
  let invocation;
  const measurement = { requests: 110, ok: 4, notModified: 96, denied: 10, sqlQueries: 214, returnedRows: 240, sqliteRowChanges: 1, responseBytes: 100, exportLoads: 4, secret: 'PRIVATE' };
  const report = runLoadBudget({ spawn: (...args) => { invocation = args; return { status: 0, stdout: '# LOAD_BUDGET_REPORT ' + JSON.stringify(measurement), stderr: 'PRIVATE' }; } });
  assert.equal(report.healthy, true);
  assert.equal(invocation[2].env.SUBHUB_MONITOR_COOKIE, undefined);
  assert.equal(invocation[2].env.SUBHUB_BACKUP_PASSPHRASE, undefined);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|secret/);
  for (const result of [{ status: 1, stdout: 'PRIVATE' }, { status: 0, stdout: '{}' }, { error: new Error('PRIVATE') }]) {
    const failed = runLoadBudget({ spawn: () => result });
    assert.equal(failed.healthy, false);
    assert.equal(failed.error, 'LOAD_BUDGET_FAILED');
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE/);
  }
});
