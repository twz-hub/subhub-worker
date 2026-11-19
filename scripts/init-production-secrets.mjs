import { randomBytes } from 'node:crypto';
import { open, readFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

const projectRoot = process.cwd();
const secretsPath = resolve(projectRoot, '.dev.vars.production');
const ignorePath = resolve(projectRoot, '.gitignore');

let ignoreRules;
try {
  ignoreRules = await readFile(ignorePath, 'utf8');
} catch {
  console.error('找不到 .gitignore，已停止以避免生成未受忽略规则保护的生产 secrets 文件。');
  process.exit(1);
}

if (!/^\.dev\.vars\.\*$/m.test(ignoreRules)) {
  console.error('.gitignore 未包含 .dev.vars.* 忽略规则；已停止。');
  process.exit(1);
}

const sessionSecret = randomBytes(32).toString('hex');
const setupToken = randomBytes(32).toString('hex');
const contents = `SESSION_SECRET=${sessionSecret}\nSETUP_TOKEN=${setupToken}\n`;
let created = false;
let handle;

try {
  handle = await open(secretsPath, 'wx', 0o600);
  created = true;
  await handle.writeFile(contents, { encoding: 'utf8' });
  await handle.sync();
  await handle.close();
  handle = undefined;
  console.log('已生成 .dev.vars.production，包含两个独立随机密钥；密钥值未显示。');
} catch (error) {
  if (handle) await handle.close().catch(() => {});
  if (created) await unlink(secretsPath).catch(() => {});
  if (error?.code === 'EEXIST') {
    console.error('.dev.vars.production 已存在；为避免覆盖，未作修改。');
  } else {
    console.error('生产 secrets 文件未能安全创建。');
  }
  process.exit(1);
}
