import { PublicError, sha256, textEncoder } from './util';

const SIGNATURE_DOMAIN = 'subhub-audit-export-signature-v1';
const SIGNATURE_SALT = textEncoder.encode('subhub-worker/audit-export/hkdf-salt/v1');
const SIGNATURE_INFO = textEncoder.encode('subhub-worker/audit-export/hmac-sha256/v1');
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const FILENAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

export interface AuditExportSignatureInput {
  version: 1;
  algorithm: 'HMAC-SHA-256';
  keyId: string;
  sha256: string;
  bytes: number;
  filename: string;
  signature: string;
}

export interface AuditExportSignatureVerification {
  valid: boolean;
  version: 1;
  algorithm: 'HMAC-SHA-256';
  keyId: string;
  sha256: string;
  bytes: number;
  filename: string;
}

function validateSecret(secret: string): void {
  if (secret.length < 32 || secret.startsWith('replace-')) throw new PublicError('审计导出签名暂不可用');
}

function validFilename(filename: unknown): filename is string {
  return typeof filename === 'string' && FILENAME_PATTERN.test(filename) && !filename.includes('..');
}

async function signatureKey(secret: string): Promise<CryptoKey> {
  validateSecret(secret);
  const inputKey = await crypto.subtle.importKey('raw', textEncoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SIGNATURE_SALT, info: SIGNATURE_INFO },
    inputKey, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
}

async function signatureKeyId(secret: string): Promise<string> {
  return (await sha256(`${SIGNATURE_DOMAIN}\0${secret}`)).slice(0, 16);
}

function encodeSignature(signature: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(signature)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodeSignature(signature: string): ArrayBuffer | null {
  if (!SIGNATURE_PATTERN.test(signature)) return null;
  try {
    const base64 = signature.replaceAll('-', '+').replaceAll('_', '/') + '=';
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return bytes.length === 32 && encodeSignature(bytes.buffer as ArrayBuffer) === signature ? bytes.buffer as ArrayBuffer : null;
  } catch {
    return null;
  }
}

function signaturePayload(sha256Value: string, bytes: number, filename: string): ArrayBuffer {
  return textEncoder.encode(JSON.stringify([SIGNATURE_DOMAIN, sha256Value, bytes, filename])).buffer as ArrayBuffer;
}

export async function signAuditExportAttachment(text: string, filename: string, secret: string): Promise<AuditExportSignatureInput> {
  if (typeof text !== 'string' || !validFilename(filename)) throw new PublicError('审计导出签名输入无效');
  const bytes = textEncoder.encode(text).byteLength;
  const digest = await sha256(text);
  const key = await signatureKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, signaturePayload(digest, bytes, filename));
  return { version: 1, algorithm: 'HMAC-SHA-256', keyId: await signatureKeyId(secret), sha256: digest,
    bytes, filename, signature: encodeSignature(signature) };
}

function parseSignatureInput(input: unknown): AuditExportSignatureInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(',') !== 'algorithm,bytes,filename,keyId,sha256,signature,version' ||
      value.version !== 1 || value.algorithm !== 'HMAC-SHA-256' || typeof value.keyId !== 'string' ||
      !/^[a-f0-9]{16}$/.test(value.keyId) || typeof value.sha256 !== 'string' || !DIGEST_PATTERN.test(value.sha256) ||
      !Number.isSafeInteger(value.bytes) || Number(value.bytes) < 0 || !validFilename(value.filename) ||
      typeof value.signature !== 'string' || !SIGNATURE_PATTERN.test(value.signature)) return null;
  return value as unknown as AuditExportSignatureInput;
}

export async function verifyAuditExportAttachmentSignature(input: unknown, secret: string): Promise<AuditExportSignatureVerification> {
  validateSecret(secret);
  const parsed = parseSignatureInput(input);
  if (!parsed) throw new PublicError('审计导出签名参数无效');
  const keyId = await signatureKeyId(secret);
  const key = await signatureKey(secret);
  const signature = decodeSignature(parsed.signature);
  const valid = parsed.keyId === keyId && signature !== null && await crypto.subtle.verify('HMAC', key,
    signature ?? new Uint8Array(32), signaturePayload(parsed.sha256, parsed.bytes, parsed.filename));
  return { valid, version: 1, algorithm: 'HMAC-SHA-256', keyId: parsed.keyId, sha256: parsed.sha256,
    bytes: parsed.bytes, filename: parsed.filename };
}
