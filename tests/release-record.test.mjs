import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createReleaseRecord, verifyReleaseRecord } from '../scripts/release-record.mjs';

const metadata = {
  worker: 'synthetic-worker', version: '11111111-1111-4111-8111-111111111111',
  previousVersion: '22222222-2222-4222-8222-222222222222',
  deployedAt: '2026-12-06T04:18:38+08:00', evidence: 'verification-synthetic.md',
};
const tool = fileURLToPath(new URL('../scripts/release-record.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'subhub-release-record-'));
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  const files = {
    'src/index.ts': 'export default {};\n',
    'static/index.html': '<!doctype html><title>Synthetic</title>\n',
    'migrations/0001_initial.sql': 'CREATE TABLE synthetic(id TEXT);\n',
    'wrangler.jsonc': '{"name":"synthetic-worker"}\n',
    'package.json': '{"name":"synthetic"}\n',
    'package-lock.json': '{"name":"synthetic","lockfileVersion":3}\n',
    'tsconfig.json': '{"compilerOptions":{}}\n',
    'README.md': 'Synthetic documentation\n',
    '.gitignore': '.dev.vars*\n.env*\n',
  };
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), contents);
  }
  git('add', '--all');
  const commit = () => {
    git('-c', 'user.name=Synthetic QA', '-c', 'user.email=qa@example.invalid', 'commit', '--quiet', '-m', 'synthetic snapshot');
    return git('rev-parse', 'HEAD');
  };
  const sourceCommit = commit();
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-release-record-/);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, files, git, commit, sourceCommit };
}

test('release record binds committed source hashes to explicitly supplied deployment evidence', t => {
  const view = fixture(t);
  writeFileSync(join(view.root, '.dev.vars.production'), 'SESSION_SECRET=synthetic-private-marker');
  mkdirSync(join(view.root, 'docs'));
  writeFileSync(join(view.root, 'docs', 'new.md'), 'Unrelated untracked documentation');
  const record = createReleaseRecord(view.root, metadata);
  assert.equal(record.source.commit, view.sourceCommit);
  assert.equal(record.source.kind, 'git-commit');
  assert.equal(record.source.clean, true);
  assert.equal(record.workingTreeMatchesSource, true);
  assert.equal(record.deployment.evidence.reference, metadata.evidence);
  assert.equal(record.deployment.evidence.kind, 'operator-supplied');
  assert.equal(record.deployment.remoteVerification, 'not-performed-by-this-tool');
  const asset = record.files.find(file => file.path === 'static/index.html');
  assert.deepEqual(asset, {
    path: 'static/index.html', bytes: Buffer.byteLength(view.files['static/index.html']),
    sha256: createHash('sha256').update(view.files['static/index.html']).digest('hex'),
  });
  assert.equal(record.files.length, 7);
  assert.equal(JSON.stringify(record).includes('synthetic-private-marker'), false);
  assert.equal(JSON.stringify(record).includes('.dev.vars'), false);
  assert.deepEqual(verifyReleaseRecord(view.root, record), {
    valid: true, committedSourceMatches: true, workingTreeMatchesSource: true,
    sourceCommit: view.sourceCommit, fileCount: 7,
  });
});

test('default capture rejects modified, deleted and untracked deployment sources', t => {
  const view = fixture(t);
  writeFileSync(join(view.root, 'src', 'index.ts'), 'export const modified = true;');
  assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
  writeFileSync(join(view.root, 'src', 'index.ts'), view.files['src/index.ts']);
  writeFileSync(join(view.root, 'static', 'extra.js'), 'untracked');
  assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
  rmSync(join(view.root, 'static', 'extra.js'));
  rmSync(join(view.root, 'static', 'index.html'));
  assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
});

test('ignored deployment files and subtrees invalidate current source but preserve committed records', t => {
  const view = fixture(t);
  const record = createReleaseRecord(view.root, metadata);
  writeFileSync(join(view.root, '.git', 'info', 'exclude'),
    'src/local/\nstatic/private.local\nmigrations/local/\ndocs/\n');
  mkdirSync(join(view.root, 'docs'));
  writeFileSync(join(view.root, 'docs', 'ignored.md'), 'Unrelated ignored documentation');
  assert.equal(verifyReleaseRecord(view.root, record).workingTreeMatchesSource, true);
  for (const path of ['src/local/extra.ts', 'static/private.local', 'migrations/local/extra.sql']) {
    const input = join(view.root, path);
    mkdirSync(dirname(input), { recursive: true });
    writeFileSync(input, 'SYNTHETIC_IGNORED_INPUT');
    assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
    const historical = createReleaseRecord(view.root, metadata, { commit: view.sourceCommit });
    assert.equal(historical.workingTreeMatchesSource, false);
    assert.deepEqual(historical.files, record.files);
    const checked = verifyReleaseRecord(view.root, record);
    assert.equal(checked.valid, true);
    assert.equal(checked.workingTreeMatchesSource, false);
    rmSync(input);
  }
  assert.equal(verifyReleaseRecord(view.root, record).workingTreeMatchesSource, true);
});

for (const flag of ['assume-unchanged', 'skip-worktree']) {
  test(`release source matching rejects regular-file changes hidden by ${flag}`, t => {
    const view = fixture(t);
    const record = createReleaseRecord(view.root, metadata);
    view.git('update-index', `--${flag}`, 'README.md');
    assert.equal(verifyReleaseRecord(view.root, record).workingTreeMatchesSource, true);
    view.git('update-index', `--${flag}`, 'static/index.html');
    assert.equal(verifyReleaseRecord(view.root, record).workingTreeMatchesSource, false);
    writeFileSync(join(view.root, 'static', 'index.html'), '<title>Uncommitted asset</title>\n');
    assert.equal(view.git('status', '--porcelain=v1'), '');
    assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
    const historical = createReleaseRecord(view.root, metadata, { commit: view.sourceCommit });
    assert.equal(historical.workingTreeMatchesSource, false);
    assert.deepEqual(historical.files, record.files);
    const checked = verifyReleaseRecord(view.root, record);
    assert.equal(checked.valid, true);
    assert.equal(checked.workingTreeMatchesSource, false);
    view.git('update-index', `--no-${flag}`, 'static/index.html');
    writeFileSync(join(view.root, 'static', 'index.html'), view.files['static/index.html']);
    assert.equal(verifyReleaseRecord(view.root, record).workingTreeMatchesSource, true);
  });
}

test('working tree directory links cannot masquerade as the committed deployment source', t => {
  const view = fixture(t);
  const record = createReleaseRecord(view.root, metadata);
  const linked = join(view.root, 'linked-static');
  mkdirSync(linked);
  writeFileSync(join(linked, 'index.html'), view.files['static/index.html']);
  view.git('update-index', '--assume-unchanged', 'static/index.html');
  rmSync(join(view.root, 'static', 'index.html'));
  rmdirSync(join(view.root, 'static'));
  try {
    symlinkSync(linked, join(view.root, 'static'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.skip('The current Windows account cannot create a directory junction.');
      return;
    }
    throw error;
  }
  assert.throws(() => createReleaseRecord(view.root, metadata), /SOURCE_WORKTREE_DIRTY/);
  assert.equal(createReleaseRecord(view.root, metadata, { commit: view.sourceCommit }).workingTreeMatchesSource, false);
  const checked = verifyReleaseRecord(view.root, record);
  assert.equal(checked.valid, true);
  assert.equal(checked.workingTreeMatchesSource, false);
});

test('explicit historical commit captures Git objects and distinguishes later working tree changes', t => {
  const view = fixture(t);
  writeFileSync(join(view.root, 'package.json'), '{"name":"synthetic","scripts":{"check":"tsc"}}\n');
  view.git('add', '--', 'package.json');
  const laterCommit = view.commit();
  assert.notEqual(laterCommit, view.sourceCommit);
  const record = createReleaseRecord(view.root, metadata, { commit: view.sourceCommit });
  assert.equal(record.source.commit, view.sourceCommit);
  assert.equal(record.workingTreeMatchesSource, false);
  assert.equal(record.files.find(file => file.path === 'package.json').sha256,
    createHash('sha256').update(view.files['package.json']).digest('hex'));
  const checked = verifyReleaseRecord(view.root, record);
  assert.equal(checked.valid, true);
  assert.equal(checked.committedSourceMatches, true);
  assert.equal(checked.workingTreeMatchesSource, false);
});

test('verification rejects altered hashes, omissions, extra paths and invalid source commits', t => {
  const view = fixture(t);
  const record = createReleaseRecord(view.root, metadata);
  const changed = structuredClone(record);
  changed.files[0].sha256 = '0'.repeat(64);
  assert.equal(verifyReleaseRecord(view.root, changed).valid, false);
  const missing = structuredClone(record);
  missing.files.pop();
  assert.equal(verifyReleaseRecord(view.root, missing).valid, false);
  for (const path of ['../.dev.vars.production', '/etc/passwd', 'src/../../private', 'static/.dev.vars', 'C:/private']) {
    const unsafe = structuredClone(record);
    unsafe.files[0].path = path;
    assert.throws(() => verifyReleaseRecord(view.root, unsafe), /INVALID_RELEASE_RECORD/);
  }
  const invalid = structuredClone(record);
  invalid.source.commit = '--invalid';
  assert.throws(() => verifyReleaseRecord(view.root, invalid), /INVALID_RELEASE_RECORD/);
});

test('capture requires complete committed deployment source and valid metadata', t => {
  const view = fixture(t);
  for (const changes of [
    { worker: '../worker' }, { version: '--bad' }, { previousVersion: metadata.version },
    { deployedAt: 'yesterday' }, { deployedAt: '2026-02-30T04:18:38+08:00' },
    { deployedAt: '2026-12-06T24:00:00+08:00' }, { evidence: '' }, { evidence: 'bad\nreference' },
  ]) assert.throws(() => createReleaseRecord(view.root, { ...metadata, ...changes }), /INVALID_RELEASE_METADATA/);
  assert.throws(() => createReleaseRecord(view.root, metadata, { commit: 'main' }), /INVALID_SOURCE_COMMIT/);
  view.git('rm', '--quiet', '--', 'tsconfig.json');
  view.commit();
  assert.throws(() => createReleaseRecord(view.root, metadata), /INCOMPLETE_SOURCE_SNAPSHOT/);
});

test('committed symbolic-link source entries are rejected before their contents are read', t => {
  const view = fixture(t);
  const blob = view.git('rev-parse', 'HEAD:static/index.html');
  view.git('update-index', '--add', '--cacheinfo', `120000,${blob},static/unsafe-link`);
  const commit = view.commit();
  assert.throws(() => createReleaseRecord(view.root, metadata, { commit }), /UNSUPPORTED_SOURCE_ENTRY/);
});

test('CLI writes a new record, refuses overwrite and verifies a historical record without secrets', t => {
  const view = fixture(t);
  const output = join(view.root, 'releases', 'synthetic.json');
  const invoke = args => spawnSync(process.execPath, [tool, ...args], {
    cwd: view.root, encoding: 'utf8', windowsHide: true,
  });
  const args = ['create', '--worker', metadata.worker, '--version', metadata.version,
    '--previous-version', metadata.previousVersion, '--deployed-at', metadata.deployedAt,
    '--evidence', metadata.evidence, '--output', output];
  const created = invoke(args);
  assert.equal(created.status, 0, created.stderr);
  const before = readFileSync(output, 'utf8');
  assert.equal(JSON.parse(created.stdout).sourceCommit, view.sourceCommit);
  assert.notEqual(invoke(args).status, 0);
  assert.equal(readFileSync(output, 'utf8'), before);
  assert.equal(invoke(['check', '--record', output]).status, 0);
  assert.notEqual(invoke(['check', '--record', output, '--unknown']).status, 0);
  assert.notEqual(invoke(['create', ...args.slice(1), '--worker', 'duplicate']).status, 0);
  const unsafeOutput = [...args];
  unsafeOutput[unsafeOutput.indexOf('--output') + 1] = join(view.root, 'static', 'record.json');
  assert.notEqual(invoke(unsafeOutput).status, 0);
});
