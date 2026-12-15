import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, configYAML, exportLinks, toSingboxConfig } from '../src/exporter';
import { validateExportText } from '../src/export-validation';
import type { NodeRecord } from '../src/types';

const detail = { type: 'trojan', server: 'edge.example.invalid', port: 443, password: 'private-password', tls: true,
  network: 'ws', sni: 'tls.example.invalid', 'ws-opts': { path: '/feed', headers: { Host: 'cdn.example.invalid' } } };
const node = (id: string, override: Record<string, unknown> = {}) => ({ id, name: id, detail: { ...detail, ...override },
  type: 'trojan', server: detail.server, port: detail.port, fingerprint: '', country: 'OTHER', status: 'unknown',
  latency_ms: null, fail_reason: null, last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false,
  node_group: '', clash_delay_ms: null, clash_delay_at: null, source: 'test', created: '' } as NodeRecord);

function rendered(format: 'clash' | 'mihomo' | 'singbox' | 'links' | 'base64', rows: NodeRecord[]) {
  if (format === 'clash' || format === 'mihomo') return configYAML(buildConfig(rows).config);
  if (format === 'singbox') return JSON.stringify(toSingboxConfig(rows).config);
  return exportLinks(rows, false, format === 'base64').text;
}

test('validates every export format against parser output and current connection identities', () => {
  const formats = ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const;
  for (const format of formats) {
    const source = node('one');
    const result = validateExportText(rendered(format, [source]), format, [source]);
    assert.equal(result.valid, true, format);
    assert.equal(result.nodeCount, 1, format);
    assert.equal(result.matchedCount, 1, format);
    assert.equal(result.missingCount, 0, format);
    assert.equal(result.unexpectedCount, 0, format);
    assert.equal(result.compatibility.unsupported, 0, format);
    assert.doesNotMatch(JSON.stringify(result), /private-password|edge\.example/);
  }
});

test('reports format mismatch and identity changes without returning node data', () => {
  const source = node('one');
  const text = rendered('links', [source]);
  const wrong = validateExportText(text, 'singbox', [source]);
  assert.equal(wrong.valid, false);
  assert.ok(wrong.issues.some(issue => issue.code === 'FORMAT_MISMATCH'));
  assert.equal(wrong.matchedCount, 1);
  const changed = validateExportText(rendered('links', [node('one', { server: 'other.example.invalid' })]), 'links', [source]);
  assert.equal(changed.valid, false);
  assert.ok(changed.issues.some(issue => issue.code === 'EXPECTED_MISSING'));
  assert.ok(changed.issues.some(issue => issue.code === 'UNEXPECTED_NODE'));
  assert.doesNotMatch(JSON.stringify(changed), /other\.example|edge\.example|private-password/);
});

test('keeps duplicate connections visible while validating expected multiplicity', () => {
  const first = node('one'), second = node('two');
  const result = validateExportText(rendered('links', [first, second]), 'links', [first, second]);
  assert.equal(result.valid, true);
  assert.equal(result.duplicateConnectionCount, 1);
  assert.deepEqual(result.issues.filter(issue => issue.code === 'DUPLICATE_CONNECTION'), [{ code: 'DUPLICATE_CONNECTION', count: 1 }]);
  const missing = validateExportText(rendered('links', [first]), 'links', [first, second]);
  assert.equal(missing.valid, false);
  assert.equal(missing.missingCount, 1);
  assert.equal(missing.unexpectedCount, 0);
});

test('rejects oversized, empty and malformed validation input before exposing parser details', () => {
  assert.throws(() => validateExportText('', 'links'), /导出正文为空/);
  assert.throws(() => validateExportText('x'.repeat(2 * 1024 * 1024 + 1), 'links'), /超过校验上限/);
  const malformed = validateExportText('not-a-link', 'links');
  assert.equal(malformed.valid, false);
  assert.ok(malformed.issues.some(issue => issue.code === 'PARSE_ERRORS'));
  assert.throws(() => validateExportText(rendered('links', [node('one')]), 'links', [{ id: 'bad/id', detail }]), /导出校验参数无效/);
});
