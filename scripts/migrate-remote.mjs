import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectLocalMigrations, inspectTargetEnvironment } from './deploy-schema-check.mjs';
import { inspectSourceState, sameSourceState } from './source-state.mjs';

export function migrateRemote(projectRoot = process.cwd(), args = process.argv.slice(2), options = {}) {
  const environment = options.environment ?? process.env;
  const run = options.run ?? spawnSync;
  const log = options.log ?? console;
  if (args.length > 0) {
    log.error('远端迁移不接受额外参数。');
    return 1;
  }
  const sourceCheck = options.inspectSource ?? (root => inspectSourceState(root));
  const source = sourceCheck(projectRoot);
  if (!source?.ok) {
    log.error(source?.code === 'SOURCE_DEPLOY_INPUT_INDEX_FLAGS'
      ? '迁移输入存在 assume-unchanged 或 skip-worktree 标记；请分别运行 git update-index --no-assume-unchanged -- <path> 和 git update-index --no-skip-worktree -- <path> 清除标记，再确认并提交改动。'
      : '远端迁移要求在 Git 仓库根目录使用干净、已提交的源码快照。');
    return 1;
  }
  const local = inspectLocalMigrations(projectRoot);
  if (local.issues.length > 0) {
    for (const issue of local.issues) log.error(issue);
    return 1;
  }
  const targetIssues = inspectTargetEnvironment(environment, local.accountId);
  if (targetIssues.length > 0) {
    for (const issue of targetIssues) log.error(issue);
    return 1;
  }
  if (!sameSourceState(source, sourceCheck(projectRoot))) {
    log.error('远端迁移检查期间源码快照发生变化；请重新冻结并验证迁移包。');
    return 1;
  }
  const result = run(process.execPath, [
    resolve(projectRoot, 'node_modules/wrangler/bin/wrangler.js'),
    'd1', 'migrations', 'apply', 'DB', '--remote', '--config', resolve(projectRoot, 'wrangler.jsonc'),
  ], {
    cwd: projectRoot, env: environment, stdio: 'inherit', windowsHide: true,
  });
  return result.error || result.status !== 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = migrateRemote();
}
