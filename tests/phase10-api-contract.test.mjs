import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('phase ten backend contracts document stable routes and bounded scopes', () => {
  const source = read('src/api.ts');
  const contract = read('docs/phase10-api-contract.md');
  for (const route of [
    'GET /api/subs/sla',
    'GET /api/nodes/tag-rules',
    'POST /api/nodes/tag-rules',
    'GET /api/nodes/tag-rules/preview',
    'GET /api/export/manifest',
  ]) {
    assert.ok(source.includes("'" + route + "':"), route);
    assert.ok(contract.includes(route), route);
  }
  for (const phrase of ['unknown', 'disabled', 'nextCursor', 'ETag', 'node IDs and opaque', 'no external network']) {
    assert.ok(contract.includes(phrase), phrase);
  }
  assert.match(read('src/node-tag-rules.ts'), /tagsPerNode: 16/);
  assert.match(read('src/export-incremental.ts'), /nodes: 5000/);
});

test('configuration comparison and audit alerts expose summaries without policy payloads', () => {
  const contract = read('docs/phase10-api-contract.md');
  for (const phrase of ['GET /api/config/compare', 'GET /api/audit/alerts', 'POST /api/audit/alerts/policy',
    'changedPolicies', 'Suppression state', 'never returns policy values', 'never returns identities']) {
    assert.ok(contract.includes(phrase), phrase);
  }
  assert.match(read('src/config-snapshot-diff.ts'), /changedPolicies/);
  assert.match(read('src/audit-alerts.ts'), /REPEATED_ADMIN_FAILURES/);
});
