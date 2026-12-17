import assert from 'node:assert/strict';
import test from 'node:test';
import { signAuditExportAttachment, verifyAuditExportAttachmentSignature } from '../src/audit-export-signature.ts';

const secret = 'synthetic-audit-signing-secret-that-is-long-enough-for-hkdf';

test('audit attachment signature binds exact UTF-8 bytes, digest, size, filename and key version', async () => {
  const text = '{"scope":"retained_admin_operations","entries":["例"]}\n';
  const signed = await signAuditExportAttachment(text, 'subhub-audit.json', secret);
  assert.equal(signed.algorithm, 'HMAC-SHA-256');
  assert.equal(signed.version, 1);
  assert.match(signed.keyId, /^[a-f0-9]{16}$/);
  assert.match(signed.sha256, /^[a-f0-9]{64}$/);
  assert.equal(signed.bytes, new TextEncoder().encode(text).byteLength);
  assert.match(signed.signature, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await verifyAuditExportAttachmentSignature(signed, secret), {
    valid: true, version: 1, algorithm: 'HMAC-SHA-256', keyId: signed.keyId,
    sha256: signed.sha256, bytes: signed.bytes, filename: signed.filename,
  });
});

test('audit attachment signature verification rejects changed metadata and a rotated secret', async () => {
  const signed = await signAuditExportAttachment('line one\nline two\n', 'audit.csv', secret);
  const variants = [
    { ...signed, sha256: '0'.repeat(64) },
    { ...signed, bytes: signed.bytes + 1 },
    { ...signed, filename: 'audit.ndjson' },
    { ...signed, keyId: '0'.repeat(16) },
    { ...signed, signature: signed.signature.slice(0, -1) + (signed.signature.endsWith('A') ? 'B' : 'A') },
  ];
  for (const variant of variants) {
    assert.equal((await verifyAuditExportAttachmentSignature(variant, secret)).valid, false);
  }
  assert.equal((await verifyAuditExportAttachmentSignature(signed,
    'rotated-audit-signing-secret-that-is-long-enough')).valid, false);
});

test('audit attachment signing rejects unsafe filenames and weak or placeholder keys', async () => {
  for (const filename of ['../audit.json', 'audit/export.json', '.hidden', '']) {
    await assert.rejects(signAuditExportAttachment('evidence', filename, secret), /签名输入无效/);
  }
  await assert.rejects(signAuditExportAttachment('evidence', 'audit.json', 'short'), /签名暂不可用/);
  await assert.rejects(signAuditExportAttachment('evidence', 'audit.json', 'replace-' + 'x'.repeat(40)), /签名暂不可用/);
});

test('audit attachment verifier rejects malformed, noncanonical and extra signature metadata', async () => {
  const signed = await signAuditExportAttachment('evidence', 'audit.json', secret);
  for (const invalid of [null, [], { ...signed, version: 2 }, { ...signed, extra: true },
    { ...signed, signature: 'a'.repeat(42) }, { ...signed, bytes: -1 }, { ...signed, filename: 'a/../b' }]) {
    await assert.rejects(verifyAuditExportAttachmentSignature(invalid, secret), /签名参数无效/);
  }
});
