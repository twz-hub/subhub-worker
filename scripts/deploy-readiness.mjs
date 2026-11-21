import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REQUIRED_SECRETS = ['SESSION_SECRET'];
const OPTIONAL_SECRETS = ['SETUP_TOKEN'];
const ALLOWED_SECRETS = new Set([...REQUIRED_SECRETS, ...OPTIONAL_SECRETS]);
const PLACEHOLDER_DATABASE_ID = '00000000-0000-0000-0000-000000000000';

export function parseSecretsFile(contents, environment = process.env) {
  const values = Object.create(null);
  const issues = [];

  for (const [index, rawLine] of contents.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      issues.push(`生产 secrets 文件第 ${index + 1} 行格式无效。`);
      continue;
    }

    const [, key, value] = match;
    if (Object.hasOwn(values, key)) {
      issues.push(`生产 secrets 文件中的 ${key} 重复。`);
      continue;
    }
    values[key] = value;
  }

  for (const key of Object.keys(values)) {
    if (!ALLOWED_SECRETS.has(key)) issues.push(`生产 secrets 文件包含不支持的键：${key}。`);
  }

  for (const key of REQUIRED_SECRETS) {
    if (!Object.hasOwn(values, key)) issues.push(`生产 secrets 文件缺少 ${key}。`);
  }

  for (const key of ALLOWED_SECRETS) {
    if (!Object.hasOwn(values, key)) continue;
    if (!/^[a-f0-9]{64}$/i.test(values[key])) {
      issues.push(`${key} 必须是 32 字节随机数的 64 位十六进制值。`);
    }
    // Wrangler expands dotenv variables and lets process environment values win.
    if (environment[key] !== undefined) {
      issues.push(`当前进程已设置 ${key}，会覆盖 secrets 文件中的值；请先清除该环境变量。`);
    }
  }

  if (Object.hasOwn(values, 'SESSION_SECRET') && Object.hasOwn(values, 'SETUP_TOKEN') &&
      values.SESSION_SECRET === values.SETUP_TOKEN) {
    issues.push('SESSION_SECRET 与 SETUP_TOKEN 必须是不同的随机值。');
  }

  return { issues };
}

export function parseJsonc(contents) {
  let output = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < contents.length; index += 1) {
    const current = contents[index];
    const next = contents[index + 1];

    if (lineComment) {
      if (current === '\n' || current === '\r') {
        lineComment = false;
        output += current;
      } else {
        output += ' ';
      }
      continue;
    }
    if (blockComment) {
      if (current === '*' && next === '/') {
        output += '  ';
        index += 1;
        blockComment = false;
      } else {
        output += current === '\n' || current === '\r' ? current : ' ';
      }
      continue;
    }
    if (inString) {
      output += current;
      if (escaped) escaped = false;
      else if (current === '\\') escaped = true;
      else if (current === '"') inString = false;
      continue;
    }
    if (current === '"') {
      inString = true;
      output += current;
    } else if (current === '/' && next === '/') {
      output += '  ';
      index += 1;
      lineComment = true;
    } else if (current === '/' && next === '*') {
      output += '  ';
      index += 1;
      blockComment = true;
    } else {
      output += current;
    }
  }

  let withoutTrailingCommas = '';
  inString = false;
  escaped = false;
  for (let index = 0; index < output.length; index += 1) {
    const current = output[index];
    if (inString) {
      withoutTrailingCommas += current;
      if (escaped) escaped = false;
      else if (current === '\\') escaped = true;
      else if (current === '"') inString = false;
      continue;
    }
    if (current === '"') {
      inString = true;
      withoutTrailingCommas += current;
    } else if (current === ',') {
      let nextMeaningful = index + 1;
      while (/\s/.test(output[nextMeaningful] ?? '') && nextMeaningful < output.length) nextMeaningful += 1;
      if (output[nextMeaningful] !== ']' && output[nextMeaningful] !== '}') withoutTrailingCommas += current;
    } else {
      withoutTrailingCommas += current;
    }
  }

  return JSON.parse(withoutTrailingCommas);
}

function isNonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateConfig(config, projectRoot) {
  const issues = [];
  const blockers = [];

  if (!isNonEmpty(config.name)) issues.push('wrangler.jsonc 缺少 Worker name。');
  if (!isNonEmpty(config.main) || !existsSync(resolve(projectRoot, config.main))) {
    issues.push('wrangler.jsonc 的 main 文件不存在。');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date ?? '')) {
    issues.push('wrangler.jsonc 的 compatibility_date 格式无效。');
  }
  const requiredFlags = ['nodejs_compat', 'global_fetch_strictly_public'];
  if (!Array.isArray(config.compatibility_flags) || !requiredFlags.every((flag) => config.compatibility_flags.includes(flag))) {
    issues.push('Wrangler compatibility_flags 缺少本项目要求的运行时标志。');
  }

  const assets = config.assets;
  if (assets?.binding !== 'ASSETS' || !isNonEmpty(assets?.directory) ||
      !existsSync(resolve(projectRoot, assets.directory))) {
    issues.push('Worker 静态资源 binding 必须是 ASSETS，且目录必须存在。');
  }
  const workerFirstRoutes = new Set(Array.isArray(assets?.run_worker_first) ? assets.run_worker_first : []);
  if (!['/api/*', '/sub/*', '/static/*'].every((route) => workerFirstRoutes.has(route))) {
    issues.push('静态资源路由未将 API、订阅和静态路径交给 Worker 优先处理。');
  }

  const databases = Array.isArray(config.d1_databases) ? config.d1_databases : [];
  const database = databases.find((entry) => entry?.binding === 'DB');
  if (!database || !isNonEmpty(database.database_name)) {
    issues.push('D1 数据库绑定 DB 或名称缺失。');
  } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(database.database_id ?? '')) {
    blockers.push('需要将 D1 database_id 替换为目标 Cloudflare 数据库的 ID。');
  } else if (database.database_id === PLACEHOLDER_DATABASE_ID) {
    blockers.push('需要将 D1 database_id 替换为目标 Cloudflare 数据库的 ID。');
  }
  if (!database || !isNonEmpty(database.migrations_dir) ||
      !existsSync(resolve(projectRoot, database.migrations_dir))) {
    issues.push('D1 migrations_dir 目录不存在。');
  }

  const doBindings = Array.isArray(config.durable_objects?.bindings) ? config.durable_objects.bindings : [];
  const doBinding = doBindings.find((entry) => entry?.name === 'COORDINATOR');
  const doExport = config.exports?.SubHubCoordinator;
  if (doBinding?.class_name !== 'SubHubCoordinator' || doExport?.type !== 'durable-object' ||
      doExport?.storage !== 'sqlite') {
    issues.push('SQLite Durable Object 的 COORDINATOR 绑定或类导出不完整。');
  }
  if (!existsSync(resolve(projectRoot, 'src/coordinator.ts'))) {
    issues.push('SubHubCoordinator 实现文件 src/coordinator.ts 不存在。');
  }
  if (!Array.isArray(config.triggers?.crons) || !config.triggers.crons.includes('0 * * * *')) {
    issues.push('Worker 的 Cron trigger 未配置。');
  }
  if (Object.keys(config.vars ?? {}).some((key) => ALLOWED_SECRETS.has(key))) {
    issues.push('SESSION_SECRET 和 SETUP_TOKEN 必须通过 secrets 配置，不能放入 vars。');
  }
  if (Object.hasOwn(config.vars ?? {}, 'REMOTE_HTTP_ENABLED') &&
      !['true', 'false'].includes(config.vars.REMOTE_HTTP_ENABLED)) {
    issues.push('REMOTE_HTTP_ENABLED 必须省略或使用字符串 "true" / "false"；省略时关闭远程 HTTP。');
  }

  return { issues, blockers };
}

export function inspectDeployment(projectRoot = process.cwd(), environment = process.env) {
  const issues = [];
  const blockers = [];
  const configPath = resolve(projectRoot, 'wrangler.jsonc');
  const secretsPath = resolve(projectRoot, '.dev.vars.production');

  if (!existsSync(configPath)) {
    issues.push('找不到 wrangler.jsonc。');
  } else {
    try {
      const config = parseJsonc(readFileSync(configPath, 'utf8'));
      const result = validateConfig(config, projectRoot);
      issues.push(...result.issues);
      blockers.push(...result.blockers);
    } catch {
      issues.push('wrangler.jsonc 必须是有效的 JSON 配置。');
    }
  }

  if (!existsSync(secretsPath)) {
    issues.push('缺少 .dev.vars.production；运行 npm run secrets:init:production 生成。');
  } else {
    try {
      const { issues: secretIssues } = parseSecretsFile(readFileSync(secretsPath, 'utf8'), environment);
      issues.push(...secretIssues);
    } catch {
      issues.push('无法读取 .dev.vars.production。');
    }
  }

  return { issues, blockers };
}
