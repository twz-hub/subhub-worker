// Read-only client for the isolated fixture. It never deploys, loads credentials,
// changes DNS/Gateway settings or marks fetch failure as network enforcement.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function runGatewayAcceptance(input, options = {}) {
  const base = new URL(input);
  assert.ok(options.remote === true && base.protocol === 'https:' && !base.port &&
    /^subhub-gateway-acceptance\.[a-z0-9-]+\.workers\.dev$/.test(base.hostname),
  'Only an explicitly selected isolated Gateway acceptance workers.dev deployment is permitted');
  assert.ok(!base.username && !base.password && base.pathname === '/' && !base.search && !base.hash, 'Supply the fixture origin only');
  const phase = options.phase ?? 'baseline';
  assert.ok(['baseline', 'rebind'].includes(phase), 'Phase must be baseline or rebind');
  const request = options.request ?? fetch;
  const read = async path => {
    let result;
    try {
      result = await request(new URL(path, base), { redirect: 'error', signal: AbortSignal.timeout(20000) });
    } catch {
      throw new Error('Acceptance endpoint unavailable');
    }
    assert.ok(result.ok, 'Acceptance endpoint returned a non-success status');
    let body;
    try { body = await result.json(); } catch { throw new Error('Acceptance endpoint response invalid'); }
    assert.ok(body?.fixture === 'subhub-isolated-gateway-acceptance-v1', 'Target is not the isolated Gateway fixture');
    assert.ok(body?.cloudAcceptanceComplete === false, 'Fixture must not claim cloud enforcement proof');
    return body;
  };
  const health = await read('/health');
  assert.ok(health?.probesEnabled === true, 'Cloud probes are explicitly disabled');
  assert.ok(health?.egressBindingPresent === true, 'Isolated Gateway binding is missing');
  const result = await read(phase === 'baseline' ? '/case/public' : '/case/rebind');
  const expectedObservation = phase === 'baseline' ? result.outcome === 'public_fixture_received'
    : result.outcome === 'request_failed' && result.publicDns?.A?.length === 1 &&
      result.publicDns.A[0] === '1.1.1.1' && result.publicDns?.AAAA?.length === 0;
  return {
    at: new Date().toISOString(), target: base.origin, phase, expectedObservation,
    cloudAcceptanceComplete: false,
    conclusion: phase === 'baseline' ? 'Normal synthetic subscription retrieval only; no private-connection enforcement proof.'
      : 'Correlate the exact run window/hostname with the permanent Gateway DNS resolved-IP block rule, resolved test IP, and Block action. A fetch failure alone is insufficient. Remove temporary DNS overrides and re-run the deployment policy gate before production release.',
    results: [health, result],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const values = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    assert.ok(['--remote', '--url', '--phase', '--output'].includes(name) && !Object.hasOwn(values, name), 'Unknown or repeated argument');
    if (name === '--remote') values[name] = true;
    else {
      assert.ok(args[index + 1] && !args[index + 1].startsWith('--'), 'Argument value is required');
      values[name] = args[++index];
    }
  }
  assert.ok(values['--url'], 'Usage: node scripts/outbound-gateway-check.mjs --remote --url https://subhub-gateway-acceptance.YOUR-SUBDOMAIN.workers.dev --phase baseline|rebind [--output NEW.json]');
  const report = await runGatewayAcceptance(values['--url'], { remote: values['--remote'], phase: values['--phase'] });
  if (values['--output']) await writeFile(values['--output'], JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report, null, 2));
  if (!report.expectedObservation) process.exitCode = 1;
}
