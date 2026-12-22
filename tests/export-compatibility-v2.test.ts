import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExportCompatibilityPlan, compareFormatReadiness, diagnoseExportCompatibility, filterExportReadyNodes, planExportFormatAssignments } from '../src/export-compatibility-v2.ts';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { checkExportPage, exportPreflight, parseExportPreflight } from '../src/export-preflight.ts';
import { normalizeNode, parsePayload } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

test('reports supported formats without exposing values', () => {
  const node = { id: 'node-1', detail: { type: 'vless', server: 'secret.example', port: 443, uuid: 'private-uuid', network: 'xhttp', 'xhttp-opts': { path: '/x' } } };
  const plan = buildExportCompatibilityPlan([node]);
  assert.deepEqual(plan.formats, ['base64', 'clash', 'links', 'mihomo', 'singbox']);
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'clash')?.status, 'lossless');
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'singbox')?.status, 'unsupported');
  assert.equal(plan.nodes[0].diagnostics.find(item => item.format === 'links')?.status, 'lossless');
  assert.deepEqual(plan.formatReadinessComparisons, [
    { from: 'base64', to: 'clash', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'base64', to: 'links', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'base64', to: 'mihomo', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'base64', to: 'singbox', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'clash', to: 'links', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'clash', to: 'mihomo', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'clash', to: 'singbox', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'links', to: 'mihomo', bothReady: 1, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'links', to: 'singbox', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'mihomo', to: 'singbox', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(plan), /secret\.example|private-uuid|\/x/);
});

test('per-format counts partition status and count each diagnostic code independently', () => {
  const endpoint = { server: 'private.example.invalid', port: 443 };
  const nodes = [
    { id: 'plain', detail: { ...endpoint, type: 'http' } },
    { id: 'omitted', detail: { ...endpoint, type: 'http', username: '' } },
    { id: 'incomplete', detail: { ...endpoint, type: 'tuic', port: -1 } },
  ];
  const plan = buildExportCompatibilityPlan(nodes, ['links', 'clash']);
  assert.deepEqual(plan.summary, { lossless: 1, partial: 1, unsupported: 4 });
  assert.deepEqual(plan.byFormat, [
    { format: 'clash', evaluatedNodes: 3, lossless: 1, partial: 1, unsupported: 1,
      losslessPercent: 33.3, partialPercent: 33.3, unsupportedPercent: 33.3, coverageBand: 'mostly_exportable', issueNodes: 2, missingCredentialNodes: 1,
      readyNodes: 1, degradedNodes: 1, blockedNodes: 1,
      multipleMissingCredentialNodes: 1, blockedCauses: { credentialsOnly: 0, credentialsWithLoss: 0, unsupportedOnly: 0, both: 1 },
      codeCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'EMPTY_FIELDS_OMITTED', count: 1 }, { code: 'PORT_INVALID', count: 1 }],
      issueCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'EMPTY_FIELDS_OMITTED', count: 1 }, { code: 'PORT_INVALID', count: 1 }],
      blockedIssueCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'PORT_INVALID', count: 1 }],
      singleBlockedIssueCounts: [], multipleBlockedIssueNodes: 1,
      droppedFieldCategories: [{ category: 'authentication', count: 1 }, { category: 'endpoint', count: 1 }, { category: 'protocol', count: 1 }],
      degradedIssueCounts: [{ code: 'EMPTY_FIELDS_OMITTED', count: 1 }] },
    { format: 'links', evaluatedNodes: 3, lossless: 0, partial: 0, unsupported: 3,
      losslessPercent: 0, partialPercent: 0, unsupportedPercent: 100, coverageBand: 'all_unsupported', issueNodes: 3, missingCredentialNodes: 1,
      readyNodes: 0, degradedNodes: 0, blockedNodes: 3,
      multipleMissingCredentialNodes: 1, blockedCauses: { credentialsOnly: 0, credentialsWithLoss: 0, unsupportedOnly: 2, both: 1 },
      codeCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'PORT_INVALID', count: 1 }, { code: 'PROTOCOL_UNSUPPORTED', count: 2 }],
      issueCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'PORT_INVALID', count: 1 }, { code: 'PROTOCOL_UNSUPPORTED', count: 2 }],
      blockedIssueCounts: [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'PORT_INVALID', count: 1 },
        { code: 'PROTOCOL_UNSUPPORTED', count: 2 }], degradedIssueCounts: [],
      singleBlockedIssueCounts: [{ code: 'PROTOCOL_UNSUPPORTED', count: 2 }], multipleBlockedIssueNodes: 1,
      droppedFieldCategories: [{ category: 'authentication', count: 1 }, { category: 'endpoint', count: 3 }, { category: 'protocol', count: 3 }] },
  ]);
  assert.deepEqual(plan.byFormat, buildExportCompatibilityPlan([...nodes].reverse(), ['clash', 'links']).byFormat);
  assert.deepEqual(plan.formatReadinessComparisons, [{ from: 'clash', to: 'links', bothReady: 0,
    fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 2, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 }]);
  assert.doesNotMatch(JSON.stringify(plan.byFormat), /private|incomplete|plain|username|tuic/);
  assert.deepEqual(buildExportCompatibilityPlan([], ['base64']).byFormat, [
    { format: 'base64', evaluatedNodes: 0, lossless: 0, partial: 0, unsupported: 0,
      losslessPercent: null, partialPercent: null, unsupportedPercent: null, coverageBand: 'no_samples', issueNodes: 0, missingCredentialNodes: 0,
      readyNodes: 0, degradedNodes: 0, blockedNodes: 0, codeCounts: [], issueCounts: [],
      multipleMissingCredentialNodes: 0, blockedCauses: { credentialsOnly: 0, credentialsWithLoss: 0, unsupportedOnly: 0, both: 0 },
      blockedIssueCounts: [], degradedIssueCounts: [], singleBlockedIssueCounts: [], multipleBlockedIssueNodes: 0, droppedFieldCategories: [] },
  ]);
  assert.deepEqual(buildExportCompatibilityPlan([], ['base64', 'links']).formatReadinessComparisons,
    [{ from: 'base64', to: 'links', bothReady: 0, fromOnlyReady: 0, toOnlyReady: 0, neitherReady: 0,
      fromOnlyEvaluated: 0, toOnlyEvaluated: 0 }]);
});

test('format readiness comparisons are bounded to requested formats and do not expose node metadata', () => {
  const plan = buildExportCompatibilityPlan([
    { id: 'private-one', detail: { server: 'private.invalid', port: 443, type: 'vless', uuid: 'SECRET', network: 'xhttp', 'xhttp-opts': { path: '/secret' } } },
    { id: 'private-two', detail: { server: 'private.invalid', port: 443, type: 'snell', psk: 'SECRET' } },
  ], ['links', 'clash', 'singbox']);
  assert.deepEqual(plan.formats, ['clash', 'links', 'singbox']);
  assert.deepEqual(plan.formatReadinessComparisons, [
    { from: 'clash', to: 'links', bothReady: 1, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'clash', to: 'singbox', bothReady: 0, fromOnlyReady: 2, toOnlyReady: 0, neitherReady: 0, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
    { from: 'links', to: 'singbox', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 1, fromOnlyEvaluated: 0, toOnlyEvaluated: 0 },
  ]);
  for (const comparison of plan.formatReadinessComparisons) {
    assert.equal(comparison.bothReady + comparison.fromOnlyReady + comparison.toOnlyReady + comparison.neitherReady +
      comparison.fromOnlyEvaluated + comparison.toOnlyEvaluated, 2);
  }
  assert.deepEqual(buildExportCompatibilityPlan(plan.nodes.map(node => ({ id: node.id, detail: {} })), ['clash']).formatReadinessComparisons, []);
  assert.doesNotMatch(JSON.stringify(plan.formatReadinessComparisons), /private|SECRET|private\.invalid/);
});

test('format readiness comparisons intersect ids and count unpaired evaluations separately', () => {
  assert.deepEqual(compareFormatReadiness([
    { format: 'clash', ready: new Map([['same', true], ['only-from', true], ['blocked', false]]) },
    { format: 'links', ready: new Map([['same', false], ['only-to', true], ['blocked', false]]) },
  ]), [{ from: 'clash', to: 'links', bothReady: 0, fromOnlyReady: 1, toOnlyReady: 0, neitherReady: 1,
    fromOnlyEvaluated: 1, toOnlyEvaluated: 1 }]);
});

test('fallback recommendations rank formats that recover blocked exports without exposing node data', () => {
  const plan = buildExportCompatibilityPlan([
    { id: 'xhttp-node', detail: { type: 'vless', server: 'private.invalid', port: 443, uuid: 'SECRET', network: 'xhttp', 'xhttp-opts': { path: '/secret' } } },
    { id: 'unknown-node', detail: { type: 'private-protocol', server: 'private.invalid', port: 443 } },
  ], ['singbox', 'links', 'clash']);
  assert.deepEqual(plan.fallbackRecommendations, [
    { format: 'clash', alternatives: [
      { format: 'links', recoveredNodes: 0, blockedInBoth: 1, lostReadyNodes: 0 },
      { format: 'singbox', recoveredNodes: 0, blockedInBoth: 1, lostReadyNodes: 1 },
    ] },
    { format: 'links', alternatives: [
      { format: 'clash', recoveredNodes: 0, blockedInBoth: 1, lostReadyNodes: 0 },
      { format: 'singbox', recoveredNodes: 0, blockedInBoth: 1, lostReadyNodes: 1 },
    ] },
    { format: 'singbox', alternatives: [
      { format: 'clash', recoveredNodes: 1, blockedInBoth: 1, lostReadyNodes: 0 },
      { format: 'links', recoveredNodes: 1, blockedInBoth: 1, lostReadyNodes: 0 },
    ] },
  ]);
  assert.deepEqual(plan.fallbackRecommendations, buildExportCompatibilityPlan([
    { id: 'unknown-node', detail: { type: 'private-protocol', server: 'private.invalid', port: 443 } },
    { id: 'xhttp-node', detail: { type: 'vless', server: 'private.invalid', port: 443, uuid: 'SECRET', network: 'xhttp', 'xhttp-opts': { path: '/secret' } } },
  ], ['clash', 'links', 'singbox']).fallbackRecommendations);
  assert.deepEqual(buildExportCompatibilityPlan([
    { id: 'ready', detail: pinDetail() },
  ], ['links']).fallbackRecommendations, []);
  assert.deepEqual(buildExportCompatibilityPlan([
    { id: 'blocked', detail: { type: 'private-protocol', server: 'private.invalid', port: 443 } },
  ], ['links']).fallbackRecommendations, []);
  assert.doesNotMatch(JSON.stringify(plan.fallbackRecommendations), /private|SECRET|xhttp-node|unknown-node|secret/);
});

test('blocked diagnostics count distinct issues independently of credential fields and support notices', () => {
  const endpoint = { server: 'private.invalid', port: 443 };
  const plan = buildExportCompatibilityPlan([
    { id: 'invalid', detail: { ...endpoint, type: 'vless', uuid: 'secret', port: -1 } },
    { id: 'two-fields', detail: { ...endpoint, type: 'tuic' } },
    { id: 'support-notice', detail: { ...pinDetail(), password: '' } },
    { id: 'two-issues', detail: { ...endpoint, type: 'tuic', uuid: '' } },
    { id: 'ready', detail: pinDetail() },
  ]);
  const links = plan.byFormat.find(row => row.format === 'links')!;
  assert.deepEqual(links.singleBlockedIssueCounts, [
    { code: 'AUTHENTICATION_FIELD_EMPTY', count: 2 }, { code: 'PORT_INVALID', count: 1 },
  ]);
  assert.equal(links.multipleBlockedIssueNodes, 1);
  for (const row of plan.byFormat) {
    const single = row.singleBlockedIssueCounts.reduce((total, item) => total + item.count, 0);
    assert.equal(single + row.multipleBlockedIssueNodes, row.blockedNodes);
  }
  assert.doesNotMatch(JSON.stringify(plan.byFormat), /secret|private|support-notice|password|uuid/);
});

test('ready-only export filtering matches diagnostics and returns disjoint exclusion reasons', () => {
  const nodes = [
    { id: 'ready', detail: { type: 'trojan', server: 'ready.invalid', port: 443, password: 'secret' }, marker: 1 },
    { id: 'missing-credential', detail: { type: 'trojan', server: 'missing.invalid', port: 443, password: '' }, marker: 2 },
    { id: 'partial', detail: { type: 'trojan', server: 'partial.invalid', port: 443, password: 'secret', custom: '' }, marker: 3 },
    { id: 'unsupported', detail: { type: 'private-protocol', server: 'unsupported.invalid', port: 443 }, marker: 4 },
  ];
  const result = filterExportReadyNodes(nodes, 'clash');
  assert.deepEqual(result.nodes, [nodes[0]]);
  assert.deepEqual(result.excluded, { partial: 1, unsupported: 1, missingCredentials: 1 });
  assert.equal(Object.values(result.excluded).reduce((sum, count) => sum + count, result.nodes.length), nodes.length);
  assert.deepEqual(filterExportReadyNodes(nodes, 'links'), { nodes: [nodes[0]],
    excluded: { partial: 1, unsupported: 1, missingCredentials: 1 } });
  assert.throws(() => filterExportReadyNodes(nodes, 'surge' as any), /导出格式无效/);
  assert.throws(() => filterExportReadyNodes(new Array(5001), 'clash'), /范围无效/);
});

test('blocked causes count each node once and separate missing fields from unsupported diagnostics', () => {
  const endpoint = { server: 'private.invalid', port: 443 };
  const nodes = [
    { id: 'missing-two', detail: { ...endpoint, type: 'tuic' } },
    { id: 'missing-one', detail: { ...endpoint, type: 'tuic', uuid: 'secret' } },
    { id: 'loss', detail: { ...endpoint, type: 'trojan', PRIVATE_KEY: '' } },
    { id: 'unknown', detail: { ...endpoint, type: 'unknown' } },
    { id: 'bad-port', detail: { ...endpoint, type: 'ss', port: -1 } },
    { id: 'degraded', detail: { ...endpoint, type: 'http', username: '' } },
    { id: 'ready', detail: { ...endpoint, type: 'trojan', password: 'secret' } },
  ];
  const plan = buildExportCompatibilityPlan(nodes);
  const clash = plan.byFormat.find(row => row.format === 'clash')!;
  assert.deepEqual(clash.blockedCauses, { credentialsOnly: 2, credentialsWithLoss: 1, unsupportedOnly: 1, both: 1 });
  for (const row of plan.byFormat) {
    const { credentialsOnly, credentialsWithLoss, unsupportedOnly, both } = row.blockedCauses;
    assert.equal(credentialsOnly + credentialsWithLoss + both, row.missingCredentialNodes);
    assert.equal(unsupportedOnly + both, row.unsupported);
    assert.equal(row.missingCredentialNodes + unsupportedOnly, row.blockedNodes);
    assert.equal(row.multipleMissingCredentialNodes, 2);
  }
  assert.deepEqual(buildExportCompatibilityPlan([...nodes].reverse()).byFormat, plan.byFormat);
  assert.doesNotMatch(JSON.stringify(plan.byFormat), /private|secret|bad-port|missing-two|username|password|uuid/i);
});

test('sample coverage buckets distinguish lossless, partial, unsupported and bounded rounding', () => {
  const plain = { id: 'plain', detail: { type: 'http', server: 'edge.invalid', port: 443 } };
  const partial = { id: 'partial', detail: { type: 'http', server: 'edge.invalid', port: 443, username: '' } };
  const unsupported = { id: 'unsupported', detail: { type: 'unknown', server: 'edge.invalid', port: 443 } };
  const singleLossless = buildExportCompatibilityPlan([plain], ['clash']).byFormat[0];
  assert.equal(singleLossless.losslessPercent, 100);
  assert.equal(singleLossless.partialPercent, 0);
  assert.equal(singleLossless.unsupportedPercent, 0);
  assert.equal(singleLossless.coverageBand, 'all_lossless');
  const allPartial = buildExportCompatibilityPlan([partial], ['clash']).byFormat[0];
  assert.equal(allPartial.coverageBand, 'all_exportable_with_loss');
  const withLoss = buildExportCompatibilityPlan([plain, partial], ['clash']).byFormat[0];
  assert.equal(withLoss.coverageBand, 'all_exportable_with_loss');
  assert.equal(withLoss.issueNodes, 1);
  const mixed = buildExportCompatibilityPlan([plain, partial, unsupported], ['clash']).byFormat[0];
  assert.equal(mixed.losslessPercent, 33.3);
  assert.equal(mixed.partialPercent, 33.3);
  assert.equal(mixed.unsupportedPercent, 33.3);
  assert.equal(mixed.coverageBand, 'mostly_exportable');
  const tied = buildExportCompatibilityPlan([plain, partial, unsupported, unsupported], ['clash']).byFormat[0];
  assert.equal(tied.unsupportedPercent, 50);
  assert.equal(tied.coverageBand, 'evenly_split');
  const mostlyUnsupported = buildExportCompatibilityPlan([plain, unsupported, unsupported], ['clash']).byFormat[0];
  assert.equal(mostlyUnsupported.coverageBand, 'mostly_unsupported');
  const mostlyExportable = buildExportCompatibilityPlan([plain, partial, partial, unsupported], ['clash']).byFormat[0];
  assert.equal(mostlyExportable.coverageBand, 'mostly_exportable');
  assert.deepEqual(buildExportCompatibilityPlan([unsupported, plain, partial], ['clash']).byFormat, [mixed]);
  const inventory = Array.from({ length: 500 }, (_, index) => ({ ...(index % 2 ? unsupported : plain), id: `node-${index}` }));
  const maximum = buildExportCompatibilityPlan(inventory, ['clash']).byFormat[0];
  assert.equal(maximum.evaluatedNodes, 500);
  assert.equal(maximum.unsupportedPercent, 50);
  assert.equal(maximum.coverageBand, 'evenly_split');
  const nearby = buildExportCompatibilityPlan(inventory.slice(1), ['clash']).byFormat[0];
  assert.equal(nearby.unsupportedPercent, 50.1);
  assert.equal(nearby.coverageBand, 'mostly_unsupported');
  assert.throws(() => buildExportCompatibilityPlan([...inventory, plain], ['clash']), /范围无效/);
});

test('actionability counts partition the sample without treating missing credentials as ready', () => {
  const plan = buildExportCompatibilityPlan([
    { id: 'ready', detail: { type: 'http', server: 'edge.invalid', port: 443, username: 'user', password: 'secret' } },
    { id: 'degraded', detail: { type: 'http', server: 'edge.invalid', port: 443, username: '' } },
    { id: 'missing-credential', detail: { type: 'trojan', server: 'edge.invalid', port: 443, password: '' } },
    { id: 'unsupported', detail: { type: 'unknown', server: 'edge.invalid', port: 443 } },
  ], ['clash']).byFormat[0];
  assert.deepEqual([plan.readyNodes, plan.degradedNodes, plan.blockedNodes], [1, 1, 2]);
  assert.equal(plan.readyNodes + plan.degradedNodes + plan.blockedNodes, plan.evaluatedNodes);
  assert.equal(plan.issueNodes, 3);
  assert.equal(plan.missingCredentialNodes, 1);
  assert.deepEqual(plan.blockedIssueCounts, [
    { code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'NODE_UNEXPORTABLE', count: 1 },
  ]);
  assert.deepEqual(plan.degradedIssueCounts, [{ code: 'EMPTY_FIELDS_OMITTED', count: 1 }]);
});

test('readiness issue counts partition actionable reasons by blocked and degraded state', () => {
  const result = buildExportCompatibilityPlan([
    { id: 'blocked', detail: { type: 'unknown', server: 'edge.invalid', port: 443 } },
    { id: 'blocked-missing', detail: { type: 'trojan', server: 'edge.invalid', port: 443, password: '' } },
    { id: 'degraded', detail: { type: 'http', server: 'edge.invalid', port: 443, username: '' } },
    { id: 'ready', detail: { type: 'http', server: 'edge.invalid', port: 443, username: 'user', password: 'secret' } },
  ], ['clash']).byFormat[0];
  assert.deepEqual([result.readyNodes, result.degradedNodes, result.blockedNodes], [1, 1, 2]);
  assert.deepEqual(result.blockedIssueCounts, [
    { code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }, { code: 'NODE_UNEXPORTABLE', count: 1 },
  ]);
  assert.deepEqual(result.degradedIssueCounts, [{ code: 'EMPTY_FIELDS_OMITTED', count: 1 }]);
  assert.deepEqual(result.issueCounts, [...result.blockedIssueCounts, ...result.degradedIssueCounts]
    .sort((left, right) => left.code < right.code ? -1 : left.code > right.code ? 1 : 0));
});

test('dropped-field categories count each node once per category without exposing keys or values', () => {
  const nodes = [
    { id: 'first', detail: { type: 'http', server: 'edge.invalid', port: 443, username: '' } },
    { id: 'second', detail: { type: 'http', server: 'edge.invalid', port: 443, username: '', password: '' } },
    { id: 'invalid-port', detail: { type: 'http', server: 'edge.invalid', port: 0, tls: true, sni: 'edge.invalid',
      PRIVATE_KEY: 'PRIVATE_VALUE', PRIVATE_EXTRA: true, network: 'tcp' } },
  ];
  const plan = buildExportCompatibilityPlan(nodes, ['clash']);
  assert.deepEqual(plan.byFormat[0].droppedFieldCategories, [
    { category: 'authentication', count: 2 }, { category: 'endpoint', count: 1 }, { category: 'other', count: 1 },
    { category: 'protocol', count: 1 }, { category: 'tls', count: 1 }, { category: 'transport', count: 1 },
  ]);
  assert.deepEqual(plan.byFormat, buildExportCompatibilityPlan([...nodes].reverse(), ['clash']).byFormat);
  assert.doesNotMatch(JSON.stringify(plan.byFormat), /PRIVATE|edge|first|second|password|username|sni/);
});

test('protocol coverage rejects unrecognized names and reports missing Snell keys without changing output', () => {
  const detail = { type: 'snell', server: 'edge.invalid', port: 443 };
  const snell = diagnoseExportCompatibility({ id: 'node', detail }, 'mihomo');
  assert.equal(snell.status, 'lossless');
  assert.equal(snell.missingCredentialCount, 1);
  assert.deepEqual(snell.codes, ['AUTHENTICATION_FIELD_EMPTY']);
  for (const type of ['unknown', 'constructor', 'toString', '__proto__']) {
    const diagnostic = diagnoseExportCompatibility({ id: 'node', detail: { ...detail, type } }, 'clash');
    assert.deepEqual(diagnostic.codes, ['NODE_UNEXPORTABLE']);
    assert.equal(diagnostic.status, 'unsupported');
    assert.equal(diagnostic.credentialCoveragePercent, null);
  }
});

test('Clash diagnostics match fields emitted by the actual config builder', () => {
  const detail = { type: 'vless', server: 'edge.example', port: 443, uuid: 'private',
    'client-fingerprint': 'chrome', 'empty-option': '', 'missing-option': null, password: '' };
  const output = buildConfig([{ id: 'node-1', name: 'edge', detail, fingerprint: '', country: '', status: 'unknown',
    latency_ms: null, fail_reason: null, last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false,
    node_group: '', clash_delay_ms: null, clash_delay_at: null, source: '', created: '' } as any]).config.proxies[0];
  const report = diagnoseExportCompatibility({ id: 'node-1', detail }, 'clash');

  assert.deepEqual(report.preservedFields, Object.keys(output).filter(key => key !== 'name').sort((left, right) => left.localeCompare(right)));
  assert.deepEqual(report.droppedFields, ['empty-option', 'missing-option']);
  assert.equal(report.fieldCoveragePercent, 75);
  assert.deepEqual(report.fieldCounts, { provided: 8, preserved: 6, dropped: 2 });
  assert.equal(output.password, '');
  assert.equal(output['client-fingerprint'], 'chrome');
});

test('covers pinSHA256 and unsupported native link protocols', () => {
  const pin = { id: 'pin', detail: { type: 'hysteria2', server: 'edge', port: 443, password: 'secret', fingerprint: 'ab'.repeat(32) } };
  const http = { id: 'http', detail: { type: 'http', server: 'edge', port: 80, username: 'u', password: 'secret' } };
  assert.equal(diagnoseExportCompatibility(pin, 'links').status, 'lossless');
  assert.ok(diagnoseExportCompatibility(pin, 'links').codes.includes('PIN_SHA256_SUPPORTED'));
  assert.equal(diagnoseExportCompatibility(pin, 'clash').codes.includes('PIN_SHA256_SUPPORTED'), false);
  assert.equal(diagnoseExportCompatibility(pin, 'singbox').codes.includes('PIN_SHA256_SUPPORTED'), false);
  assert.equal(diagnoseExportCompatibility(http, 'links').status, 'unsupported');
});

test('marks standalone Hysteria2 obfs passwords unsupported by sing-box', () => {
  const detail = { type: 'hysteria2', server: 'edge', port: 443, password: 'secret', 'obfs-password': 'orphan-secret' };
  const singbox = diagnoseExportCompatibility({ id: 'orphan-obfs', detail }, 'singbox');
  assert.equal(singbox.status, 'unsupported');
  assert.deepEqual(singbox.codes, ['FIELDS_NOT_ENCODABLE']);
  assert.ok(singbox.droppedFields.includes('obfs-password'));
  assert.equal(diagnoseExportCompatibility({ id: 'orphan-obfs', detail }, 'links').status, 'lossless');
});

test('non-boolean UDP flags are blocked instead of silently changing to enabled', () => {
  const values = ['false', 'true', '', 0, 1, {}, []];
  for (const value of values) {
    const node = { id: 'invalid-udp', detail: { type: 'vless', server: 'edge.example', port: 443,
      uuid: '11111111-1111-4111-8111-111111111111', udp: value } };
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      const diagnostic = diagnoseExportCompatibility(node, format);
      assert.equal(diagnostic.status, 'unsupported', `${format}/${String(value)}`);
      assert.deepEqual(diagnostic.issues, [{ code: 'UDP_FLAG_INVALID', fields: ['udp'] }]);
      const report = exportPreflight([node as NodeRecord], parseExportPreflight(new URLSearchParams({ format })),
        { exclude_dead_in_sub: false, clash_dns: false }).reports[0];
      assert.deepEqual(report.checks, [{ id: node.id, status: 'blocked', codes: ['UDP_FLAG_INVALID'], fields: ['udp'] }]);
      assert.equal(report.issues.length, 1);
      assert.equal(report.issues[0].severity, 'error');
      assert.deepEqual(report.issues[0].fields, ['udp']);
    }
    assert.equal(buildConfig([node as any]).config.proxies.length, 0);
    assert.equal(toSingboxConfig([node as any]).info.proxy_count, 0);
    assert.equal(exportLinks([node as any]).proxy_count, 0);
  }
  const text = toLink({ type: 'vless', server: 'edge.example', port: 443,
    uuid: '11111111-1111-4111-8111-111111111111', udp: 'false' }, 'invalid-udp');
  assert.equal(text, null);
});

test('Reality options require enabled TLS and a nonblank key in every export', () => {
  const invalid = [
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', 'reality-opts': { 'public-key': 'key' } },
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', tls: false,
      'reality-opts': { 'public-key': 'key' } },
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', tls: true,
      'reality-opts': { 'public-key': '   ' } },
  ];
  for (const detail of invalid) {
    const node = { id: 'bad-reality', name: 'bad-reality', detail } as NodeRecord;
    assert.throws(() => normalizeNode(detail), /Reality/);
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      const diagnostic = diagnoseExportCompatibility(node, format);
      assert.equal(diagnostic.status, 'unsupported', format);
      assert.deepEqual(diagnostic.issues, [{ code: 'REALITY_FIELDS_INVALID', fields: ['reality-opts'] }], format);
      const check = checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0];
      assert.equal(check.status, 'blocked');
      assert.deepEqual(check.fields, ['reality-opts']);
    }
    assert.equal(buildConfig([node]).info.proxy_count, 0);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0);
    assert.equal(exportLinks([node]).proxy_count, 0);
  }

  const valid = normalizeNode({ type: 'vless', server: 'edge.example', port: 443, uuid: 'private', tls: true,
    'reality-opts': { 'public-key': 'key', 'short-id': 'ab12' } });
  const node = { id: 'good-reality', name: valid.name, detail: valid.detail } as NodeRecord;
  for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
    assert.equal(diagnoseExportCompatibility(node, format).status, 'lossless', format);
    assert.equal(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status, 'verified', format);
  }
});

test('link encoding rejects field delimiters and malformed Unicode instead of changing values', () => {
  const commaAlpn = { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', tls: true, alpn: ['custom,proto'] };
  for (const type of ['vless', 'vmess']) {
    const node = { id: 'comma-alpn', name: 'comma-alpn', detail: { ...commaAlpn, type } } as NodeRecord;
    for (const format of ['links', 'base64'] as const) {
      const report = diagnoseExportCompatibility(node, format);
      assert.equal(report.status, 'unsupported', `${type}/${format}`);
      assert.deepEqual(report.issues, [{ code: 'LINK_ALPN_UNSUPPORTED', fields: ['alpn'] }]);
      assert.equal(exportLinks([node], false, format === 'base64').proxy_count, 0);
    }
    for (const format of ['clash', 'mihomo', 'singbox'] as const) {
      assert.equal(diagnoseExportCompatibility(node, format).status, 'lossless', `${type}/${format}`);
      assert.equal(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status,
        'verified', `${type}/${format}`);
    }
    const ordinary = { ...node, detail: { ...node.detail, alpn: ['h2', 'http/1.1'] } };
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      assert.equal(checkExportPage([ordinary], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status,
        'verified', `${type}/${format}/ordinary-list`);
    }
  }

  const invalidLinks = [
    { type: 'ss', server: 'edge.example', port: 443, cipher: 'method:variant', password: 'private' },
    { type: 'ssr', server: 'edge.example', port: 443, cipher: 'aes-128-cfb', protocol: 'auth:variant',
      password: 'private', obfs: 'plain' },
    { type: 'hysteria2', server: 'edge.example', port: 443, password: 'private', fingerprint: ['ab'.repeat(32)] },
  ];
  for (const detail of invalidLinks) assert.equal(toLink(detail, 'invalid'), null, detail.type);
  for (const field of ['cipher', 'protocol', 'obfs']) {
    for (const delimiter of [':', '/?']) {
      const detail = { type: 'ssr', server: 'edge.example', port: 443, cipher: 'aes-128-cfb', password: 'private',
        protocol: 'origin', obfs: 'plain', [field]: `before${delimiter}after` };
      const node = { id: 'ssr-delimiter', name: 'ssr-delimiter', detail } as NodeRecord;
      assert.equal(toLink(detail, 'invalid'), null, `${field}/${delimiter}`);
      for (const format of ['clash', 'mihomo'] as const) {
        assert.equal(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status, 'verified');
      }
      for (const format of ['links', 'base64'] as const) {
        assert.equal(diagnoseExportCompatibility(node, format).status, 'unsupported');
        assert.equal(exportLinks([node], false, format === 'base64').proxy_count, 0);
      }
    }
  }

  const bracketed = { type: 'vless', server: '[2001:db8::1]', port: 443, uuid: 'private' };
  const bracketedLink = toLink(bracketed, 'ipv6');
  assert.equal(parsePayload(bracketedLink!).nodes[0].detail.server, '2001:db8::1');
  const bracketedDnsLink = toLink({ ...bracketed, server: '[edge.example]' }, 'bracketed-dns');
  assert.ok(bracketedDnsLink);
  assert.equal(parsePayload(bracketedDnsLink).nodes[0].detail.server, 'edge.example');
  const malformedUnicode = { ...bracketed, server: 'edge.example' };
  const node = { id: 'malformed-name', name: `bad-${String.fromCharCode(0xd800)}`, detail: malformedUnicode } as NodeRecord;
  assert.doesNotThrow(() => exportLinks([node]));
  assert.equal(exportLinks([node]).skipped, 1);
  for (const surrogate of [0xd800, 0xdc00]) {
    const invalid = { ...malformedUnicode, uuid: `bad-${String.fromCharCode(surrogate)}` };
    assert.equal(toLink(invalid, 'invalid-credential'), null);
  }
  const valid = { ...node, id: 'valid', name: '🧭 + % # 中' };
  for (const encoded of [false, true]) {
    const output = exportLinks([node, valid], false, encoded);
    assert.equal(output.proxy_count, 1);
    assert.equal(output.skipped, 1);
    assert.equal(parsePayload(output.text).nodes[0].name, valid.name);
  }
});

test('malformed HTTP and XHTTP options are not counted as exportable YAML', () => {
  const details = [
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', network: 'http',
      'http-opts': { headers: { Host: 123 } } },
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', network: 'xhttp',
      'xhttp-opts': { mode: 'future-mode' } },
    { type: 'vless', server: 'edge.example', port: 443, uuid: 'private', network: 'xhttp',
      'xhttp-opts': { extra: [] } },
  ];
  for (const detail of details) {
    const node = { id: 'malformed-transport', name: 'malformed', detail } as NodeRecord;
    assert.throws(() => normalizeNode(detail));
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      assert.equal(diagnoseExportCompatibility(node, format).status, 'unsupported', format);
    }
    assert.equal(buildConfig([node]).info.proxy_count, 0);
  }
});

test('reports transport support codes only for link formats', () => {
  const xhttp = { id: 'xhttp', detail: { type: 'vless', server: 'edge', port: 443, uuid: 'private', network: 'xhttp',
    'xhttp-opts': { path: '/' } } };
  assert.ok(diagnoseExportCompatibility(xhttp, 'links').codes.includes('XHTTP_LINK_SUPPORTED'));
  assert.ok(diagnoseExportCompatibility(xhttp, 'base64').codes.includes('XHTTP_LINK_SUPPORTED'));
  assert.equal(diagnoseExportCompatibility(xhttp, 'clash').codes.includes('XHTTP_LINK_SUPPORTED'), false);
  assert.equal(diagnoseExportCompatibility(xhttp, 'mihomo').codes.includes('XHTTP_LINK_SUPPORTED'), false);
});

test('reports absent required credentials without changing compatibility status or exposing values', () => {
  const missing = { id: 'missing', detail: { type: 'vless', server: 'edge', port: 443 } };
  const complete = { id: 'complete', detail: { ...missing.detail, uuid: 'secret' } };
  const missingReport = diagnoseExportCompatibility(missing, 'links');
  assert.equal(missingReport.status, 'lossless');
  assert.ok(missingReport.codes.includes('AUTHENTICATION_FIELD_EMPTY'));
  assert.equal(missingReport.missingCredentialCount, 1);
  assert.equal(missingReport.credentialCoveragePercent, 0);
  assert.deepEqual(missingReport.issues, [{ code: 'AUTHENTICATION_FIELD_EMPTY', fields: ['uuid'] }]);
  const missingTuic = diagnoseExportCompatibility({ id: 'tuic', detail: { type: 'tuic', server: 'edge', port: 443, uuid: '', password: '' } }, 'links');
  assert.equal(missingTuic.missingCredentialCount, 2);
  assert.equal(missingTuic.credentialCoveragePercent, 0);
  assert.deepEqual(missingTuic.issues, [
    { code: 'AUTHENTICATION_FIELD_EMPTY', fields: ['password', 'uuid'] },
    { code: 'EMPTY_FIELDS_OMITTED', fields: ['uuid'] },
  ]);
  const completeReport = diagnoseExportCompatibility(complete, 'links');
  assert.equal(completeReport.missingCredentialCount, 0);
  assert.equal(completeReport.credentialCoveragePercent, 100);
  assert.equal(diagnoseExportCompatibility({ id: 'http', detail: { type: 'http', server: 'edge', port: 443 } }, 'links').credentialCoveragePercent, null);
  assert.equal(diagnoseExportCompatibility(complete, 'links').codes.includes('AUTHENTICATION_FIELD_EMPTY'), false);
  assert.match(JSON.stringify(missingReport), /"fields":\["uuid"\]/);
  assert.doesNotMatch(JSON.stringify(missingReport), /secret|edge/);
  assert.deepEqual(buildExportCompatibilityPlan([missing], ['links']).byFormat[0].issueCounts,
    [{ code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 }]);
  const missingAnyTlsEch = diagnoseExportCompatibility({ id: 'missing-ech', detail: {
    type: 'anytls', server: 'edge', port: 443, tls: true, 'ech-opts': { enable: true, config: 'AQ==' },
  } }, 'singbox');
  assert.equal(missingAnyTlsEch.status, 'lossless');
  assert.deepEqual(missingAnyTlsEch.codes, ['AUTHENTICATION_FIELD_EMPTY']);
});

test('Hysteria v1 missing auth-str is not classified as a missing credential', () => {
  const node = { id: 'hysteria', detail: { type: 'hysteria', server: 'edge', port: 443 } };
  for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
    const report = diagnoseExportCompatibility(node, format);
    assert.equal(report.status, 'lossless', format);
    assert.equal(report.missingCredentialCount, 0, format);
    assert.equal(report.credentialCoveragePercent, null, format);
    assert.equal(report.codes.includes('AUTHENTICATION_FIELD_EMPTY'), false, format);
    assert.deepEqual(filterExportReadyNodes([node], format), {
      nodes: [node], excluded: { partial: 0, unsupported: 0, missingCredentials: 0 },
    });
  }
});

test('diagnostics expose fields that valid exporters intentionally omit', () => {
  const udp = { id: 'udp-off', detail: { type: 'vless', server: 'edge', port: 443,
    uuid: 'private', udp: false } };
  const udpReport = diagnoseExportCompatibility(udp, 'singbox');
  assert.equal(udpReport.status, 'partial');
  assert.deepEqual(udpReport.droppedFields, ['udp']);
  assert.deepEqual(udpReport.issues, [{ code: 'FIELDS_NOT_ENCODABLE', fields: ['udp'] }]);
  assert.deepEqual(filterExportReadyNodes([udp], 'singbox').excluded, { partial: 1, unsupported: 0, missingCredentials: 0 });
  assert.equal(diagnoseExportCompatibility({ ...udp, detail: { ...udp.detail, udp: true } }, 'singbox').status, 'lossless');
  for (const format of ['links', 'base64'] as const) {
    const report = diagnoseExportCompatibility(udp, format);
    assert.equal(report.status, 'partial', format);
    assert.deepEqual(report.droppedFields, ['udp'], format);
    assert.deepEqual(report.issues, [{ code: 'FIELDS_NOT_ENCODABLE', fields: ['udp'] }], format);
  }

  const invalidBandwidth = { id: 'hysteria', detail: { type: 'hysteria', server: 'edge', port: 443, up: 'invalid' } };
  for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
    const report = diagnoseExportCompatibility(invalidBandwidth, format);
    assert.equal(report.status, 'partial', format);
    assert.deepEqual(report.droppedFields, ['up'], format);
    assert.deepEqual(report.issues, [{ code: 'FIELDS_NOT_ENCODABLE', fields: ['up'] }], format);
  }

  const malformedFingerprint = diagnoseExportCompatibility({ id: 'bad-fingerprint', detail: {
    type: 'vless', server: 'edge', port: 443, uuid: 'private', tls: true, 'client-fingerprint': { name: 'chrome' },
  } }, 'singbox');
  assert.equal(malformedFingerprint.status, 'unsupported');
  assert.ok(malformedFingerprint.droppedFields.includes('client-fingerprint'));
  const malformedEch = diagnoseExportCompatibility({ id: 'bad-ech', detail: {
    type: 'anytls', server: 'edge', port: 443, password: 'private', tls: true,
    'ech-opts': { enable: true, 'query-server-name': { name: 'resolver' } },
  } }, 'singbox');
  assert.equal(malformedEch.status, 'unsupported');
  assert.ok(malformedEch.droppedFields.includes('ech-opts'));
});

test('issue fields identify only safe keys while support notices stay out of issue buckets', () => {
  const omitted = diagnoseExportCompatibility({ id: 'omitted', detail: {
    type: 'vless', server: 'edge.invalid', port: 443, uuid: 'private', username: '', password: 'secret',
  } }, 'clash');
  assert.deepEqual(omitted.issues, [{ code: 'EMPTY_FIELDS_OMITTED', fields: ['username'] }]);
  const pin = diagnoseExportCompatibility({ id: 'pin', detail: {
    type: 'hysteria2', server: 'edge.invalid', port: 443, password: 'secret', fingerprint: 'ab'.repeat(32),
  } }, 'links');
  assert.deepEqual(pin.codes, ['PIN_SHA256_SUPPORTED']);
  assert.deepEqual(pin.issues, []);
  assert.equal(buildExportCompatibilityPlan([{ id: 'pin', detail: pinDetail() }], ['links']).byFormat[0].issueNodes, 0);
  assert.doesNotMatch(JSON.stringify([omitted, pin]), /edge\.invalid|private|secret/);
});

function pinDetail() {
  return { type: 'hysteria2', server: 'edge.invalid', port: 443, password: 'secret', fingerprint: 'ab'.repeat(32) };
}

test('reports fixed endpoint diagnostics aligned with actual exporter validation', () => {
  const base = { id: 'edge', detail: { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'private' } };
  for (const [detail, code] of [
    [{ ...base.detail, server: '   ' }, 'HOST_INVALID'],
    [{ ...base.detail, port: 0 }, 'PORT_INVALID'],
    [{ ...base.detail, port: 65536 }, 'PORT_INVALID'],
    [{ ...base.detail, port: 443.5 }, 'PORT_INVALID'],
  ] as const) {
    const result = diagnoseExportCompatibility({ id: base.id, detail }, 'clash');
    assert.equal(result.status, 'unsupported');
    assert.deepEqual(result.codes, [code]);
    assert.doesNotMatch(JSON.stringify(result), /edge\.example|private|443/);
  }
  assert.equal(diagnoseExportCompatibility({ ...base, detail: { ...base.detail, port: '443' } }, 'links').status, 'lossless');
});

test('endpoint diagnostics reject the same invalid persisted fields in every export format', () => {
  const formats = ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const;
  const detail = { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'private' };
  for (const [patch, code] of [
    [{ server: '' }, 'HOST_INVALID'],
    [{ server: '   ' }, 'HOST_INVALID'],
    [{ server: 'edge/path' }, 'HOST_INVALID'],
    [{ server: 'edge?private' }, 'HOST_INVALID'],
    [{ server: 'edge#private' }, 'HOST_INVALID'],
    [{ server: 'edge@private' }, 'HOST_INVALID'],
    [{ server: 'ed ge' }, 'HOST_INVALID'],
    [{ server: 'x'.repeat(254) }, 'HOST_INVALID'],
    [{ port: 0 }, 'PORT_INVALID'],
    [{ port: 65536 }, 'PORT_INVALID'],
    [{ port: 443.5 }, 'PORT_INVALID'],
    [{ port: 'bad' }, 'PORT_INVALID'],
  ] as const) {
    for (const format of formats) {
      const result = diagnoseExportCompatibility({ id: 'edge', detail: { ...detail, ...patch } }, format);
      assert.equal(result.status, 'unsupported', `${format}: ${code}`);
      assert.deepEqual(result.codes, [code]);
      assert.doesNotMatch(JSON.stringify(result), /edge\.example|private|443/);
      const node = { id: 'edge', name: 'edge', detail: { ...detail, ...patch }, disabled: false,
        pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
      assert.deepEqual(filterExportReadyNodes([node], format).excluded,
        { partial: 0, unsupported: 1, missingCredentials: 0 });
      assert.deepEqual(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0],
        { id: node.id, status: 'blocked', codes: [code], fields: [code === 'HOST_INVALID' ? 'server' : 'port'] });
      assert.equal(buildConfig([node]).info.proxy_count, 0);
    }
  }
});

test('Clash diagnostics share exporter validation without treating malformed fields as ready', () => {
  const endpoint = { server: 'edge.example.invalid', port: 443 };
  const details: Array<Record<string, unknown>> = [
    { type: 'vless', uuid: 123 },
    { type: 'vmess', uuid: 'private', alterId: true },
    { type: 'ss', cipher: 'aes-128-gcm', password: 'private', plugin: [] },
    { type: 'http', username: 123 },
    { type: 'vless', uuid: 'private', 'client-fingerprint': { name: 'chrome' } },
    { type: 'vless', uuid: 'private', alpn: { name: 'h2' } },
    { type: 'vless', uuid: 'private', network: [] },
    { type: 'vless', uuid: 'private', network: 'ws', 'ws-opts': { headers: { Host: 123 } } },
    { type: 'vless', uuid: 'private', network: 'grpc', 'grpc-opts': { 'grpc-service-name': 123 } },
    { type: 'vless', uuid: 'private', network: 'h2', 'h2-opts': { host: 123 } },
    { type: 'vless', uuid: 'private', network: 'http', 'http-opts': { path: 123 } },
    { type: 'vless', uuid: 'private', network: 'xhttp', 'xhttp-opts': { path: 123 } },
    ...['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'].map(type =>
      ({ type, password: 'private', uuid: 'private', tls: false })),
  ];
  for (const detail of details) {
    const node = { id: 'malformed', name: 'malformed', detail: { ...endpoint, ...detail }, disabled: false,
      pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
    assert.equal(buildConfig([node]).info.proxy_count, 0);
    for (const format of ['clash', 'mihomo'] as const) {
      const diagnostic = diagnoseExportCompatibility(node, format);
      assert.equal(diagnostic.status, 'unsupported', `${detail.type}: ${format}`);
      assert.ok(diagnostic.codes.includes('FIELDS_NOT_ENCODABLE'));
      assert.deepEqual(filterExportReadyNodes([node], format).excluded,
        { partial: 0, unsupported: 1, missingCredentials: 0 });
      const check = checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0];
      assert.equal(check.status, 'blocked');
      assert.ok(check.codes.includes('FIELDS_NOT_ENCODABLE'));
      assert.doesNotMatch(JSON.stringify([diagnostic, check]), /edge\.example|private|chrome|123/);
    }
  }
});

test('literal whitespace credentials and an explicit empty SS password remain export-ready', () => {
  const credentials = [
    { type: 'ss', cipher: 'none', password: '' },
    { type: 'ss', cipher: 'aes-128-gcm', password: '   ' },
    { type: 'ssr', cipher: 'aes-128-cfb', password: '   ', protocol: 'origin', obfs: 'plain' },
    { type: 'trojan', password: '   ' },
    { type: 'hysteria2', password: '   ' },
    { type: 'tuic', uuid: '11111111-1111-4111-8111-111111111111', password: '   ' },
    { type: 'anytls', password: '   ', tls: true },
    { type: 'snell', psk: '   ' },
  ];
  for (const credential of credentials) {
    const parsed = normalizeNode({ server: 'edge.example.invalid', port: 443, ...credential });
    const node = { id: 'literal', name: 'literal', detail: parsed.detail, disabled: false,
      pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
    assert.equal(buildConfig([node]).info.proxy_count, 1);
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      if (credential.type === 'snell' && format !== 'clash' && format !== 'mihomo' ||
          credential.type === 'ssr' && format === 'singbox') continue;
      const diagnostic = diagnoseExportCompatibility(node, format);
      assert.equal(diagnostic.status, 'lossless', `${credential.type}: ${format}`);
      assert.equal(diagnostic.missingCredentialCount, 0);
      assert.equal(diagnostic.credentialCoveragePercent, 100);
      assert.equal(diagnostic.codes.includes('AUTHENTICATION_FIELD_EMPTY'), false);
      assert.deepEqual(diagnostic.issues, []);
      assert.deepEqual(filterExportReadyNodes([node], format), {
        nodes: [node], excluded: { partial: 0, unsupported: 0, missingCredentials: 0 },
      });
      assert.deepEqual(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0],
        { id: node.id, status: 'verified', codes: [], fields: [] });
    }
  }
});

test('missing required credential advisories stay separate from valid field compatibility', () => {
  for (const [detail, field] of [
    [{ type: 'ss', cipher: 'none' }, 'password'],
    [{ type: 'trojan', password: '' }, 'password'],
    [{ type: 'vless' }, 'uuid'],
    [{ type: 'snell', psk: '' }, 'psk'],
  ] as const) {
    const node = { id: 'missing', name: 'missing', detail: { server: 'edge.example.invalid', port: 443, ...detail },
      disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
    for (const format of ['clash', 'mihomo'] as const) {
      const diagnostic = diagnoseExportCompatibility(node, format);
      assert.notEqual(diagnostic.status, 'unsupported');
      assert.equal(diagnostic.missingCredentialCount, 1);
      assert.deepEqual(diagnostic.issues.find(issue => issue.code === 'AUTHENTICATION_FIELD_EMPTY'),
        { code: 'AUTHENTICATION_FIELD_EMPTY', fields: [field] });
      assert.equal(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status, 'blocked');
    }
  }
});

test('invalid TLS switch types return a fixed diagnostic code without values', () => {
  const formats = ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const;
  for (const field of ['tls', 'skip-cert-verify'] as const) {
    for (const format of formats) {
      const result = diagnoseExportCompatibility({ id: 'edge', detail: {
        type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'private', [field]: 'false',
      } }, format);
      assert.equal(result.status, 'unsupported');
      assert.deepEqual(result.codes, ['TLS_FLAGS_INVALID']);
      assert.doesNotMatch(JSON.stringify(result), /edge\.example|private|false/);
    }
  }
});

test('uses the real exporter allowlist for protocol-specific Reality and transport options', () => {
  const reality = { id: 'vmess', detail: { type: 'vmess', server: 'edge', port: 443, uuid: 'private', tls: true,
    'reality-opts': { 'public-key': 'private-key' } } };
  const unrelatedTransport = { id: 'ss', detail: { type: 'ss', server: 'edge', port: 443, cipher: 'aes-128-gcm', password: 'private',
    'ws-opts': { path: '/not-supported-here' } } };
  assert.equal(diagnoseExportCompatibility(reality, 'links').status, 'unsupported');
  const report = diagnoseExportCompatibility(unrelatedTransport, 'singbox');
  assert.equal(report.status, 'unsupported');
  assert.deepEqual(report.issues, [{ code: 'FIELDS_NOT_ENCODABLE',
    fields: ['cipher', 'password', 'port', 'server', 'type', 'ws-opts'] }]);
  assert.ok(report.droppedFields.includes('ws-opts'));
  assert.doesNotMatch(JSON.stringify(report), /private|edge|not-supported-here/);
});

test('uses concrete export outcomes for value-level VMess, AnyTLS and ECH failures', () => {
  const vmess = { id: 'vmess-fp', detail: { type: 'vmess', server: 'edge', port: 443, uuid: 'private',
    tls: true, 'client-fingerprint': 'chrome' } };
  const anytls = { id: 'anytls-alpn', detail: { type: 'anytls', server: 'edge', port: 443, password: 'private',
    tls: true, alpn: ['h2'] } };
  const brokenEch = { id: 'anytls-ech', detail: { type: 'anytls', server: 'edge', port: 443, password: 'private',
    tls: true, 'ech-opts': { enable: true, config: 'invalid!' } } };

  const vmessLink = diagnoseExportCompatibility(vmess, 'links');
  assert.equal(vmessLink.status, 'unsupported');
  assert.ok(vmessLink.codes.includes('LINK_CLIENT_FINGERPRINT_UNSUPPORTED'));
  assert.equal(diagnoseExportCompatibility(anytls, 'base64').status, 'unsupported');
  assert.ok(diagnoseExportCompatibility(anytls, 'links').codes.includes('LINK_ALPN_UNSUPPORTED'));
  const echSingbox = diagnoseExportCompatibility(brokenEch, 'singbox');
  assert.equal(echSingbox.status, 'unsupported');
  assert.deepEqual(echSingbox.codes, ['SINGBOX_ECH_CONFIG_INVALID']);
  for (const result of [vmessLink, diagnoseExportCompatibility(anytls, 'links'), echSingbox]) {
    assert.doesNotMatch(JSON.stringify(result), /private|edge|chrome|h2|ECH data/i);
  }
});

test('rejects duplicate formats, oversized input and malformed ids', () => {
  assert.throws(() => buildExportCompatibilityPlan([{ id: 'bad id', detail: { type: 'ss' } }]), /输入无效/);
  assert.throws(() => buildExportCompatibilityPlan([], ['links', 'links']), /格式无效/);
});

test('bounds and validates diagnostic field names before returning them', () => {
  const base = { id: 'node', detail: { type: 'vless', server: 'edge', port: 443, uuid: 'private' } };
  for (const field of ['x'.repeat(65), 'private credential', 'token\nvalue', '💥']) {
    const detail = { ...base.detail, [field]: 'secret' };
    assert.throws(() => diagnoseExportCompatibility({ ...base, detail }, 'links'), /输入无效/);
    assert.throws(() => buildExportCompatibilityPlan([{ ...base, detail }]), /输入无效/);
  }
  const safeField = diagnoseExportCompatibility({ ...base, detail: { ...base.detail, 'custom-field_2': 'safe' } }, 'links');
  assert.equal(safeField.status, 'unsupported');
  assert.ok(safeField.droppedFields.includes('custom-field_2'));
});

test('reports a rounded field coverage percentage with null for empty detail', () => {
  const partial = diagnoseExportCompatibility({ id: 'node', detail: {
    type: 'vless', server: 'edge', port: 443, uuid: 'private', 'empty-option': '',
  } }, 'clash');
  assert.equal(partial.fieldCoveragePercent, 80);
  assert.deepEqual(partial.fieldCounts, { provided: 5, preserved: 4, dropped: 1 });
  const empty = diagnoseExportCompatibility({ id: 'node', detail: {} }, 'clash');
  assert.equal(empty.fieldCoveragePercent, null);
  assert.deepEqual(empty.fieldCounts, { provided: 0, preserved: 0, dropped: 0 });
  assert.equal(empty.status, 'unsupported');
});

test('diagnostic key ordering is locale-independent for stable response contracts', () => {
  const result = diagnoseExportCompatibility({ id: 'node', detail: {
    type: 'vless', server: 'edge', port: 443, uuid: 'private', TLS: 'extension', 'client-fingerprint': 'chrome',
  } }, 'clash');
  assert.deepEqual(result.preservedFields, ['TLS', 'client-fingerprint', 'port', 'server', 'type', 'uuid']);
  assert.deepEqual(result.droppedFields, []);
});

test('assigns each bounded node to its first lossless format in caller order', () => {
  const nodes = [
    { id: 'http', detail: { type: 'http', server: 'edge.invalid', port: 443 } },
    { id: 'xhttp', detail: { type: 'vless', server: 'edge.invalid', port: 443, uuid: 'private', network: 'xhttp', 'xhttp-opts': { path: '/x' } } },
    { id: 'missing', detail: { type: 'tuic', server: 'edge.invalid', port: 443 } },
    { id: 'unknown', detail: { type: 'unknown', server: 'edge.invalid', port: 443 } },
  ];
  const plan = planExportFormatAssignments(nodes, ['singbox', 'clash', 'links']);
  assert.deepEqual(plan, {
    version: 1,
    scope: 'bounded_lossless_export_format_assignment',
    formats: ['singbox', 'clash', 'links'],
    assignments: [
      { format: 'singbox', nodeIds: ['http'] },
      { format: 'clash', nodeIds: ['xhttp'] },
      { format: 'links', nodeIds: [] },
    ],
    assignedNodes: 2,
    unassignedNodeIds: ['missing', 'unknown'],
  });
  assert.deepEqual(planExportFormatAssignments([...nodes].reverse(), ['singbox', 'clash', 'links']).unassignedNodeIds,
    ['unknown', 'missing']);
  assert.doesNotMatch(JSON.stringify(plan), /edge\.invalid|private|\/x/);
});

test('rejects invalid assignment ranges, formats, ids and duplicate ids', () => {
  const node = { id: 'node', detail: { type: 'http', server: 'edge.invalid', port: 443 } };
  assert.throws(() => planExportFormatAssignments([], []), /范围无效/);
  assert.throws(() => planExportFormatAssignments([], ['invalid' as never]), /格式无效/);
  assert.throws(() => planExportFormatAssignments([], ['links', 'links']), /格式无效/);
  assert.throws(() => planExportFormatAssignments([node, node], ['links']), /输入无效/);
  assert.throws(() => planExportFormatAssignments(Array.from({ length: 501 }, (_, index) => ({ ...node, id: `node-${index}` })), ['links']), /范围无效/);
});
