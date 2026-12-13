import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDistributionOrderPolicy, orderDistributionNodes, parseDistributionOrderHints, validateDistributionOrderPolicy } from '../src/distribution-order';
import { issueSignedSubscription, verifySignedSubscription } from '../src/signed-subscriptions';

const policy = validateDistributionOrderPolicy({ version: 1, enabled: true, nodeAffinities: {
  carrier: { regions: [], carriers: ['carrier-a'] }, both: { regions: ['US'], carriers: ['carrier-a'] },
} });
const nodes = [{ id: 'none', country: 'JP' }, { id: 'carrier', country: 'JP' }, { id: 'region', country: 'US' },
  { id: 'both', country: 'JP' }, { id: 'pinned', country: 'SG', pinned: true }, { id: 'other', country: 'SG' }];

test('explicit region/carrier affinity orders stably after pin priority without mutating nodes', () => {
  const before = JSON.stringify(nodes), hints = { region: 'US', carrier: 'carrier-a' };
  assert.deepEqual(orderDistributionNodes(nodes, policy, hints).map(node => node.id), ['pinned', 'both', 'region', 'carrier', 'none', 'other']);
  assert.equal(JSON.stringify(nodes), before);
  assert.deepEqual(orderDistributionNodes(nodes, policy, { region: null, carrier: 'carrier-a' }).map(node => node.id), ['pinned', 'carrier', 'both', 'none', 'region', 'other']);
  assert.deepEqual(orderDistributionNodes(nodes, policy, { region: null, carrier: null }), nodes);
  assert.deepEqual(orderDistributionNodes(nodes, normalizeDistributionOrderPolicy(null), hints), nodes);
  assert.deepEqual(orderDistributionNodes(nodes, policy, { region: 'DE', carrier: null }).map(node => node.id), ['pinned', 'none', 'carrier', 'region', 'both', 'other']);
});

test('policy validation is bounded, versioned, exact and strips no invalid fields silently', () => {
  assert.equal(normalizeDistributionOrderPolicy({ ...policy, version: 2 }).enabled, false);
  for (const bad of [null, { ...policy, enabled: 'yes' }, { ...policy, extra: 'secret' }, { ...policy, version: 2 },
    { ...policy, nodeAffinities: { id: { regions: ['us'], carriers: [] } } },
    { ...policy, nodeAffinities: { id: { regions: ['US', 'US'], carriers: [] } } },
    { ...policy, nodeAffinities: { id: { regions: [], carriers: ['carrier a'] } } },
    { ...policy, nodeAffinities: { id: { regions: [], carriers: Array(9).fill('a') } } },
    { ...policy, nodeAffinities: { id: { regions: [], carriers: [], server: 'secret' } } },
    { ...policy, nodeAffinities: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [String(index), { regions: [], carriers: [] }])) },
  ]) assert.throws(() => validateDistributionOrderPolicy(bad), /分发排序策略无效/);
  const prototype = JSON.parse('{"version":1,"enabled":true,"nodeAffinities":{"__proto__":{"regions":["US"],"carriers":[]}}}');
  assert.deepEqual(validateDistributionOrderPolicy(prototype).nodeAffinities.__proto__, { regions: ['US'], carriers: [] });
  assert.equal(Object.getPrototypeOf(validateDistributionOrderPolicy(prototype).nodeAffinities), null);
});

test('query hints accept exact bounded identifiers and reject duplicates or mixed encoding tricks', () => {
  const parse = (query: string) => parseDistributionOrderHints(new URL('https://sub.invalid/sub/token?' + query));
  assert.deepEqual(parse('region=%55S&carrier=carrier-a'), { region: 'US', carrier: 'carrier-a' });
  assert.deepEqual(parse('target=clash'), { region: null, carrier: null });
  for (const bad of ['region=', 'region=us', 'region=USA', 'region=US&region=US', 'carrier=a&carrier=b', 'carrier=a+b',
    'carrier=%00', 'carrier=' + 'a'.repeat(33), 'region=%2555S']) assert.throws(() => parse(bad), /分发排序参数无效/);
});

test('signed links reject appended ordering hints so the signature scope is unchanged', async () => {
  const secret = 'synthetic-ordering-secret-at-least-32-characters', token = 'sk-' + 'a'.repeat(32);
  const issued = await issueSignedSubscription(secret, token, 'clash', 60);
  const url = new URL(issued.urlPath, 'https://sub.invalid');
  assert.ok(await verifySignedSubscription(secret, token, url));
  url.searchParams.set('region', 'US');
  assert.equal(await verifySignedSubscription(secret, token, url), null);
});
