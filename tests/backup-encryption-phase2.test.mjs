import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { archiveBackup, decryptBackup, encryptBackup, parseArchiveArgs } from '../scripts/backup-archive.mjs';

const password = 'synthetic-original-passphrase-at-least-32-bytes';
const newPassword = 'synthetic-new-passphrase-with-at-least-32-bytes';
const plaintext = Buffer.from(JSON.stringify({ nodes: [], settings: { marker: 'PRIVATE_BACKUP_VALUE' } }));
const cli = fileURLToPath(new URL('../scripts/backup-archive.mjs', import.meta.url));

function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'subhub-rekey-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'original.subhub');
  const archive = encryptBackup(plaintext, password);
  writeFileSync(input, archive);
  return { directory, input, archive, output: join(directory, 'rotated.subhub') };
}

test('verify authenticates v01 without creating plaintext or changing input', context => {
  const view = fixture(context);
  assert.deepEqual(parseArchiveArgs(['verify', '--input', view.input]), { operation: 'verify', input: view.input });
  assert.deepEqual(archiveBackup({ operation: 'verify', input: view.input, password }),
    { operation: 'verify', format: 'SUBHUB01', inputBytes: view.archive.length, verified: true });
  assert.deepEqual(readdirSync(view.directory).sort(), ['original.subhub']);
  assert.deepEqual(readFileSync(view.input), view.archive);
  assert.throws(() => archiveBackup({ operation: 'verify', input: view.input, password: newPassword }), /authentication/);
  assert.throws(() => parseArchiveArgs(['verify', '--input', view.input, '--output', view.output]), /Usage/);
});

function checkLegacyExtraction(context, text) {
  const directory = mkdtempSync(join(tmpdir(), 'subhub-legacy-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'legacy.subhub'), output = join(directory, 'recovered.json');
  const original = Buffer.from(text);
  const salt = randomBytes(16), iv = randomBytes(12);
  const header = Buffer.concat([Buffer.from('SUBHUB01'), salt, iv]);
  const key = scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(original), cipher.final()]);
  const archive = Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
  writeFileSync(input, archive);
  for (const options of [{ operation: 'verify' }, { operation: 'rekey', newPassword, output }]) {
    assert.throws(() => archiveBackup({ input, password, ...options }), error =>
      /backup JSON/.test(error.message) && !error.message.includes('PRIVATE_VALUE'));
  }
  assert.deepEqual(readdirSync(directory).sort(), ['legacy.subhub']);
  archiveBackup({ operation: 'decrypt', input, output, password });
  assert.deepEqual(readFileSync(output), original);
  assert.deepEqual(readFileSync(input), archive);
}

test('authenticated legacy archives with unsupported business versions remain extractable for repair only', context => {
  checkLegacyExtraction(context, '{"version":4,"nodes":[],"settings":{"marker":"PRIVATE_VALUE"}}');
});

test('verify and rekey reject duplicate root keys and excessive nesting while decrypt recovers original bytes', context => {
  checkLegacyExtraction(context, '{"nodes":["PRIVATE_VALUE"],"n\\u006fdes":[]}');
  checkLegacyExtraction(context, JSON.stringify({ nodes: [], settings: { values: Array(5001).fill('PRIVATE_VALUE') } }));
});

test('rekey uses a fresh authenticated archive, preserves source and refuses overwrites', context => {
  const view = fixture(context);
  const result = archiveBackup({ operation: 'rekey', ...view, password, newPassword });
  assert.equal(result.operation, 'rekey');
  assert.deepEqual(readFileSync(view.input), view.archive);
  const rotated = readFileSync(view.output);
  assert.notDeepEqual(rotated, view.archive);
  assert.deepEqual(decryptBackup(rotated, newPassword), plaintext);
  assert.throws(() => decryptBackup(rotated, password), /authentication/);
  assert.throws(() => archiveBackup({ operation: 'rekey', ...view, password, newPassword }), /overwrite/);
  assert.deepEqual(readFileSync(view.output), rotated);
  assert.deepEqual(readdirSync(view.directory).sort(), ['original.subhub', 'rotated.subhub']);
  if (process.platform !== 'win32') assert.equal(statSync(view.output).mode & 0o777, 0o600);
});

test('rekey validates both passwords and failed authentication leaves no output or temporary file', context => {
  const view = fixture(context);
  for (const entry of [{ password: newPassword, newPassword: password }, { password, newPassword: 'short' },
    { password, newPassword: 'x'.repeat(4097) }, { password, newPassword: password }]) {
    assert.throws(() => archiveBackup({ operation: 'rekey', ...view, ...entry }));
    assert.deepEqual(readdirSync(view.directory).sort(), ['original.subhub']);
  }
  assert.throws(() => archiveBackup({ operation: 'rekey', ...view, password, newPassword,
    output: join(view.directory, 'missing', 'rotated.subhub') }), /complete output/);
  assert.deepEqual(readdirSync(view.directory).sort(), ['original.subhub']);
});

test('verify and rekey CLI emit only metadata and receive passwords through environment', context => {
  const view = fixture(context);
  const env = { ...process.env, SUBHUB_BACKUP_PASSPHRASE: password, SUBHUB_BACKUP_NEW_PASSPHRASE: newPassword };
  const verify = spawnSync(process.execPath, [cli, 'verify', '--input', view.input], { env, encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(JSON.parse(verify.stdout).verified, true);
  const rotate = spawnSync(process.execPath, [cli, 'rekey', '--input', view.input, '--output', view.output], { env, encoding: 'utf8' });
  assert.equal(rotate.status, 0, rotate.stderr);
  const failed = spawnSync(process.execPath, [cli, 'rekey', '--input', view.input, '--output', view.output],
    { env: { ...env, SUBHUB_BACKUP_PASSPHRASE: newPassword }, encoding: 'utf8' });
  assert.equal(failed.status, 1);
  for (const result of [verify, rotate, failed]) {
    for (const secret of [password, newPassword, view.directory, 'PRIVATE_BACKUP_VALUE']) {
      assert.ok(!(result.stdout + result.stderr).includes(secret));
    }
  }
});
