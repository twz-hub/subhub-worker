import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseJsonc } from './deploy-readiness.mjs';

export function inspectRemoteSchema(projectRoot = process.cwd(), run = spawnSync, environment = process.env) {
  const issues = [];
  if (environment.CLOUDFLARE_ENV) {
    return { issues: ['发布只支持 wrangler.jsonc 的默认环境；请清除 CLOUDFLARE_ENV 后重试。'], missingMigrations: [] };
  }
  const configPath = resolve(projectRoot, 'wrangler.jsonc');
  let requiredMigrations;
  let table;
  try {
    const config = parseJsonc(readFileSync(configPath, 'utf8'));
    if (config.env && Object.keys(config.env).length > 0) throw new Error();
    const database = config.d1_databases?.find(entry => entry.binding === 'DB');
    if (!database?.migrations_dir || !database.database_id ||
        database.database_id === '00000000-0000-0000-0000-000000000000') throw new Error();
    table = database.migrations_table ?? 'd1_migrations';
    if (typeof table !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error();
    requiredMigrations = readdirSync(resolve(projectRoot, database.migrations_dir), { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.sql'))
      .map(entry => entry.name).sort();
    if (requiredMigrations.length === 0) throw new Error();
  } catch {
    return { issues: ['无法确定发布包所需的 D1 迁移；请检查 DB 绑定和迁移目录。'], missingMigrations: [] };
  }

  let appliedMigrations;
  try {
    const result = run(process.execPath, [
      resolve(projectRoot, 'node_modules/wrangler/bin/wrangler.js'),
      'd1', 'execute', 'DB', '--remote', '--config', configPath, '--json',
      '--command', `SELECT name FROM "${table}" ORDER BY name`,
    ], {
      cwd: projectRoot, encoding: 'utf8', windowsHide: true,
      timeout: 60000, maxBuffer: 1024 * 1024,
      env: { ...environment, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
    });
    if (result.error || result.status !== 0) throw new Error();
    const output = JSON.parse(result.stdout);
    if (!Array.isArray(output) || output.length !== 1 || output[0]?.success !== true ||
        !Array.isArray(output[0].results) ||
        output[0].results.some(row => typeof row?.name !== 'string')) throw new Error();
    appliedMigrations = new Set(output[0].results.map(row => row.name));
  } catch {
    return {
      issues: ['无法确认远端 D1 已应用迁移，停止发布。请检查登录、网络和迁移记录；此检查不会迁移数据库。'],
      missingMigrations: [],
    };
  }

  const missingMigrations = requiredMigrations.filter(name => !appliedMigrations.has(name));
  if (missingMigrations.length > 0) {
    issues.push(`远端 D1 缺少发布包所需迁移：${missingMigrations.join(', ')}。停止发布；请先审核迁移，或使用不依赖这些迁移的冻结发布包。`);
  }
  return { issues, missingMigrations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { issues } = process.argv.length > 2
    ? { issues: ['迁移检查不接受额外参数；请在冻结发布包目录运行默认环境检查。'] }
    : inspectRemoteSchema();
  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
  } else {
    console.log('远端 D1 已应用发布包所需迁移；只读取迁移记录，未发布或修改数据库。');
  }
}
