import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'yaml';
import { buildConfig, configYAML, exportLinks, MAX_EXPORT_GROUP_MEMBERSHIPS, toSingboxConfig } from '../src/exporter.ts';
import { PublicError } from '../src/util.ts';
import type { NodeRecord } from '../src/types.ts';

function node(id: string, patch: Partial<NodeRecord> = {}): NodeRecord {
  const detail = { type: 'ss', server: id + '.example.invalid', port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password' };
  return { id, name: id, detail, type: detail.type, server: detail.server, port: detail.port,
    fingerprint: id, country: 'OTHER', status: 'alive', latency_ms: null, fail_reason: null,
    last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false,
    node_group: '', clash_delay_ms: null, clash_delay_at: null, source: 'test', created: '', ...patch };
}

function unsupported(id: string, patch: Partial<NodeRecord> = {}): NodeRecord {
  return node(id, { type: 'snell', detail: { type: 'snell', server: id + '.example.invalid',
    port: 443, psk: 'synthetic-password', version: 3 }, ...patch });
}

type Group = { name: string; members: string[] };
function assertGraph(proxies: string[], groups: Group[], root: string, builtins: string[] = ['DIRECT', 'REJECT', 'GLOBAL']) {
  const names = [...proxies, ...groups.map(group => group.name), ...builtins];
  assert.equal(new Set(names).size, names.length, 'every node and group name is unambiguous');
  const known = new Set(names), byName = new Map(groups.map(group => [group.name, group.members]));
  const visiting = new Set<string>(), visited = new Set<string>();
  function visit(name: string) {
    assert.ok(known.has(name), 'group reference exists: ' + name);
    assert.equal(visiting.has(name), false, 'group references are acyclic: ' + name);
    if (visited.has(name)) return;
    visiting.add(name);
    const members = byName.get(name);
    if (members) {
      assert.ok(members.length > 0, 'no empty groups');
      for (const member of members) visit(member);
    }
    visiting.delete(name);
    visited.add(name);
  }
  visit(root);
  for (const proxy of proxies) assert.ok(visited.has(proxy), 'proxy is reachable from main selection: ' + proxy);
  for (const group of groups) visit(group.name);
}

function assertClashGraph(config: any) {
  const groups = config['proxy-groups'];
  assertGraph(config.proxies.map((proxy: any) => proxy.name), groups.map((group: any) => ({
    name: group.name, members: group.proxies,
  })), groups[0].name);
}

function assertSingboxGraph(config: ReturnType<typeof toSingboxConfig>['config']) {
  const groups = config.outbounds.filter(outbound => ['selector', 'urltest'].includes(outbound.type));
  const proxies = config.outbounds.filter(outbound => !['selector', 'urltest', 'direct'].includes(outbound.type));
  assertGraph(proxies.map(proxy => proxy.tag), groups.map(group => ({ name: group.tag, members: group.outbounds })),
    config.route.final, [...config.outbounds.filter(outbound => outbound.type === 'direct').map(outbound => outbound.tag), 'GLOBAL']);
}

test('Clash YAML and sing-box preserve country/custom groups, pinned order and exclusions', () => {
  const nodes = [node('hk-first', { country: 'HK' }), node('hk-pinned', { country: 'HK', pinned: true }),
    node('jp-only', { country: 'JP' }), node('work-us', { country: 'US', node_group: 'Work' }),
    node('work-jp', { country: 'JP', node_group: 'Work' }), node('disabled', { country: 'SG', disabled: true }),
    node('dead', { country: 'GB', status: 'dead' })];
  const clash = buildConfig(nodes, true);
  const yaml = parse(configYAML(clash.config));
  assertClashGraph(yaml);
  assert.equal(clash.info.proxy_count, 5);
  assert.equal(clash.info.group_count, 8);
  assert.deepEqual(clash.info.countries.map(country => [country.key, country.count]), [['G|Work', 2], ['HK', 2], ['JP', 1]]);
  const hkName = clash.info.countries.find(country => country.key === 'HK')!.label;
  assert.deepEqual(yaml['proxy-groups'].find((group: any) => group.name === hkName + ' · Auto').proxies,
    ['hk-pinned', 'hk-first']);
  const workName = clash.info.countries.find(country => country.key === 'G|Work')!.label;
  const work = yaml['proxy-groups'].find((group: any) => group.name === workName);
  assert.ok(work.proxies.includes('work-us') && work.proxies.includes('work-jp'));
  assert.equal(yaml.proxies.some((proxy: any) => ['disabled', 'dead'].includes(proxy.name)), false);
  const singbox = toSingboxConfig(nodes, true, clash);
  assertSingboxGraph(singbox.config);
  assert.deepEqual(singbox.info.countries, clash.info.countries);
  assert.equal(singbox.info.proxy_count, 5);
  assert.equal(singbox.info.group_count, 8);
  assert.deepEqual(singbox.config.outbounds.find(outbound => outbound.tag === hkName + ' · Auto')!.outbounds,
    ['hk-pinned', 'hk-first']);
});

test('reserved names and repeated node/group labels do not create broken client references', () => {
  const names = ['DIRECT', 'REJECT', 'GLOBAL', '\u{1f680} 节点选择', '\u267b\ufe0f 自动选择',
    '\u{1f41f} 漏网之鱼', 'same', 'same #2', 'same', '\u{1f3f7}\ufe0f Custom', '\u{1f3f7}\ufe0f Custom · Auto'];
  const nodes = names.map((name, index) => node('collision-' + index, { name, node_group: 'Custom' }));
  nodes.push(node('other-group', { node_group: 'Custom #2' }));
  const clash = buildConfig(nodes);
  assertClashGraph(parse(configYAML(clash.config)));
  const singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.equal(singbox.info.proxy_count, nodes.length);
  assert.deepEqual(singbox.info.countries.map(country => [country.key, country.count]), [['G|Custom', 11], ['G|Custom #2', 1]]);
  assert.ok(clash.config.proxies.every((proxy: any) => !['DIRECT', 'REJECT', 'GLOBAL'].includes(proxy.name)));
});

test('blank node names fall back to endpoint names and preserve suffix collision order', () => {
  const first = node('blank', { name: ' \t\r\n' });
  const second = node('named', { name: 'ss-blank.example.invalid' });
  const clash = buildConfig([first, second]);
  assert.deepEqual(clash.config.proxies.map((proxy: any) => proxy.name), [
    'ss-blank.example.invalid', 'ss-blank.example.invalid #2',
  ]);
  assertClashGraph(parse(configYAML(clash.config)));
  const singbox = toSingboxConfig([first, second], false, clash);
  assertSingboxGraph(singbox.config);
  assert.deepEqual(singbox.config.outbounds.filter(outbound => outbound.type === 'shadowsocks').map(outbound => outbound.tag), [
    'ss-blank.example.invalid', 'ss-blank.example.invalid #2',
  ]);
});

test('sing-box omits unsupported-only regions and rebuilds membership without dangling Auto groups', () => {
  const nodes = [node('hk-keep', { country: 'HK' }), unsupported('hk-skip', { country: 'HK' }),
    node('work-first', { node_group: 'Work' }), node('work-second', { node_group: 'Work' }),
    unsupported('custom-skip', { node_group: 'Unsupported' }), unsupported('jp-skip', { country: 'JP' })];
  const clash = buildConfig(nodes);
  const singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.equal(singbox.info.proxy_count, 3);
  assert.equal(singbox.info.skipped, 3);
  assert.deepEqual(singbox.info.countries.map(country => [country.key, country.count]), [['G|Work', 2], ['HK', 1]]);
  const hkName = clash.info.countries.find(country => country.key === 'HK')!.label;
  assert.deepEqual(singbox.config.outbounds.find(outbound => outbound.tag === hkName)!.outbounds, ['hk-keep', 'DIRECT']);
  assert.equal(singbox.config.outbounds.some(outbound => outbound.tag === hkName + ' · Auto'), false);
  for (const removed of clash.info.countries.filter(country => ['JP', 'G|Unsupported'].includes(country.key))) {
    assert.equal(singbox.config.outbounds.some(outbound => outbound.tag === removed.label), false);
  }
  assert.equal(singbox.config.outbounds.filter(outbound => outbound.type === 'urltest').length, 2);
  assert.deepEqual(clash.info.countries.find(country => country.key === 'HK')!.count, 2, 'prebuilt Clash config is not mutated');
});

test('sing-box removes global and regional Auto groups when only one supported proxy remains', () => {
  const result = toSingboxConfig([node('keep', { country: 'HK' }), unsupported('skip', { country: 'HK' })]);
  assertSingboxGraph(result.config);
  assert.equal(result.config.outbounds.some(outbound => outbound.type === 'urltest'), false);
  assert.equal(result.info.group_count, 3);
});

for (const [name, nodes] of [['empty', []], ['unsupported-only', [unsupported('first', { country: 'HK' }),
  unsupported('second', { node_group: 'Work' })]]] as const) {
  test(`sing-box ${name} inventory retains usable main/fallback direct selectors`, () => {
    const result = toSingboxConfig([...nodes]);
    assertSingboxGraph(result.config);
    assert.equal(result.info.proxy_count, 0);
    assert.equal(result.info.skipped, nodes.length);
    assert.equal(result.info.group_count, 2);
    assert.deepEqual(result.info.countries, []);
    assert.deepEqual(result.config.outbounds.find(outbound => outbound.tag === result.config.route.final)!.outbounds, ['DIRECT']);
  });
}

test('5000 distinct import batches retain only supported groups without repeated graph scans', () => {
  const nodes = Array.from({ length: 5000 }, (_, index) => (index % 2 ? unsupported : node)('node-' + index,
    { export_groups: [{ key: 'B|batch-' + index, label: 'Import batch ' + index }] }));
  const result = toSingboxConfig(nodes);
  assertSingboxGraph(result.config);
  assert.equal(result.info.proxy_count, 2500);
  assert.equal(result.info.skipped, 2500);
  assert.equal(result.info.group_count, 2503);
  assert.equal(result.info.countries.length, 2500);
  assert.ok(result.info.countries.every(country => country.count === 1));
});

test('plain and Base64 exports report only representable nodes and do not claim group metadata', () => {
  const nodes = [node('first', { node_group: 'Work' }), node('second', { country: 'HK' }), unsupported('skip'),
    node('disabled', { disabled: true }), node('dead', { status: 'dead' })];
  const plain = exportLinks(nodes, true), base64 = exportLinks(nodes, true, true);
  assert.equal(plain.proxy_count, 2);
  assert.equal(plain.skipped, 1);
  assert.equal(base64.proxy_count, 2);
  assert.equal(base64.skipped, 1);
  assert.equal(Buffer.from(base64.text, 'base64').toString('utf8'), plain.text);
  assert.equal(plain.text.split('\n').length, 2);
  assert.ok(plain.text.split('\n').every(link => link.startsWith('ss://')));
});

test('subscription sources and import batches group mixed countries without merging the same country', () => {
  const sourceA = { key: 'S|source-a', label: 'Subscription A' }, sourceB = { key: 'S|source-b', label: 'Subscription B' };
  const batchA = { key: 'B|batch-a', label: 'Import 2026-11-29 a' }, batchB = { key: 'B|batch-b', label: 'Import 2026-11-29 b' };
  const nodes = [node('a-hk', { country: 'HK', export_groups: [sourceA] }),
    node('a-jp', { country: 'JP', export_groups: [sourceA] }), node('b-hk', { country: 'HK', export_groups: [sourceB] }),
    node('batch-a-hk', { country: 'HK', export_groups: [batchA] }), node('batch-b-hk', { country: 'HK', export_groups: [batchB] })];
  const clash = buildConfig(nodes), yaml = parse(configYAML(clash.config));
  assertClashGraph(yaml);
  assert.deepEqual(clash.info.countries.map(group => [group.key, group.label, group.count]), [
    ['S|source-a', 'Subscription A', 2], ['S|source-b', 'Subscription B', 1],
    ['B|batch-a', 'Import 2026-11-29 a', 1], ['B|batch-b', 'Import 2026-11-29 b', 1],
  ]);
  assert.deepEqual(yaml['proxy-groups'].find((group: any) => group.name === sourceA.label).proxies,
    ['Subscription A · Auto', 'a-hk', 'a-jp', 'DIRECT']);
  assert.deepEqual(yaml['proxy-groups'].find((group: any) => group.name === sourceB.label).proxies, ['b-hk', 'DIRECT']);
  const singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.deepEqual(singbox.info.countries, clash.info.countries);
  assert.deepEqual(singbox.config.outbounds.find(outbound => outbound.tag === sourceA.label)!.outbounds,
    ['Subscription A · Auto', 'a-hk', 'a-jp', 'DIRECT']);
});

test('a shared node belongs to every subscription once while global proxy definitions stay unique', () => {
  const sourceA = { key: 'S|source-a', label: 'Subscription A' }, sourceB = { key: 'S|source-b', label: 'Subscription B' };
  const nodes = [node('a-only', { export_groups: [sourceA] }),
    node('shared', { pinned: true, export_groups: [sourceA, sourceB, sourceA] }),
    node('b-only', { export_groups: [sourceB] }),
    node('disabled', { disabled: true, export_groups: [sourceA, sourceB] }),
    node('dead', { status: 'dead', export_groups: [sourceA, sourceB] })];
  const clash = buildConfig(nodes, true);
  assertClashGraph(parse(configYAML(clash.config)));
  assert.equal(clash.info.proxy_count, 3);
  assert.equal(clash.config.proxies.filter((proxy: any) => proxy.name === 'shared').length, 1);
  assert.deepEqual(clash.info.countries.map(group => [group.key, group.count]), [['S|source-a', 2], ['S|source-b', 2]]);
  for (const [label, other] of [[sourceA.label, 'a-only'], [sourceB.label, 'b-only']]) {
    assert.deepEqual(clash.config['proxy-groups'].find((group: any) => group.name === label + ' · Auto').proxies,
      ['shared', other]);
  }
  const singbox = toSingboxConfig(nodes, true, clash);
  assertSingboxGraph(singbox.config);
  assert.equal(singbox.info.proxy_count, 3);
  assert.equal(singbox.config.outbounds.filter(outbound => outbound.tag === 'shared').length, 1);
  assert.deepEqual(singbox.info.countries, clash.info.countries);
});

test('identically named subscription sources receive distinct visible labels and member lists', () => {
  const label = 'Same subscription';
  const nodes = [node('a-only', { name: label, export_groups: [{ key: 'S|a', label }] }),
    node('b-only', { export_groups: [{ key: 'S|b', label }] })];
  const clash = buildConfig(nodes);
  assertClashGraph(parse(configYAML(clash.config)));
  assert.deepEqual(clash.info.countries.map(group => group.label), [label + ' #2', label + ' #3']);
  assert.deepEqual(clash.config['proxy-groups'].find((group: any) => group.name === label + ' #2').proxies, [label, 'DIRECT']);
  assert.deepEqual(clash.config['proxy-groups'].find((group: any) => group.name === label + ' #3').proxies, ['b-only', 'DIRECT']);
  const singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.deepEqual(singbox.info.countries, clash.info.countries);
  for (const group of singbox.info.countries) assert.ok(singbox.config.outbounds.some(outbound => outbound.tag === group.label));
});

test('legacy and custom labels are exported without exposing raw source URLs or reverting to countries', () => {
  const sourceURL = 'https://provider.example.invalid/sub?token=SYNTHETIC_SOURCE_SECRET';
  const custom = { key: 'G|Work', label: 'Custom Work' }, legacy = { key: 'L|text', label: 'Historical manual imports' };
  const nodes = [node('custom', { country: 'HK', source: sourceURL, node_group: 'Work', export_groups: [custom] }),
    node('legacy-hk', { country: 'HK', source: 'text', export_groups: [legacy] }),
    node('legacy-jp', { country: 'JP', source: 'text', export_groups: [legacy] })];
  const clash = buildConfig(nodes), yaml = configYAML(clash.config);
  assertClashGraph(parse(yaml));
  assert.deepEqual(clash.info.countries.map(group => [group.key, group.count]), [['G|Work', 1], ['L|text', 2]]);
  assert.equal(yaml.includes(sourceURL), false);
  assert.equal(yaml.includes('SYNTHETIC_SOURCE_SECRET'), false);
  const singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.deepEqual(singbox.info.countries, clash.info.countries);
  assert.equal(JSON.stringify(singbox).includes('SYNTHETIC_SOURCE_SECRET'), false);
});

test('sing-box counts each surviving shared-source membership and prunes unsupported-only sources', () => {
  const sourceA = { key: 'S|a', label: 'Subscription A' }, sourceB = { key: 'S|b', label: 'Subscription B' };
  const sourceC = { key: 'S|c', label: 'Unsupported source' };
  const nodes = [node('shared', { export_groups: [sourceA, sourceB] }),
    unsupported('skipped', { export_groups: [sourceA, sourceB, sourceC] })];
  const clash = buildConfig(nodes), singbox = toSingboxConfig(nodes, false, clash);
  assertSingboxGraph(singbox.config);
  assert.equal(singbox.info.proxy_count, 1);
  assert.equal(singbox.info.skipped, 1);
  assert.deepEqual(singbox.info.countries.map(group => [group.key, group.count]), [['S|a', 1], ['S|b', 1]]);
  assert.equal(singbox.config.outbounds.some(outbound => outbound.type === 'urltest' || outbound.tag === sourceC.label), false);
  assert.equal(singbox.info.group_count, 4);
});

test('the exact shared-source membership limit exports without truncation and rejects the next reference', () => {
  const memberships = Array.from({ length: 4 }, (_, index) => ({ key: 'S|' + index, label: 'Source ' + index }));
  const nodes = Array.from({ length: 5000 }, (_, index) => node('node-' + index, { export_groups: memberships }));
  const result = buildConfig(nodes);
  assert.equal(MAX_EXPORT_GROUP_MEMBERSHIPS, 20_000);
  assert.equal(result.info.countries.reduce((count, group) => count + group.count, 0), MAX_EXPORT_GROUP_MEMBERSHIPS);
  assert.equal(result.info.proxy_count, 5000);
  const yaml = parse(configYAML(result.config));
  assertClashGraph(yaml);
  for (const membership of memberships) {
    const group = yaml['proxy-groups'].find((item: any) => item.name === membership.label);
    assert.equal(group.proxies.length, 5002);
  }
  nodes[0] = { ...nodes[0], export_groups: [...memberships, { key: 'S|extra', label: 'Extra source' }] };
  for (const build of [buildConfig, toSingboxConfig]) {
    assert.throws(() => build(nodes), error => error instanceof PublicError && /20,000/.test(error.message));
  }
});

test('duplicate source references and excluded nodes do not consume the membership allowance', () => {
  const memberships = Array.from({ length: 4 }, (_, index) => ({ key: 'S|' + index, label: 'Source ' + index }));
  const nodes = Array.from({ length: 5000 }, (_, index) => node('node-' + index, { export_groups: [...memberships, memberships[0]] }));
  nodes[0] = { ...nodes[0], disabled: true, export_groups: [{ key: 'S|disabled', label: 'Disabled' }] };
  nodes[1] = { ...nodes[1], status: 'dead', export_groups: [{ key: 'S|dead', label: 'Dead' }] };
  nodes[2] = { ...nodes[2], export_groups: [...memberships,
    ...Array.from({ length: 8 }, (_, index) => ({ key: 'S|extra-' + index, label: 'Extra ' + index }))] };
  const result = buildConfig(nodes, true);
  assert.equal(result.info.proxy_count, 4998);
  assert.equal(result.info.countries.reduce((count, group) => count + group.count, 0), MAX_EXPORT_GROUP_MEMBERSHIPS);
  assert.ok(result.info.countries.every(group => !['S|disabled', 'S|dead'].includes(group.key)));
});
