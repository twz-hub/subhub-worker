import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { archiveBackup, decryptBackup, encryptBackup, MAX_BACKUP_BYTES, parseArchiveArgs } from '../scripts/backup-archive.mjs';

const password = 'synthetic-backup-password-with-at-least-32-characters';
const plaintext = Buffer.from(JSON.stringify({ version: 3, nodes: [], tokens: [], subs: [], settings: {} }));
const cli = fileURLToPath(new URL('../scripts/backup-archive.mjs', import.meta.url));

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'subhub-backup-archive-'));
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-backup-archive-/);
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('authenticated archives round trip exact bytes and use different random salt and IV', () => {
  const first = encryptBackup(plaintext, password);
  const second = encryptBackup(plaintext, password);
  assert.notDeepEqual(first, second);
  assert.notDeepEqual(first.subarray(8, 24), second.subarray(8, 24));
  assert.notDeepEqual(first.subarray(24, 36), second.subarray(24, 36));
  assert.deepEqual(decryptBackup(first, password), plaintext);
  assert.deepEqual(decryptBackup(second, password), plaintext);
  assert.equal(first.includes(Buffer.from('"settings"')), false);
});

test('wrong passwords and changed ciphertext, salt, IV, tag or version are rejected', () => {
  const encrypted = encryptBackup(plaintext, password);
  assert.throws(() => decryptBackup(encrypted, 'another-synthetic-password-at-least-32-characters'), /authentication failed/i);
  for (const offset of [0, 8, 24, 36, encrypted.length - 1]) {
    const changed = Buffer.from(encrypted);
    changed[offset] ^= 1;
    assert.throws(() => decryptBackup(changed, password), /format|authentication failed/i);
  }
  assert.throws(() => decryptBackup(encrypted.subarray(0, 20), password), /format/i);
});

test('invalid JSON, non-backups, invalid UTF-8 and weak or oversized passwords reject', () => {
  for (const input of ['not JSON', '{}', '[]', '{"nodes":"wrong"}', '{"nodes":[],"users":[]}']) {
    assert.throws(() => encryptBackup(Buffer.from(input), password), /backup JSON/i);
  }
  assert.throws(() => encryptBackup(Buffer.from([0xff, 0xfe]), password), /backup JSON/i);
  for (const invalid of ['', 'too-short', 'x'.repeat(4097), undefined]) {
    assert.throws(() => encryptBackup(plaintext, invalid), /passphrase/i);
  }
});

test('input sizes are bounded before parsing or deriving a key', t => {
  assert.throws(() => encryptBackup(Buffer.alloc(MAX_BACKUP_BYTES + 1), password), /size/i);
  assert.throws(() => decryptBackup(Buffer.alloc(MAX_BACKUP_BYTES + 53), password), /size/i);
  const root = directory(t);
  const input = join(root, 'oversized.json');
  const fd = openSync(input, 'wx');
  closeSync(fd);
  truncateSync(input, MAX_BACKUP_BYTES + 1);
  const output = join(root, 'output.subhub');
  assert.throws(() => archiveBackup({ operation: 'encrypt', input, output, password }), /size/i);
  assert.equal(existsSync(output), false);
});

test('file operations preserve originals, refuse overwrites and reject identical paths', t => {
  const root = directory(t);
  const input = join(root, 'input.json');
  const encrypted = join(root, 'archive.subhub');
  const restored = join(root, 'restored.json');
  writeFileSync(input, plaintext);
  const metadata = archiveBackup({ operation: 'encrypt', input, output: encrypted, password });
  assert.equal(metadata.operation, 'encrypt');
  assert.equal(metadata.inputBytes, plaintext.length);
  assert.deepEqual(readFileSync(input), plaintext);
  const saved = readFileSync(encrypted);
  assert.throws(() => archiveBackup({ operation: 'encrypt', input, output: encrypted, password }), /exist|overwrite/i);
  assert.deepEqual(readFileSync(encrypted), saved);
  assert.throws(() => archiveBackup({ operation: 'encrypt', input, output: input, password }), /different/i);
  archiveBackup({ operation: 'decrypt', input: encrypted, output: restored, password });
  assert.deepEqual(readFileSync(restored), plaintext);
  assert.deepEqual(readFileSync(encrypted), saved);
  assert.throws(() => archiveBackup({ operation: 'decrypt', input: encrypted, output: restored, password }), /exist|overwrite/i);
  assert.deepEqual(readFileSync(restored), plaintext);
});

test('authentication failure creates no decrypted output', t => {
  const root = directory(t);
  const input = join(root, 'archive.subhub');
  const output = join(root, 'plaintext.json');
  const encrypted = encryptBackup(plaintext, password);
  encrypted[encrypted.length - 1] ^= 1;
  writeFileSync(input, encrypted);
  assert.throws(() => archiveBackup({ operation: 'decrypt', input, output, password }), /authentication failed/i);
  assert.equal(existsSync(output), false);
  assert.deepEqual(readFileSync(input), encrypted);
});

test('arguments require explicit paths and reject duplicates, secrets and unknown switches', () => {
  assert.deepEqual(parseArchiveArgs(['encrypt', '--input', 'in.json', '--output', 'out.subhub']),
    { operation: 'encrypt', input: 'in.json', output: 'out.subhub' });
  for (const args of [[], ['delete'], ['encrypt'], ['encrypt', '--input', 'in'],
    ['encrypt', '--input', 'a', '--input', 'b', '--output', 'c'],
    ['encrypt', '--input', 'a', '--output', 'b', '--password', password],
    ['decrypt', '--input', '--output', 'b'], ['decrypt', '--input', '', '--output', 'b']]) {
    assert.throws(() => parseArchiveArgs(args), /usage/i);
  }
});

test('CLI emits only metadata and never prints a passphrase or backup content on success or errors', t => {
  const root = directory(t);
  const input = join(root, 'input.json');
  const output = join(root, 'archive.subhub');
  const contents = Buffer.from(JSON.stringify({ nodes: [], tokens: [], settings: { private: 'SYNTHETIC_PRIVATE_BACKUP_VALUE' } }));
  writeFileSync(input, contents);
  const env = { ...process.env, SUBHUB_BACKUP_PASSPHRASE: password };
  const result = spawnSync(process.execPath, [cli, 'encrypt', '--input', input, '--output', output], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).operation, 'encrypt');
  const failing = spawnSync(process.execPath, [cli, 'decrypt', '--input', output, '--output', join(root, 'restored.json')],
    { env: { ...env, SUBHUB_BACKUP_PASSPHRASE: 'a-different-synthetic-passphrase-with-enough-length' }, encoding: 'utf8' });
  assert.notEqual(failing.status, 0);
  assert.equal(existsSync(join(root, 'restored.json')), false);
  for (const outputText of [result.stdout + result.stderr, failing.stdout + failing.stderr]) {
    assert.equal(outputText.includes(password), false);
    assert.equal(outputText.includes('SYNTHETIC_PRIVATE_BACKUP_VALUE'), false);
  }
  const missing = spawnSync(process.execPath, [cli, 'encrypt', '--input', input, '--output', join(root, 'missing.subhub')],
    { env: { ...process.env, SUBHUB_BACKUP_PASSPHRASE: '' }, encoding: 'utf8' });
  assert.notEqual(missing.status, 0);
  assert.equal(existsSync(join(root, 'missing.subhub')), false);
});
