import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const referencePath = resolve(root, 'docs/api-reference.md');
const openApiPath = resolve(root, 'docs/api-openapi.json');
const summaryPath = resolve(root, 'docs/api-generated.md');
const publicPaths = new Set(['/api/panel/status', '/api/me', '/api/login', '/api/setup', '/api/register']);
const sessionPaths = new Set(['/api/logout', '/api/me/password', '/api/me/sessions/revoke-all', '/api/me/sessions', '/api/me/sessions/revoke']);
const userRoutes = new Set(['GET /api/my/subscription', 'POST /api/my/subscription/request', 'GET /api/my/overview',
  'GET /api/my/nodes', 'GET /api/my/subscription/check', 'POST /api/my/subscription/rotate',
  'GET /api/audit/export-templates/execute']);

export function parseApiReference(markdown) {
  const routes = [];
  for (const match of markdown.matchAll(/^\| (GET|POST) \| (\/api\/[^ |]+) \| (public|session|user|admin) \| ([^|]+) \|$/gm)) {
    const [, method, path, access, rawSummary] = match;
    routes.push({ method: method.toLowerCase(), path, access, summary: rawSummary.trim() });
  }
  if (!routes.length || new Set(routes.map(route => route.method + ' ' + route.path)).size !== routes.length) {
    throw new Error('API_REFERENCE_INVALID');
  }
  for (const route of routes) {
    const inferred = publicPaths.has(route.path) ? 'public' : sessionPaths.has(route.path) ? 'session'
      : userRoutes.has(route.method.toUpperCase() + ' ' + route.path) ? 'user' : 'admin';
    if (inferred !== route.access) throw new Error('API_ACCESS_CLASS_MISMATCH');
  }
  return routes.sort((left, right) => left.path.localeCompare(right.path) || left.method.localeCompare(right.method));
}

export function buildOpenApi(markdown) {
  const routes = parseApiReference(markdown);
  const paths = {};
  for (const route of routes) {
    const operation = {
      operationId: route.method + route.path.split('/').map(part => part.replace(/[^a-zA-Z0-9]/g, ' ')).filter(Boolean).map(part =>
        part.split(/\s+/).map(word => word ? word[0].toUpperCase() + word.slice(1) : '').join('')).join(''),
      summary: route.summary,
      security: route.access === 'public' ? [] : [{ PanelSession: [] }],
      responses: {
        '200': { description: 'Success; route-specific JSON or non-JSON response as documented.' },
        '400': { description: 'Invalid request where applicable.' },
        '401': { description: 'Authentication required where applicable.' },
        '403': { description: 'Insufficient role or request rejected where applicable.' },
        ...(route.method === 'post' && route.path === '/api/health/alerts/inbox/actions'
          ? { '404': { description: 'Health alert incident does not exist.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/health/alerts/inbox/actions'
          ? { '409': { description: 'Inbox or incident revision conflict.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/backups/recovery-drill'
          ? { '404': { description: 'Requested recovery drill does not exist.' },
            '409': { description: 'Recovery drill history cursor has expired.' },
            '503': { description: 'Recovery drill index or retained state is corrupt; no partial list is returned.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/subs/sync/staged/history'
          ? { '409': { description: 'Staged sync history cursor is no longer retained; restart at the newest page.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/subs/sync/staged/history/export'
          ? { '409': { description: 'Staged sync history cursor is no longer retained or is outside the selected source; restart at the newest page.' } } : {}),
        ...(route.method === 'get' && (route.path === '/api/subs/sync/history' || route.path === '/api/subs/sync/history/export')
          ? { '409': { description: 'Subscription sync history cursor is no longer retained or does not match the selected filters.' },
            '503': { description: 'Subscription sync history is corrupt or over capacity; retained state is preserved and not overwritten.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/subscription-requests/history'
          ? { '409': { description: 'History cursor is expired or does not match the selected user/event filters.' },
            '503': { description: 'The retained subscription access ledger is corrupt or over capacity; it is not overwritten.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/backups/recovery-drill/events'
          ? { '404': { description: 'Requested recovery drill does not exist.' },
            '503': { description: 'Recovery drill coordinator is unavailable or retained state is corrupt.' } } : {}),
        ...(route.path.startsWith('/api/subs/sync/staged')
          ? { '503': { description: 'Staged sync job or history state is corrupt; it is preserved and not overwritten.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/health/alerts/inbox/export'
          ? { '503': { description: 'Health alert inbox coordinator is unavailable or retained state is corrupt; no partial export is returned.' } } : {}),
        ...(route.method === 'get' && (route.path === '/api/health/alerts/inbox/audit' || route.path === '/api/health/alerts/inbox/audit/export')
          ? { '409': { description: 'Health alert inbox audit cursor belongs to an older revision; no partial result is returned.' },
            '503': { description: 'Health alert inbox audit coordinator is unavailable or retained state is corrupt; no partial result is returned.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/health/alerts/inbox/integrity'
          ? { '503': { description: 'Health alert inbox integrity is invalid or the coordinator/state is unavailable; no state is repaired.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/backups/recovery-drill'
          ? { '409': { description: 'Expected recovery drill next-step cursor is stale or ahead; no additional step is run.' },
            '503': { description: 'Recovery drill coordinator is unavailable or retained state is corrupt; no partial state is written.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/subs/sync/circuit/repair'
          ? { '404': { description: 'The subscription source does not exist.' },
            '409': { description: 'The repair preview is stale, the circuit is already healthy, or the state changed; no reset is applied.' },
            '503': { description: 'The circuit value is too damaged to safely fingerprint, or the coordinator is unavailable.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/subs/sync/preview'
          ? { '404': { description: 'The selected subscription source does not exist.' },
            '503': { description: 'The source membership or bounded current inventory is damaged or unavailable; no plan is returned.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/subs/sync'
          ? { '409': { description: 'The source, input, current inventory, ownership, or effective sync policy changed since the supplied preview fingerprint; no business writes are applied.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/subscriptions/signed-link/revoke-token'
          ? { '409': { description: 'Signed-link registry revision or active match count changed since preview; no links are revoked.' },
            '503': { description: 'Signed-link coordinator is unavailable or retained state is corrupt; corrupt state is not overwritten.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/backups/restore'
          ? { '409': { description: 'Stored backup target changed since preview; no restore writes were applied.' } } : {}),
        ...(route.method === 'get' && route.path === '/api/backups/protections'
          ? { '503': { description: 'Protection state is corrupt, or an active protection no longer matches its verified backup.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/backups/protections'
          ? { '404': { description: 'The selected stored backup does not exist.' },
            '409': { description: 'The protection revision is stale, the active protection limit is reached, or the backup is legacy without a stored content digest.' },
            '503': { description: 'Protection state is corrupt or backup integrity cannot be verified; no protection is applied.' } } : {}),
        ...(route.method === 'post' && route.path === '/api/backups/compare/evidence/apply'
          ? { '409': { description: 'Evidence revision, fingerprint, or verified recovery point changed since preview; no evidence was appended.' } } : {}),
        ...(route.path === '/api/backups/compare/evidence/verify'
          ? { '503': { description: 'Integrity verifier coordinator is unavailable.' } } : {}),
        ...(route.path.startsWith('/api/backups/compare/evidence') && route.path !== '/api/backups/compare/evidence/verify' &&
          !(route.method === 'post' && route.path === '/api/backups/compare/evidence/attestation/verify')
          ? { '503': { description: 'Evidence state is corrupt or over its configured capacity; it is not overwritten.' } } : {}),
        '429': { description: 'Rate limited where applicable; may include Retry-After.' },
        '500': { description: 'Service error; public response does not expose internal error codes consistently.' },
      },
      ...(route.method === 'post' && route.path === '/api/subs/sync/circuit/repair' ? {
        requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['action', 'sourceId'],
            properties: { action: { const: 'preview' }, sourceId: { type: 'string', pattern: '^[\\w-]{1,128}$' } } },
          { type: 'object', additionalProperties: false, required: ['action', 'sourceId', 'confirmed', 'expectedStateSha256'],
            properties: { action: { const: 'apply' }, sourceId: { type: 'string', pattern: '^[\\w-]{1,128}$' },
              confirmed: { const: true }, expectedStateSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } } },
        ] } } } },
        'x-subhub-circuit-repair-contract': {
          previewStates: ['missing', 'closed', 'open', 'half_open', 'half_open_ready', 'corrupt'],
          resetOnlyWhen: 'current value is corrupt and its SHA-256 still matches the preview',
          corruptionBehavior: 'no remote request, checkpoint mutation, or implicit reset',
          successStatus: ['missing', 'closed', 'open', 'half_open', 'half_open_ready', 'corrupt'],
          maximumFingerprintBytes: 131072,
          fingerprintBinding: 'sourceId + serialized persisted state',
          audit: { action: 'POST /api/subs/sync/circuit/repair', fields: ['action', 'status'] },
          redaction: 'preview returns no raw persisted circuit fields beyond valid fixed counters and times',
        },
      } : {}),
      ...(route.method === 'post' && route.path === '/api/subscriptions/signed-link/revoke-token' ? {
        requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['action', 'token'],
            properties: { action: { const: 'preview' }, token: { type: 'string', format: 'password', writeOnly: true,
              pattern: '^(?:uk-[a-f0-9]{48}|sk-[\\w-]{16,128})$' } } },
          { type: 'object', additionalProperties: false,
            required: ['action', 'token', 'confirmed', 'expectedRevision', 'expectedCount'],
            properties: { action: { const: 'apply' }, token: { type: 'string', format: 'password', writeOnly: true,
              pattern: '^(?:uk-[a-f0-9]{48}|sk-[\\w-]{16,128})$' }, confirmed: { const: true },
              expectedRevision: { type: 'integer', minimum: 0 }, expectedCount: { type: 'integer', minimum: 0, maximum: 1024 } } },
        ] } } } },
        'x-subhub-signed-link-revocation-contract': {
          phases: ['preview', 'apply'],
          previewFields: ['version', 'scope', 'stateRevision', 'activeCount', 'byTarget', 'earliestExpiresAt',
            'latestExpiresAt', 'unattributedLegacyActiveCount'],
          applyFields: ['changed', 'revoked', 'stateRevision', 'preview'],
          compareAndSwap: ['global state revision', 'currently active matching count'],
          conflictStatus: 409,
          conflictWrites: 0,
          maxActiveEntries: 1024,
          persistedVersion: 2,
          legacyVersion: 1,
          tokenBinding: 'SHA-256 of the original bearer token; raw token is not persisted or returned',
          legacyBehavior: 'v1 nonce/expiry links remain valid but are un-attributed and cannot be selected by token',
          corruptionBehavior: 'deny signed wrappers, return 503 to management, and preserve corrupt storage',
          audit: { action: 'POST /api/subscriptions/signed-link/revoke-token', fields: ['action', 'status'] },
        },
      } : {}),
      ...(route.method === 'post' && route.path === '/api/subs/sync/preview' ? {
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', additionalProperties: false, required: ['id', 'value'],
          properties: { id: { type: 'string', pattern: '^[\\w-]{1,128}$' }, value: { type: 'string' },
            subscription_userinfo: { type: 'string' } },
        } } } },
        'x-subhub-source-sync-preview-contract': {
          responseFields: ['version', 'scope', 'generatedAt', 'sourceId', 'action', 'dryRun', 'mutationsPerformed',
            'kind', 'expectedFingerprint', 'summary', 'preflight', 'added', 'removed', 'renamed', 'retained', 'linked', 'unlinked', 'conflicts'],
          actions: ['apply', 'unchanged', 'retain-last-good'],
          diffList: { fields: ['total', 'items', 'truncated'], maximumItems: 100 },
          fingerprint: { algorithm: 'SHA-256', binding: ['source state', 'input body and traffic-header digests',
            'current node inventory and relevant source memberships', 'effective preflight and merge policies'],
            signed: false, authorizationToken: false },
          boundedInventory: { maxNodes: 5000, maxSources: 100, maxMembershipBytes: 131072 },
          redaction: 'never includes provider URL, feed body, node connection details, credentials, or raw traffic headers',
          audit: { action: 'POST /api/subs/sync/preview', fields: ['action', 'status'], includesAdmissionRateLimit: true },
          quota: { sourceMutationWindowMs: 60000, sourceMutationAdmissions: 20, apiCategory: 'heavy' },
        },
      } : {}),
      ...(route.method === 'post' && route.path === '/api/subs/sync' ? {
        requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['id'],
            properties: { id: { type: 'string', pattern: '^[\\w-]{1,128}$' } } },
          { type: 'object', additionalProperties: false, required: ['id', 'value'],
            properties: { id: { type: 'string', pattern: '^[\\w-]{1,128}$' }, value: { type: 'string' },
              subscription_userinfo: { type: 'string' }, expectedFingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$' } } },
        ] } } } },
        'x-subhub-source-sync-apply-contract': {
          previewRoute: 'POST /api/subs/sync/preview',
          optionalConfirmationField: 'expectedFingerprint',
          stalePreviewStatus: 409,
          stalePreviewWrites: 0,
          legacyApplyWithoutFingerprint: true,
          fingerprintIsSignedOrAuthorizing: false,
        },
      } : {}),
      ...(route.method === 'post' && route.path === '/api/backups/protections' ? {
        requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [
          { type: 'object', additionalProperties: false,
            required: ['action', 'confirmed', 'expectedStateRevision', 'expectedRevision', 'name', 'expiresInDays'],
            properties: { action: { const: 'protect' }, confirmed: { const: true },
              expectedStateRevision: { type: 'integer', minimum: 0 }, expectedRevision: { type: 'integer', minimum: 0 },
              name: { type: 'string', pattern: '^subhub-[\\w-]{1,128}\\.json$' },
              expiresInDays: { type: 'integer', minimum: 1, maximum: 90 } } },
          { type: 'object', additionalProperties: false,
            required: ['action', 'confirmed', 'expectedStateRevision', 'expectedRevision', 'name'],
            properties: { action: { const: 'release' }, confirmed: { const: true },
              expectedStateRevision: { type: 'integer', minimum: 0 }, expectedRevision: { type: 'integer', minimum: 0 },
              name: { type: 'string', pattern: '^subhub-[\\w-]{1,128}\\.json$' } } },
        ] } } } },
      } : {}),
      'x-subhub-access-class': route.access,
      'x-subhub-api-aliases': ['/api/v1' + route.path.slice(4)],
      ...(route.method === 'get' && route.path === '/api/backups/recovery-drill/events' ? {
        parameters: [
          { name: 'id', in: 'query', required: true, schema: { type: 'string', format: 'uuid' }, description: 'Retained recovery drill identifier.' },
          { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'drillId', 'currentPhase', 'completeness', 'eventCount'],
          eventFields: ['sequence', 'at', 'action', 'phase', 'stepId', 'rollbackPoint'],
          formats: ['json', 'ndjson', 'csv'],
          completeness: ['complete', 'partial'],
          integrityHeaders: ['X-Subhub-Recovery-Drill-Timeline-SHA256', 'X-Subhub-Recovery-Drill-Timeline-Bytes'],
          contentDisposition: 'attachment',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/subs/sync/staged/history' ? {
        parameters: [
          { name: 'beforeId', in: 'query', required: false, schema: { type: 'string', pattern: '^[a-f0-9]{16}$' },
            description: 'Optional descending cursor from the previous page; an evicted cursor returns 409.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 32, default: 20 } },
        ],
        'x-subhub-history-contract': {
          fields: ['version', 'partial', 'entries', 'nextBeforeId'],
          entryFields: ['id', 'sourceId', 'phase', 'createdAt', 'finishedAt', 'expiresAt', 'processed', 'total', 'error', 'result'],
          terminalPhases: ['complete', 'failed', 'cancelled'],
          maxRetainedEntries: 32,
          redaction: 'no source URL, body, node data, traffic header, or credentials',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/subs/sync/staged/history/export' ? {
        parameters: [
          { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
          { name: 'beforeId', in: 'query', required: false, schema: { type: 'string', pattern: '^[a-f0-9]{16}$' },
            description: 'Optional descending cursor from the previous page; an evicted or source-mismatched cursor returns 409.' },
          { name: 'sourceId', in: 'query', required: false, schema: { type: 'string', pattern: '^[\\w-]{1,128}$' },
            description: 'Optional source filter applied before the exclusive cursor.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 32, default: 20 } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'generatedAt', 'partial', 'total', 'filters', 'nextBeforeId'],
          entryFields: ['id', 'sourceId', 'phase', 'createdAt', 'finishedAt', 'expiresAt', 'processed', 'total', 'error', 'result'],
          formats: ['json', 'ndjson', 'csv'],
          ndjsonRecordTypes: ['summary', 'history'],
          csv: { encoding: 'UTF-8', lineEnding: 'CRLF', fixedColumns: true },
          integrityHeaders: ['X-Subhub-Staged-Sync-History-SHA256', 'X-Subhub-Staged-Sync-History-Bytes',
            'X-Subhub-Staged-Sync-History-Partial', 'X-Subhub-Staged-Sync-History-Total'],
          contentDisposition: 'attachment',
          redaction: 'fixed terminal summary only; no body, nodes, source URL, traffic header, credentials, or checkpoint hashes',
          maxEntries: 32,
          maxBytes: 131072,
          quota: { category: 'recovery', windowMs: 60000, perOwnerRequests: 30, globalRequests: 120, aliasesShareBucket: true },
          audit: { action: 'GET /api/subs/sync/staged/history/export', fields: ['action', 'status'],
            includesAdmissionRateLimit: true, excludes: ['query', 'responseBody', 'credentials'] },
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/subs/sync/history' ? {
        parameters: [
          { name: 'sourceId', in: 'query', required: false, schema: { type: 'string', pattern: '^[\\w-]{1,128}$' } },
          { name: 'outcome', in: 'query', required: false,
            schema: { type: 'string', enum: ['changed', 'unchanged', 'parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed'] } },
          { name: 'from', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 8640000000000000 },
            description: 'Inclusive UTC Unix timestamp in milliseconds.' },
          { name: 'through', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 8640000000000000 },
            description: 'Inclusive UTC Unix timestamp in milliseconds.' },
          { name: 'beforeId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 },
            description: 'Exclusive descending sequence cursor from the previous page; stale or filter-mismatched cursors return 409.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 64, default: 32 } },
        ],
        'x-subhub-history-contract': {
          fields: ['version', 'scope', 'generatedAt', 'sequence', 'partial', 'coverage', 'total', 'filters', 'entries', 'nextBeforeId'],
          entryFields: ['id', 'sourceId', 'outcome', 'at', 'counts'],
          outcomes: ['changed', 'unchanged', 'parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed'],
          maxRetainedEvents: 256,
          maxBytes: 98304,
          maxPage: 64,
          coverage: ['legacy_observations_not_reconstructed', 'since_history_enabled'],
          includes: ['ordinary manual sync', 'automatic sync', 'staged sync finalization'],
          redaction: 'fixed source ID, outcome, timestamp, and optional numeric change counts; excludes body, source URL, traffic headers, node details, and credentials',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/subs/sync/history/export' ? {
        parameters: [
          { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
          { name: 'sourceId', in: 'query', required: false, schema: { type: 'string', pattern: '^[\\w-]{1,128}$' } },
          { name: 'outcome', in: 'query', required: false,
            schema: { type: 'string', enum: ['changed', 'unchanged', 'parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed'] } },
          { name: 'from', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 8640000000000000 } },
          { name: 'through', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 8640000000000000 } },
          { name: 'beforeId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 64, default: 32 } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'generatedAt', 'sequence', 'partial', 'coverage', 'total', 'filters', 'nextBeforeId'],
          entryFields: ['id', 'sourceId', 'outcome', 'at', 'counts'],
          formats: ['json', 'ndjson', 'csv'],
          ndjsonRecordTypes: ['summary', 'sync'],
          csv: { encoding: 'UTF-8', lineEnding: 'CRLF', fixedColumns: true, formulaInjectionProtected: true },
          integrityHeaders: ['X-Subhub-Source-Sync-History-SHA256', 'X-Subhub-Source-Sync-History-Bytes',
            'X-Subhub-Source-Sync-History-Partial', 'X-Subhub-Source-Sync-History-Total'],
          maxEntries: 64,
          maxBytes: 98304,
          quota: { category: 'recovery', windowMs: 60000, perOwnerRequests: 30, globalRequests: 120, aliasesShareBucket: true },
          audit: { action: 'GET /api/subs/sync/history/export', fields: ['action', 'status'],
            includesAdmissionRateLimit: true, excludes: ['query', 'responseBody', 'credentials'] },
          redaction: 'no source URL, subscription body, traffic header, node details, token, password, or error text',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/subscription-requests/history' ? {
        parameters: [
          { name: 'userId', in: 'query', required: false, schema: { type: 'string', pattern: '^[\\w-]{1,128}$' } },
          { name: 'event', in: 'query', required: false,
            schema: { type: 'string', enum: ['requested', 'reapplied', 'approved', 'rejected', 'disabled', 'rotated'] } },
          { name: 'beforeRevision', in: 'query', required: false, schema: { type: 'integer', minimum: 1 },
            description: 'Exclusive descending cursor from the previous page; expired or filter-mismatched cursors return 409.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          { name: 'format', in: 'query', required: false,
            schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
        ],
        'x-subhub-access-history-contract': {
          fields: ['version', 'scope', 'generatedAt', 'sequence', 'partial', 'coverage', 'total', 'filters', 'entries', 'nextBeforeRevision'],
          entryFields: ['revision', 'userId', 'event', 'previousStatus', 'status', 'actorId', 'actorRole', 'at'],
          eventCodes: ['requested', 'reapplied', 'approved', 'rejected', 'disabled', 'rotated'],
          formats: ['json', 'ndjson', 'csv'],
          ndjsonRecordTypes: ['summary', 'event'],
          csv: { encoding: 'UTF-8', lineEnding: 'CRLF', fixedColumns: true },
          integrityHeaders: ['X-Subhub-Subscription-Access-History-SHA256', 'X-Subhub-Subscription-Access-History-Bytes',
            'X-Subhub-Subscription-Access-History-Sequence', 'X-Subhub-Subscription-Access-History-Partial'],
          maxRetainedEvents: 256,
          maxBytes: 131072,
          maxPage: 100,
          coverage: 'since_ledger_migration',
          redaction: 'opaque IDs and fixed transition metadata only; excludes notes, usernames, and subscription tokens',
          atomicTransitions: ['request', 'reapply', 'approve', 'reject', 'disable', 'rotate'],
          quota: { category: 'heavy', windowMs: 60000, perOwnerRequests: 20, globalRequests: 100, aliasesShareBucket: true },
          audit: { action: 'GET /api/subscription-requests/history', fields: ['action', 'status'],
            includesAdmissionRateLimit: true, excludes: ['query', 'responseBody', 'notes', 'tokens'] },
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/audit/coverage' ? {
        'x-subhub-audit-coverage-contract': {
          fields: ['version', 'scope', 'generatedAt', 'totalActions', 'mutationActions', 'readActions', 'guarantees', 'actions'],
          actionFields: ['action', 'method', 'kind', 'records', 'payload'],
          kinds: ['read', 'mutation'],
          records: 'admin_session_only',
          payload: 'fixed_action_status_only',
          guarantees: ['statusRecordedOnSuccessAndFailure', 'queryAndRequestBodyExcluded', 'aliasesShareCanonicalAction',
            'rateLimitDenialsCanBeRecorded'],
          maxEntries: 200,
          redaction: 'fixed route metadata only; no query, body, account, credential, or response content',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/health/alerts/inbox/export' ? {
        parameters: [
          { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
          { name: 'beforeId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: 'Optional descending incident cursor.' },
          { name: 'code', in: 'query', required: false, schema: { type: 'string', enum: ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH', 'HEALTH_SUCCESS_RATE_DECLINING'] } },
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['open', 'acknowledged', 'snoozed', 'recovered', 'resolved', 'policy_changed'] } },
          { name: 'from', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive firstSeenAt UTC millisecond timestamp.' },
          { name: 'through', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive firstSeenAt UTC millisecond timestamp.' },
          { name: 'lastSeenFrom', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive lastSeenAt UTC millisecond timestamp.' },
          { name: 'lastSeenThrough', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive lastSeenAt UTC millisecond timestamp.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 100 } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'generatedAt', 'revision', 'sequence', 'partial', 'total', 'filters', 'nextBefore'],
          incidentFields: ['id', 'revision', 'code', 'severity', 'status', 'firstSeenAt', 'lastSeenAt', 'occurrences',
            'matchedNodes', 'acknowledgedAt', 'snoozedUntil', 'recoveredAt', 'resolvedAt', 'policyChangedAt',
            'policyChangeCount', 'policyChangeReasons', 'audit'],
          formats: ['json', 'ndjson', 'csv'],
          auditFields: ['action', 'at', 'actor'],
          integrityHeaders: ['X-Subhub-Health-Alert-Inbox-SHA256', 'X-Subhub-Health-Alert-Inbox-Bytes',
            'X-Subhub-Health-Alert-Inbox-Sequence', 'X-Subhub-Health-Alert-Inbox-Revision'],
          contentDisposition: 'attachment',
          redaction: 'fixed alert code/status/timestamps/counts and bounded audit actions; no rule IDs or private payloads',
        },
      } : {}),
      ...(route.method === 'get' && (route.path === '/api/health/alerts/inbox/audit' || route.path === '/api/health/alerts/inbox/audit/export') ? {
        parameters: [
          ...(route.path.endsWith('/export') ? [{ name: 'format', in: 'query', required: false,
            schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } }] : []),
          { name: 'before', in: 'query', required: false, schema: { type: 'string', pattern: '^(?:0|[1-9]\\d{0,15}):(?:0|[1-9]\\d{0,15}):[1-9]\\d{0,15}:(?:[1-9]|1[0-2])$' },
            description: 'Optional descending revision-bound audit cursor (revision:at:id:auditIndex); stale revisions return 409.' },
          { name: 'incidentId', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
          { name: 'action', in: 'query', required: false, schema: { type: 'string', enum: ['opened', 'acknowledged', 'snoozed', 'recovered', 'resolved', 'reopened', 'policy_changed'] } },
          { name: 'actor', in: 'query', required: false, schema: { type: 'string', enum: ['admin', 'system'] } },
          { name: 'from', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive audit UTC millisecond timestamp.' },
          { name: 'through', in: 'query', required: false, schema: { type: 'string', format: 'date-time' }, description: 'Inclusive audit UTC millisecond timestamp.' },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: route.path.endsWith('/export') ? 100 : 50 } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'generatedAt', 'revision', 'sequence', 'partial', 'total', 'filters', 'nextBefore'],
          auditFields: ['cursor', 'id', 'code', 'action', 'actor', 'at', 'status', 'revision', 'auditIndex'],
          formats: route.path.endsWith('/export') ? ['json', 'ndjson', 'csv'] : ['json'],
          integrityHeaders: route.path.endsWith('/export') ? ['X-Subhub-Health-Alert-Inbox-Audit-SHA256',
            'X-Subhub-Health-Alert-Inbox-Audit-Bytes', 'X-Subhub-Health-Alert-Inbox-Audit-Sequence',
            'X-Subhub-Health-Alert-Inbox-Audit-Revision'] : [],
          redaction: 'fixed incident code/status/action/actor/timestamps and bounded revisions; no rule IDs or private payloads',
        },
      } : {}),
      ...(route.method === 'get' && route.path === '/api/health/alerts/inbox/integrity' ? {
        parameters: [
          { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['json', 'ndjson', 'csv'], default: 'json' } },
        ],
        'x-subhub-export-contract': {
          summaryFields: ['version', 'scope', 'generatedAt', 'integrity', 'partial', 'revision', 'sequence',
            'retainedIncidents', 'retainedAuditEvents', 'reasons', 'checks'],
          formats: ['json', 'ndjson', 'csv'],
          integrityHeaders: ['X-Subhub-Health-Alert-Inbox-Integrity-SHA256', 'X-Subhub-Health-Alert-Inbox-Integrity-Bytes',
            'X-Subhub-Health-Alert-Inbox-Integrity'],
          contentDisposition: 'attachment',
          redaction: 'fixed integrity reasons, counts, sequence and boolean checks; no rule IDs or private payloads',
        },
      } : {}),
      'x-subhub-response-contract': 'JSON responses usually use {ok:true,...} or {ok:false,error}; some downloads and subscription/export bodies are non-JSON. See docs/api-reference.md.',
    };
    paths[route.path] ??= {};
    paths[route.path][route.method] = operation;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'SubHub Worker API', version: '1.0.0', description: 'Generated from the canonical route/access table. Request and response schemas are intentionally not inferred.' },
    paths,
    components: { securitySchemes: { PanelSession: { type: 'apiKey', in: 'cookie', name: '__Host-subhub_panel', description: 'Signed panel session cookie. Role authorization remains route-specific.' } } },
    'x-subhub-contract-source': 'docs/api-reference.md',
    'x-subhub-versioning': { canonicalPrefix: '/api', aliasPrefix: '/api/v1', responseHeader: 'X-Subhub-API-Version', aliasSharesAuthorizationAndRateLimits: true },
  };
}

export function buildGeneratedSummary(document) {
  const count = Object.values(document.paths).reduce((total, methods) => total + Object.keys(methods).length, 0);
  return `# Generated API contract\n\nThis file is generated by \`npm run api:docs\`. Do not edit manually. The OpenAPI document is [api-openapi.json](api-openapi.json).\n\n- OpenAPI version: \`${document.openapi}\`\n- Canonical operations: ${count}\n- Source: [api-reference.md](api-reference.md)\n- Version alias: \`/api/v1/*\` shares canonical authorization, body handling, and rate limits.\n- Request/response schemas are not inferred; inspect route-specific contracts and tests before relying on payload details.\n- Some operations return downloads or raw subscription/export bodies instead of the usual JSON envelope.\n`;
}

export function generatedFiles(markdown) {
  const document = buildOpenApi(markdown);
  return { openApi: JSON.stringify(document, null, 2) + '\n', summary: buildGeneratedSummary(document) };
}

function main(args) {
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node scripts/generate-api-docs.mjs [--check]');
  const files = generatedFiles(readFileSync(referencePath, 'utf8'));
  if (check) {
    if (readFileSync(openApiPath, 'utf8') !== files.openApi || readFileSync(summaryPath, 'utf8') !== files.summary) {
      console.error('Generated API docs are stale. Run npm run api:docs.');
      return 1;
    }
  } else {
    writeFileSync(openApiPath, files.openApi);
    writeFileSync(summaryPath, files.summary);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
