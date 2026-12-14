import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { decryptBackup, encryptBackup } from '../scripts/backup-archive.mjs';
import { readVerifiedBackup } from '../src/backups.ts';
import { BACKUP_MAX_BODY, backupUtf8ByteLength, parseBackup, serializeBackup } from '../src/backup-format.ts';
import { sha256, textEncoder } from '../src/util.ts';
import type { Env } from '../src/types.ts';

test('backup integrity validates digest, UTF8 length, contiguous chunks and legacy data', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const name of ['0001_initial.sql', '0005_backup_integrity.sql', '0007_backup_chunk_integrity.sql']) db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  const env = { DB: { prepare(sql: string) {
    let values: any[] = [];
    const prepared = { bind(...bound: any[]) { values = bound; return prepared; },
      async first() { return db.prepare(sql).get(...values) ?? null; },
      async all() { return { results: db.prepare(sql).all(...values) }; } };
    return prepared;
  } } } as unknown as Env;
  const body = JSON.stringify({ version: 3, nodes: [], settings: { last_check: '完整 🌏' } });
  const name = 'subhub-auto-synthetic.json';
  const digest = await sha256(body);
  const reset = async () => {
    db.exec('DELETE FROM backup_chunks; DELETE FROM backups');
    db.prepare('INSERT INTO backups(name,size,created,sha256) VALUES(?,?,?,?)').run(name, textEncoder.encode(body).byteLength, '2026-12-12', digest);
    db.prepare('INSERT INTO backup_chunks(name,part,body,sha256) VALUES(?,?,?,?)').run(name, 0, body, await sha256(body));
  };
  await reset();
  assert.deepEqual(await readVerifiedBackup(env, name), { body, integrity: 'sha256' });
  assert.equal(await readVerifiedBackup(env, 'missing'), null);
  db.prepare('UPDATE backups SET sha256=NULL').run();
  db.prepare('UPDATE backup_chunks SET sha256=NULL').run();
  assert.deepEqual(await readVerifiedBackup(env, name), { body, integrity: 'legacy-size' });
  const mutations = [
    () => db.prepare('UPDATE backup_chunks SET body=?').run(body.replace('完整', '损坏')),
    () => db.exec('UPDATE backup_chunks SET part=1'),
    () => db.exec('DELETE FROM backup_chunks'),
    () => db.prepare('UPDATE backup_chunks SET body=?').run('x'.repeat(100_001)),
    () => {
      const insert = db.prepare('INSERT INTO backup_chunks(name,part,body) VALUES(?,?,?)');
      for (let part = 1; part <= Math.ceil(BACKUP_MAX_BODY / 100_000); part++) insert.run(name, part, 'x');
    },
    () => db.exec('UPDATE backups SET size=size+1'),
    () => db.prepare('UPDATE backups SET sha256=?').run('not-a-digest'),
    () => {
      db.prepare('UPDATE backup_chunks SET body=?').run('x'.repeat(textEncoder.encode(body).byteLength));
      db.exec('UPDATE backups SET sha256=NULL');
    },
  ];
  for (const mutate of mutations) {
    await reset(); mutate();
    await assert.rejects(readVerifiedBackup(env, name), error => error instanceof Error && error.message === '备份完整性校验失败，请选择其他备份');
  }
  await reset();
  const changed = body.replace('完整', '损坏');
  db.prepare('UPDATE backup_chunks SET body=?,sha256=?').run(changed, await sha256(body));
  db.prepare('UPDATE backups SET size=?,sha256=?').run(Buffer.byteLength(changed), await sha256(changed));
  await assert.rejects(readVerifiedBackup(env, name), { message: '备份完整性校验失败，请选择其他备份' });
  const malformed = JSON.stringify({ nodes: [], subs: 'PRIVATE_VALUE' });
  for (const hash of [null, await sha256(malformed)]) {
    await reset();
    db.prepare('UPDATE backup_chunks SET body=?').run(malformed);
    db.prepare('UPDATE backups SET size=?,sha256=?').run(Buffer.byteLength(malformed), hash);
    await assert.rejects(readVerifiedBackup(env, name), { message: '备份完整性校验失败，请选择其他备份' });
  }
});

test('offline creation and Worker parsing enforce the same root and structural limits before decoding records', () => {
  const password = 'synthetic-backup-compatibility-passphrase';
  const fields = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => ['field' + index, 0]));
  const nested = (depth: number) => '['.repeat(depth) + '0' + ']'.repeat(depth);
  for (const text of [
    '{"nodes":["PRIVATE_VALUE"],"n\\u006fdes":[]}',
    '{"nodes":[],"settings":{},"settings":null}',
    `{"nodes":[],"settings":{"nested":${nested(31)}}}`,
    JSON.stringify({ nodes: [], settings: fields(513) }),
    JSON.stringify({ nodes: [], settings: { ['key'.repeat(86)]: true } }),
    JSON.stringify({ nodes: [], settings: { values: Array(5001).fill(null) } }),
    JSON.stringify({ nodes: Array.from({ length: 5 }, (_, group) => Object.fromEntries(
      Object.keys(fields(500)).map(key => [group + key, 0]))) }),
  ]) {
    assert.throws(() => parseBackup(text), { name: 'PublicError' });
    assert.throws(() => encryptBackup(Buffer.from(text), password), (error: Error) =>
      /backup JSON/.test(error.message) && !error.message.includes('PRIVATE_VALUE'));
  }
  const text = `{"n\\u006fdes":${JSON.stringify(Array(5000).fill({}))},"settings":${JSON.stringify(fields(512))},"exported":${nested(31)}}`;
  const bytes = Buffer.from(text);
  assert.equal(parseBackup(text).nodes.length, 5000);
  assert.deepEqual(decryptBackup(encryptBackup(bytes, password), password), bytes);
});

test('backup parser rejects valid JSON roots that cannot represent a backup', () => {
  for (const text of ['null', '[]', '"backup"', '1', '{}', '{"nodes":{}}']) {
    assert.throws(() => parseBackup(text), /备份格式无效/);
  }
  assert.deepEqual(parseBackup('{"version":3,"nodes":[]}'), { version: 3, nodes: [] });
});

test('backup parser preserves legacy and supported versions but rejects malformed or future versions', () => {
  for (const version of [1, 2, 3]) {
    assert.equal(parseBackup(JSON.stringify({ version, nodes: [] })).version, version);
  }
  assert.deepEqual(parseBackup('{"nodes":[]}'), { nodes: [] });
  for (const version of [0, -1, 3.5, 4, '3', null]) {
    assert.throws(() => parseBackup(JSON.stringify({ version, nodes: [] })), /备份格式无效/);
  }
  assert.throws(() => serializeBackup({ version: 4, nodes: [] }), /备份格式无效/);
});

test('archive creation and Worker backups agree on supported versions and optional section boundaries', () => {
  const password = 'synthetic-backup-compatibility-passphrase';
  for (const fields of [{}, { version: 1, settings: null }, { version: 2, subs: [], tokens: [] },
    { version: 3, tokens: Array(500).fill({}), subs: Array(100).fill({}), settings: {} }]) {
    const payload = { nodes: [], ...fields };
    const bytes = Buffer.from(serializeBackup(payload));
    const recovered = decryptBackup(encryptBackup(bytes, password), password);
    assert.deepEqual(recovered, bytes);
    assert.deepEqual(parseBackup(recovered.toString()), payload);
  }
  for (const fields of [{ version: 4 }, { version: '3' }, { version: null }, { version: 1.5 }, { tokens: {} },
    { tokens: null }, { tokens: Array(501).fill({}) }, { subs: false }, { subs: Array(101).fill({}) },
    { settings: [] }, { settings: 'PRIVATE_VALUE' }]) {
    const payload = { nodes: [], ...fields };
    const text = JSON.stringify(payload);
    assert.throws(() => serializeBackup(payload), /^PublicError: 备份/);
    assert.throws(() => parseBackup(text), /^PublicError: 备份/);
    assert.throws(() => encryptBackup(Buffer.from(text), password), /backup JSON/);
  }
});

test('backup UTF-8 byte measurement matches TextEncoder without allocating a second encoded buffer', () => {
  for (const value of ['', 'ascii', '完整', '🌏', '\ud800', 'a🌏中\udfff']) {
    assert.equal(backupUtf8ByteLength(value), textEncoder.encode(value).byteLength);
  }
  assert.equal(backupUtf8ByteLength('🌏', 3), null);
  assert.equal(backupUtf8ByteLength('🌏', 4), 4);
  assert.equal(backupUtf8ByteLength('ascii', -1), null);
  assert.equal(backupUtf8ByteLength('ascii', 1.5), null);
  assert.equal(backupUtf8ByteLength('ascii', Number.NaN), null);
});

test('backup parser enforces the UTF-8 byte limit before parsing oversized content', () => {
  const oversized = '{"version":3,"nodes":[],"settings":"' + 'x'.repeat(BACKUP_MAX_BODY) + '"}';
  assert.throws(() => parseBackup(oversized), /32 MiB/);
});

test('backup serializer rejects malformed roots before producing a downloadable artifact', () => {
  for (const value of [null, [], {}, { nodes: {} }]) {
    assert.throws(() => serializeBackup(value as any), /备份格式无效/);
  }
  assert.equal(serializeBackup({ version: 3, nodes: [] }), '{"version":3,"nodes":[]}');
});

test('backup serializer validates the emitted JSON after custom serialization hooks', () => {
  const malformedRoot = Object.assign(Object.create({ toJSON: () => ({ version: 3, nodes: {} }) }), { nodes: [] });
  const omittedRoot = Object.assign(Object.create({ toJSON: () => undefined }), { nodes: [] });
  const malformedSection = Object.assign(Object.create({ toJSON: () => ({ nodes: [], tokens: {} }) }), { nodes: [] });
  const throwingHook = Object.assign(Object.create({ toJSON: () => { throw new Error('private serialization detail'); } }), { nodes: [] });
  assert.throws(() => serializeBackup(malformedRoot), /备份格式无效/);
  assert.throws(() => serializeBackup(omittedRoot), /备份格式无效/);
  assert.throws(() => serializeBackup(malformedSection), /备份密钥列表无效/);
  assert.throws(() => serializeBackup(throwingHook), error => error instanceof Error && error.message === '备份格式无效');
});
