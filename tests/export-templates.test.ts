import assert from 'node:assert/strict';
import test from 'node:test';
import { applyExportTemplate, normalizeExportTemplatePolicy, validateExportTemplatePolicy } from '../src/export-templates';
import { exportLinks } from '../src/exporter';
import { parseURI } from '../src/parser';

const defaults = { version: 1, enabled: false, target: 'links', includeCountries: [], includeProtocols: [], namePrefix: '' };
const node = (id: string, country: string, type: string) => ({ id, name: id, country, type, detail: { type, server: 'example.test', port: 443 }, pinned: true } as any);

test('template defaults preserve node data/order and target mismatch ignores filtering', () => {
  const nodes = [node('a', 'US', 'vless'), node('b', 'JP', 'hysteria2')];
  const result = applyExportTemplate(nodes, normalizeExportTemplatePolicy(null), 'links');
  assert.deepEqual(result, nodes);
  assert.notEqual(result[0], nodes[0]);
  assert.equal(applyExportTemplate(Array(5001).fill(nodes[0]), normalizeExportTemplatePolicy(null), 'links').length, 5001);
  const policy = validateExportTemplatePolicy({ ...defaults, enabled: true, includeCountries: ['US'] });
  assert.deepEqual(applyExportTemplate(nodes, policy, 'clash'), nodes);
});

test('filters combine with literal prefix while preserving connection fields and input', () => {
  const nodes = [node('a', 'us', 'VLESS'), node('b', 'JP', 'hysteria2'), node('c', 'US', 'ss')];
  const before = structuredClone(nodes);
  const policy = validateExportTemplatePolicy({ ...defaults, enabled: true, includeCountries: ['US'], includeProtocols: ['vless'], namePrefix: '${password}-' });
  const result = applyExportTemplate(nodes, policy, 'links');
  assert.equal(result.length, 1);
  assert.equal(result[0].name, '${password}-a');
  assert.deepEqual(result[0].detail, before[0].detail);
  assert.equal(result[0].pinned, true);
  assert.deepEqual(nodes, before);
});

test('validation rejects invalid types, duplicate values, unsupported keys and unbounded prefixes', () => {
  const policy = validateExportTemplatePolicy({ ...defaults, includeCountries: ['jp', 'US'], includeProtocols: ['VLESS'], namePrefix: 'e\u0301' });
  assert.deepEqual(policy.includeCountries, ['JP', 'US']);
  assert.deepEqual(policy.includeProtocols, ['vless']);
  assert.equal(policy.namePrefix, 'é');
  for (const value of [null, { ...defaults, extra: 1 }, { ...defaults, target: 'surge' }, { ...defaults, version: 2 },
    { ...defaults, includeCountries: ['USA'] }, { ...defaults, includeCountries: ['US', 'us'] },
    { ...defaults, includeProtocols: ['unknown'] }, { ...defaults, includeProtocols: ['ss', 'SS'] },
    { ...defaults, namePrefix: '\u202e' }, { ...defaults, namePrefix: '\n' }, { ...defaults, namePrefix: 'x'.repeat(65) },
    { ...defaults, includeCountries: Array(65).fill('US') }, { ...defaults, includeProtocols: 'ss' }]) {
    assert.throws(() => validateExportTemplatePolicy(value), /导出模板策略无效/);
  }
  assert.throws(() => applyExportTemplate(Array(5001).fill(node('a', 'US', 'ss')), { ...policy, enabled: true }, 'links'), /超过限制/);
});

test('literal display prefix cannot alter XHTTP transport or Hysteria2 pin on link export', () => {
  const links = ['vless://12345678-1234-1234-1234-123456789abc@example.test:443?security=tls&type=xhttp&path=%2Fsecret&mode=auto#original',
    'hysteria2://secret@example.test:443?pinSHA256=' + 'ab'.repeat(32) + '#original'];
  const nodes = links.map((link, index) => {
    const parsed = parseURI(link)!;
    assert.ok(parsed);
    return { ...node(String(index), 'US', parsed.detail.type), ...parsed };
  });
  const policy = validateExportTemplatePolicy({ ...defaults, enabled: true, namePrefix: '#?password=changed&' });
  const transformed = applyExportTemplate(nodes, policy, 'links');
  const exported = exportLinks(transformed).text.split('\n').map(link => parseURI(link)!);
  assert.equal(exported.length, 2);
  for (let index = 0; index < exported.length; index++) {
    assert.deepEqual(exported[index].detail, nodes[index].detail);
    assert.equal(exported[index].name, policy.namePrefix + nodes[index].name);
  }
});
