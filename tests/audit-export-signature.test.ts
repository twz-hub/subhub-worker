import assert from 'node:assert/strict';
import test from 'node:test';
import { signAuditExportAttachment, verifyAuditExportAttachmentContent,
  verifyAuditExportAttachmentSignature } from '../src/audit-export-signature.ts';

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
    valid: true, version: 1, algorithm: 'HMAC-SHA-256', keyId: signed.keyId, keyDisposition: 'current',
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

test('attachment content verification compares exact UTF-8 bytes and keeps signature validity independent', async () => {
  const text = '{"entry":"猫"}\r\n';
  const signed = await signAuditExportAttachment(text, 'audit.json', secret);
  const verified = await verifyAuditExportAttachmentContent(signed, text, secret);
  assert.equal(verified.valid, true);
  assert.equal(verified.contentIntegrity, 'verified');
  assert.deepEqual(verified.declaredContent, { sha256: signed.sha256, bytes: new TextEncoder().encode(text).byteLength });
  assert.deepEqual(verified.actualContent, verified.declaredContent);

  const sameByteLengthText = '{"entry":"狗"}\r\n';
  assert.equal(new TextEncoder().encode(sameByteLengthText).byteLength, signed.bytes);
  const mismatch = await verifyAuditExportAttachmentContent(signed, sameByteLengthText, secret);
  assert.equal(mismatch.valid, true);
  assert.equal(mismatch.contentIntegrity, 'mismatch');
  assert.deepEqual(mismatch.declaredContent, { sha256: signed.sha256, bytes: signed.bytes });
  assert.deepEqual(mismatch.actualContent, { sha256: mismatch.actualContent?.sha256,
    bytes: new TextEncoder().encode(sameByteLengthText).byteLength });
  assert.notEqual(mismatch.actualContent?.sha256, mismatch.declaredContent.sha256);

  const signatureTampered = { ...signed, signature: signed.signature.slice(0, -1) +
    (signed.signature.endsWith('A') ? 'B' : 'A') };
  const invalidSignature = await verifyAuditExportAttachmentContent(signatureTampered, text, secret);
  assert.equal(invalidSignature.valid, false);
  assert.equal(invalidSignature.contentIntegrity, 'verified');
});

test('attachment content verification marks omitted body and validates grace-key exports', async () => {
  const previousSecret = 'previous-content-audit-signing-key-secret';
  const currentSecret = 'current-content-audit-signing-key-secret';
  const oldContent = 'older evidence\n';
  const oldSignature = await signAuditExportAttachment(oldContent, 'audit.ndjson', previousSecret);
  const currentSignature = await signAuditExportAttachment('current', 'audit.ndjson', currentSecret);
  const keyring = { current: { id: currentSignature.keyId, secret: currentSecret },
    grace: [{ id: oldSignature.keyId, secret: previousSecret }] };
  const noContent = await verifyAuditExportAttachmentContent(oldSignature, undefined, '', keyring);
  assert.equal(noContent.valid, true);
  assert.equal(noContent.keyDisposition, 'grace');
  assert.equal(noContent.contentIntegrity, 'not_provided');
  assert.equal(noContent.actualContent, undefined);
  assert.deepEqual(noContent.declaredContent, { sha256: oldSignature.sha256, bytes: oldSignature.bytes });
  const oldVerified = await verifyAuditExportAttachmentContent(oldSignature, oldContent, '', keyring);
  assert.equal(oldVerified.valid, true);
  assert.equal(oldVerified.keyDisposition, 'grace');
  assert.equal(oldVerified.contentIntegrity, 'verified');
  await assert.rejects(verifyAuditExportAttachmentContent(oldSignature, null, '', keyring), /正文必须为文本/);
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

test('rotated keyrings sign with the current key and verify retained grace-key signatures', async () => {
  const previousSecret = 'previous-audit-export-signing-key-secret';
  const currentSecret = 'current-audit-export-signing-key-secret';
  const oldSignature = await signAuditExportAttachment('previous export', 'audit.csv', previousSecret);
  const currentSignature = await signAuditExportAttachment('current export', 'audit.csv', currentSecret);
  const keyring = { current: { id: currentSignature.keyId, secret: currentSecret },
    grace: [{ id: oldSignature.keyId, secret: previousSecret }] };

  const newlySigned = await signAuditExportAttachment('new export', 'audit.csv', previousSecret, keyring);
  assert.equal(newlySigned.keyId, currentSignature.keyId);
  assert.equal((await verifyAuditExportAttachmentSignature(newlySigned, '', keyring)).keyDisposition, 'current');
  assert.deepEqual(await verifyAuditExportAttachmentSignature(oldSignature, '', keyring), {
    valid: true, version: 1, algorithm: 'HMAC-SHA-256', keyId: oldSignature.keyId,
    keyDisposition: 'grace', sha256: oldSignature.sha256, bytes: oldSignature.bytes, filename: oldSignature.filename,
  });
  const retired = await verifyAuditExportAttachmentSignature(oldSignature, '',
    { current: keyring.current, grace: [] });
  assert.equal(retired.valid, false);
  assert.equal(retired.keyDisposition, 'unknown');
});

test('keyring parsing rejects malformed secrets, mismatched or duplicate IDs, and excessive grace keys', async () => {
  const nextSecret = 'next-audit-export-signing-key-secret';
  const oldSecret = 'old-audit-export-signing-key-secret';
  const next = await signAuditExportAttachment('next', 'audit.json', nextSecret);
  const old = await signAuditExportAttachment('old', 'audit.json', oldSecret);
  const current = { id: next.keyId, secret: nextSecret };
  const grace = { id: old.keyId, secret: oldSecret };
  const malformed = [
    '{broken',
    JSON.stringify({ current, grace: [{ ...grace, id: 'not-a-canonical-id' }] }),
    { current: { ...current, id: '0'.repeat(16) }, grace: [] },
    { current, grace: [{ ...grace, id: current.id }] },
    { current, grace: Array.from({ length: 5 }, (_, index) => ({ ...grace, id: index.toString(16).padStart(16, '0') })) },
    { current, grace: [], extra: true },
    { current: { id: current.id, secret: 'weak' }, grace: [] },
  ];
  for (const config of malformed) {
    await assert.rejects(signAuditExportAttachment('content', 'audit.json', secret, config), /签名密钥|签名暂不可用/);
  }
});
