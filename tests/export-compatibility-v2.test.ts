import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExportCompatibilityPlan, diagnoseExportCompatibility } from '../src/export-compatibility-v2.ts';

test('reports supported formats without exposing values', () => {
  const node = { id: 'node-1', detail: { type: 'vless', server: 'secret.example', port: 443, uuid: 'private-uuid', network: 'xhttp', 'xhttp-opts': { path: '/x' } } };
  const plan = buildExportCompatibilityPlan([node]);
  assert.deepEqual(plan.formats, ['base64', 'clash', 'links', 'mihomo', 'singbox']);
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'clash')?.status, 'lossless');
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'singbox')?.status, 'unsupported');
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'links')?.status, 'lossless');
  assert.doesNotMatch(JSON.stringify(plan), /secret\.example|private-uuid|\/x/);
});

test('covers pinSHA256 and unsupported native link protocols', () => {
  const pin = { id: 'pin', detail: { type: 'hysteria2', server: 'edge', port: 443, password: 'secret', fingerprint: 'ab'.repeat(32) } };
  const http = { id: 'http', detail: { type: 'http', server: 'edge', port: 80, username: 'u', password: 'secret' } };
  assert.equal(diagnoseExportCompatibility(pin, 'links').status, 'lossless');
  assert.ok(diagnoseExportCompatibility(pin, 'links').codes.includes('PIN_SHA256_SUPPORTED'));
  assert.equal(diagnoseExportCompatibility(http, 'links').status, 'unsupported');
});

test('uses the real exporter allowlist for protocol-specific Reality and transport options', () => {
  const reality = { id: 'vmess', detail: { type: 'vmess', server: 'edge', port: 443, uuid: 'private', tls: true,
    'reality-opts': { 'public-key': 'private-key' } } };
  const unrelatedTransport = { id: 'ss', detail: { type: 'ss', server: 'edge', port: 443, cipher: 'aes-128-gcm', password: 'private',
    'ws-opts': { path: '/not-supported-here' } } };
  assert.equal(diagnoseExportCompatibility(reality, 'links').status, 'unsupported');
  assert.equal(diagnoseExportCompatibility(unrelatedTransport, 'singbox').status, 'unsupported');
});

test('rejects duplicate formats, oversized input and malformed ids', () => {
  assert.throws(() => buildExportCompatibilityPlan([{ id: 'bad id', detail: { type: 'ss' } }]), /输入无效/);
  assert.throws(() => buildExportCompatibilityPlan([], ['links', 'links']), /格式无效/);
});
