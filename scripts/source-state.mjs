import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DEPLOY_INPUT_DIRECTORIES = ['src', 'static'];
const VERIFIED_SOURCE_PATHS = ['wrangler.jsonc', 'package.json', 'package-lock.json', 'tsconfig.json',
  'src/', 'static/', 'migrations/', 'scripts/', 'tests/', 'qa/'];

function output(root, args, run) {
  const result = run('git', args, {
    cwd: root, encoding: 'utf8', timeout: 15_000, windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error('SOURCE_GIT_COMMAND_FAILED');
  return result.stdout;
}

function containsSymbolicLink(directory) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || (stat.isDirectory() && containsSymbolicLink(path))) return true;
  }
  return false;
}

export function inspectSourceState(projectRoot = process.cwd(), run = spawnSync) {
  const root = resolve(projectRoot);
  try {
    if (output(root, ['rev-parse', '--show-cdup'], run).trim()) {
      return { ok: false, code: 'SOURCE_NOT_REPOSITORY_ROOT' };
    }
    const head = output(root, ['rev-parse', '--verify', 'HEAD'], run).trim();
    if (!/^[0-9a-f]{40,64}$/i.test(head)) throw new Error('SOURCE_HEAD_INVALID');
    if (output(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], run).length > 0) {
      return { ok: false, code: 'SOURCE_WORKTREE_DIRTY' };
    }
    // These index flags can hide worktree edits from status without changing HEAD.
    const tracked = output(root, ['ls-files', '-v', '-z', '--cached', '--', ...VERIFIED_SOURCE_PATHS], run);
    if (tracked.split('\0').some(entry => /^[a-zS] /.test(entry))) {
      return { ok: false, code: 'SOURCE_DEPLOY_INPUT_INDEX_FLAGS' };
    }
    if (output(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z',
      '--', ...DEPLOY_INPUT_DIRECTORIES], run).length > 0) {
      return { ok: false, code: 'SOURCE_IGNORED_DEPLOY_INPUT' };
    }
    for (const directory of DEPLOY_INPUT_DIRECTORIES) {
      const path = join(root, directory);
      let stat;
      try { stat = lstatSync(path); }
      catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (stat.isSymbolicLink() || (stat.isDirectory() && containsSymbolicLink(path))) {
        return { ok: false, code: 'SOURCE_DEPLOY_INPUT_SYMLINK' };
      }
    }
    return { ok: true, head };
  } catch {
    return { ok: false, code: 'SOURCE_SNAPSHOT_UNAVAILABLE' };
  }
}

export function sameSourceState(before, after) {
  return Boolean(before?.ok && after?.ok && before.head === after.head);
}
