import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildOpenApi, generatedFiles, parseApiReference } from '../scripts/generate-api-docs.mjs';

const reference = readFileSync(new URL('../docs/api-reference.md', import.meta.url), 'utf8');

test('OpenAPI generation reflects each canonical route without inventing schemas', () => {
  const routes = parseApiReference(reference), document = buildOpenApi(reference);
  assert.equal(document.openapi, '3.1.0');
  assert.equal(Object.values(document.paths).reduce((sum, methods) => sum + Object.keys(methods).length, 0), routes.length);
  for (const route of routes) {
    const operation = document.paths[route.path][route.method];
    assert.equal(operation['x-subhub-access-class'], route.access);
    assert.ok(operation['x-subhub-api-aliases'].includes('/api/v1' + route.path.slice(4)));
    assert.deepEqual(operation.security, route.access === 'public' ? [] : [{ PanelSession: [] }]);
    assert.equal(Object.hasOwn(operation, 'requestBody'), false);
  }
  assert.equal(document.components.securitySchemes.PanelSession.name, '__Host-subhub_panel');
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
