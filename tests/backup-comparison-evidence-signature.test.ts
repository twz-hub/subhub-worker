import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { exportBackupComparisonEvidenceAttestation } from '../src/backup-comparison-evidence.ts';
import { backupComparisonEvidenceSigningKeyManifest, signBackupComparisonEvidenceAttestation,
  verifyBackupComparisonEvidenceAttestationWithManifest,
  verifyBackupComparisonEvidenceAttestationWithoutManifest } from '../src/backup-comparison-evidence-signature.ts';

const baseTime = 1_800_000_000_000;

async function keyPair(id: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateKeyPkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const publicKeySpki = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
  return { id, privateKeyPkcs8, publicKeySpki };
}

function config(current: Awaited<ReturnType<typeof keyPair>>, grace: Array<{ id: string; publicKeySpki: string }> = []) {
  return JSON.stringify({ version: 1, current, grace });
}

async function packageFixture() {
  return (await exportBackupComparisonEvidenceAttestation(undefined, undefined, baseTime)).attestation;
}

test('P-256 attestation signatures verify through current and grace keys without exporting private material', async () => {
  const oldKey = await keyPair('evidence-2026-01');
  const newKey = await keyPair('evidence-2026-02');
  const oldConfig = config(oldKey);
  const oldManifest = await backupComparisonEvidenceSigningKeyManifest(oldConfig, baseTime);
  const attestation = await packageFixture();
  const signedByOld = await signBackupComparisonEvidenceAttestation(attestation, oldConfig);
  const oldVerification = await verifyBackupComparisonEvidenceAttestationWithManifest(signedByOld, oldManifest, baseTime + 1);
  assert.equal(oldVerification.integrity, 'verified');
  assert.equal(oldVerification.authenticity, 'verified');
  assert.equal(oldVerification.signerKeyDisposition, 'current');
  assert.equal(oldVerification.signerKeyFingerprint, oldManifest.keys[0]?.fingerprint);

  const rotatedConfig = config(newKey, [{ id: oldKey.id, publicKeySpki: oldKey.publicKeySpki }]);
  const rotatedManifest = await backupComparisonEvidenceSigningKeyManifest(rotatedConfig, baseTime + 2);
  const graceVerification = await verifyBackupComparisonEvidenceAttestationWithManifest(signedByOld, rotatedManifest, baseTime + 3);
  assert.equal(graceVerification.authenticity, 'verified');
  assert.equal(graceVerification.signerKeyDisposition, 'grace');
  const signedByNew = await signBackupComparisonEvidenceAttestation(attestation, rotatedConfig);
  const currentVerification = await verifyBackupComparisonEvidenceAttestationWithManifest(signedByNew, rotatedManifest, baseTime + 4);
  assert.equal(currentVerification.authenticity, 'verified');
  assert.equal(currentVerification.signerKeyId, newKey.id);
  assert.doesNotMatch(JSON.stringify(rotatedManifest), /privateKeyPkcs8/u);
  assert.doesNotMatch(JSON.stringify(signedByNew), /privateKeyPkcs8/u);
});

test('tampered signatures, wrong trusted keys, and malformed key configuration fail closed', async () => {
  const key = await keyPair('evidence-main');
  const otherKey = await keyPair('evidence-other');
  const signingConfig = config(key);
  const manifest = await backupComparisonEvidenceSigningKeyManifest(signingConfig, baseTime);
  const signed = await signBackupComparisonEvidenceAttestation(await packageFixture(), signingConfig);
  const otherManifest = await backupComparisonEvidenceSigningKeyManifest(config(otherKey), baseTime);
  const unknownKey = await verifyBackupComparisonEvidenceAttestationWithManifest(signed, otherManifest, baseTime + 1);
  assert.equal(unknownKey.authenticity, 'unknown_key');
  const tampered = structuredClone(signed);
  tampered.signature!.signature = (tampered.signature!.signature[0] === 'A' ? 'B' : 'A') + tampered.signature!.signature.slice(1);
  const tamperedResult = await verifyBackupComparisonEvidenceAttestationWithManifest(tampered, manifest, baseTime + 1);
  assert.equal(tamperedResult.integrity, 'verified');
  assert.equal(tamperedResult.authenticity, 'invalid');
  const changedSnapshot = structuredClone(signed);
  changedSnapshot.snapshotAt++;
  const changedSnapshotResult = await verifyBackupComparisonEvidenceAttestationWithManifest(changedSnapshot, manifest, baseTime + 1);
  assert.equal(changedSnapshotResult.integrity, 'invalid');
  assert.equal(changedSnapshotResult.authenticity, 'invalid');

  const mismatched = config({ ...key, publicKeySpki: otherKey.publicKeySpki });
  await assert.rejects(backupComparisonEvidenceSigningKeyManifest(mismatched, baseTime), /配置无效/u);
  await assert.rejects(backupComparisonEvidenceSigningKeyManifest('{"version":1,"current":{},"grace":[]}', baseTime), /配置无效/u);
  const duplicateIds = config(key, [{ id: key.id, publicKeySpki: otherKey.publicKeySpki }]);
  await assert.rejects(backupComparisonEvidenceSigningKeyManifest(duplicateIds, baseTime), /配置无效/u);
});

test('unsigned legacy attestations retain integrity validation and an explicit authentication state', async () => {
  const attestation = await packageFixture();
  const verification = await verifyBackupComparisonEvidenceAttestationWithoutManifest(attestation, baseTime + 1);
  assert.equal(verification.integrity, 'verified');
  assert.equal(verification.authenticity, 'unsigned_legacy');
  const tampered = structuredClone(attestation);
  tampered.snapshotAt++;
  const invalid = await verifyBackupComparisonEvidenceAttestationWithoutManifest(tampered, baseTime + 1);
  assert.equal(invalid.integrity, 'invalid');
  assert.equal(invalid.authenticity, 'invalid');
});

test('offline CLI requires a pinned signer and keeps legacy packages verifiable', async context => {
  const key = await keyPair('evidence-cli');
  const configured = config(key);
  const manifest = await backupComparisonEvidenceSigningKeyManifest(configured, baseTime);
  const signed = await signBackupComparisonEvidenceAttestation(await packageFixture(), configured);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'subhub-evidence-cli-'));
  context.after(() => rmSync(temporaryDirectory, { recursive: true, force: true }));
  const attestationPath = join(temporaryDirectory, 'attestation.json');
  const manifestPath = join(temporaryDirectory, 'keys.json');
  writeFileSync(attestationPath, JSON.stringify(signed));
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const cli = resolve('scripts/verify-backup-comparison-attestation.mjs');
  const pin = manifest.keys[0]!.fingerprint;
  const verified = spawnSync(process.execPath, ['--import', 'tsx', cli, '--attestation', attestationPath,
    '--keys', manifestPath, '--pin', pin], { encoding: 'utf8' });
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).authenticity, 'verified');
  const wrongPin = spawnSync(process.execPath, ['--import', 'tsx', cli, '--attestation', attestationPath,
    '--keys', manifestPath, '--pin', '0'.repeat(64)], { encoding: 'utf8' });
  assert.equal(wrongPin.status, 1);
  const unsignedClone = structuredClone(signed);
  delete unsignedClone.signature;
  writeFileSync(attestationPath, JSON.stringify(unsignedClone));
  const strippedSignature = spawnSync(process.execPath, ['--import', 'tsx', cli, '--attestation', attestationPath,
    '--keys', manifestPath, '--pin', pin], { encoding: 'utf8' });
  assert.equal(strippedSignature.status, 1);
  assert.match(strippedSignature.stderr, /signature is missing/u);

  const legacyPath = join(temporaryDirectory, 'legacy.json');
  writeFileSync(legacyPath, JSON.stringify(await packageFixture()));
  const implicitLegacy = spawnSync(process.execPath, ['--import', 'tsx', cli, '--attestation', legacyPath], { encoding: 'utf8' });
  assert.equal(implicitLegacy.status, 1);
  const legacy = spawnSync(process.execPath, ['--import', 'tsx', cli, '--attestation', legacyPath, '--allow-unsigned'],
    { encoding: 'utf8' });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).authenticity, 'unsigned_legacy');
  assert.match(readFileSync(legacyPath, 'utf8'), /snapshotSha256/u);
});
