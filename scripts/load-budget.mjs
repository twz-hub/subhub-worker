import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function budgetModel(input = {}) {
  const defaults = { workerRequests: 20000, d1ReadRows: 500000, healthWriteRows: 20000, otherWriteRows: 10000 };
  const values = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = input[key] ?? fallback;
    if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000) throw new Error('INVALID_BUDGET_INPUT');
    values[key] = value;
  }
  const writeRows = values.healthWriteRows + values.otherWriteRows;
  const metric = (used, limit) => ({ used, limit, warningAt: limit * 0.8, warning: used >= limit * 0.8, exceeded: used > limit });
  return { scope: 'daily_scenario_model_not_account_telemetry', assumptions: values,
    platform: { workers: metric(values.workerRequests, 100000), d1Read: metric(values.d1ReadRows, 5000000), d1Write: metric(writeRows, 100000) },
    application: { d1Read: metric(values.d1ReadRows, 4000000), d1Write: metric(writeRows, 45000), healthWrite: metric(values.healthWriteRows, 20000) } };
}

export function runLoadBudget(options = {}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = (options.spawn ?? spawnSync)(process.execPath,
    ['--import', 'tsx', '--test', 'tests/load-budget-chain.test.ts'],
    { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: process.env.TEMP, TMP: process.env.TMP, SUBHUB_LOAD_REPORT: '1' } });
  let measurement = null;
  if (!result.error && result.status === 0) {
    try {
      const line = String(result.stdout).split('\n').find(value => value.includes('LOAD_BUDGET_REPORT '));
      const value = JSON.parse(line.slice(line.indexOf('LOAD_BUDGET_REPORT ') + 19));
      const names = ['requests', 'ok', 'notModified', 'denied', 'sqlQueries', 'returnedRows', 'sqliteRowChanges', 'responseBytes', 'exportLoads'];
      if (names.some(key => !Number.isSafeInteger(value[key]) || value[key] < 0)) throw new Error();
      measurement = Object.fromEntries(names.map(key => [key, value[key]]));
    } catch {}
  }
  return { healthy: measurement !== null, scope: 'isolated_application_sqlite_synthetic',
    measurement, model: budgetModel(), error: measurement ? null : 'LOAD_BUDGET_FAILED' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = process.argv.length === 2 ? runLoadBudget() : { healthy: false, error: 'INVALID_ARGUMENTS' };
  console.log(JSON.stringify(report));
  process.exitCode = report.healthy ? 0 : 1;
}
