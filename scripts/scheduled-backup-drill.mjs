import { open, readFile, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { runRecoveryDrill } from './backup-recovery-drill.mjs';

export function parseDrillArguments(args) {
  const options = { runs: 1, intervalSeconds: 86400, stateFile: null };
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const name = { '--runs': 'runs', '--interval-seconds': 'intervalSeconds', '--state-file': 'stateFile' }[args[index]];
    const value = args[index + 1];
    if (!name || seen.has(name) || typeof value !== 'string' || !value || value.startsWith('--')) throw new Error('INVALID_ARGUMENTS');
    if (name !== 'stateFile' && (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))) throw new Error('INVALID_ARGUMENTS');
    seen.add(name);
    options[name] = name === 'stateFile' ? resolve(value) : Number(value);
  }
  if (options.runs > 100 || options.intervalSeconds < 300 || options.intervalSeconds > 86400) throw new Error('INVALID_ARGUMENTS');
  return options;
}

async function notify(report, env, fetcher, options = {}) {
  if (env.SUBHUB_DRILL_WEBHOOK_ENABLED !== 'true') return 'disabled';
  let target;
  try {
    target = new URL(env.SUBHUB_DRILL_WEBHOOK_URL);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) return 'invalid_configuration';
  } catch { return 'invalid_configuration'; }
  const idempotencyKey = createHash('sha256').update(`${report.at}:${report.error || 'healthy'}`).digest('hex');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise(resolveDeadline => {
      timer = setTimeout(() => { controller.abort(); resolveDeadline({ result: 'failed', retry: true }); }, 10000);
    });
    let outcome;
    try {
      outcome = await Promise.race([Promise.resolve().then(async () => {
        const response = await fetcher(target, { method: 'POST', redirect: 'manual', credentials: 'omit',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(report), signal: controller.signal });
        if (response.body) void response.body.cancel().catch(() => {});
        return response.status >= 200 && response.status < 300 ? { result: 'sent', retry: false } :
          { result: 'failed', retry: response.status >= 500 };
      }).catch(() => ({ result: 'failed', retry: true })), deadline]);
    } finally { clearTimeout(timer); }
    if (outcome.result === 'sent') return { status: 'sent', attempts: attempt };
    if (!outcome.retry || attempt === 3) return { status: 'failed', attempts: attempt };
    await (options.delay ?? (milliseconds => new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds))))(100 * 2 ** (attempt - 1));
  }
  return { status: 'failed', attempts: 3 };
}

async function readScheduleState(path) {
  if (!path) return null;
  try {
    const text = await readFile(path, 'utf8');
    if (Buffer.byteLength(text) > 32768) throw new Error('invalid');
    const state = JSON.parse(text);
    if (!state || state.version !== 1 || !Number.isSafeInteger(state.nextRunAt) || state.nextRunAt < 0 ||
        !Number.isSafeInteger(state.completedRuns) || state.completedRuns < 0 || state.lastReport !== null &&
        !validScheduleReport(state.lastReport) || (state.completedRuns === 0) !== (state.lastReport === null) ||
        state.completedRuns === 0 && state.nextRunAt !== 0) throw new Error('invalid');
    return state;
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, nextRunAt: 0, completedRuns: 0, lastReport: null };
    throw new Error('DRILL_STATE_INVALID');
  }
}

function validScheduleReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || typeof report.healthy !== 'boolean') return false;
  const notifications = ['disabled', 'sent', 'failed', 'invalid_configuration'];
  if (Object.hasOwn(report, 'notification') && !notifications.includes(report.notification)) return false;
  const notificationFailed = ['failed', 'invalid_configuration'].includes(report.notification);
  if (report.healthy ? report.error !== null || notificationFailed :
      (typeof report.error !== 'string' || !report.error) && !notificationFailed) return false;
  if (!report.healthy) return true;
  const validation = report.validation;
  if (!validation || typeof validation !== 'object' || Array.isArray(validation) ||
      ['tests', 'passed', 'failed', 'cancelled', 'skipped'].some(key => !Number.isSafeInteger(validation[key]) || validation[key] < 0) ||
      validation.tests <= 0 || validation.tests !== validation.passed + validation.failed + validation.cancelled + validation.skipped ||
      Object.hasOwn(validation, 'todo') && validation.todo !== 0) return false;
  return validation.passed > 0 && validation.failed === 0 && validation.cancelled === 0 && validation.skipped === 0;
}

async function writeScheduleState(path, state) {
  if (!path) return;
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(state)); await handle.sync(); }
  finally { await handle.close(); }
  try { await rename(temporary, path); }
  catch (error) { try { await unlink(temporary); } catch {} throw error; }
}

async function acquireLock(path, token) {
  const content = JSON.stringify({ token, pid: process.pid, startedAt: Date.now() });
  for (let attempt = 0; attempt < 2; attempt++) {
    let handle;
    try {
      handle = await open(path, 'wx', 0o600);
      await handle.writeFile(content);
      return { handle, content };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (error?.code !== 'EEXIST' || attempt > 0) throw error;
      const reclaimPath = `${path}.reclaim`;
      const reclaimContent = JSON.stringify({ token: randomUUID(), pid: process.pid, startedAt: Date.now() });
      let reclaimHandle;
      try {
        reclaimHandle = await open(reclaimPath, 'wx', 0o600);
        await reclaimHandle.writeFile(reclaimContent);
      } catch (reclaimError) {
        if (reclaimHandle) await reclaimHandle.close().catch(() => {});
        if (reclaimError?.code === 'EEXIST') return null;
        throw reclaimError;
      }
      let reclaimed = false;
      try {
        const prior = await readFile(path, 'utf8');
        if (Buffer.byteLength(prior) > 1024) throw new Error('invalid');
        const owner = JSON.parse(prior);
        if (!owner || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== 'string' ||
            !Number.isSafeInteger(owner.startedAt) || owner.startedAt < 0) throw new Error('invalid');
        try { process.kill(owner.pid, 0); return null; }
        catch (probeError) {
          if (probeError?.code !== 'ESRCH') return null;
        }
        if (await readFile(path, 'utf8') === prior) {
          await unlink(path);
          reclaimed = true;
        }
      } catch { return null; }
      finally {
        await reclaimHandle.close().catch(() => {});
        try { if (await readFile(reclaimPath, 'utf8') === reclaimContent) await unlink(reclaimPath); }
        catch {}
      }
      if (!reclaimed) return null;
    }
  }
  return null;
}

export async function runScheduledBackupDrill(options = {}) {
  const env = options.env ?? process.env;
  const lockPath = options.lockPath ?? join(tmpdir(), 'subhub-synthetic-backup-drill.lock');
  const token = randomUUID();
  let lock;
  const report = { version: 1, runId: token, at: new Date().toISOString(), scope: 'synthetic_isolated_memory_sqlite',
    healthy: false, error: null, checks: [], validation: null, notification: 'disabled', notificationAttempts: 0 };
  try {
    lock = await acquireLock(lockPath, token);
    if (!lock) throw Object.assign(new Error('LOCK_HELD'), { code: 'EEXIST' });
  } catch (error) {
    report.error = error?.code === 'EEXIST' ? 'DRILL_ALREADY_RUNNING' : 'DRILL_LOCK_FAILED';
    return report;
  }
  try {
    try {
      const result = await (options.run ?? runRecoveryDrill)();
      report.healthy = result?.healthy === true;
      report.error = report.healthy ? null : 'RECOVERY_DRILL_FAILED';
      report.checks = Array.isArray(result?.checks) ? result.checks :
      ['archive_authentication', 'backup_integrity', 'business_restore', 'account_retention', 'transaction_rollback'];
      report.validation = result?.validation ?? null;
      if (report.healthy && !validScheduleReport(report)) {
        report.healthy = false;
        report.error = 'RECOVERY_DRILL_FAILED';
      }
    } catch { report.error = report.error ?? 'RECOVERY_DRILL_FAILED'; }
  } finally {
    try { await lock.handle.close(); } catch { report.healthy = false; report.error = 'DRILL_LOCK_CLEANUP_FAILED'; }
    try { if (await readFile(lockPath, 'utf8') === lock.content) await unlink(lockPath); }
    catch { report.healthy = false; report.error = 'DRILL_LOCK_CLEANUP_FAILED'; }
  }
  try {
    const notification = options.notify ? await options.notify(report) : await notify(report, env, options.fetch ?? fetch, options);
    report.notification = typeof notification === 'string' ? notification : notification.status;
    report.notificationAttempts = typeof notification === 'string' ? 0 : notification.attempts;
  } catch {
    report.notification = 'failed';
    report.notificationAttempts = 0;
  }
  if (['failed', 'invalid_configuration'].includes(report.notification)) report.healthy = false;
  return report;
}

export async function scheduledDrillMain(args, options = {}) {
  let config;
  try { config = parseDrillArguments(args); }
  catch { (options.emit ?? console.log)(JSON.stringify({ version: 1, healthy: false, error: 'INVALID_ARGUMENTS' })); return 1; }
  let failed = false;
  for (let index = 0; index < config.runs; index++) {
    let report;
    if (config.stateFile) {
      const scheduleLockPath = config.stateFile + '.schedule.lock';
      let lock;
      try { lock = await acquireLock(scheduleLockPath, randomUUID()); }
      catch { report = { version: 1, healthy: false, error: 'DRILL_SCHEDULE_LOCK_FAILED' }; }
      if (!report && !lock) report = { version: 1, healthy: false, error: 'DRILL_ALREADY_RUNNING' };
      if (lock) {
        let releaseFailed = false;
        try {
          let state;
          try { state = await readScheduleState(config.stateFile); }
          catch { report = { version: 1, healthy: false, error: 'DRILL_STATE_INVALID' }; }
          if (!report && state.nextRunAt > (options.now ?? Date.now())) {
            report = { version: 1, healthy: state.lastReport?.healthy === true, due: false,
              nextRunAt: state.nextRunAt, completedRuns: state.completedRuns, lastReport: state.lastReport };
          }
          if (!report) {
            report = await runScheduledBackupDrill(options);
            if (!['DRILL_ALREADY_RUNNING', 'DRILL_LOCK_FAILED'].includes(report.error)) {
              try {
                await writeScheduleState(config.stateFile, { version: 1, completedRuns: state.completedRuns + 1,
                  nextRunAt: (options.now ?? Date.now()) + config.intervalSeconds * 1000, lastReport: report });
              } catch { report.healthy = false; report.error = 'DRILL_STATE_WRITE_FAILED'; }
            }
          }
        } finally {
          try { await lock.handle.close(); } catch { releaseFailed = true; }
          try { if (await readFile(scheduleLockPath, 'utf8') === lock.content) await unlink(scheduleLockPath); }
          catch { releaseFailed = true; }
          if (releaseFailed) report.coordinationError = 'DRILL_SCHEDULE_LOCK_CLEANUP_FAILED';
        }
      }
    } else report = await runScheduledBackupDrill(options);
    (options.emit ?? console.log)(JSON.stringify(report));
    failed ||= !report.healthy || !!report.coordinationError;
    if (report.error === 'DRILL_STATE_INVALID' || report.due === false || report.coordinationError) break;
    if (index + 1 < config.runs) await (options.delay ?? delay)(config.intervalSeconds * 1000);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await scheduledDrillMain(process.argv.slice(2));
}
