// Opt-in client for the separate qa/outbound-egress Worker. It never deploys,
// reads credentials or accesses the production application/database.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const remote = args.includes('--remote');
const get = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const input = get('--url');
if (!input) throw new Error('Usage: node scripts/outbound-egress-check.mjs --url http://127.0.0.1:8801 [--remote] [--output <new-result.json>]');
const base = new URL(input);
const local = base.origin === 'http://127.0.0.1:8801';
assert.ok(local || remote && base.protocol === 'https:' && !base.port &&
  /^subhub-egress-acceptance\.[a-z0-9-]+\.workers\.dev$/.test(base.hostname),
  'Only the isolated localhost fixture or an explicitly selected acceptance workers.dev deployment is permitted');
assert.ok(!base.username && !base.password && base.pathname === '/' && !base.search && !base.hash, 'Supply the fixture origin only');
async function read(path) {
  let result;
  try {
    result = await fetch(new URL(path, base), { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new Error('Acceptance endpoint unavailable');
  }
  assert.ok(result.ok, 'Acceptance endpoint returned a non-success status');
  let body;
  try { body = await result.json(); } catch { throw new Error('Acceptance endpoint response invalid'); }
  assert.ok(body?.fixture === 'subhub-isolated-egress-acceptance-v1', 'Target is not the isolated acceptance fixture');
  return body;
}
await read('/health');
const cases = ['loopback', 'private', 'linklocal', 'ipv6loopback', 'ipv6private', 'ipv6linklocal'];
const results = [];
for (const id of cases) {
  const result = await read('/case/app/' + id);
  assert.ok(result?.outcome === 'application_rejected', `Application precheck did not explicitly reject ${id}`);
  results.push(result);
}
if (remote) {
  for (const id of [...cases, 'public', 'rebind']) results.push(await read('/case/platform/' + id));
}
const report = { at: new Date().toISOString(), target: base.origin,
  applicationPrivateTargetChecksPassed: true, cloudAcceptanceComplete: false,
  conclusion: remote ? 'Record fetch outcomes; controlled DNS/transport evidence is still required to close rebinding acceptance.'
    : 'Local application checks only. This is not Cloudflare production egress evidence.', results };
const output = get('--output');
if (output) await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
