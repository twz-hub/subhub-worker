import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { inspectSourceState, sameSourceState } from '../scripts/source-state.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'subhub-source-state-'));
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  writeFileSync(join(root, '.gitignore'), '.dev.vars.*\n');
  writeFileSync(join(root, 'README.md'), 'Synthetic documentation\n');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'index.ts'), 'export {};\n');
  git('add', '--all');
  git('-c', 'user.name=Synthetic QA', '-c', 'user.email=qa@example.invalid',
    'commit', '--quiet', '-m', 'synthetic source');
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^subhub-source-state-/);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, git };
}

test('source snapshot accepts only the clean repository root and ignores ignored secrets', t => {
  const view = fixture(t);
  mkdirSync(join(view.root, 'static'));
  mkdirSync(join(view.root, 'node_modules'));
  mkdirSync(join(view.root, '.wrangler'));
  writeFileSync(join(view.root, '.dev.vars.production'), 'SESSION_SECRET=synthetic');
  const state = inspectSourceState(view.root);
  assert.equal(state.ok, true);
  assert.match(state.head, /^[0-9a-f]{40}$/);
  assert.equal(inspectSourceState(join(view.root, 'src')).code, 'SOURCE_NOT_REPOSITORY_ROOT');
});

test('source snapshot rejects ignored files inside Wrangler input trees', t => {
  const view = fixture(t);
  mkdirSync(join(view.root, 'static'));
  writeFileSync(join(view.root, '.git', 'info', 'exclude'), 'static/hidden.txt\nsrc/hidden.ts\n');
  writeFileSync(join(view.root, 'static', 'hidden.txt'), 'must not be deployed');
  writeFileSync(join(view.root, 'src', 'hidden.ts'), 'export const hidden = true;');

  assert.equal(inspectSourceState(view.root).code, 'SOURCE_IGNORED_DEPLOY_INPUT');
});

test('source snapshot rejects symlinks inside Wrangler input trees', t => {
  const view = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), 'subhub-source-outside-'));
  try {
    mkdirSync(join(view.root, 'static'));
    mkdirSync(join(outside, 'linked-assets'));
    symlinkSync(join(outside, 'linked-assets'), join(view.root, 'static', 'linked-assets'),
      process.platform === 'win32' ? 'junction' : 'dir');
    const runWithCleanWorktree = (command, args, options) => {
      if (command === 'git' && args[0] === 'status') {
        return { status: 0, stdout: '' };
      }
      return spawnSync(command, args, options);
    };
    assert.equal(inspectSourceState(view.root, runWithCleanWorktree).code,
      'SOURCE_DEPLOY_INPUT_SYMLINK');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.skip('The current Windows account cannot create a directory junction.');
      return;
    }
    throw error;
  } finally {
    assert.equal(dirname(outside), tmpdir());
    assert.match(basename(outside), /^subhub-source-outside-/);
    rmSync(outside, { recursive: true, force: true });
  }
});

test('source snapshot rejects modified, staged, deleted, and untracked files', t => {
  const view = fixture(t);
  const path = join(view.root, 'src', 'index.ts');
  writeFileSync(path, 'export const dirty = true;\n');
  assert.equal(inspectSourceState(view.root).code, 'SOURCE_WORKTREE_DIRTY');
  writeFileSync(path, 'export {};\n');

  writeFileSync(join(view.root, 'src', 'new.ts'), 'export {};\n');
  assert.equal(inspectSourceState(view.root).code, 'SOURCE_WORKTREE_DIRTY');
  view.git('add', '--', 'src/new.ts');
  assert.equal(inspectSourceState(view.root).code, 'SOURCE_WORKTREE_DIRTY');
  rmSync(join(view.root, 'src', 'new.ts'));

  rmSync(path);
  assert.equal(inspectSourceState(view.root).code, 'SOURCE_WORKTREE_DIRTY');
});

for (const flag of ['assume-unchanged', 'skip-worktree']) {
  test(`source snapshot rejects edits hidden by ${flag} index flags`, t => {
    const view = fixture(t);
    view.git('update-index', `--${flag}`, 'README.md');
    assert.equal(inspectSourceState(view.root).ok, true);
    view.git('update-index', `--${flag}`, 'src/index.ts');
    assert.equal(inspectSourceState(view.root).code, 'SOURCE_DEPLOY_INPUT_INDEX_FLAGS');
    writeFileSync(join(view.root, 'src', 'index.ts'), 'export const uncommitted = true;\n');
    assert.equal(view.git('status', '--porcelain=v1'), '');
    assert.equal(inspectSourceState(view.root).code, 'SOURCE_DEPLOY_INPUT_INDEX_FLAGS');
    view.git('update-index', `--no-${flag}`, 'src/index.ts');
    writeFileSync(join(view.root, 'src', 'index.ts'), 'export {};\n');
    assert.equal(inspectSourceState(view.root).ok, true);
  });
}

test('source snapshot comparison requires the same valid commit', () => {
  const source = { ok: true, head: 'a'.repeat(40) };
  assert.equal(sameSourceState(source, { ok: true, head: source.head }), true);
  assert.equal(sameSourceState(source, { ok: true, head: 'b'.repeat(40) }), false);
  assert.equal(sameSourceState(source, { ok: false, code: 'SOURCE_WORKTREE_DIRTY' }), false);
});
