import { BACKUP_COMPARISON_EVIDENCE_LIMITS, verifyBackupComparisonEvidenceAttestation,
  type BackupComparisonEvidenceAttestation, type BackupComparisonEvidenceAttestationSignature,
  type BackupComparisonEvidenceAttestationVerification, type BackupComparisonEvidenceSigningKeyManifest } from './backup-comparison-evidence';
import { PublicError, textEncoder } from './util';

const signatureSchema = 'subhub.backup-comparison-evidence-attestation-signature.v1' as const;
const manifestSchema = 'subhub.backup-comparison-evidence-signing-keys.v1' as const;
const signatureDomain = 'subhub-backup-comparison-evidence-attestation-signature-v1';
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const signaturePattern = /^[A-Za-z0-9_-]{86}$/u;
const keyringByteLimit = 16 * 1024;
const manifestByteLimit = 32 * 1024;
const graceLimit = 4;

interface ImportedKey {
  id: string;
  publicKeySpki: string;
  fingerprint: string;
  disposition: 'current' | 'grace';
  publicKey: CryptoKey;
  privateKey?: CryptoKey;
}

interface ImportedKeyring {
  current: ImportedKey & { privateKey: CryptoKey };
  grace: ImportedKey[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every(key => expected.includes(key));
}

function encodedSize(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Number.POSITIVE_INFINITY : textEncoder.encode(text).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function bytesBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function decodeBase64(value: unknown, maximumBytes: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maximumBytes / 3) * 4 + 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) return null;
  try {
    const decoded = atob(value);
    const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
    if (bytes.byteLength > maximumBytes || btoa(decoded) !== value) return null;
    return bytes;
  } catch {
    return null;
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function decodeBase64Url(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !signaturePattern.test(value)) return null;
  try {
    const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/') + '=='),
      character => character.charCodeAt(0));
    return bytes.byteLength === 64 && encodeBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

async function fingerprint(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytesBuffer(bytes)));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function parseInput(input: unknown, byteLimit: number, message: string): Record<string, unknown> {
  let value = input;
  if (typeof input === 'string') {
    if (textEncoder.encode(input).byteLength > byteLimit) throw new PublicError(message);
    try { value = JSON.parse(input); } catch { throw new PublicError(message); }
  }
  if (!isRecord(value) || encodedSize(value) > byteLimit) throw new PublicError(message);
  return value;
}

async function importPublicKey(id: unknown, publicKeySpki: unknown, disposition: 'current' | 'grace'): Promise<ImportedKey> {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new PublicError('备份证据签名密钥配置无效');
  const raw = decodeBase64(publicKeySpki, 1024);
  if (!raw || raw.byteLength < 64) throw new PublicError('备份证据签名密钥配置无效');
  try {
    const publicKey = await crypto.subtle.importKey('spki', bytesBuffer(raw),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return { id, publicKeySpki: publicKeySpki as string, fingerprint: await fingerprint(raw), disposition, publicKey };
  } catch {
    throw new PublicError('备份证据签名密钥配置无效');
  }
}

async function importKeyring(input: unknown): Promise<ImportedKeyring> {
  const value = parseInput(input, keyringByteLimit, '备份证据签名密钥配置无效');
  if (!exactKeys(value, ['version', 'current', 'grace']) || value.version !== 1 || !Array.isArray(value.grace) ||
      value.grace.length > graceLimit || !isRecord(value.current) ||
      !exactKeys(value.current, ['id', 'privateKeyPkcs8', 'publicKeySpki'])) {
    throw new PublicError('备份证据签名密钥配置无效');
  }
  const current = await importPublicKey(value.current.id, value.current.publicKeySpki, 'current');
  const privateBytes = decodeBase64(value.current.privateKeyPkcs8, 2048);
  if (!privateBytes || privateBytes.byteLength < 64) throw new PublicError('备份证据签名密钥配置无效');
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey('pkcs8', bytesBuffer(privateBytes),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const challenge = textEncoder.encode(`${signatureDomain}:key-pair-check`);
    const probe = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, bytesBuffer(challenge));
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, current.publicKey, probe, bytesBuffer(challenge))) {
      throw new Error('key pair mismatch');
    }
  } catch {
    throw new PublicError('备份证据签名密钥配置无效');
  }
  const grace: ImportedKey[] = [];
  const seen = new Set([current.id]);
  const seenFingerprints = new Set([current.fingerprint]);
  for (const item of value.grace) {
    if (!isRecord(item) || !exactKeys(item, ['id', 'publicKeySpki'])) throw new PublicError('备份证据签名密钥配置无效');
    const key = await importPublicKey(item.id, item.publicKeySpki, 'grace');
    if (seen.has(key.id) || seenFingerprints.has(key.fingerprint)) throw new PublicError('备份证据签名密钥配置无效');
    seen.add(key.id);
    seenFingerprints.add(key.fingerprint);
    grace.push(key);
  }
  return { current: { ...current, privateKey }, grace };
}

async function importPublicManifest(input: unknown): Promise<ImportedKey[]> {
  const value = parseInput(input, manifestByteLimit, '备份证据可信密钥清单无效');
  if (!exactKeys(value, ['schema', 'version', 'generatedAt', 'algorithm', 'keys']) || value.schema !== manifestSchema ||
      value.version !== 1 || !Number.isSafeInteger(value.generatedAt) || Number(value.generatedAt) < 0 ||
      Number(value.generatedAt) > 8_640_000_000_000_000 || value.algorithm !== 'ECDSA-P256-SHA256' ||
      !Array.isArray(value.keys) || value.keys.length < 1 || value.keys.length > graceLimit + 1) {
    throw new PublicError('备份证据可信密钥清单无效');
  }
  const keys: ImportedKey[] = [];
  const seen = new Set<string>();
  const fingerprints = new Set<string>();
  let currentCount = 0;
  for (const item of value.keys) {
    if (!isRecord(item) || !exactKeys(item, ['id', 'publicKeySpki', 'fingerprint', 'disposition']) ||
        typeof item.fingerprint !== 'string' || !digestPattern.test(item.fingerprint) ||
        item.disposition !== 'current' && item.disposition !== 'grace') throw new PublicError('备份证据可信密钥清单无效');
    const key = await importPublicKey(item.id, item.publicKeySpki, item.disposition);
    if (seen.has(key.id) || fingerprints.has(key.fingerprint) || key.fingerprint !== item.fingerprint) {
      throw new PublicError('备份证据可信密钥清单无效');
    }
    if (key.disposition === 'current') currentCount++;
    seen.add(key.id);
    fingerprints.add(key.fingerprint);
    keys.push(key);
  }
  if (currentCount !== 1 || keys.some(key => key.disposition === 'grace') && keys.length > graceLimit + 1) {
    throw new PublicError('备份证据可信密钥清单无效');
  }
  return keys;
}

function signaturePayload(attestation: BackupComparisonEvidenceAttestation, keyId: string, keyFingerprint: string): ArrayBuffer {
  const payload = [signatureDomain, attestation.schema, attestation.version, attestation.snapshotSha256,
    attestation.seal.head.digest, attestation.evidence.revision, keyId, keyFingerprint];
  return bytesBuffer(textEncoder.encode(JSON.stringify(payload)));
}

function validSignature(value: unknown): value is BackupComparisonEvidenceAttestationSignature {
  if (!isRecord(value) || !exactKeys(value, ['schema', 'version', 'algorithm', 'keyId', 'keyFingerprint',
      'snapshotSha256', 'chainHead', 'revision', 'signature']) ||
      value.schema !== signatureSchema || value.version !== 1 || value.algorithm !== 'ECDSA-P256-SHA256' ||
      typeof value.keyId !== 'string' || !idPattern.test(value.keyId) || typeof value.keyFingerprint !== 'string' ||
      !digestPattern.test(value.keyFingerprint) || typeof value.snapshotSha256 !== 'string' ||
      !digestPattern.test(value.snapshotSha256) || typeof value.chainHead !== 'string' || !digestPattern.test(value.chainHead) ||
      !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || !decodeBase64Url(value.signature)) return false;
  return true;
}

export async function backupComparisonEvidenceSigningKeyManifest(configuredKeys: unknown, generatedAt = Date.now()):
  Promise<BackupComparisonEvidenceSigningKeyManifest> {
  if (!Number.isSafeInteger(generatedAt) || generatedAt < 0 || generatedAt > 8_640_000_000_000_000) {
    throw new PublicError('备份证据签名清单生成时刻无效');
  }
  const keyring = await importKeyring(configuredKeys);
  return { schema: manifestSchema, version: 1, generatedAt, algorithm: 'ECDSA-P256-SHA256',
    keys: [keyring.current, ...keyring.grace].map(key => ({ id: key.id, publicKeySpki: key.publicKeySpki,
      fingerprint: key.fingerprint, disposition: key.disposition })) };
}

export async function signBackupComparisonEvidenceAttestation(input: unknown, configuredKeys: unknown): Promise<BackupComparisonEvidenceAttestation> {
  const integrity = await verifyBackupComparisonEvidenceAttestation(input);
  if (integrity.integrity === 'invalid' || integrity.authenticity === 'invalid' || !isRecord(input)) {
    throw new PublicError('备份比较证据验证包无效，拒绝签名');
  }
  const keyring = await importKeyring(configuredKeys);
  const attestation = input as unknown as BackupComparisonEvidenceAttestation;
  const unsigned = { schema: attestation.schema, version: attestation.version, snapshotAt: attestation.snapshotAt,
    evidence: attestation.evidence, seal: attestation.seal, snapshotSha256: attestation.snapshotSha256 };
  const payload = signaturePayload(unsigned, keyring.current.id, keyring.current.fingerprint);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyring.current.privateKey, payload));
  if (signature.byteLength !== 64) throw new PublicError('备份证据签名运算失败');
  const signed: BackupComparisonEvidenceAttestation = { ...unsigned, signature: { schema: signatureSchema, version: 1, algorithm: 'ECDSA-P256-SHA256',
    keyId: keyring.current.id, keyFingerprint: keyring.current.fingerprint, snapshotSha256: attestation.snapshotSha256,
    chainHead: attestation.seal.head.digest, revision: attestation.evidence.revision, signature: encodeBase64Url(signature) } };
  if (encodedSize(signed) > BACKUP_COMPARISON_EVIDENCE_LIMITS.outputBytes) {
    throw new PublicError('备份比较证据签名包超出大小限制');
  }
  return signed;
}

export async function verifyBackupComparisonEvidenceAttestationSignature(input: unknown,
  integrity: BackupComparisonEvidenceAttestationVerification, publicManifest?: unknown) {
  const invalid = { authenticity: 'invalid' as const, signerKeyId: null, signerKeyDisposition: null,
    signerKeyFingerprint: null };
  if (!isRecord(input) || input.signature === undefined) return { ...invalid,
    authenticity: integrity.integrity === 'invalid' ? 'invalid' as const : 'unsigned_legacy' as const };
  if (!validSignature(input.signature)) return invalid;
  const signature = input.signature;
  const signer = { signerKeyId: signature.keyId, signerKeyDisposition: 'unknown' as const,
    signerKeyFingerprint: signature.keyFingerprint };
  const attestationHead = isRecord(input.seal) && isRecord(input.seal.head) ? input.seal.head.digest : undefined;
  if (integrity.integrity === 'invalid' || !isRecord(input.evidence) || !isRecord(input.seal) ||
      signature.snapshotSha256 !== input.snapshotSha256 || signature.chainHead !== attestationHead ||
      signature.revision !== input.evidence.revision) return { authenticity: 'invalid' as const, ...signer };
  if (publicManifest === undefined) return { authenticity: 'unknown_key' as const, ...signer };
  const trustedKeys = await importPublicManifest(publicManifest);
  const key = trustedKeys.find(candidate => candidate.id === signature.keyId);
  if (!key) return { authenticity: 'unknown_key' as const, ...signer };
  if (key.fingerprint !== signature.keyFingerprint) return { authenticity: 'invalid' as const, ...signer };
  const attestation = input as unknown as BackupComparisonEvidenceAttestation;
  const payload = signaturePayload(attestation, key.id, key.fingerprint);
  const signatureBytes = decodeBase64Url(signature.signature);
  if (!signatureBytes) return { authenticity: 'invalid' as const, ...signer };
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key.publicKey,
    bytesBuffer(signatureBytes), payload);
  return valid ? { authenticity: 'verified' as const, signerKeyId: key.id,
    signerKeyDisposition: key.disposition, signerKeyFingerprint: key.fingerprint } : { authenticity: 'invalid' as const, ...signer };
}

export async function verifyBackupComparisonEvidenceAttestationWithManifest(input: unknown, manifest: unknown,
  nowMs = Date.now()) {
  const integrity = await verifyBackupComparisonEvidenceAttestation(input, nowMs);
  return { ...integrity, ...await verifyBackupComparisonEvidenceAttestationSignature(input, integrity, manifest) };
}

export async function verifyBackupComparisonEvidenceAttestationWithoutManifest(input: unknown, nowMs = Date.now()) {
  const integrity = await verifyBackupComparisonEvidenceAttestation(input, nowMs);
  return { ...integrity, ...await verifyBackupComparisonEvidenceAttestationSignature(input, integrity) };
}

export type BackupEvidenceAttestationAuthentication = Pick<BackupComparisonEvidenceAttestationVerification,
  'authenticity' | 'signerKeyId' | 'signerKeyDisposition' | 'signerKeyFingerprint'>;
