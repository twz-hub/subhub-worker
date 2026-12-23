import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildOpenApi, generatedFiles, parseApiReference } from '../scripts/generate-api-docs.mjs';

const reference = readFileSync(new URL('../docs/api-reference.md', import.meta.url), 'utf8');

test('OpenAPI generation reflects each canonical route and explicit route-specific request contracts', () => {
  const routes = parseApiReference(reference), document = buildOpenApi(reference);
  assert.equal(document.openapi, '3.1.0');
  assert.equal(Object.values(document.paths).reduce((sum, methods) => sum + Object.keys(methods).length, 0), routes.length);
  for (const route of routes) {
    const operation = document.paths[route.path][route.method];
    assert.equal(operation['x-subhub-access-class'], route.access);
    assert.ok(operation['x-subhub-api-aliases'].includes('/api/v1' + route.path.slice(4)));
    assert.deepEqual(operation.security, route.access === 'public' ? [] : [{ PanelSession: [] }]);
    const requiresRequestBody = route.method === 'post' && ['/api/subs/sync/circuit/repair', '/api/backups/protections',
      '/api/subs/sync', '/api/subs/sync/preview', '/api/subscriptions/signed-link/revoke-token'].includes(route.path);
    assert.equal(Object.hasOwn(operation, 'requestBody'), requiresRequestBody);
  }
  assert.equal(document.components.securitySchemes.PanelSession.name, '__Host-subhub_panel');
  const timeline = document.paths['/api/backups/recovery-drill/events'].get;
  assert.deepEqual(timeline.parameters.map(parameter => parameter.name), ['id', 'format']);
  assert.deepEqual(timeline.responses['404'], { description: 'Requested recovery drill does not exist.' });
  assert.deepEqual(timeline.responses['503'], { description: 'Recovery drill coordinator is unavailable or retained state is corrupt.' });
  assert.deepEqual(timeline['x-subhub-export-contract'].formats, ['json', 'ndjson', 'csv']);
  assert.ok(timeline['x-subhub-export-contract'].integrityHeaders.includes('X-Subhub-Recovery-Drill-Timeline-SHA256'));
  const recoveryDrill = document.paths['/api/backups/recovery-drill'].post;
  assert.match(reference, /expectedNextStep:<当前 nextStep>/);
  assert.deepEqual(recoveryDrill.responses['409'], {
    description: 'Expected recovery drill next-step cursor is stale or ahead; no additional step is run.',
  });
  const circuitRepair = document.paths['/api/subs/sync/circuit/repair'].post;
  assert.equal(circuitRepair.requestBody.required, true);
  assert.equal(circuitRepair.requestBody.content['application/json'].schema.oneOf.length, 2);
  assert.equal(circuitRepair.requestBody.content['application/json'].schema.oneOf[0].properties.action.const, 'preview');
  assert.equal(circuitRepair.requestBody.content['application/json'].schema.oneOf[1].properties.action.const, 'apply');
  const backupProtection = document.paths['/api/backups/protections'].post;
  assert.equal(backupProtection.requestBody.required, true);
  assert.equal(backupProtection.requestBody.content['application/json'].schema.oneOf.length, 2);
  assert.equal(backupProtection.requestBody.content['application/json'].schema.oneOf[0].properties.action.const, 'protect');
  assert.equal(backupProtection.requestBody.content['application/json'].schema.oneOf[1].properties.action.const, 'release');
  const sync = document.paths['/api/subs/sync'].post;
  assert.equal(sync.requestBody.content['application/json'].schema.oneOf.length, 2);
  assert.equal(sync.requestBody.content['application/json'].schema.oneOf[1].properties.expectedFingerprint.pattern, '^[a-f0-9]{64}$');
  const syncPreview = document.paths['/api/subs/sync/preview'].post;
  assert.deepEqual(syncPreview.requestBody.content['application/json'].schema.required, ['id', 'value']);
  assert.equal(syncPreview.requestBody.content['application/json'].schema.additionalProperties, false);
  const signedLinkRevocation = document.paths['/api/subscriptions/signed-link/revoke-token'].post;
  assert.equal(signedLinkRevocation.requestBody.content['application/json'].schema.oneOf.length, 2);
  assert.equal(signedLinkRevocation.requestBody.content['application/json'].schema.oneOf[0].properties.token.writeOnly, true);
  assert.equal(signedLinkRevocation.requestBody.content['application/json'].schema.oneOf[1].properties.expectedCount.maximum, 1024);
  assert.deepEqual(signedLinkRevocation.responses['409'], {
    description: 'Signed-link registry revision or active match count changed since preview; no links are revoked.',
  });
  assert.equal(signedLinkRevocation['x-subhub-signed-link-revocation-contract'].conflictWrites, 0);
  assert.deepEqual(signedLinkRevocation['x-subhub-signed-link-revocation-contract'].applyFields,
    ['changed', 'revoked', 'stateRevision', 'preview']);
});

test('generation is deterministic and generated summary discloses contract limitations', () => {
  const first = generatedFiles(reference), second = generatedFiles(reference);
  assert.deepEqual(first, second);
  assert.match(first.summary, /schemas are not inferred/i);
  assert.match(first.summary, /raw subscription\/export bodies/i);
});

test('route table edits and invalid access classifications are surfaced', () => {
  const changed = reference.replace('| GET | /api/version | admin |', '| GET | /api/version | public |');
  assert.throws(() => buildOpenApi(changed), /ACCESS_CLASS_MISMATCH/);
  assert.throws(() => parseApiReference(reference + '\n| GET | /api/version | admin | duplicated |'), /REFERENCE_INVALID/);
});
