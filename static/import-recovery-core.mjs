/**
 * Local-only import/export validation and offline queue recovery helpers.
 * No network, credential, or storage access is performed by this module.
 */
const MAX_TEXT = 8 * 1024 * 1024;
const FORMAT_NAMES = Object.freeze(['clash-yaml', 'sing-box-json', 'base64-links', 'share-links', 'unknown']);

const asText = value => typeof value === 'string' ? value : '';
const nonEmpty = value => asText(value).trim().length > 0;

export function detectImportFormat(input) {
  const text = asText(input).trim();
  if (!text) return { format: 'unknown', confidence: 0, reason: 'empty' };
  if (text.length > MAX_TEXT) return { format: 'unknown', confidence: 0, reason: 'too-large' };
  const first = text.split(/\r?\n/, 1)[0].trim();
  if (/^(vmess|vless|trojan|ss|ssr|hysteria2|tuic):\/\//i.test(first)) {
    return { format: 'share-links', confidence: 0.98, reason: 'scheme' };
  }
  if (/^(?:[A-Za-z0-9+/]{20,}={0,2})$/.test(text.replace(/\s+/g, ''))) {
    return { format: 'base64-links', confidence: 0.9, reason: 'base64' };
  }
  if (/^[\[{]/.test(text)) {
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object') {
        const format = value.outbounds || value.inbounds ? 'sing-box-json' : 'unknown';
        return { format, confidence: format === 'unknown' ? 0.45 : 0.99, reason: 'json' };
      }
    } catch { return { format: 'sing-box-json', confidence: 0.45, reason: 'json-invalid' }; }
  }
  if (/^(proxies|proxy-groups|rules|mixed-port|port|socks-port):/m.test(text)) {
    return { format: 'clash-yaml', confidence: 0.98, reason: 'yaml-keys' };
  }
  const links = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (links.length && links.every(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line))) {
    return { format: 'share-links', confidence: 0.8, reason: 'link-list' };
  }
  return { format: 'unknown', confidence: 0.1, reason: 'no-signature' };
}

function issue(code, severity, message, line = null, field = null) {
  return { code, severity, message, ...(line === null ? {} : { line }), ...(field ? { field } : {}) };
}

export function validateImport(input, options = {}) {
  const text = asText(input);
  const detected = detectImportFormat(text);
  const issues = [];
  if (!nonEmpty(text)) issues.push(issue('empty', 'error', 'Import content is empty.'));
  if (text.length > MAX_TEXT) issues.push(issue('size-limit', 'error', `Import exceeds ${MAX_TEXT} UTF-16 units.`));
  if (detected.format === 'sing-box-json' && text.length <= MAX_TEXT) {
    try {
      const json = JSON.parse(text);
      if (!json || typeof json !== 'object' || Array.isArray(json)) issues.push(issue('json-root', 'error', 'JSON root must be an object.'));
      if (!Array.isArray(json.outbounds) && !Array.isArray(json.inbounds)) issues.push(issue('sing-box-shape', 'warning', 'No inbounds or outbounds array was found.'));
      if (Array.isArray(json.outbounds)) json.outbounds.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') issues.push(issue('outbound-entry', 'error', 'Outbound must be an object.', null, `outbounds[${index}]`));
        else if (!nonEmpty(entry.type)) issues.push(issue('outbound-type', 'error', 'Outbound type is required.', null, `outbounds[${index}].type`));
      });
    } catch (error) { issues.push(issue('json-parse', 'error', `Invalid JSON: ${error.message}`)); }
  }
  if (detected.format === 'clash-yaml') {
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/^\s*proxies\s*:\s*$/.test(line)) return;
      if (/^\s*[^:#]+:\s*$/.test(line) && !/^\s*(proxy-groups|rules|proxies)\s*:/.test(line)) {
        issues.push(issue('yaml-section', 'info', 'Section has no inline value; verify indentation.', index + 1));
      }
      if (/\t/.test(line)) issues.push(issue('yaml-tab', 'error', 'YAML indentation must use spaces.', index + 1));
    });
  }
  if (detected.format === 'share-links') {
    text.split(/\r?\n/).forEach((line, index) => {
      const value = line.trim();
      if (value && !/^(vmess|vless|trojan|ss|ssr|hysteria2|tuic):\/\//i.test(value)) issues.push(issue('unsupported-scheme', 'warning', 'Link scheme may not be supported.', index + 1));
    });
  }
  if (detected.format === 'unknown' && nonEmpty(text)) issues.push(issue('unknown-format', 'error', 'Format could not be identified locally.'));
  if (options.requireFormat && detected.format !== options.requireFormat) issues.push(issue('format-mismatch', 'error', `Expected ${options.requireFormat}, detected ${detected.format}.`));
  const errors = issues.filter(item => item.severity === 'error').length;
  const warnings = issues.filter(item => item.severity === 'warning').length;
  return { valid: errors === 0, format: detected.format, confidence: detected.confidence, issues, summary: { errors, warnings, infos: issues.length - errors - warnings } };
}

export function createValidationReport(input, options = {}) {
  const result = validateImport(input, options);
  return { generatedAt: new Date().toISOString(), format: result.format, confidence: result.confidence, valid: result.valid, summary: result.summary, issues: result.issues, requiresReview: result.summary.warnings > 0 || result.confidence < 0.8 };
}

export const CONFLICT_STRATEGIES = Object.freeze(['keep-local', 'keep-remote', 'merge', 'manual']);

export function resolveQueueConflict(local, remote, strategy = 'manual') {
  if (!CONFLICT_STRATEGIES.includes(strategy)) throw new Error(`Unknown conflict strategy: ${strategy}`);
  if (!local || !remote) return { status: 'no-conflict', record: local || remote || null };
  if (local.revision === remote.revision && JSON.stringify(local.payload) === JSON.stringify(remote.payload)) return { status: 'identical', record: local };
  if (strategy === 'keep-local') return { status: 'resolved-local', record: { ...local, conflict: null } };
  if (strategy === 'keep-remote') return { status: 'resolved-remote', record: { ...remote, conflict: null } };
  if (strategy === 'merge') {
    if (!local.payload || !remote.payload || typeof local.payload !== 'object' || typeof remote.payload !== 'object' || Array.isArray(local.payload) || Array.isArray(remote.payload)) return { status: 'manual-required', local, remote, reason: 'non-object-payload' };
    return { status: 'merged', record: { ...remote, payload: { ...remote.payload, ...local.payload }, revision: Math.max(local.revision || 0, remote.revision || 0) + 1, conflict: null } };
  }
  return { status: 'manual-required', local, remote, reason: 'strategy-manual' };
}

export class OfflineQueueRecovery {
  #records = new Map();
  #events = [];
  enqueue(record) {
    if (!record?.id || !nonEmpty(record.type)) throw new Error('Queue record requires id and type.');
    const existing = this.#records.get(record.id);
    if (existing && existing.status !== 'completed') return this.reconcile(record.id, record);
    const value = { ...record, revision: Number.isInteger(record.revision) ? record.revision : 0, status: 'pending', attempts: 0 };
    this.#records.set(record.id, value); this.#events.push({ type: 'enqueued', id: record.id }); return { status: 'queued', record: value };
  }
  reconcile(id, remote) {
    const local = this.#records.get(id);
    const result = resolveQueueConflict(local, remote, 'manual');
    if (result.status === 'identical') return result;
    if (result.status === 'manual-required') { local.status = 'conflict'; local.remote = remote; this.#events.push({ type: 'conflict', id }); }
    return result;
  }
  recover(id, strategy = 'manual') {
    const local = this.#records.get(id); if (!local) return { status: 'missing' };
    if (local.status !== 'conflict') return { status: 'not-conflicted', record: local };
    const result = resolveQueueConflict(local, local.remote, strategy);
    if (result.record) { this.#records.set(id, { ...result.record, status: result.status === 'manual-required' ? 'conflict' : 'pending', remote: undefined }); this.#events.push({ type: 'recovered', id, strategy, status: result.status }); }
    return result;
  }
  markAttempt(id, succeeded, error = null) {
    const record = this.#records.get(id); if (!record) return { status: 'missing' };
    record.attempts += 1; record.status = succeeded ? 'completed' : 'failed'; if (error) record.error = String(error); this.#events.push({ type: succeeded ? 'completed' : 'failed', id }); return { status: record.status, record: { ...record } };
  }
  snapshot() { return [...this.#records.values()].map(record => ({ ...record, remote: undefined })); }
  events() { return this.#events.map(event => ({ ...event })); }
  clearCompleted() { for (const [id, record] of this.#records) if (record.status === 'completed') this.#records.delete(id); }
}

export { FORMAT_NAMES, MAX_TEXT };

/** Return a bounded, display-safe report for status panels. */
export function summarizeValidation(report, limit = 20) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  return {
    valid: report?.valid === true,
    format: FORMAT_NAMES.includes(report?.format) ? report.format : 'unknown',
    confidence: Number.isFinite(report?.confidence) ? Math.max(0, Math.min(1, report.confidence)) : 0,
    summary: {
      errors: Math.max(0, Number(report?.summary?.errors) || 0),
      warnings: Math.max(0, Number(report?.summary?.warnings) || 0),
      infos: Math.max(0, Number(report?.summary?.infos) || 0),
    },
    issues: Array.isArray(report?.issues) ? report.issues.slice(0, safeLimit).map(item => ({
      code: String(item.code || 'unknown').slice(0, 64),
      severity: ['error', 'warning', 'info'].includes(item.severity) ? item.severity : 'info',
      message: String(item.message || '').slice(0, 240),
      ...(item.line == null ? {} : { line: Number(item.line) || 0 }),
      ...(item.field ? { field: String(item.field).slice(0, 120) } : {}),
    })) : [],
    truncated: Array.isArray(report?.issues) && report.issues.length > safeLimit,
  };
}

export function queueRecoverySummary(queue) {
  const records = typeof queue?.snapshot === 'function' ? queue.snapshot() : [];
  const counts = { pending: 0, conflict: 0, failed: 0, completed: 0 };
  for (const record of records) if (Object.hasOwn(counts, record.status)) counts[record.status] += 1;
  return { total: records.length, counts, requiresAction: counts.conflict + counts.failed > 0 };
}
