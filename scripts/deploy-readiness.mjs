import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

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

function validCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isControlledPath(projectRoot, configuredPath, rootDirectory, kind) {
  if (!isNonEmpty(configuredPath) || configuredPath !== configuredPath.trim() ||
      configuredPath.includes('\\') || isAbsolute(configuredPath) || /^[a-z]:/i.test(configuredPath)) return false;
  const value = configuredPath.startsWith('./') ? configuredPath.slice(2) : configuredPath;
  const parts = value.split('/');
  if (parts[0] !== rootDirectory ||
      parts.some(part => !part || part.startsWith('.') || part === '..' || part.includes(':')) ||
      (kind === 'directory' && parts.length !== 1) || (kind === 'file' && parts.length < 2)) return false;

  const root = resolve(projectRoot);
  const target = resolve(root, ...parts);
  const relativeTarget = relative(root, target);
  if (!relativeTarget || relativeTarget === '..' || relativeTarget.startsWith(`..${sep}`) ||
      isAbsolute(relativeTarget)) return false;

  let current = root;
  try {
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) return false;
      const isFinal = index === parts.length - 1;
      if (!isFinal && !stat.isDirectory()) return false;
      if (isFinal && (kind === 'file' ? !stat.isFile() : !stat.isDirectory())) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function inspectEgressBinding(config, environment = process.env) {
  const enabled = config.vars?.REMOTE_HTTP_ENABLED;
  if (enabled === undefined || enabled === 'false') return [];
  if (enabled !== 'true') {
    return ['REMOTE_HTTP_ENABLED 必须省略或使用字符串 "true" / "false"；省略时关闭远程 HTTP。'];
  }
  const transport = config.vars?.REMOTE_HTTP_TRANSPORT;
  if (transport === 'public-fetch') {
    return ['public-fetch 尚未通过云端 DNS 重绑定连接级验收，不能启用远程 HTTP。'];
  }
  if (transport !== undefined && transport !== 'gateway') {
    return ['REMOTE_HTTP_TRANSPORT 必须省略或使用字符串 "gateway" / "public-fetch"。'];
  }
  const bindings = Array.isArray(config.vpc_networks) ? config.vpc_networks.filter(entry => entry?.binding === 'EGRESS') : [];
  const binding = bindings.length === 1 ? bindings[0] : undefined;
  const issues = [];
  if (!binding || binding.network_id !== 'cf1:network' || binding.remote !== true ||
      Object.keys(binding).some(key => !['binding', 'network_id', 'remote'].includes(key))) {
    issues.push('远程 HTTP 开启时必须绑定 EGRESS 到 cf1:network，且 remote 必须是 true。');
  }
  const processAccount = environment.CLOUDFLARE_ACCOUNT_ID ?? environment.CF_ACCOUNT_ID;
  if (typeof config.account_id !== 'string' || !/^[a-f0-9]{32}$/i.test(config.account_id) ||
      (processAccount !== undefined && processAccount !== config.account_id)) {
    issues.push('远程 HTTP 开启时必须显式配置目标 account_id，并与进程中的 CLOUDFLARE_ACCOUNT_ID 一致。');
  }
  if (['CLOUDFLARE_API_BASE_URL', 'CF_API_BASE_URL', 'CLOUDFLARE_BASE_URL'].some(key => environment[key] !== undefined)) {
    issues.push('公网出口检查不支持自定义 Cloudflare API 地址，停止发布。');
  }
  return issues;
}

function validateConfig(config, projectRoot, environment) {
  const issues = [];
  const blockers = [];

  if (!isNonEmpty(config.name)) issues.push('wrangler.jsonc 缺少 Worker name。');
  if (!isControlledPath(projectRoot, config.main, 'src', 'file')) {
    issues.push('Worker main 必须指向仓库内受控的 src/ 文件，且路径组件不得为符号链接。');
  }
  if (!validCalendarDate(config.compatibility_date)) {
    issues.push('wrangler.jsonc 的 compatibility_date 格式无效。');
  }
  const requiredFlags = ['nodejs_compat', 'global_fetch_strictly_public'];
  if (!Array.isArray(config.compatibility_flags) || !requiredFlags.every((flag) => config.compatibility_flags.includes(flag))) {
    issues.push('Wrangler compatibility_flags 缺少本项目要求的运行时标志。');
  }

  const assets = config.assets;
  if (assets?.binding !== 'ASSETS' || !isControlledPath(projectRoot, assets?.directory, 'static', 'directory')) {
    issues.push('Worker 静态资源 binding 必须是 ASSETS，且目录必须是仓库内非符号链接 static/。');
  }
  const workerFirstRoutes = new Set(Array.isArray(assets?.run_worker_first) ? assets.run_worker_first : []);
  if (assets?.run_worker_first !== true && !['/api/*', '/sub/*', '/static/*'].every((route) => workerFirstRoutes.has(route))) {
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
  if (!database || !isControlledPath(projectRoot, database.migrations_dir, 'migrations', 'directory')) {
    issues.push('D1 migrations_dir 必须是仓库内非符号链接 migrations/。');
  }

  const doBindings = Array.isArray(config.durable_objects?.bindings) ? config.durable_objects.bindings : [];
  const doBinding = doBindings.find((entry) => entry?.name === 'COORDINATOR');
  const doExport = config.exports?.SubHubCoordinator;
  if (doBinding?.class_name !== 'SubHubCoordinator' || doExport?.type !== 'durable-object' ||
      doExport?.storage !== 'sqlite') {
    issues.push('SQLite Durable Object 的 COORDINATOR 绑定或类导出不完整。');
  }
  if (!isControlledPath(projectRoot, 'src/coordinator.ts', 'src', 'file')) {
    issues.push('SubHubCoordinator 实现文件必须是仓库内非符号链接 src/coordinator.ts。');
  }
  if (!Array.isArray(config.triggers?.crons) || !config.triggers.crons.includes('0 * * * *')) {
    issues.push('Worker 的 Cron trigger 未配置。');
  }
  if (Object.keys(config.vars ?? {}).some((key) => ALLOWED_SECRETS.has(key))) {
    issues.push('SESSION_SECRET 和 SETUP_TOKEN 必须通过 secrets 配置，不能放入 vars。');
  }
  issues.push(...inspectEgressBinding(config, environment));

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
      const result = validateConfig(config, projectRoot, environment);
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
