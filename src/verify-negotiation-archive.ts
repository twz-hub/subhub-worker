import { NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES, NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES,
  NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS, negotiationAuditArchivePage } from './export-negotiation-audit';
import { API_JSON_LIMITS, scanJsonText } from './json-structure.mjs';

export const ARCHIVE_DOWNLOAD_MAX_BYTES = NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES + 16 * NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES + 1024;
const limits = { ...API_JSON_LIMITS, depth: 5, properties: 20, arrayItems: NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES };
type ArchiveFormat = 'json' | 'ndjson';
type Fields = Record<string, unknown>;

class IntegrityError extends Error {
  constructor(code: string, readonly entryNumber: number | null = null) { super(code); }
}

function fields(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseRecord(text: string, type?: 'metadata' | 'entry', position?: number) {
  let value: unknown;
  try {
    scanJsonText(text, limits);
    value = JSON.parse(text);
  } catch {
    throw new IntegrityError('INVALID_JSON', position);
  }
  if (!fields(value) || value.type !== type || JSON.stringify(value) !== text) {
    throw new IntegrityError('INVALID_RECORD', position);
  }
  if (!type) return value;
  if (Object.keys(value)[0] !== 'type') throw new IntegrityError('INVALID_RECORD', position);
  delete value.type;
  return value;
}

function readPage(text: string, format: ArchiveFormat) {
  if (format === 'json') {
    const { entries, ...manifest } = parseRecord(text);
    if (!Array.isArray(entries)) throw new IntegrityError('MISSING_ENTRIES');
    return { manifest, entries };
  }
  if (!text.endsWith('\n')) throw new IntegrityError('TRUNCATED_NDJSON');
  const lines = text.slice(0, -1).split('\n', NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES + 2);
  if (lines.length > NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES + 1) throw new IntegrityError('TOO_MANY_ENTRIES');
  return { manifest: parseRecord(lines[0], 'metadata'),
    entries: lines.slice(1).map((line, index) => parseRecord(line, 'entry', index + 1)) };
}

function archivePage(filters: Fields, entries: unknown[], generatedAt: number) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === null || key === 'limit' && value === NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES) continue;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new IntegrityError('INVALID_FILTERS');
    }
    query.set(key, String(value));
  }
  try {
    return negotiationAuditArchivePage({ version: 1, entries: [], archive: entries }, query, generatedAt);
  } catch {
    throw new IntegrityError('INVALID_FILTERS');
  }
}

function checkPage(text: string, format: ArchiveFormat, nowMs: number) {
  const { manifest, entries } = readPage(text, format);
  const { generatedAt, count, filters, nextBefore } = manifest;
  if (typeof generatedAt !== 'number' || !Number.isSafeInteger(generatedAt) || generatedAt < 0 || generatedAt > nowMs || !fields(filters)) {
    throw new IntegrityError('INVALID_MANIFEST');
  }
  const { entries: normalized, ...expected } = archivePage(filters, entries, generatedAt);
  if (count !== entries.length || entries.length > expected.filters.limit) throw new IntegrityError('COUNT_MISMATCH');
  const ids = new Set<number>();
  let previous = expected.filters.before ?? Infinity;
  for (const [index, entry] of entries.entries()) {
    if (!fields(entry) || typeof entry.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id < 1) {
      throw new IntegrityError('INVALID_ENTRY', index + 1);
    }
    if (ids.has(entry.id)) throw new IntegrityError('DUPLICATE_ID', index + 1);
    if (entry.id >= previous) throw new IntegrityError('INVALID_ORDER', index + 1);
    ids.add(entry.id);
    previous = entry.id;
    if (typeof entry.at !== 'number' || typeof entry.archivedAt !== 'number' || entry.archivedAt < entry.at ||
        entry.archivedAt > generatedAt || entry.at <= generatedAt - NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS) {
      throw new IntegrityError('INVALID_ENTRY_TIME', index + 1);
    }
  }
  if (nextBefore !== null && (nextBefore !== previous || previous <= 1 || count !== expected.filters.limit ||
      count === NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES)) throw new IntegrityError('INVALID_CURSOR');
  if (JSON.stringify(manifest) !== JSON.stringify({ ...expected, nextBefore, count })) throw new IntegrityError('INVALID_MANIFEST');
  const byId = new Map(normalized.map(entry => [entry.id, entry]));
  const mismatch = entries.findIndex(entry => JSON.stringify(entry) !== JSON.stringify(byId.get(entry.id)));
  if (mismatch >= 0) throw new IntegrityError('ENTRY_OR_FILTER_MISMATCH', mismatch + 1);
  return { entries: entries.length, hasNextPage: nextBefore !== null };
}

export async function verifyNegotiationArchive(input: Uint8Array, expectedSha256: string, nowMs = Date.now()) {
  if (input.byteLength > ARCHIVE_DOWNLOAD_MAX_BYTES) throw new Error('ARCHIVE_TOO_LARGE');
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error('INVALID_SHA256');
  const bytes = new Uint8Array(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const checksum = { sha256, matches: sha256 === expectedSha256.toLowerCase() };
  const format: ArchiveFormat = bytes.includes(10) ? 'ndjson' : 'json';
  const report = { bytes: bytes.byteLength, format, checksum };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ...report, ok: false, integrity: { ok: false, error: 'INVALID_UTF8', entryNumber: null } };
  }
  try {
    const page = checkPage(text, format, nowMs);
    return { ...report, ok: checksum.matches, integrity: { ok: true, ...page } };
  } catch (error) {
    if (!(error instanceof IntegrityError)) throw error;
    return { ...report, ok: false, integrity: { ok: false, error: error.message, entryNumber: error.entryNumber } };
  }
}
