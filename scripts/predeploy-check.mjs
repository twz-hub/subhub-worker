import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspectDeployment } from './deploy-readiness.mjs';

const projectRoot = process.cwd();
const { issues, blockers } = inspectDeployment(projectRoot);

if (issues.length > 0) {
  console.error('部署前验证无法启动：');
  for (const issue of issues) console.error(`- ${issue}`);
  process.exit(1);
}

const testFiles = readdirSync(resolve(projectRoot, 'tests'))
  .filter((file) => file.endsWith('.test.ts') || file.endsWith('.test.mjs'))
  .sort()
  .map((file) => resolve(projectRoot, 'tests', file));

const steps = [
  { label: 'TypeScript 类型检查', command: process.execPath, args: [resolve(projectRoot, 'node_modules/typescript/bin/tsc'), '--noEmit'] },
  { label: '自动化测试', command: process.execPath, args: ['--import', 'tsx', '--test', '--test-concurrency=1', ...testFiles] },
  { label: '生产依赖安全审计', command: 'npm', args: ['audit', '--omit=dev', '--audit-level=low'], npm: true },
  ...readdirSync(resolve(projectRoot, 'static')).filter(file => file.endsWith('.js')).sort().map(file => ({
    label: '前端脚本语法检查 ' + file, command: process.execPath, args: ['--check', 'static/' + file],
  })),
  { label: 'HTTP 回归脚本语法检查', command: process.execPath, args: ['--check', 'tests/http-regression.mjs'] },
  { label: 'Cloudflare 告警脚本语法检查', command: process.execPath, args: ['--check', 'tests/cloud-alarms.mjs'] },
  {
    label: 'Wrangler 部署 dry-run',
    command: process.execPath,
    args: [resolve(projectRoot, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--secrets-file', '.dev.vars.production'],
  },
];

for (const step of steps) {
  console.log(`\n> ${step.label}`);
  let command = step.command;
  let args = step.args;
  let shell = false;
  if (step.npm && process.platform === 'win32') {
    command = 'cmd.exe';
    args = ['/d', '/s', '/c', `npm ${step.args.join(' ')}`];
  }
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: 'inherit', shell });
  if (result.error) {
    console.error(`${step.label} 启动失败：${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`${step.label} 未通过，停止后续步骤。`);
    process.exit(result.status ?? 1);
  }
}

if (blockers.length > 0) {
  console.error('\n本地检查全部通过，但当前还不能部署：');
  for (const blocker of blockers) console.error(`- ${blocker}`);
  process.exit(1);
}

console.log('\n部署前本地检查全部通过。');
