import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';
import { API_JSON_LIMITS, scanJsonText } from '../src/json-structure.mjs';

const usage = 'node scripts/verify-negotiation-archive.mjs (--input FILE --sha256 HEX | --manifest FILE)';
const digestPattern = /^[a-f0-9]{64}$/i;
const manifestLimits = { ...API_JSON_LIMITS, depth: 3, properties: 3, arrayItems: 320,
  rootKeys: new Set(['version', 'files', 'requireComplete']) };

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
  return manifest;
}

function validItem(item, seen) {
  if (!item || Object.keys(item).length !== 2 || typeof item.file !== 'string' || typeof item.sha256 !== 'string' ||
      !digestPattern.test(item.sha256) || !/^[a-z0-9][a-z0-9._-]{0,119}\.(?:json|ndjson)$/i.test(item.file) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(item.file) || seen.has(item.file.toLowerCase())) return false;
  seen.add(item.file.toLowerCase());
  return true;
}

function pageLink(bytes, previous, last) {
  const newline = bytes.indexOf(10);
  const page = JSON.parse(bytes.toString('utf8', 0, newline < 0 ? bytes.length : newline));
  const { before, ...filters } = page.filters;
  const selection = JSON.stringify(filters);
  if (previous && previous.selection !== selection) return { error: 'FILTER_MISMATCH' };
  if (previous && page.generatedAt < previous.generatedAt) return { error: 'EXPORT_TIME_REVERSED' };
  if (before !== (previous?.nextBefore ?? null) || previous && !page.count) return { error: 'CURSOR_MISMATCH' };
  if (last && page.nextBefore !== null) return { error: 'MISSING_NEXT_PAGE' };
  if (!last && page.nextBefore === null) return { error: 'UNEXPECTED_LAST_PAGE' };
  return { selection, generatedAt: page.generatedAt, nextBefore: page.nextBefore };
}

async function verifyBatch(path, verifier) {
  let manifest;
  try {
    manifest = readManifest(path);
  } catch {
    return { ok: false, error: 'INVALID_OR_UNREADABLE_MANIFEST' };
  }
  const seen = new Set([basename(path).toLowerCase()]);
  const items = [];
  let previous;
  let continuity = manifest.requireComplete ? { ok: true } : null;
  for (const [index, item] of manifest.files.entries()) {
    const itemNumber = index + 1;
    let result;
    if (!validItem(item, seen)) {
      result = { ok: false, error: 'INVALID_MANIFEST_ITEM' };
    } else {
      let bytes;
      try {
        bytes = readArchive(join(dirname(path), item.file), verifier.ARCHIVE_DOWNLOAD_MAX_BYTES, true);
        const verified = await verifier.verifyNegotiationArchive(bytes, item.sha256);
        result = { ok: verified.ok, format: verified.format, checksumMatches: verified.checksum.matches, integrity: verified.integrity };
        if (verified.ok && continuity?.ok) {
          previous = pageLink(bytes, previous, itemNumber === manifest.files.length);
          if (previous.error) continuity = { ok: false, itemNumber, error: previous.error };
        }
      } catch {
        result = { ok: false, error: bytes ? 'VERIFICATION_FAILED' : 'UNREADABLE_OR_OVERSIZED_ARCHIVE' };
      }
    }
    if (!result.ok && continuity?.ok) continuity = { ok: false, itemNumber, error: 'UNVERIFIED_PAGE' };
    items.push({ itemNumber, ...result });
  }
  const passed = items.filter(item => item.ok).length;
  const ok = passed === items.length && continuity?.ok !== false;
  const error = items.some(item => item.error) ? 'BATCH_ITEM_ERROR' : undefined;
  return { ok, error, total: items.length, passed, failed: items.length - passed, continuity, items };
}

async function verify(args) {
  let options;
  try {
    const flags = { type: 'string', multiple: true };
    options = parseArgs({ args, options: { input: flags, sha256: flags, manifest: flags } }).values;
    if (options.manifest) {
      if (options.manifest.length !== 1 || !options.manifest[0] || options.input || options.sha256) throw new Error();
    } else if (options.input?.length !== 1 || !options.input[0] || options.sha256?.length !== 1 ||
        !digestPattern.test(options.sha256[0])) throw new Error();
  } catch {
    return { ok: false, error: 'INVALID_ARGUMENTS', usage };
  }
  const verifier = await tsImport('../src/verify-negotiation-archive.ts', import.meta.url);
  if (options.manifest) return verifyBatch(resolve(options.manifest[0]), verifier);
  let bytes;
  try {
    bytes = readArchive(options.input[0], verifier.ARCHIVE_DOWNLOAD_MAX_BYTES);
  } catch {
    return { ok: false, error: 'UNREADABLE_OR_OVERSIZED_ARCHIVE' };
  }
  return verifier.verifyNegotiationArchive(bytes, options.sha256[0]);
}

const report = await verify(process.argv.slice(2)).catch(() => ({ ok: false, error: 'VERIFICATION_FAILED' }));
console.log(JSON.stringify(report));
process.exitCode = report.ok ? 0 : report.error ? 2 : 1;
