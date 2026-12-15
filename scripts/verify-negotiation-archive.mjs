import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';
import { API_JSON_LIMITS, scanJsonText } from '../src/json-structure.mjs';

const usage = 'node scripts/verify-negotiation-archive.mjs (--input FILE --sha256 HEX | --manifest FILE [--checkpoint FILE | --resume FILE [--restart-expired]] [--max-items N] [--progress-every N | --subscribe FILE ... [--progress-conflict union|fastest|slowest|reject]])';
const digestPattern = /^[a-f0-9]{64}$/i;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const checkpointLifetime = 24 * 60 * 60 * 1000;
const manifestLimits = { ...API_JSON_LIMITS, depth: 3, properties: 3, arrayItems: 320,
  rootKeys: new Set(['version', 'files', 'requireComplete']) };
const subscriptionEvents = ['started', 'progress', 'reverified', 'paused', 'cancelled', 'completed', 'failed'];
const subscriptionModes = ['batch', 'checkpoint', 'resume', 'restart_expired'];
const maxSubscriptions = 8;
const subscriptionLimits = { ...API_JSON_LIMITS, depth: 2, properties: 4, arrayItems: subscriptionEvents.length,
  rootKeys: new Set(['version', 'events', 'modes', 'progressEvery']) };

function readArchive(path, limit, strict = false) {
  const original = strict ? lstatSync(path) : null;
  if (original && (!original.isFile() || original.nlink !== 1)) throw new Error();
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (strict ? constants.O_NOFOLLOW : 0));
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > limit) throw new Error();
    if (original && (original.dev !== stat.dev || original.ino !== stat.ino || stat.nlink !== 1)) throw new Error();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const length = readSync(descriptor, bytes, offset, bytes.length - offset, null);
      if (!length) break;
      offset += length;
    }
    if (offset !== stat.size) throw new Error();
    return bytes.subarray(0, offset);
  } finally {
    closeSync(descriptor);
  }
}

function readManifest(path) {
  const bytes = readArchive(path, 128 * 1024, true);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  scanJsonText(text, manifestLimits);
  const manifest = JSON.parse(text);
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, token => token.startsWith('"') ? token : '');
  if (manifest?.version !== 1 || !Array.isArray(manifest.files) || !manifest.files.length ||
      manifest.requireComplete !== undefined && typeof manifest.requireComplete !== 'boolean' ||
      JSON.stringify(manifest) !== compact) throw new Error();
  return { ...manifest, digest: digest(bytes) };
}

function readSubscription(path, checkpoint) {
  if (checkpoint && checkpoint === realpathSync(path)) throw new Error();
  const bytes = readArchive(path, 4096, true);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  scanJsonText(text, subscriptionLimits);
  const { version, events, modes = subscriptionModes, progressEvery } = JSON.parse(text);
  const validSelection = (selected, allowed) => Array.isArray(selected) && selected.length > 0 &&
    new Set(selected).size === selected.length && selected.every(value => allowed.includes(value));
  if (version !== 1 || !validSelection(events, subscriptionEvents) || !validSelection(modes, subscriptionModes)) throw new Error();
  if (events.includes('progress')) {
    if (!Number.isInteger(progressEvery) || progressEvery < 1 || progressEvery > 320) throw new Error();
  } else if (progressEvery !== undefined) throw new Error();
  return { events, modes, progressEvery };
}

function mergeSubscriptions(options) {
  const stateFile = (options.checkpoint ?? options.resume)?.[0];
  const checkpoint = stateFile && existsSync(stateFile) ? realpathSync(stateFile) : null;
  const byMode = new Map(subscriptionModes.map(mode => [mode, { events: new Set(), intervals: new Set() }]));
  for (const file of options.subscribe) {
    const { events, modes, progressEvery } = readSubscription(resolve(file), checkpoint);
    for (const mode of modes) {
      const selected = byMode.get(mode);
      for (const event of events) selected.events.add(event);
      if (progressEvery) selected.intervals.add(progressEvery);
    }
  }
  const conflict = options['progress-conflict']?.[0] ?? 'union';
  for (const { intervals } of byMode.values()) {
    if (intervals.size < 2 || conflict === 'union') continue;
    if (conflict === 'reject') return null;
    const selected = conflict === 'fastest' ? Math.min(...intervals) : Math.max(...intervals);
    intervals.clear();
    intervals.add(selected);
  }
  return (mode, event, processed) => {
    const selected = byMode.get(mode);
    if (!selected.events.has(event)) return false;
    if (event !== 'progress') return true;
    for (const interval of selected.intervals) if (processed % interval === 0) return true;
    return false;
  };
}

function checkpointText(manifest, createdAt, checked) {
  const state = { version: 1, manifest: manifest.digest, createdAt, checked };
  return JSON.stringify({ ...state, checksum: digest(JSON.stringify(state)) });
}

function openCheckpoint(path, manifest, options) {
  const file = resolve((options.checkpoint ?? options.resume)[0]);
  if (realpathSync(dirname(file)) === realpathSync(dirname(path))) {
    const name = basename(file).toLowerCase();
    if (name === basename(path).toLowerCase() || manifest.files.some(item =>
      typeof item?.file === 'string' && item.file.toLowerCase() === name)) throw new Error();
  }
  const now = Date.now();
  if (options.checkpoint) {
    const text = checkpointText(manifest, now, '');
    writeFileSync(file, text, { flag: 'wx', mode: 0o600, flush: true });
    return { file, text, createdAt: now, checked: '' };
  }
  const text = readArchive(file, 1024, true).toString('utf8');
  const { createdAt, checked } = JSON.parse(text);
  if (!Number.isSafeInteger(createdAt) || createdAt < 0 || createdAt > now ||
      typeof checked !== 'string' || !/^[01]*$/.test(checked) || checked.length > manifest.files.length ||
      text !== checkpointText(manifest, createdAt, checked)) throw new Error();
  return { file, text, createdAt, checked };
}

function checkpointProblem(checkpoint, total, now = Date.now()) {
  if (!checkpoint) return;
  if (checkpoint.createdAt > now) return { ok: false, error: 'INVALID_OR_STALE_CHECKPOINT' };
  const expiresAt = checkpoint.createdAt + checkpointLifetime;
  if (now >= expiresAt) return { ok: false, error: 'CHECKPOINT_EXPIRED', expiresAt, total, completed: checkpoint.checked.length };
}

function replaceCheckpoint(checkpoint, manifest, createdAt, checked) {
  const { file } = checkpoint;
  const text = checkpointText(manifest, createdAt, checked);
  const temporary = join(dirname(file), `.checkpoint-${randomUUID()}`);
  const descriptor = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(descriptor, text, { flush: true });
    } finally {
      closeSync(descriptor);
    }
    if (readArchive(file, 1024, true).toString('utf8') !== checkpoint.text) throw new Error();
    const problem = checkpointProblem({ createdAt, checked: checkpoint.checked }, manifest.files.length);
    if (problem) return problem;
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  Object.assign(checkpoint, { text, createdAt, checked });
}

function persistItem(checkpoint, manifest, index, ok) {
  const { checked, createdAt } = checkpoint;
  const updated = checked.slice(0, index) + (ok ? '1' : '0') + checked.slice(index + 1);
  if (updated === checked) return checkpointProblem(checkpoint, manifest.files.length);
  return replaceCheckpoint(checkpoint, manifest, createdAt, updated);
}

function validItem(item, seen) {
  if (!item || Object.keys(item).length !== 2 || typeof item.file !== 'string' || typeof item.sha256 !== 'string' ||
      !digestPattern.test(item.sha256) || !/^[a-z0-9][a-z0-9._-]{0,119}\.(?:json|ndjson)$/i.test(item.file) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(item.file) || seen.has(item.file.toLowerCase())) return false;
  seen.add(item.file.toLowerCase());
  return true;
}

function readMetadata(bytes) {
  const newline = bytes.indexOf(10);
  return JSON.parse(bytes.toString('utf8', 0, newline < 0 ? bytes.length : newline));
}

function pageLink(page, previous, last) {
  const { before, ...filters } = page.filters;
  const selection = JSON.stringify(filters);
  if (previous && previous.selection !== selection) return { error: 'FILTER_MISMATCH' };
  if (previous && page.generatedAt < previous.generatedAt) return { error: 'EXPORT_TIME_REVERSED' };
  if (before !== (previous?.nextBefore ?? null) || previous && !page.count) return { error: 'CURSOR_MISMATCH' };
  if (last && page.nextBefore !== null) return { error: 'MISSING_NEXT_PAGE' };
  if (!last && page.nextBefore === null) return { error: 'UNEXPECTED_LAST_PAGE' };
  return { selection, generatedAt: page.generatedAt, nextBefore: page.nextBefore };
}

function batchProgress(options, subscribed) {
  const interval = Number(options['progress-every']?.[0]);
  if (!subscribed && !interval) return;
  let mode = options.resume ? 'resume' : options.checkpoint ? 'checkpoint' : 'batch';
  let total = null;
  let checkpoint;
  let previouslyChecked = 0;
  let enabled = true;
  const counts = { processed: 0, reused: 0, reverified: 0, failed: 0 };
  process.stderr.on('error', () => { enabled = false; });
  function notify(event, reason) {
    if (!enabled || subscribed && !subscribed(mode, event, counts.processed)) return;
    const message = { event, mode, total, ...counts, saved: checkpoint?.checked.length ?? null, reason };
    try {
      process.stderr.write(JSON.stringify(message) + '\n');
    } catch {
      enabled = false;
    }
  }
  return {
    manifest(size) { total = size; },
    checkpoint(state) {
      checkpoint = state;
      previouslyChecked = state.checked.length;
    },
    start(restarted) {
      if (restarted) mode = 'restart_expired';
      notify('started');
    },
    item(ok, reused, verified) {
      const reverified = verified && counts.processed < previouslyChecked;
      if (reverified) counts.reverified++;
      if (!ok) counts.failed++;
      counts.reused = reused;
      counts.processed++;
      if (subscribed && reverified) notify('reverified', ok ? undefined : 'ITEM_VERIFICATION_FAILED');
      if (counts.processed < total && (subscribed || counts.processed % interval === 0)) notify('progress');
    },
    finish(result) {
      if (result.ok) return notify('completed');
      const event = result.error === 'BATCH_PAUSED' ? 'paused' : result.error === 'BATCH_CANCELLED' ? 'cancelled' : 'failed';
      notify(event, result.error ?? result.continuity?.error ?? 'BATCH_VERIFICATION_FAILED');
    },
  };
}

async function verifyBatch(path, verifier, options, cancellation, progress) {
  let manifest;
  try {
    manifest = readManifest(path);
  } catch {
    return { ok: false, error: 'INVALID_OR_UNREADABLE_MANIFEST' };
  }
  progress?.manifest(manifest.files.length);
  let checkpoint;
  if (options.checkpoint || options.resume) {
    try {
      checkpoint = openCheckpoint(path, manifest, options);
      progress?.checkpoint(checkpoint);
    } catch {
      return { ok: false, error: options.resume ? 'INVALID_OR_STALE_CHECKPOINT' : 'CHECKPOINT_CREATE_FAILED' };
    }
  }
  const now = Date.now();
  const problem = checkpointProblem(checkpoint, manifest.files.length, now);
  if (problem) {
    if (problem.error !== 'CHECKPOINT_EXPIRED' || !options['restart-expired']) return problem;
    try {
      const failure = replaceCheckpoint(checkpoint, manifest, now, '');
      if (failure) return failure;
    } catch {
      return { ok: false, error: 'CHECKPOINT_WRITE_FAILED' };
    }
  }
  progress?.start(Boolean(problem));
  const result = await verifyItems(path, manifest, verifier, options, cancellation, checkpoint, progress);
  return problem ? { ...result, restartedExpired: true } : result;
}

async function verifyItems(path, manifest, verifier, options, cancellation, checkpoint, progress) {
  const stopAt = (checkpoint?.checked.length ?? 0) + Number(options['max-items']?.[0] ?? manifest.files.length);
  const seen = new Set([basename(path).toLowerCase()]);
  const items = [];
  let reused = 0;
  let previous;
  let continuity = manifest.requireComplete ? { ok: true } : null;
  for (const [index, item] of manifest.files.entries()) {
    await setImmediate();
    const problem = checkpointProblem(checkpoint, manifest.files.length);
    if (problem) return problem;
    if (cancellation.signal || index === stopAt) {
      return { ok: false, error: cancellation.signal ? 'BATCH_CANCELLED' : 'BATCH_PAUSED', signal: cancellation.signal,
        total: manifest.files.length, completed: checkpoint?.checked.length ?? items.length };
    }
    const itemNumber = index + 1;
    let result;
    let verified = false;
    if (!validItem(item, seen)) {
      result = { ok: false, error: 'INVALID_MANIFEST_ITEM' };
    } else {
      let bytes;
      try {
        bytes = readArchive(join(dirname(path), item.file), verifier.ARCHIVE_DOWNLOAD_MAX_BYTES, true);
        let page;
        if (checkpoint?.checked[index] === '1' && digest(bytes) === item.sha256.toLowerCase()) {
          page = readMetadata(bytes);
          if (!Number.isSafeInteger(page.count) || page.count < 0 || page.count > 320 ||
              !Number.isSafeInteger(page.generatedAt) || page.generatedAt > Date.now()) throw new Error();
          result = { ok: true, format: bytes.includes(10) ? 'ndjson' : 'json', checksumMatches: true,
            integrity: { ok: true, entries: page.count, hasNextPage: page.nextBefore !== null } };
          reused++;
        } else {
          verified = true;
          const check = await verifier.verifyNegotiationArchive(bytes, item.sha256);
          result = { ok: check.ok, format: check.format, checksumMatches: check.checksum.matches, integrity: check.integrity };
        }
        if (result.ok && continuity?.ok) {
          previous = pageLink(page ?? readMetadata(bytes), previous, itemNumber === manifest.files.length);
          if (previous.error) continuity = { ok: false, itemNumber, error: previous.error };
        }
      } catch {
        result = { ok: false, error: bytes ? 'VERIFICATION_FAILED' : 'UNREADABLE_OR_OVERSIZED_ARCHIVE' };
      }
    }
    if (!result.ok && continuity?.ok) continuity = { ok: false, itemNumber, error: 'UNVERIFIED_PAGE' };
    items.push({ itemNumber, ...result });
    if (checkpoint) {
      try {
        const failure = persistItem(checkpoint, manifest, index, result.ok);
        if (failure) return failure;
      } catch {
        return { ok: false, error: 'CHECKPOINT_WRITE_FAILED', itemNumber };
      }
    }
    progress?.item(result.ok, reused, verified);
  }
  const problem = checkpointProblem(checkpoint, manifest.files.length);
  if (problem) return problem;
  const passed = items.filter(item => item.ok).length;
  const ok = passed === items.length && continuity?.ok !== false;
  const error = items.some(item => item.error) ? 'BATCH_ITEM_ERROR' : undefined;
  return { ok, error, total: items.length, passed, failed: items.length - passed, continuity, items,
    ...(checkpoint && { reused }) };
}

async function verify(args) {
  let options;
  try {
    const flags = { type: 'string', multiple: true };
    options = parseArgs({ args, options: { input: flags, sha256: flags, manifest: flags, subscribe: flags,
      checkpoint: flags, resume: flags, 'max-items': flags, 'progress-every': flags, 'progress-conflict': flags,
      'restart-expired': { type: 'boolean', multiple: true } } }).values;
    for (const [name, values] of Object.entries(options)) {
      if (values.some(value => !value)) throw new Error();
      if (name === 'subscribe') {
        if (values.length > maxSubscriptions || new Set(values.map(file => resolve(file))).size !== values.length) throw new Error();
      } else if (values.length !== 1) throw new Error();
    }
    if (options['restart-expired'] && !options.resume) throw new Error();
    const limit = options['max-items']?.[0];
    const interval = options['progress-every']?.[0];
    const conflict = options['progress-conflict']?.[0];
    if (conflict && (!(options.subscribe?.length >= 2) || !['union', 'fastest', 'slowest', 'reject'].includes(conflict))) throw new Error();
    const validCount = value => /^[1-9]\d{0,2}$/.test(value) && Number(value) <= 320;
    if (options.checkpoint && options.resume || (options.checkpoint || options.resume) && !options.manifest ||
        limit && (!(options.checkpoint || options.resume) || !validCount(limit)) ||
        options.subscribe && (!options.manifest || interval) ||
        interval && (!options.manifest || !validCount(interval))) throw new Error();
    if (options.manifest) {
      if (options.input || options.sha256) throw new Error();
    } else if (!options.input || !options.sha256 || !digestPattern.test(options.sha256[0])) throw new Error();
  } catch {
    return { ok: false, error: 'INVALID_ARGUMENTS', usage };
  }
  let subscribed;
  if (options.subscribe) {
    try {
      subscribed = mergeSubscriptions(options);
      if (!subscribed) return { ok: false, error: 'SUBSCRIPTION_INTERVAL_CONFLICT' };
    } catch {
      return { ok: false, error: 'INVALID_OR_UNREADABLE_SUBSCRIPTION' };
    }
  }
  const cancellation = {};
  if (options.manifest) {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => cancellation.signal ??= signal);
  }
  const verifier = await tsImport('../src/verify-negotiation-archive.ts', import.meta.url);
  if (options.manifest) {
    const progress = batchProgress(options, subscribed);
    const result = await verifyBatch(resolve(options.manifest[0]), verifier, options, cancellation, progress).catch(verificationFailed);
    progress?.finish(result);
    return result;
  }
  let bytes;
  try {
    bytes = readArchive(options.input[0], verifier.ARCHIVE_DOWNLOAD_MAX_BYTES);
  } catch {
    return { ok: false, error: 'UNREADABLE_OR_OVERSIZED_ARCHIVE' };
  }
  return verifier.verifyNegotiationArchive(bytes, options.sha256[0]);
}

const verificationFailed = () => ({ ok: false, error: 'VERIFICATION_FAILED' });
const report = await verify(process.argv.slice(2)).catch(verificationFailed);
console.log(JSON.stringify(report));
const interrupted = { BATCH_CANCELLED: report.signal === 'SIGINT' ? 130 : 143, BATCH_PAUSED: 3 };
process.exitCode = interrupted[report.error] ?? (report.ok ? 0 : report.error ? 2 : 1);
