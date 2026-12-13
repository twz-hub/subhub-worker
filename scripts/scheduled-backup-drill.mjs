import { open, readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { runRecoveryDrill } from './backup-recovery-drill.mjs';

export function parseDrillArguments(args) {
  const options = { runs: 1, intervalSeconds: 86400 };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const name = { '--runs': 'runs', '--interval-seconds': 'intervalSeconds' }[args[index]];
    const value = args[index + 1];
    if (!name || seen.has(name) || !/^[1-9]\d*$/.test(value || '') || !Number.isSafeInteger(Number(value))) throw new Error('INVALID_ARGUMENTS');
    seen.add(name);
    options[name] = Number(value);
  }
  if (options.runs > 100 || options.intervalSeconds < 300 || options.intervalSeconds > 86400) throw new Error('INVALID_ARGUMENTS');
  return options;
}

async function notify(report, env, fetcher) {
  if (env.SUBHUB_DRILL_WEBHOOK_ENABLED !== 'true') return 'disabled';
  let target;
  try {
    target = new URL(env.SUBHUB_DRILL_WEBHOOK_URL);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) return 'invalid_configuration';
  } catch { return 'invalid_configuration'; }
  const controller = new AbortController();
  let timer;
  const deadline = new Promise(resolveDeadline => {
    timer = setTimeout(() => { controller.abort(); resolveDeadline('failed'); }, 10000);
  });
  try {
    return await Promise.race([Promise.resolve().then(async () => {
      const response = await fetcher(target, { method: 'POST', redirect: 'manual', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report), signal: controller.signal });
      if (response.body) void response.body.cancel().catch(() => {});
      return response.status >= 200 && response.status < 300 ? 'sent' : 'failed';
    }).catch(() => 'failed'), deadline]);
  } finally { clearTimeout(timer); }
}

export async function runScheduledBackupDrill(options = {}) {
  const env = options.env ?? process.env;
  const lockPath = options.lockPath ?? join(tmpdir(), 'subhub-synthetic-backup-drill.lock');
  const token = randomUUID();
  let lock;
  const report = { version: 1, at: new Date().toISOString(), scope: 'synthetic_isolated_memory_sqlite',
    healthy: false, error: null, checks: [], notification: 'disabled' };
  try {
    lock = await open(lockPath, 'wx', 0o600);
    await lock.writeFile(token);
  } catch (error) {
    if (lock) await lock.close();
    report.error = error?.code === 'EEXIST' ? 'DRILL_ALREADY_RUNNING' : 'DRILL_LOCK_FAILED';
    return report;
  }
  try {
    const result = await (options.run ?? runRecoveryDrill)();
    report.healthy = result?.healthy === true;
    report.error = report.healthy ? null : 'RECOVERY_DRILL_FAILED';
    report.checks = ['archive_authentication', 'backup_integrity', 'business_restore', 'account_retention', 'transaction_rollback'];
  } catch { report.error = 'RECOVERY_DRILL_FAILED'; }
  finally {
    await lock.close();
    try { if (await readFile(lockPath, 'utf8') === token) await unlink(lockPath); }
    catch { report.healthy = false; report.error = 'DRILL_LOCK_CLEANUP_FAILED'; }
  }
  report.notification = await notify(report, env, options.fetch ?? fetch);
  if (['failed', 'invalid_configuration'].includes(report.notification)) report.healthy = false;
  return report;
}

export async function scheduledDrillMain(args, options = {}) {
  let config;
  try { config = parseDrillArguments(args); }
  catch { (options.emit ?? console.log)(JSON.stringify({ version: 1, healthy: false, error: 'INVALID_ARGUMENTS' })); return 1; }
  let failed = false;
  for (let index = 0; index < config.runs; index++) {
    const report = await runScheduledBackupDrill(options);
    (options.emit ?? console.log)(JSON.stringify(report));
    failed ||= !report.healthy;
    if (index + 1 < config.runs) await (options.delay ?? delay)(config.intervalSeconds * 1000);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await scheduledDrillMain(process.argv.slice(2));
}
