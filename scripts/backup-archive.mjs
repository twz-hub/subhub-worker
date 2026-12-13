import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, linkSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKUP_JSON_LIMITS, scanJsonText } from '../src/json-structure.mjs';

export const MAX_BACKUP_BYTES = 32 * 1024 * 1024;
const MAGIC = Buffer.from('SUBHUB01');
const HEADER_BYTES = 52;
const USAGE = 'Usage: node scripts/backup-archive.mjs encrypt|decrypt|rekey --input FILE --output NEW_FILE; verify --input FILE';

function validatePassword(password) {
  if (typeof password !== 'string' || Buffer.byteLength(password) < 32 || Buffer.byteLength(password) > 4096) {
    throw new Error('SUBHUB_BACKUP_PASSPHRASE must contain 32 to 4096 UTF-8 bytes.');
  }
}

function validateBackup(input, extractLegacy = false) {
  if (!Buffer.isBuffer(input) || input.length > MAX_BACKUP_BYTES) throw new Error('Backup size exceeds 32 MiB.');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input);
    if (!extractLegacy) scanJsonText(text, BACKUP_JSON_LIMITS);
    const payload = JSON.parse(text);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        !Array.isArray(payload.nodes) || payload.nodes.length > 5000 ||
        Object.keys(payload).some(key => !BACKUP_JSON_LIMITS.rootKeys.has(key))) throw new Error();
    if (extractLegacy) return;
    if (Object.hasOwn(payload, 'version') && ![1, 2, 3].includes(payload.version)) throw new Error();
    if ('tokens' in payload && (!Array.isArray(payload.tokens) || payload.tokens.length > 500)) throw new Error();
    if ('subs' in payload && (!Array.isArray(payload.subs) || payload.subs.length > 100)) throw new Error();
    if (payload.settings != null && (typeof payload.settings !== 'object' || Array.isArray(payload.settings))) throw new Error();
  } catch {
    throw new Error('Input must be backup JSON with a supported version, nodes array and valid root fields.');
  }
}

function deriveKey(password, salt) {
  validatePassword(password);
  // Version 01 has fixed parameters; untrusted archives cannot increase KDF work.
  return scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export function encryptBackup(input, password) {
  validateBackup(input);
  return encryptValidatedBackup(input, password);
}

function encryptValidatedBackup(input, password) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const header = Buffer.concat([MAGIC, salt, iv]);
  const key = deriveKey(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
  } finally {
    key.fill(0);
  }
}

function openArchive(input, password, extractLegacy) {
  if (!Buffer.isBuffer(input) || input.length > MAX_BACKUP_BYTES + HEADER_BYTES) {
    throw new Error('Archive size exceeds its limit.');
  }
  if (input.length <= HEADER_BYTES || !input.subarray(0, 8).equals(MAGIC)) throw new Error('Unsupported archive format.');
  const key = deriveKey(password, input.subarray(8, 24));
  let plaintext;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, input.subarray(24, 36));
    decipher.setAAD(input.subarray(0, 36));
    decipher.setAuthTag(input.subarray(36, HEADER_BYTES));
    plaintext = Buffer.concat([decipher.update(input.subarray(HEADER_BYTES)), decipher.final()]);
  } catch {
    throw new Error('Archive authentication failed; passphrase is wrong or data was changed.');
  } finally {
    key.fill(0);
  }
  try {
    validateBackup(plaintext, extractLegacy);
    return plaintext;
  } catch (error) {
    plaintext.fill(0);
    throw error;
  }
}

export function decryptBackup(input, password) {
  return openArchive(input, password, true);
}

function readBoundedFile(path, maximum) {
  let descriptor;
  try {
    descriptor = openSync(path, 'r');
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new Error('Input must be a regular file.');
    if (stat.size > maximum) throw new Error('Input size exceeds its limit.');
    const chunks = [];
    let total = 0;
    while (true) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maximum + 1 - total));
      const bytes = readSync(descriptor, chunk, 0, chunk.length);
      if (!bytes) break;
      total += bytes;
      if (total > maximum) throw new Error('Input size exceeds its limit.');
      chunks.push(chunk.subarray(0, bytes));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (error.code) throw new Error('Unable to read the input file.');
    throw error;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function archiveBackup({ operation, input, output, password, newPassword }) {
  if (!['encrypt', 'decrypt', 'verify', 'rekey'].includes(operation) || typeof input !== 'string' || !input.trim() ||
      (operation === 'verify' ? output !== undefined : typeof output !== 'string' || !output.trim())) throw new Error(USAGE);
  const inputPath = resolve(input), outputPath = operation === 'verify' ? null : resolve(output);
  const normalize = path => process.platform === 'win32' ? path.toLowerCase() : path;
  if (outputPath && normalize(inputPath) === normalize(outputPath)) throw new Error('Input and output must be different files.');
  validatePassword(password);
  if (operation === 'rekey') {
    validatePassword(newPassword);
    if (password === newPassword) throw new Error('New passphrase must differ from the existing passphrase.');
  }
  const source = readBoundedFile(inputPath, MAX_BACKUP_BYTES + (operation === 'encrypt' ? 0 : HEADER_BYTES));
  let plaintext, result;
  try {
    if (operation === 'encrypt') result = encryptBackup(source, password);
    else {
      plaintext = openArchive(source, password, operation === 'decrypt');
      if (operation === 'verify') return { operation, format: 'SUBHUB01', inputBytes: source.length, verified: true };
      result = operation === 'rekey' ? encryptValidatedBackup(plaintext, newPassword) : plaintext;
    }
    writeNewFile(outputPath, result);
    return { operation, format: 'SUBHUB01', inputBytes: source.length, outputBytes: result.length };
  } finally {
    plaintext?.fill(0);
    if (operation === 'encrypt') source.fill(0);
  }
}

function writeNewFile(outputPath, result) {
  const temporary = join(dirname(outputPath), '.subhub-archive-' + randomBytes(16).toString('hex') + '.tmp');
  let descriptor;
  let created = false;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    created = true;
    writeFileSync(descriptor, result);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    linkSync(temporary, outputPath);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Output exists; refusing to overwrite.');
    throw new Error('Unable to create a complete output file.');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (created) {
      try { unlinkSync(temporary); } catch {}
    }
  }
}

export function parseArchiveArgs(args) {
  const [operation, ...flags] = args;
  if (!['encrypt', 'decrypt', 'verify', 'rekey'].includes(operation) || flags.length !== (operation === 'verify' ? 2 : 4)) throw new Error(USAGE);
  const values = {};
  for (let index = 0; index < flags.length; index += 2) {
    const name = flags[index], value = flags[index + 1];
    if (!['--input', '--output'].includes(name) || Object.hasOwn(values, name) ||
        typeof value !== 'string' || !value.trim() || value.startsWith('--')) throw new Error(USAGE);
    values[name] = value;
  }
  if (!values['--input'] || (operation === 'verify' ? values['--output'] : !values['--output'])) throw new Error(USAGE);
  return { operation, input: values['--input'], ...(operation === 'verify' ? {} : { output: values['--output'] }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = parseArchiveArgs(process.argv.slice(2));
    console.log(JSON.stringify(archiveBackup({ ...options, password: process.env.SUBHUB_BACKUP_PASSPHRASE,
      newPassword: process.env.SUBHUB_BACKUP_NEW_PASSPHRASE })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
