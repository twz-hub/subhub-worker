import { PublicError, sha256, textEncoder } from './util';

const SIGNATURE_DOMAIN = 'subhub-audit-export-signature-v1';
const SIGNATURE_SALT = textEncoder.encode('subhub-worker/audit-export/hkdf-salt/v1');
const SIGNATURE_INFO = textEncoder.encode('subhub-worker/audit-export/hmac-sha256/v1');
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const FILENAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const KEY_ID_PATTERN = /^[a-f0-9]{16}$/;
const MAX_GRACE_KEYS = 4;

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
  keyDisposition: 'current' | 'grace' | 'unknown';
  sha256: string;
  bytes: number;
  filename: string;
}

export interface AuditExportAttachmentContentVerification extends AuditExportSignatureVerification {
  contentIntegrity: 'verified' | 'mismatch' | 'not_provided';
  declaredContent: { sha256: string; bytes: number };
  actualContent?: { sha256: string; bytes: number };
}

export interface AuditExportSigningKey {
  id: string;
  secret: string;
}

export interface AuditExportSigningKeyring {
  current: AuditExportSigningKey;
  grace: AuditExportSigningKey[];
}

interface ResolvedSigningKey extends AuditExportSigningKey {
  key: CryptoKey;
}

interface ResolvedSigningKeyring {
  current: ResolvedSigningKey;
  grace: ResolvedSigningKey[];
}

function validateSecret(secret: string): void {
  if (textEncoder.encode(secret).byteLength < 32 || secret.startsWith('replace-')) {
    throw new PublicError('审计导出签名暂不可用');
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function parseKeyring(input: unknown): AuditExportSigningKeyring {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new PublicError('审计导出签名密钥配置无效');
    }
  }
  if (!isRecord(value) || !hasKeys(value, ['current', 'grace']) || !Array.isArray(value.grace) ||
      value.grace.length > MAX_GRACE_KEYS) throw new PublicError('审计导出签名密钥配置无效');

  const parseEntry = (entry: unknown): AuditExportSigningKey => {
    if (!isRecord(entry) || !hasKeys(entry, ['id', 'secret']) || typeof entry.id !== 'string' ||
        !KEY_ID_PATTERN.test(entry.id) || typeof entry.secret !== 'string') {
      throw new PublicError('审计导出签名密钥配置无效');
    }
    validateSecret(entry.secret);
    return { id: entry.id, secret: entry.secret };
  };
  const current = parseEntry(value.current);
  const grace = value.grace.map(parseEntry);
  const all = [current, ...grace];
  if (new Set(all.map(item => item.id)).size !== all.length) throw new PublicError('审计导出签名密钥配置无效');
  return { current, grace };
}

async function resolveKeyring(fallbackSecret: string, configuredKeyring?: unknown): Promise<ResolvedSigningKeyring> {
  const source = configuredKeyring === undefined || configuredKeyring === null || configuredKeyring === ''
    ? { current: { id: await signatureKeyIdAndValidate(fallbackSecret), secret: fallbackSecret }, grace: [] }
    : parseKeyring(configuredKeyring);
  const resolve = async (entry: AuditExportSigningKey): Promise<ResolvedSigningKey> => {
    if (await signatureKeyIdAndValidate(entry.secret) !== entry.id) {
      throw new PublicError('审计导出签名密钥编号无效');
    }
    return { ...entry, key: await signatureKey(entry.secret) };
  };
  const current = await resolve(source.current);
  const grace = await Promise.all(source.grace.map(resolve));
  if (new Set([current, ...grace].map(item => item.id)).size !== grace.length + 1) {
    throw new PublicError('审计导出签名密钥配置无效');
  }
  return { current, grace };
}

async function signatureKeyIdAndValidate(secret: string): Promise<string> {
  validateSecret(secret);
  return signatureKeyId(secret);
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

export async function signAuditExportAttachment(text: string, filename: string, secret: string,
  configuredKeyring?: unknown): Promise<AuditExportSignatureInput> {
  if (typeof text !== 'string' || !validFilename(filename)) throw new PublicError('审计导出签名输入无效');
  const bytes = textEncoder.encode(text).byteLength;
  const digest = await sha256(text);
  const keyring = await resolveKeyring(secret, configuredKeyring);
  const signature = await crypto.subtle.sign('HMAC', keyring.current.key, signaturePayload(digest, bytes, filename));
  return { version: 1, algorithm: 'HMAC-SHA-256', keyId: keyring.current.id, sha256: digest,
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

export async function verifyAuditExportAttachmentSignature(input: unknown, secret: string,
  configuredKeyring?: unknown): Promise<AuditExportSignatureVerification> {
  const parsed = parseSignatureInput(input);
  if (!parsed) throw new PublicError('审计导出签名参数无效');
  const keyring = await resolveKeyring(secret, configuredKeyring);
  const matchingKey = parsed.keyId === keyring.current.id ? keyring.current : keyring.grace.find(item => item.id === parsed.keyId);
  const signature = decodeSignature(parsed.signature);
  const valid = matchingKey !== undefined && signature !== null && await crypto.subtle.verify('HMAC', matchingKey.key,
    signature ?? new Uint8Array(32), signaturePayload(parsed.sha256, parsed.bytes, parsed.filename));
  return { valid, version: 1, algorithm: 'HMAC-SHA-256', keyId: parsed.keyId,
    keyDisposition: matchingKey ? matchingKey.id === keyring.current.id ? 'current' : 'grace' : 'unknown', sha256: parsed.sha256,
    bytes: parsed.bytes, filename: parsed.filename };
}

export async function verifyAuditExportAttachmentContent(input: unknown, content: unknown, secret: string,
  configuredKeyring?: unknown): Promise<AuditExportAttachmentContentVerification> {
  const signature = await verifyAuditExportAttachmentSignature(input, secret, configuredKeyring);
  const declaredContent = { sha256: signature.sha256, bytes: signature.bytes };
  if (content === undefined) return { ...signature, contentIntegrity: 'not_provided', declaredContent };
  if (typeof content !== 'string') throw new PublicError('审计附件正文必须为文本');
  const actualContent = { sha256: await sha256(content), bytes: textEncoder.encode(content).byteLength };
  const contentIntegrity = actualContent.sha256 === declaredContent.sha256 && actualContent.bytes === declaredContent.bytes
    ? 'verified' : 'mismatch';
  return { ...signature, contentIntegrity, declaredContent, actualContent };
}
