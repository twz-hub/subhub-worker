import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseJsonc } from './deploy-readiness.mjs';

function migrationIntegrity(projectRoot, migrationsDir, requiredMigrations) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(projectRoot, migrationsDir, 'checksums.json'), 'utf8'));
  } catch {
    return '无法读取本地 D1 迁移校验清单；停止发布。';
  }
  const hashes = manifest?.sha256;
  if (manifest?.schemaVersion !== 1 || !hashes || typeof hashes !== 'object' || Array.isArray(hashes) ||
      Object.keys(hashes).sort().join('\0') !== [...requiredMigrations].sort().join('\0') ||
      Object.values(hashes).some(hash => typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) {
    return '本地 D1 迁移校验清单与 SQL 文件不匹配；请审核迁移清单后重试。';
  }
  for (const name of requiredMigrations) {
    try {
      const contents = readFileSync(resolve(projectRoot, migrationsDir, name), 'utf8').replace(/\r\n/g, '\n');
      const actual = createHash('sha256').update(contents, 'utf8').digest('hex');
      if (actual !== hashes[name]) return `本地 D1 迁移内容与校验值不符：${name}。停止发布。`;
    } catch {
      return `无法读取本地 D1 迁移文件：${name}。停止发布。`;
    }
  }
  return null;
}

export function inspectLocalMigrations(projectRoot = process.cwd()) {
  const configPath = resolve(projectRoot, 'wrangler.jsonc');
  let requiredMigrations;
  let table, migrationsDir, accountId;
  try {
    const config = parseJsonc(readFileSync(configPath, 'utf8'));
    if (config.env && Object.keys(config.env).length > 0) throw new Error();
    accountId = config.account_id;
    if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)) throw new Error();
    const database = config.d1_databases?.find(entry => entry.binding === 'DB');
    if (!database?.migrations_dir || !database.database_id ||
        database.database_id === '00000000-0000-0000-0000-000000000000') throw new Error();
    // The checksum manifest describes Wrangler's ordinary top-level SQL
    // inventory. Refuse alternate recursive patterns until they have an
    // equivalent, reviewed manifest format.
    if (database.migrations_pattern !== undefined) throw new Error();
    table = database.migrations_table ?? 'd1_migrations';
    if (typeof table !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error();
    if (typeof database.migrations_dir !== 'string' || database.migrations_dir.includes('\\') ||
        isAbsolute(database.migrations_dir)) throw new Error();
    migrationsDir = database.migrations_dir.replace(/^\.\//, '');
    const parts = migrationsDir.split('/');
    if (!migrationsDir || parts.some(part => !part || part === '.' || part === '..')) throw new Error();
    const root = realpathSync(resolve(projectRoot));
    const directory = resolve(root, migrationsDir);
    const relativeDirectory = relative(root, directory);
    if (!relativeDirectory || relativeDirectory.startsWith(`..${sep}`) || isAbsolute(relativeDirectory) ||
        !lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink() ||
        realpathSync(directory) !== directory) throw new Error();
    requiredMigrations = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.sql'))
      .map(entry => entry.name).sort();
    if (requiredMigrations.length === 0) throw new Error();
  } catch {
    return { issues: ['无法验证默认远端目标或本地 D1 迁移；请检查 account_id、DB 绑定和迁移目录。'], missingMigrations: [] };
  }
  const integrityIssue = migrationIntegrity(projectRoot, migrationsDir, requiredMigrations);
  if (integrityIssue) return { issues: [integrityIssue], missingMigrations: [] };
  return { issues: [], accountId, migrationsDir, migrationsTable: table, requiredMigrations };
}

export function inspectTargetEnvironment(environment, accountId) {
  if (environment.CLOUDFLARE_ENV) {
    return ['远端操作只支持 wrangler.jsonc 的默认环境；请清除 CLOUDFLARE_ENV 后重试。'];
  }
  const accountOverride = environment.CLOUDFLARE_ACCOUNT_ID ?? environment.CF_ACCOUNT_ID;
  if (accountOverride !== undefined && accountOverride !== accountId) {
    return ['进程中的 Cloudflare account_id 与发布配置不一致，停止远端操作。'];
  }
  if (['WRANGLER_API_ENVIRONMENT', 'CLOUDFLARE_COMPLIANCE_REGION',
    'CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'CLOUDFLARE_BASE_URL']
    .some(key => environment[key] !== undefined)) {
    return ['远端操作不支持 Cloudflare API 环境、合规区域或地址覆写，停止远端操作。'];
  }
  return [];
}

export function inspectRemoteSchema(projectRoot = process.cwd(), run = spawnSync, environment = process.env) {
  const issues = [];
  const local = inspectLocalMigrations(projectRoot);
  if (local.issues.length > 0) return { issues: local.issues, missingMigrations: [] };
  const targetIssues = inspectTargetEnvironment(environment, local.accountId);
  if (targetIssues.length > 0) return { issues: targetIssues, missingMigrations: [] };
  const { migrationsTable: table, requiredMigrations } = local;
  const configPath = resolve(projectRoot, 'wrangler.jsonc');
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
