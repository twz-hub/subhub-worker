import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function runRecoveryDrill(options = {}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const startedAt = new Date().toISOString();
  const result = (options.spawn ?? spawnSync)(process.execPath,
    ['--import', 'tsx', '--test', 'tests/backup-archive.test.mjs', 'tests/backup-integrity.test.ts', 'tests/backup-recovery-drill.test.ts'],
    { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: process.env.TEMP, TMP: process.env.TMP } });
  const summary = typeof result.stdout === 'string' ? result.stdout.match(/^ℹ tests (\d+)\s*\n^ℹ pass (\d+)\s*\n^ℹ fail (\d+)\s*\n^ℹ cancelled (\d+)\s*\n^ℹ skipped (\d+)/m) : null;
  const validation = summary ? { tests: Number(summary[1]), passed: Number(summary[2]), failed: Number(summary[3]),
    cancelled: Number(summary[4]), skipped: Number(summary[5]) } : null;
  const healthy = !result.error && result.status === 0 && validation !== null && validation.failed === 0 && validation.cancelled === 0;
  return { startedAt, completedAt: new Date().toISOString(), scope: 'synthetic_isolated_memory_sqlite',
    healthy, checks: ['archive_authentication', 'backup_integrity', 'business_restore', 'account_retention', 'transaction_rollback'],
    validation, error: healthy ? null : 'RECOVERY_DRILL_FAILED' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = process.argv.length === 2 ? runRecoveryDrill() : { healthy: false, error: 'INVALID_ARGUMENTS' };
  console.log(JSON.stringify(report));
  process.exitCode = report.healthy ? 0 : 1;
}
