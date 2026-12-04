import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectRemoteSchema } from './deploy-schema-check.mjs';
import { inspectRemoteEgress } from './deploy-egress-check.mjs';

export async function deploy(projectRoot = process.cwd(), args = process.argv.slice(2), options = {}) {
  const run = options.run ?? spawnSync;
  const environment = options.environment ?? process.env;
  const log = options.log ?? console;
  if (args.length > 0 || environment.CLOUDFLARE_ENV) {
    log.error('部署只支持冻结发布包的默认环境，不接受额外参数或 CLOUDFLARE_ENV。');
    return 1;
  }
  const commandOptions = { cwd: projectRoot, env: environment, stdio: 'inherit', windowsHide: true };
  const preflight = run(process.execPath, [resolve(projectRoot, 'scripts/predeploy-check.mjs')], commandOptions);
  if (preflight.error || preflight.status !== 0) return 1;

  const schema = inspectRemoteSchema(projectRoot, run, environment);
  if (schema.issues.length > 0) {
    for (const issue of schema.issues) log.error(issue);
    return 1;
  }
  const egress = await (options.inspectEgress ?? inspectRemoteEgress)(projectRoot, { environment });
  if (egress.issues.length > 0) {
    for (const issue of egress.issues) log.error(issue);
    return 1;
  }
  const result = run(process.execPath, [resolve(projectRoot, 'node_modules/wrangler/bin/wrangler.js'),
    'deploy', '--config', resolve(projectRoot, 'wrangler.jsonc'),
    '--secrets-file', resolve(projectRoot, '.dev.vars.production')], commandOptions);
  return result.error || result.status !== 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await deploy();
}
