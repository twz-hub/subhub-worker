import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/outbound-egress-check.mjs', import.meta.url));
const fixture = 'subhub-isolated-egress-acceptance-v1';
const preload = 'data:text/javascript,' + encodeURIComponent(`
  globalThis.fetch = async () => Response.json({ fixture: '${fixture}', outcome: 'application_rejected' });
`);

function run(args) {
  return spawnSync(process.execPath, ['--import', preload, script, ...args], {
    encoding: 'utf8', timeout: 5000,
  });
}

test('outbound egress CLI accepts only isolated local or explicit acceptance targets', () => {
  const local = run(['--url', 'http://127.0.0.1:8801']);
  assert.equal(local.status, 0, local.stderr);
  const localReport = JSON.parse(local.stdout);
  assert.equal(localReport.target, 'http://127.0.0.1:8801');
  assert.equal(localReport.cloudAcceptanceComplete, false);
  assert.equal(localReport.results.length, 6);

  const remote = run(['--remote', '--url', 'https://subhub-egress-acceptance.synthetic.workers.dev']);
  assert.equal(remote.status, 0, remote.stderr);
  const remoteReport = JSON.parse(remote.stdout);
  assert.equal(remoteReport.target, 'https://subhub-egress-acceptance.synthetic.workers.dev');
  assert.equal(remoteReport.cloudAcceptanceComplete, false);
  assert.equal(remoteReport.results.length, 14);

  for (const args of [
    ['--remote', '--url', 'https://proxy.example.com'],
    ['--remote', '--url', 'https://subhub-egress-acceptance.synthetic.workers.dev.attacker.invalid'],
    ['--remote', '--url', 'https://subhub-egress-acceptance.synthetic.workers.dev:8443'],
    ['--url', 'https://subhub-egress-acceptance.synthetic.workers.dev'],
    ['--url', 'http://127.0.0.1:8802'],
  ]) {
    const rejected = run(args);
    assert.notEqual(rejected.status, 0, args.join(' '));
    assert.doesNotMatch(rejected.stderr + rejected.stdout, /subhub-isolated-egress-acceptance-v1/);
  }
});
