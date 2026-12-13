import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('generated OpenAPI inventory includes forecast and pool planner with aliases', () => {
  const document = JSON.parse(read('docs/api-openapi.json'));
  assert.equal(document.openapi, '3.1.0');
  for (const [path, summary] of [
    ['/api/subs/forecast', '保留同步观测风险展望'],
    ['/api/nodes/pool-plan', '只读有界节点池批次规划'],
  ]) {
    const operation = document.paths[path]?.get;
    assert.ok(operation, path);
    assert.equal(operation.summary, summary);
    assert.deepEqual(operation.security, [{ PanelSession: [] }]);
    assert.deepEqual(operation['x-subhub-api-aliases'], ['/api/v1' + path.slice(4)]);
    assert.equal(Object.hasOwn(operation, 'requestBody'), false);
    assert.equal(Object.values(operation.responses).some(response => Object.hasOwn(response, 'content')), false);
  }
});

test('generated contract intentionally avoids invented request or response schemas', () => {
  const document = JSON.parse(read('docs/api-openapi.json'));
  assert.deepEqual(Object.keys(document.components.securitySchemes), ['PanelSession']);
  assert.equal(Object.hasOwn(document.components, 'schemas'), false);
  assert.match(document.info.description, /not inferred/);
  assert.equal(document['x-subhub-versioning'].aliasSharesAuthorizationAndRateLimits, true);
});
