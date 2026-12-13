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
  return { startedAt, completedAt: new Date().toISOString(), scope: 'synthetic_isolated_memory_sqlite',
    healthy: !result.error && result.status === 0, checks: ['archive_authentication', 'backup_integrity', 'business_restore', 'account_retention', 'transaction_rollback'],
    error: result.error || result.status !== 0 ? 'RECOVERY_DRILL_FAILED' : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = process.argv.length === 2 ? runRecoveryDrill() : { healthy: false, error: 'INVALID_ARGUMENTS' };
  console.log(JSON.stringify(report));
  process.exitCode = report.healthy ? 0 : 1;
}
