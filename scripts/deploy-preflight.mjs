import { inspectDeployment } from './deploy-readiness.mjs';

const { issues, blockers } = inspectDeployment();

if (issues.length === 0) {
  console.log('Worker、D1、SQLite DO、Assets、Cron 与生产 secrets 配置检查通过；未输出任何密钥值。');
} else {
  console.error('部署预检未通过：');
  for (const issue of issues) console.error(`- ${issue}`);
}

if (blockers.length > 0) {
  console.error('仍需完成的 Cloudflare 账号配置：');
  for (const blocker of blockers) console.error(`- ${blocker}`);
}

if (issues.length > 0 || blockers.length > 0) process.exitCode = 1;
