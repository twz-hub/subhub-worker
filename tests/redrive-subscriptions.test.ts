import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, utcDay } from '../src/free-policy';
import { normalizeRedriveHistory, recordRedriveBatch } from '../src/redrive-history';
import { previewRedriveDigest } from '../src/redrive-digest';
import { deliverRedriveReports, nextSubscriptionAt, normalizeRedriveSubscriptions, planRedriveMerge, redrivePreviewData, redriveSubscriptionView,
  removeRedriveSubscriptions, updateRedriveSubscriptions } from '../src/redrive-subscriptions';

const monday = Date.parse('2026-12-14T00:00:00Z');
const subscribe = { action: 'subscribe', id: 'daily', cadence: 'daily', minSuccessPercent: 80, dropPercentagePoints: 30 };
const empty = normalizeRedriveSubscriptions(null, monday);

function redriveDays(successes: number[]) {
  const days = successes.map((count, index) => ({ day: utcDay(monday + (index - 2) * DAY_MS),
    total: [10, count, 0, 0, 0, 0], sources: { source: [10, count, 0, 0, 0, 0] } }));
  return normalizeRedriveHistory({ version: 1, days }, monday + (successes.length - 2) * DAY_MS);
}

const template = {
  title: '{deliveredAt} · {subscriptions} / {changes} · +{opened} -{recovered}',
  line: '{id} {status} {rule} {code} 截至 {through}', maxLines: 1,
};

test('digest previews expose only supported values, put openings first and preserve all changes when lines are capped', () => {
  const preview = previewRedriveDigest({ action: 'preview_template', template, redaction: 'none' }, monday);
  assert.equal(preview.variablePreview.source, 'sample');
  assert.deepEqual(preview.variablePreview.lines.map(row => row.values.successRate), ['40%', '40%', '100%']);
  assert.ok(preview.changes.every(change => !('evidence' in change)));
  assert.deepEqual(preview.digest, { title: '2026-12-14T00:00:00.000Z · 2 / 3 · +2 -1',
    body: 'daily 触发 成功率过低 REDRIVE_SUCCESS_LOW 截至 2026-12-13\n另有 2 项变化，详见消息明细', omitted: 2 });
  const first = updateRedriveSubscriptions(empty, { ...subscribe, dropPercentagePoints: null }, monday - 1);
  const history = redriveDays([10, 1, 9]);
  const delivered = deliverRedriveReports(first, history, monday);
  const another = updateRedriveSubscriptions(delivered, { ...subscribe, id: 'later', minSuccessPercent: 100 }, monday);
  const custom = updateRedriveSubscriptions(another, { action: 'set_template', template }, monday);
  assert.equal(custom.inbox, another.inbox);
  assert.equal(custom.subscriptions, another.subscriptions);
  assert.equal(updateRedriveSubscriptions(custom, { action: 'set_template', template }, monday), custom);
  const next = deliverRedriveReports(custom, history, monday + DAY_MS);
  const reset = updateRedriveSubscriptions(next, { action: 'set_template', template: null }, monday + DAY_MS);
  const restarted = normalizeRedriveSubscriptions(reset, monday + DAY_MS);
  const report = redriveSubscriptionView(restarted, monday + DAY_MS);
  assert.deepEqual(report.template, empty.template);
  const [latest, original] = report.inbox;
  assert.equal(latest.changes.length, 2);
  assert.equal(latest.changes[0].transition, 'recovered');
  assert.equal(latest.digest.title, '2026-12-15T00:00:00.000Z · 2 / 2 · +1 -1');
  assert.match(latest.digest.body, /^later 触发 成功率过低/);
  assert.equal(latest.digest.omitted, 1);
  assert.deepEqual(original, redriveSubscriptionView(delivered, monday).inbox[0]);
  const forgotten = removeRedriveSubscriptions(restarted, item => item.id === 'later', monday + DAY_MS);
  const [retained] = redriveSubscriptionView(forgotten, monday + DAY_MS).inbox;
  assert.equal(retained.digest.title, '2026-12-15T00:00:00.000Z · 1 / 1 · +0 -1');
  assert.equal(retained.digest.omitted, 0);
  assert.match(retained.digest.body, /^daily 恢复/);
  assert.doesNotMatch(JSON.stringify(retained), /later/);
});

test('digest templates fail closed on invalid placeholders, controls and oversized fields, restoring safe legacy defaults', () => {
  for (const fields of [{ title: '{id}' }, { title: '  ' }, { title: '{changes}{changes}' }, { title: '{{opened}}' },
    { title: '{opened}\n{changes}' }, { title: '\u202e{opened}' }, { title: '<a>{opened}' }, { title: 'x'.repeat(80) + '{opened}' },
    { line: '{status}{rule}' }, { line: '{id}{status}' }, { line: '{status}{id}{rule}{sourceId}' }, { line: '{id}{status}{code}{__proto__}' },
    { line: '{id}{status}{code}' + 'x'.repeat(112) }, { maxLines: 17 }, { maxLines: 0 }, { maxLines: 1.5 }, { extra: true }]) {
    const input = { template: { ...template, ...fields } };
    assert.throws(() => updateRedriveSubscriptions(empty, { ...input, action: 'set_template' }, monday), /模板/);
    assert.throws(() => previewRedriveDigest({ ...input, action: 'preview_template' }, monday), /模板/);
  }
  const delivered = deliverRedriveReports(updateRedriveSubscriptions(empty, subscribe, monday - 1), redriveDays([10, 1]), monday);
  const damaged = structuredClone(delivered) as any;
  delete damaged.template;
  damaged.inbox[0].template = { ...template, line: '{PRIVATE}' };
  damaged.inbox[0].digest = { body: 'PRIVATE' };
  assert.deepEqual(normalizeRedriveSubscriptions(damaged, monday), delivered);
});

const withRates = { title: '告警 {changes}', line: '{id} {status} {rule} {samples} 次 {successRate} {delta}',
  missing: '不可比', maxLines: 3 };

const previewChange = { id: 'ops', code: 'REDRIVE_SUCCESS_LOW', transition: 'opened', through: '2026-12-13' };

test('custom digest bindings expose formatted values in display order, even for omitted and missing variables', () => {
  const changes = [
    { ...previewChange, transition: 'recovered', current: { samples: 6, successes: 5 }, previous: { samples: 10, successes: 4 } },
    { ...previewChange, id: 'failed', current: { samples: 10, successes: 0 }, previous: { samples: 8, successes: 3 } },
    { ...previewChange, id: 'zero', current: { samples: 0, successes: 0 } },
    { ...previewChange, id: 'missing', through: utcDay(monday - 30 * DAY_MS) },
  ];
  const input = { action: 'validate_template', redaction: 'none', template: withRates, previewData: { source: 'custom', changes } };
  const preview = previewRedriveDigest(input, monday, (data, now) => redrivePreviewData(empty, data, now));
  assert.equal(preview.valid, true);
  const { source, title, lines } = preview.variablePreview;
  assert.equal(source, 'custom');
  assert.deepEqual(title, { subscriptions: 4, changes: 4, opened: 3, recovered: 1, deliveredAt: new Date(monday).toISOString() });
  assert.deepEqual(lines.map(({ changeIndex, line, values }) => [changeIndex, line, values.samples, values.successRate, values.delta]), [
    [1, 1, 10, '0%', '-37.5 个百分点'], [2, 2, 0, null, null], [3, 3, null, null, null], [0, null, 6, '83.33%', '+43.33 个百分点'],
  ]);
  assert.equal(lines[2].values.through, changes[3].through);
  assert.deepEqual(preview.changes.map(change => change.id), changes.map(change => change.id));
  assert.deepEqual(preview.digest.fallbacks, [{ line: 2, variables: ['successRate', 'delta'] },
    { line: 3, variables: ['samples', 'successRate', 'delta'] }]);
  assert.match(preview.digest.body, /0 次 不可比 不可比\nmissing 触发 成功率过低 不可比 次 不可比 不可比\n另有 1 项变化/);
  assert.doesNotMatch(preview.digest.body, /ops/);
  assert.throws(() => updateRedriveSubscriptions(empty, { ...input, action: 'set_template' }, monday), /模板/);
});

test('preview redaction masks every binding before rendering including changes omitted from the digest', () => {
  const current = { samples: 125, successes: 45 }, previous = { samples: 10, successes: 7 };
  const row = { ...previewChange, id: 'PRIVATE_A', current, previous };
  const changes = [{ ...row, transition: 'recovered' }, { ...row, id: 'PRIVATE_B' }, { ...row, code: 'REDRIVE_SUCCESS_DROP' }];
  const input = { action: 'preview_template', template: { ...withRates, maxLines: 1 }, previewData: { source: 'custom', changes } };
  const snapshot = structuredClone(input);
  const render = (options = {}) => previewRedriveDigest({ ...input, ...options }, monday,
    (data, now) => redrivePreviewData(empty, data, now));
  const strict = render();
  assert.equal(strict.redaction, 'strict');
  assert.deepEqual(strict, render({ redaction: 'strict' }));
  assert.deepEqual(strict.changes.map(change => change.id), ['订阅-1', '订阅-2', '订阅-1']);
  assert.equal(strict.variablePreview.title.subscriptions, 2);
  assert.deepEqual(strict.variablePreview.lines.map(({ values, line }) => [values.id, line]),
    [['订阅-2', 1], ['订阅-1', null], ['订阅-1', null]]);
  assert.ok(strict.variablePreview.lines.every(({ values }) => values.samples === null && values.successRate === null && values.delta === null));
  assert.deepEqual(strict.digest.fallbacks, [{ line: 1, variables: ['samples', 'successRate', 'delta'] }]);
  assert.match(strict.digest.body, /^订阅-2 触发 成功率过低 不可比 次 不可比 不可比\n另有 2 项变化/);
  assert.doesNotMatch(JSON.stringify(strict), /PRIVATE|"evidence"|"successes"|36%|-34 个百分点/);
  const aliases = render({ redaction: 'identifiers', action: 'validate_template' });
  assert.equal(aliases.valid, true);
  assert.doesNotMatch(JSON.stringify(aliases), /PRIVATE/);
  assert.match(aliases.digest.body, /^订阅-2 触发 成功率过低 125 次 36% -34 个百分点/);
  assert.deepEqual(aliases.changes[0].evidence, { ...current, deltaPercentagePoints: -34 });
  const masked = render({ redaction: 'evidence' });
  assert.deepEqual(masked.changes.map(change => change.id), changes.map(change => change.id));
  assert.ok(masked.changes.every(change => !('evidence' in change)));
  assert.match(masked.digest.body, /^PRIVATE_B 触发 成功率过低 不可比 次 不可比 不可比/);
  const plain = render({ redaction: 'none' });
  assert.match(plain.digest.body, /^PRIVATE_B 触发 成功率过低 125 次 36% -34 个百分点/);
  assert.deepEqual(plain.variablePreview.lines[2].values.samples, 125);
  assert.deepEqual(input, snapshot);
});

test('custom masks hide selected fields including raw timestamp aliases and apply sample floors to omitted lines', () => {
  const customTemplate = { ...withRates, title: '{deliveredAt} · {subscriptions}', line: withRates.line + ' {through}', maxLines: 1 };
  const changes = [
    { ...previewChange, id: 'PRIVATE_TEAM', current: { samples: 10, successes: 3 }, previous: { samples: 10, successes: 8 } },
    { ...previewChange, id: 'PRIVATE_TEAM', code: 'REDRIVE_SUCCESS_DROP', current: { samples: 9, successes: 2 } },
  ];
  const previewData = { source: 'custom', changes };
  const render = (hide: string[], minimumSamples = 10) => previewRedriveDigest({ action: 'validate_template',
    template: customTemplate, redaction: 'custom', previewData, redactionRules: { hide, minimumSamples,
      ...(hide.includes('id') && { aliasPrefix: '团队_A' }) } }, monday, (data, now) => redrivePreviewData(empty, data, now));
  const masked = render(['id', 'samples', 'delta', 'deliveredAt', 'through']);
  assert.equal(masked.deliveredAt, null);
  assert.equal(masked.digest.title, '不可比 · 1');
  assert.equal(masked.variablePreview.title.deliveredAt, null);
  assert.deepEqual(masked.changes.map(row => [row.id, row.scheduledAt]), [['团队_A-1', null], ['团队_A-1', null]]);
  assert.doesNotMatch(JSON.stringify(masked), /PRIVATE|2026-12|successes|evidence|-50 个百分点|22\.22%/);
  assert.deepEqual(masked.variablePreview.lines.map(row => row.values.successRate), ['30%', null]);
  assert.deepEqual(masked.digest.fallbacks, [{ line: 1, variables: ['samples', 'delta', 'through'] }]);
  const hideRates = render(['successRate']);
  assert.doesNotMatch(JSON.stringify(hideRates), /30%|successes/);
  assert.equal(hideRates.variablePreview.lines[0].values.delta, '-50 个百分点');
  assert.equal(hideRates.variablePreview.lines[0].values.samples, 10);
  const floor = render([]);
  assert.equal(floor.changes[0].evidence?.samples, 10);
  assert.equal(floor.changes[1].evidence, undefined);
  assert.equal(floor.variablePreview.lines[1].values.samples, null);
  assert.equal(render([], 9).changes[1].evidence?.samples, 9);
});

test('custom masks reject misspellings, permissive defaults and unsafe alias strings before reading any data', () => {
  const input = { action: 'preview_template', template, redaction: 'custom', previewData: { source: 'pending' } };
  const reject = (rules: unknown, level = 'custom') => assert.throws(() => previewRedriveDigest({ ...input,
    redaction: level, redactionRules: rules }, monday, () => assert.fail('must validate first')), /脱敏/);
  for (const invalid of [null, undefined, [], {}, { hide: [] }, { hide: 'samples' }, { hide: ['sample'] },
    { hide: ['id', 'id'] }, { hide: ['id'], prefix: 'alias' }, { hide: ['delta'], aliasPrefix: 'alias' },
    ...[null, false, 0, '6', 1.2, 1001].map(minimumSamples => ({ hide: ['id'], minimumSamples })),
    ...[null, false, '', '<bad>', 'a{code}', 'a\nb', 'a'.repeat(13)].map(aliasPrefix => ({ hide: ['id'], aliasPrefix }))]) {
    reject(invalid);
  }
  for (const preset of ['strict', 'none', 'identifiers', 'evidence']) reject({ hide: ['id'] }, preset);
  assert.throws(() => updateRedriveSubscriptions(empty, { action: 'set_template', template, redactionRules: { hide: ['id'] } }, monday), /请求无效/);
});

test('redaction is a preview-only option and rejects unknown levels before reading a stored message', () => {
  const sample = previewRedriveDigest({ action: 'preview_template', template: withRates }, monday);
  assert.equal(sample.redaction, 'strict');
  assert.doesNotMatch(JSON.stringify(sample), /daily|weekly|40%|100%/);
  const previewData = { source: 'pending' };
  for (const action of ['preview_template', 'validate_template']) {
    for (const redaction of [undefined, null, true, false, 0, '', 'NONE', 'constructor', 'private', ['none'], { level: 'none' }]) {
      assert.throws(() => previewRedriveDigest({ action, template, previewData, redaction }, monday,
        () => assert.fail('unexpected data lookup')), /脱敏/);
    }
    assert.throws(() => previewRedriveDigest({ action, template, redaction: 'none', other: true }, monday), /请求无效/);
  }
  for (const redaction of ['none', 'identifiers', 'evidence', 'strict']) {
    assert.throws(() => updateRedriveSubscriptions(empty, { action: 'set_template', template, redaction }, monday), /请求无效/);
  }
});

test('pending and inbox previews redact underlying evidence without changing the current or delivered digest', () => {
  const configured = updateRedriveSubscriptions(empty, { action: 'set_template', template: withRates }, monday - 1);
  const initial = updateRedriveSubscriptions(configured, { ...subscribe, id: 'PRIVATE_SUB', mergeMinutes: 1 }, monday - 1);
  const history = redriveDays([10, 1]);
  const pending = deliverRedriveReports(initial, history, monday);
  const deliveredAt = nextSubscriptionAt(pending);
  const inbox = deliverRedriveReports(pending, history, deliveredAt);
  for (const state of [pending, inbox]) {
    const snapshot = structuredClone(state);
    const previewData = state === pending ? { source: 'pending' } : { source: 'inbox', deliveredAt };
    const input = { action: 'validate_template', template: { ...withRates, title: '{id}' }, previewData };
    const preview = previewRedriveDigest(input, deliveredAt, (data, now) => redrivePreviewData(state, data, now));
    assert.equal(preview.valid, false);
    assert.equal(preview.redaction, 'strict');
    assert.equal(preview.variablePreview.title.subscriptions, 1);
    assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|10%|-90 个百分点|"successes"/);
    assert.deepEqual(state, snapshot);
  }
  assert.match(redriveSubscriptionView(inbox, deliveredAt).inbox[0].digest.body, /PRIVATE_SUB 触发 成功率过低 10 次 10% -90 个百分点/);
});

const previewMerge = { action: 'preview_merge', ids: ['daily', 'copy'], keep: 'daily' };
const confirmMerge = (version: string) => ({ ...previewMerge, action: 'resolve_merge', expectedVersion: version, confirmed: true });

test('reconciliation retains the longest compatible report history and never resends an already delivered pending alert', async () => {
  const primary = updateRedriveSubscriptions(empty, { ...subscribe, mergeMinutes: 10 }, monday - 1);
  const pair = updateRedriveSubscriptions(primary, { ...subscribe, id: 'copy' }, monday - 1);
  const report = redriveDays([10, 1]);
  const delivered = deliverRedriveReports(pair, report, monday);
  const snapshot = structuredClone(delivered);
  const { plan, next } = await planRedriveMerge(delivered, previewMerge, monday);
  assert.equal(next, null);
  assert.deepEqual(plan.blockedBy, []);
  assert.deepEqual(plan.conflicts, [{ id: 'copy', fields: ['mergeMinutes', 'pending'] }]);
  assert.equal(plan.resolution?.pending, 0);
  const resolved = (await planRedriveMerge(delivered, confirmMerge(plan.version), monday)).next!;
  assert.equal(resolved.subscriptions.length, 1);
  assert.equal(resolved.subscriptions[0].pending.length, 0);
  assert.deepEqual(resolved.inbox[0].changes.map(change => change.id), ['daily', 'daily']);
  assert.deepEqual(normalizeRedriveSubscriptions(resolved, monday), resolved);
  assert.equal(nextSubscriptionAt(resolved), monday + DAY_MS);
  assert.equal(deliverRedriveReports(resolved, report, monday + 600_000), resolved);
  assert.deepEqual(delivered, snapshot);
  const freshKeeper = updateRedriveSubscriptions(delivered, { ...subscribe, id: 'new' }, monday);
  const selection = { ...previewMerge, keep: 'new', ids: ['new', 'copy'] };
  const preview = await planRedriveMerge(freshKeeper, selection, monday);
  const promoted = await planRedriveMerge(freshKeeper, { ...selection, action: 'resolve_merge', confirmed: true,
    expectedVersion: preview.plan.version }, monday);
  assert.deepEqual(promoted.next?.subscriptions.find(row => row.id === 'new')?.reports, delivered.subscriptions[1].reports);
});

test('resolving a merge preserves pending alerts once, honors the longest silence and detects a timer firing after preview', async () => {
  const primary = updateRedriveSubscriptions(empty, { ...subscribe, mergeMinutes: 10 }, monday - 1);
  const pair = updateRedriveSubscriptions(primary, { ...subscribe, id: 'copy', mergeMinutes: 15 }, monday - 1);
  const report = redriveDays([10, 1]);
  const pending = deliverRedriveReports(pair, report, monday);
  const silenced = updateRedriveSubscriptions(pending, { action: 'silence', id: 'copy', minutes: 20 }, monday);
  const { plan } = await planRedriveMerge(silenced, previewMerge, monday);
  const due = monday + 20 * 60_000;
  assert.deepEqual(plan.resolution, { keepRulesOf: 'daily', mergeMinutes: 15, silencedUntil: due, retainedReports: 1,
    pending: 2, nextPushAt: due, deduplicated: 0 });
  const apply = confirmMerge(plan.version);
  const resolved = (await planRedriveMerge(silenced, apply, monday)).next!;
  assert.deepEqual(normalizeRedriveSubscriptions(resolved, monday), resolved);
  assert.equal(nextSubscriptionAt(resolved), due);
  const sent = deliverRedriveReports(resolved, report, due);
  assert.equal(sent.inbox.length, 1);
  assert.deepEqual(sent.inbox[0].changes.map(change => change.id), ['daily', 'daily']);
  const changed = deliverRedriveReports(silenced, report, due);
  const stale = await planRedriveMerge(changed, apply, due);
  assert.equal(stale.stale, true);
  assert.equal(stale.next, null);
  assert.equal(stale.plan.resolution?.deduplicated, 2);
  const reversed = await planRedriveMerge(silenced, { ...apply, keep: 'copy' }, monday);
  assert.equal(reversed.stale, true);
  assert.equal(reversed.next, null);
});

test('threshold conflicts are resolvable only if replay preserves every decision, including insufficient samples and recoveries', async () => {
  const primary = updateRedriveSubscriptions(empty, subscribe, monday - 1);
  const pair = updateRedriveSubscriptions(primary, { ...subscribe, id: 'copy', minSuccessPercent: 85 }, monday - 1);
  const now = monday + DAY_MS;
  const delivered = deliverRedriveReports(pair, redriveDays([10, 1, 9]), now);
  const { plan } = await planRedriveMerge(delivered, previewMerge, now);
  assert.deepEqual(plan.conflicts, [{ id: 'copy', fields: ['minSuccessPercent'] }]);
  assert.equal(plan.resolution?.retainedReports, 2);
  const merged = (await planRedriveMerge(delivered, confirmMerge(plan.version), now)).next!;
  assert.equal(merged.subscriptions[0].minSuccessPercent, 80);
  assert.deepEqual(merged.subscriptions[0].reports, delivered.subscriptions[0].reports);
  const insufficient = structuredClone(delivered);
  insufficient.subscriptions[1].minimumSamples = 11;
  assert.ok((await planRedriveMerge(insufficient, previewMerge, now)).plan.blockedBy.includes('policy_history'));
  const truncated = structuredClone(delivered);
  for (const item of truncated.subscriptions) item.reports.shift();
  assert.deepEqual((await planRedriveMerge(truncated, previewMerge, now)).plan.blockedBy, ['policy_history']);
  const changed = deliverRedriveReports(pair, redriveDays([10, 1, 8]), now);
  const conflict = await planRedriveMerge(changed, previewMerge, now);
  assert.ok(conflict.plan.blockedBy.includes('policy_history'));
  assert.equal(conflict.plan.resolution, null);
});

test('merge preview rejects divergent scope, thresholds with history, inconsistent reports, progress and inbox conflicts', async () => {
  const pair = updateRedriveSubscriptions(updateRedriveSubscriptions(empty, subscribe, monday - 1), { ...subscribe, id: 'copy' }, monday - 1);
  const delivered = deliverRedriveReports(pair, redriveDays([10, 1]), monday);
  const cases = [
    ['scope_mismatch', { sourceId: 'PRIVATE_SOURCE' }],
    ['schedule_mismatch', { nextAt: monday }],
    ['policy_history', { minSuccessPercent: 10 }],
    ['report_mismatch', { reports: [{ ...delivered.subscriptions[1].reports[0], current: { samples: 10, successes: 9 } }] }],
    ['inbox_mismatch', {}],
  ] as const;
  for (const [reason, fields] of cases) {
    const state = structuredClone(delivered);
    Object.assign(state.subscriptions[1], fields);
    if (reason === 'inbox_mismatch') state.inbox[0].changes.find(row => row.id === 'copy')!.transition = 'recovered';
    const { plan } = await planRedriveMerge(state, previewMerge, monday);
    assert.ok(plan.blockedBy.includes(reason));
    assert.equal(plan.resolution, null);
    assert.doesNotMatch(JSON.stringify(plan), /PRIVATE|successes|generatedAt/);
    const rejected = await planRedriveMerge(state, confirmMerge(plan.version), monday);
    assert.equal(rejected.next, null);
    assert.equal(rejected.stale, false);
  }
});

test('custom digest previews bound subscriptions, reject arbitrary variables and derive differences only with enough evidence', () => {
  const custom = (changes: unknown) => redrivePreviewData(empty, { source: 'custom', changes }, monday);
  const rows = Array.from({ length: 8 }, (_, index) => ['REDRIVE_SUCCESS_LOW', 'REDRIVE_SUCCESS_DROP'].map(code =>
    ({ ...previewChange, id: `ops-${index}`, code }))).flat();
  assert.equal(custom(rows).changes.length, 16);
  const current = { samples: 10, successes: 3 };
  assert.equal(custom([{ ...previewChange, current, previous: { samples: 5, successes: 1 } }]).changes[0].evidence?.deltaPercentagePoints, null);
  for (const changes of [null, [], [null], 'PRIVATE', [previewChange, previewChange], [...rows, previewChange],
    [...rows.filter(row => row.code === previewChange.code), previewChange], ...[
      { id: 'PRIVATE!' }, { code: 'PRIVATE' }, { transition: 'pending' }, { sourceId: 'PRIVATE' },
      { through: '2026-11-31' }, { through: '2026-12-14' }, { through: utcDay(monday - 31 * DAY_MS) },
      { current: null }, { current: [1, 0] }, { current: { ...current, samples: 30_000_001 } },
      { current: { ...current, successes: 11 } }, { current: { ...current, successes: -1 } },
      { current: { ...current, successes: '1' } }, { current: { ...current, successRate: 1 } },
      { current, delta: 'PRIVATE' }, { previous: current }, { current, previous: { ...current, samples: 5.5 } },
    ].map(fields => [{ ...previewChange, ...fields }])]) {
    assert.throws(() => custom(changes), /摘要预览/);
  }
  for (const data of [null, [], {}, { source: 'pending', extra: true }, { source: 'inbox' }, { source: 'custom' },
    { source: 'custom', changes: rows, deliveredAt: monday }, { source: 'PRIVATE' }]) {
    assert.throws(() => redrivePreviewData(empty, data, monday), /预览/);
  }
});

test('pending previews include silenced changes without draining them and inbox replay never borrows newer evidence', () => {
  const initial = updateRedriveSubscriptions(empty, { ...subscribe, sourceId: 'source' }, monday - 1);
  const muted = updateRedriveSubscriptions(initial, { id: 'daily', action: 'silence', minutes: 5 }, monday - 1);
  const history = redriveDays([10, 1]);
  const pending = deliverRedriveReports(muted, history, monday);
  const before = structuredClone(pending);
  const queued = redrivePreviewData(pending, { source: 'pending' }, monday);
  assert.deepEqual(queued.changes.map(change => change.evidence), Array(2).fill({ samples: 10, successes: 1, deltaPercentagePoints: -90 }));
  assert.doesNotMatch(JSON.stringify(queued), /sourceId|queuedAt|silencedUntil/);
  assert.deepEqual(pending, before);
  assert.throws(() => redrivePreviewData(pending, { source: 'pending' }, monday + 30 * DAY_MS), /暂无/);
  const due = nextSubscriptionAt(pending);
  const delivered = deliverRedriveReports(pending, history, due);
  const replay = { source: 'inbox', deliveredAt: due };
  const result = previewRedriveDigest({ action: 'preview_template', template: withRates, redaction: 'none', previewData: replay }, due + DAY_MS,
    (data, now) => redrivePreviewData(delivered, data, now));
  assert.equal(result.deliveredAt, due);
  assert.deepEqual(result.variablePreview.lines.map(line => line.values.samples), [null, null]);
  assert.equal(result.digest.fallbacks?.length, 2);
  assert.throws(() => redrivePreviewData(delivered, { source: 'pending' }, due), /暂无/);
  assert.throws(() => redrivePreviewData(delivered, replay, due + 30 * DAY_MS), /过期/);
  const [push] = delivered.inbox;
  const split = push.changes.map(change => ({ ...push, changes: [change] }));
  assert.throws(() => redrivePreviewData({ ...delivered, inbox: split }, replay, due), /唯一/);
});

test('template validation pinpoints invalid variables without echoing rejected text and previews a field-wise repair', () => {
  const inspect = (candidate: unknown) => previewRedriveDigest({ action: 'validate_template', template: candidate }, monday);
  const invalid = { ...withRates, title: '🔔{id} {changes}{changes}', line: '{status} {PRIVATE_KEY}', maxLines: 0 };
  const result = inspect(invalid);
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues, [
    { field: 'title', code: 'wrong_scope', offset: 2 },
    { field: 'title', code: 'duplicate_variable', offset: 16 },
    { field: 'line', code: 'malformed_variable', offset: 9 },
    { field: 'line', code: 'required_variable', expected: ['id'] },
    { field: 'line', code: 'required_variable', expected: ['rule', 'code'] },
    { field: 'maxLines', code: 'invalid_integer' },
  ]);
  assert.deepEqual(result.template, { ...empty.template, missing: withRates.missing });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|🔔/);
  const repair = inspect({ ...withRates, line: '{id} {status} {code} {unexpected}' });
  assert.deepEqual(repair.issues, [{ field: 'line', code: 'unknown_variable', offset: 21 }]);
  assert.equal(repair.template.title, withRates.title);
  assert.equal(repair.template.line, empty.template.line);
  assert.equal(inspect(repair.template).valid, true);
  assert.equal(inspect(null).valid, true);
  for (const bad of [42, 'PRIVATE', [], { ...template, endpoint: 'PRIVATE' }]) {
    assert.deepEqual(inspect(bad).issues, [{ field: 'template', code: 'invalid_shape' }]);
  }
  for (const missing of ['{id}', '{delta}', 'a\nb', '\u202ePRIVATE', ' ', '<unsafe>', 'x'.repeat(17), 123]) {
    const rejected = { ...withRates, missing };
    assert.equal(inspect(rejected).valid, false);
    assert.throws(() => previewRedriveDigest({ action: 'preview_template', template: rejected }, monday), /模板/);
    assert.throws(() => updateRedriveSubscriptions(empty, { action: 'set_template', template: rejected }, monday), /模板/);
  }
});

test('digest measurement snapshots retain zeros and recoveries after reports rotate without consulting newer totals', () => {
  const policy = { ...subscribe, dropPercentagePoints: null, minimumSamples: 1 };
  const configured = updateRedriveSubscriptions(empty, { action: 'set_template', template: withRates }, monday - 1);
  const initial = updateRedriveSubscriptions(configured, policy, monday - 1);
  const history = redriveDays([0, 0, 9]);
  const opened = deliverRedriveReports(initial, history, monday);
  const recovered = deliverRedriveReports(opened, history, monday + DAY_MS);
  const later = monday + 14 * DAY_MS;
  const rotated = deliverRedriveReports(recovered, normalizeRedriveHistory(null, later), later);
  const restored = normalizeRedriveSubscriptions(structuredClone(rotated), later);
  assert.deepEqual(restored, rotated);
  assert.ok(restored.subscriptions[0].reports.every(row => row.scheduledAt > monday + DAY_MS));
  const [last, first] = redriveSubscriptionView(restored, later).inbox;
  assert.equal(first.digest.body, 'daily 触发 成功率过低 10 次 0% 0 个百分点');
  assert.equal(last.digest.body, 'daily 恢复 成功率过低 10 次 90% +90 个百分点');
  assert.equal(first.digest.fallbacks, undefined);
  const damaged = structuredClone(rotated) as any;
  damaged.inbox[0].changes[0].evidence = { samples: 1, successes: 2, text: 'PRIVATE' };
  damaged.inbox[1].changes[0].evidence.deltaPercentagePoints = 'PRIVATE';
  const repaired = normalizeRedriveSubscriptions(damaged, later);
  const view = redriveSubscriptionView(repaired, later);
  assert.doesNotMatch(JSON.stringify([repaired, view]), /PRIVATE|undefined|NaN/);
  assert.equal(view.inbox[0].digest.body, 'daily 恢复 成功率过低 10 次 90% 不可比');
  assert.deepEqual(view.inbox[0].digest.fallbacks, [{ line: 1, variables: ['delta'] }]);
  assert.deepEqual(view.inbox[1].digest.fallbacks, [{ line: 1, variables: ['samples', 'successRate', 'delta'] }]);
  assert.equal(deliverRedriveReports(repaired, history, later), repaired);
});

test('rate digests mark missing comparison samples only on visible lines and keep the default literal stable', () => {
  const sample = previewRedriveDigest({ action: 'validate_template', template: withRates, redaction: 'none' }, monday);
  assert.equal(sample.valid, true);
  assert.deepEqual(sample.digest.fallbacks, [{ line: 3, variables: ['delta'] }]);
  assert.match(sample.digest.body, /3 次 100% 不可比$/);
  const capped = previewRedriveDigest({ action: 'preview_template', redaction: 'none', template: { ...withRates, maxLines: 2 } }, monday);
  assert.equal(capped.digest.fallbacks, undefined);
  const initial = updateRedriveSubscriptions(empty, { ...subscribe, minimumSamples: 1 }, monday - 1);
  const configured = updateRedriveSubscriptions(initial, { action: 'set_template',
    template: { ...template, line: withRates.line } }, monday - 1);
  const history = normalizeRedriveHistory({ version: 1, days: [
    { day: '2026-12-13', total: [3, 1, 0, 0, 0, 0], sources: null },
  ] }, monday);
  const sent = deliverRedriveReports(configured, history, monday);
  const [message] = redriveSubscriptionView(sent, monday).inbox;
  assert.equal(message.digest.body, 'daily 触发 成功率过低 3 次 33.33% 暂无数据');
  assert.deepEqual(message.digest.fallbacks, [{ line: 1, variables: ['delta'] }]);
});

test('alert windows merge two policies and two thresholds into one durable inbox push at the exact deadline', () => {
  const policy = { ...subscribe, mergeMinutes: 15 };
  const initial = updateRedriveSubscriptions(empty, policy, monday - 1);
  const state = updateRedriveSubscriptions(initial, { ...policy, id: 'scoped', sourceId: 'source' }, monday - 1);
  const history = redriveDays([10, 1]);
  const queued = deliverRedriveReports(state, history, monday);
  const due = monday + 15 * 60_000;
  assert.deepEqual(queued.inbox, []);
  assert.equal(queued.subscriptions[0].pending.length, 2);
  assert.equal(nextSubscriptionAt(queued), due);
  assert.equal(deliverRedriveReports(queued, history, due - 1), queued);
  const restored = normalizeRedriveSubscriptions(queued, due);
  assert.deepEqual(restored, queued);
  const pushed = deliverRedriveReports(restored, history, due);
  assert.equal(pushed.inbox.length, 1);
  assert.equal(pushed.inbox[0].deliveredAt, due);
  assert.deepEqual(pushed.inbox[0].changes.map(change => [change.id, change.code, change.transition, change.scheduledAt]), [
    ['daily', 'REDRIVE_SUCCESS_LOW', 'opened', monday], ['daily', 'REDRIVE_SUCCESS_DROP', 'opened', monday],
    ['scoped', 'REDRIVE_SUCCESS_LOW', 'opened', monday], ['scoped', 'REDRIVE_SUCCESS_DROP', 'opened', monday],
  ]);
  assert.equal(nextSubscriptionAt(pushed), monday + DAY_MS);
  assert.ok(pushed.subscriptions.every(item => item.pending.length === 0 && item.reports.length === 1));
  assert.deepEqual(deliverRedriveReports(normalizeRedriveSubscriptions(pushed, due), history, due), pushed);
  const forgotten = removeRedriveSubscriptions(pushed, item => item.sourceId === 'source', due);
  assert.deepEqual(forgotten.inbox[0].changes.map(item => item.id), ['daily', 'daily']);
  const revised = updateRedriveSubscriptions(forgotten, { ...policy, minSuccessPercent: 70 }, due);
  assert.deepEqual(revised.inbox, []);
});

test('silence holds pushes while reports continue, cancels reverted changes and releases only unresolved changes', () => {
  const policy = { ...subscribe, mergeMinutes: 5 };
  const initial = updateRedriveSubscriptions(empty, policy, monday - 1);
  const silenced = updateRedriveSubscriptions(initial, { action: 'silence', id: 'daily', minutes: 3 * 1440 }, monday - 1);
  assert.equal(updateRedriveSubscriptions(silenced, policy, monday), silenced);
  const history = redriveDays([10, 1, 2, 10]);
  const queued = deliverRedriveReports(silenced, history, monday);
  assert.equal(nextSubscriptionAt(queued), monday + DAY_MS);
  const afterDropRecovered = deliverRedriveReports(queued, history, monday + DAY_MS);
  assert.equal(afterDropRecovered.subscriptions[0].reports.length, 2);
  assert.deepEqual(afterDropRecovered.subscriptions[0].pending.map(change => change.code), ['REDRIVE_SUCCESS_LOW']);
  const resumed = updateRedriveSubscriptions(afterDropRecovered, { action: 'resume', id: 'daily' }, monday + DAY_MS);
  assert.equal(nextSubscriptionAt(resumed), monday + 5 * 60_000);
  const pushed = deliverRedriveReports(resumed, history, monday + DAY_MS);
  assert.deepEqual(pushed.inbox[0].changes, [{ id: 'daily', scheduledAt: monday, code: 'REDRIVE_SUCCESS_LOW', transition: 'opened' }]);
  const mutedThroughRecovery = deliverRedriveReports(afterDropRecovered, history, monday + 2 * DAY_MS);
  assert.deepEqual(mutedThroughRecovery.subscriptions[0].pending, []);
  assert.deepEqual(mutedThroughRecovery.inbox, []);
  assert.equal(mutedThroughRecovery.subscriptions[0].reports.length, 3);
  const recovered = deliverRedriveReports(pushed, history, monday + 2 * DAY_MS);
  assert.equal(recovered.subscriptions[0].pending[0].transition, 'recovered');
  const reMuted = updateRedriveSubscriptions(recovered, { action: 'silence', id: 'daily', minutes: 20 }, monday + 2 * DAY_MS);
  const until = monday + 2 * DAY_MS + 20 * 60_000;
  assert.equal(nextSubscriptionAt(reMuted), until);
  const delivered = deliverRedriveReports(normalizeRedriveSubscriptions(reMuted, until), history, until);
  assert.deepEqual(delivered.inbox[1].changes.map(change => change.transition), ['recovered']);
  assert.equal(redriveSubscriptionView(delivered, until).subscriptions[0].silencedUntil, null);
});

test('invalid silence and merge policies are rejected and legacy subscriptions do not resend delivered alerts', () => {
  const initial = updateRedriveSubscriptions(empty, subscribe, monday - 1);
  const silence = { id: 'daily', action: 'silence', minutes: 1 };
  for (const fields of [{ minutes: 0 }, { minutes: 10081 }, { minutes: '5' }, { minutes: 1.5 }, { extra: 1 },
    { id: 'missing' }, { action: 'resume' }]) {
    assert.throws(() => updateRedriveSubscriptions(initial, { ...silence, ...fields }, monday - 1));
  }
  for (const mergeMinutes of [1441, '0', -1, null]) {
    assert.throws(() => updateRedriveSubscriptions(initial, { ...subscribe, mergeMinutes }, monday - 1));
  }
  const history = redriveDays([10, 1]);
  const delivered = deliverRedriveReports(initial, history, monday);
  const damaged = structuredClone(delivered) as any;
  damaged.inbox[0].changes.push({ ...damaged.inbox[0].changes[0], id: 'PRIVATE' }, damaged.inbox[0].changes[0]);
  damaged.subscriptions[0].pending.push({ ...damaged.inbox[0].changes[0], queuedAt: monday }, { code: 'PRIVATE' });
  damaged.subscriptions[0].silencedUntil = monday + 8 * DAY_MS;
  assert.deepEqual(normalizeRedriveSubscriptions(damaged, monday), delivered);
  delete damaged.inbox;
  damaged.subscriptions[0].pending[0].queuedAt = monday + 1;
  assert.deepEqual(normalizeRedriveSubscriptions(damaged, monday + 1).subscriptions[0].pending, []);
  for (const field of ['mergeMinutes', 'pending', 'silencedUntil']) delete damaged.subscriptions[0][field];
  const legacy = normalizeRedriveSubscriptions(damaged, monday);
  assert.equal(legacy.subscriptions[0].mergeMinutes, 0);
  assert.deepEqual(deliverRedriveReports(legacy, history, monday + DAY_MS).inbox, []);
});

test('push history is bounded even when every subscription changes every day', () => {
  const measurement = { ...withRates, title: withRates.title.padEnd(80, '告'), line: withRates.line.padEnd(112, '警'),
    missing: '无'.repeat(16), maxLines: 16 };
  let state = updateRedriveSubscriptions(empty, { action: 'set_template', template: measurement }, monday - 1);
  for (let index = 0; index < 8; index++) state = updateRedriveSubscriptions(state, { ...subscribe,
    id: `scope-${index}`.padEnd(32, 'a'), minSuccessPercent: 90 }, monday - 1);
  const history = redriveDays(Array.from({ length: 22 }, (_, index) => index % 2 ? 0 : 10));
  for (let day = 0; day < 21; day++) state = deliverRedriveReports(state, history, monday + day * DAY_MS);
  assert.equal(state.inbox.length, 12);
  assert.ok(state.inbox.every(push => push.changes.length === 16));
  assert.ok(state.inbox.every(push => push.changes.every(change => change.evidence?.samples === 10)));
  assert.ok(Buffer.byteLength(JSON.stringify(state)) < 96 * 1024);
  assert.deepEqual(normalizeRedriveSubscriptions(state, monday + 20 * DAY_MS), state);
  assert.deepEqual(redriveSubscriptionView(state, monday + 50 * DAY_MS).inbox, []);
});

test('subscriptions close complete UTC periods, keep independent scope and send only threshold transitions', () => {
  const global = updateRedriveSubscriptions(empty, subscribe, monday - 1);
  const state = updateRedriveSubscriptions(global, { ...subscribe, id: 'weekly', cadence: 'weekly', sourceId: 'source' }, monday - 1);
  assert.equal(nextSubscriptionAt(state), monday);
  let history = normalizeRedriveHistory(null, monday);
  for (const [day, successes] of [[-2, 10], [-1, 7], [0, 1], [2, 8], [3, 10]] as const) {
    const at = monday + day * DAY_MS;
    for (const success of [true, false]) {
      history = recordRedriveBatch(history, { at, success, results: Array.from({ length: success ? successes : 10 - successes }, () =>
        ({ sourceId: 'source', globalAdaptive: false, sourceAdaptive: true })) });
    }
  }
  assert.equal(deliverRedriveReports(state, history, monday - 1), state);
  const delivered = deliverRedriveReports(state, history, monday);
  const [daily, weekly] = redriveSubscriptionView(delivered, monday).subscriptions;
  assert.equal(daily.nextAt, monday + DAY_MS);
  assert.equal(weekly.nextAt, monday + 7 * DAY_MS);
  assert.equal(weekly.reports[0].from, '2026-12-07');
  assert.equal(weekly.reports[0].through, '2026-12-13');
  assert.equal(weekly.reports[0].current?.samples, 20);
  assert.equal(weekly.reports[0].current?.successRate, 0.85);
  assert.deepEqual(weekly.reports[0].events, []);
  assert.deepEqual(daily.reports[0].current, { samples: 10, successes: 7, successRate: 0.7 });
  assert.equal(daily.reports[0].deltaPercentagePoints, -30);
  assert.deepEqual(daily.reports[0].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'opened' },
    { code: 'REDRIVE_SUCCESS_DROP', transition: 'opened' }]);
  const now = monday + 4 * DAY_MS;
  const restarted = normalizeRedriveSubscriptions(structuredClone(delivered), now);
  const backfilled = deliverRedriveReports(restarted, history, now);
  const [recovered] = redriveSubscriptionView(backfilled, now).subscriptions;
  assert.equal(recovered.reports.length, 5);
  assert.deepEqual(recovered.reports[3].events, []);
  assert.deepEqual(recovered.reports[2].insufficient, daily.activeAlerts);
  assert.deepEqual(recovered.reports[2].activeAlerts, daily.activeAlerts);
  assert.deepEqual(recovered.reports[1].events, [{ code: 'REDRIVE_SUCCESS_LOW', transition: 'recovered' }]);
  assert.deepEqual(recovered.reports[0].events, [{ code: 'REDRIVE_SUCCESS_DROP', transition: 'recovered' }]);
  assert.deepEqual(recovered.activeAlerts, []);
  assert.equal(deliverRedriveReports(backfilled, history, now), backfilled);
  assert.equal(updateRedriveSubscriptions(backfilled, subscribe, now), backfilled);
});

test('scoped redrive thresholds distinguish missing details, empty samples and the comparison sample floor', () => {
  const state = updateRedriveSubscriptions(empty, { ...subscribe, sourceId: 'source', minimumSamples: 1 }, monday - 1);
  const now = monday + 2 * DAY_MS;
  const history = normalizeRedriveHistory({ version: 1, days: [
    { day: utcDay(monday - DAY_MS), total: [20, 19, 0, 0, 0, 0], sources: {
      source: [1, 0, 0, 0, 0, 0], other: [19, 19, 0, 0, 0, 0] } },
    { day: utcDay(monday), total: [20, 20, 0, 0, 0, 0], sources: null },
  ] }, now);
  const deliveries = deliverRedriveReports(state, history, now);
  const [subscription] = redriveSubscriptionView(deliveries, now).subscriptions;
  const [emptyPeriod, missing, initial] = subscription.reports;
  assert.equal(initial.current?.samples, 1);
  assert.deepEqual(initial.insufficient, ['REDRIVE_SUCCESS_DROP']);
  assert.equal(missing.current, null);
  assert.equal(emptyPeriod.current?.samples, 0);
  assert.equal(emptyPeriod.current?.successRate, null);
  assert.deepEqual(subscription.activeAlerts, ['REDRIVE_SUCCESS_LOW']);
  assert.doesNotMatch(JSON.stringify(subscription), /other/);
  const revised = updateRedriveSubscriptions(deliveries, { ...subscribe, minSuccessPercent: 90 }, now);
  assert.equal(revised.subscriptions.length, 1);
  assert.deepEqual(revised.subscriptions[0].reports, []);
  assert.equal(nextSubscriptionAt(revised), now + DAY_MS);
  const removed = updateRedriveSubscriptions(revised, { action: 'unsubscribe', id: subscribe.id }, now);
  assert.equal(nextSubscriptionAt(removed), Infinity);
});

test('subscription storage is bounded, long outages keep only recoverable reports and restored fields are sanitized', () => {
  let state = empty;
  for (let index = 0; index < 8; index++) {
    state = updateRedriveSubscriptions(state, { ...subscribe, id: `scope-${index}`, sourceId: 'x'.repeat(128),
      cadence: index ? 'daily' : 'weekly' }, monday - 1);
  }
  assert.throws(() => updateRedriveSubscriptions(state, subscribe, monday), /上限/);
  const now = monday + 84 * DAY_MS;
  const delivered = deliverRedriveReports(state, normalizeRedriveHistory(null), now);
  assert.equal(delivered.subscriptions[0].reports.length, 3);
  assert.equal(delivered.subscriptions[1].reports.length, 12);
  assert.equal(nextSubscriptionAt(delivered), now + DAY_MS);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered)) < 96 * 1024);
  const damaged = structuredClone(delivered) as any;
  damaged.subscriptions[1].reports[0].wasActive = ['PRIVATE_VALUE'];
  damaged.subscriptions[1].reports[1].current = { samples: 1, successes: 2, secret: 'PRIVATE_VALUE' };
  damaged.subscriptions[1].reports[2].current.token = 'PRIVATE_VALUE';
  damaged.subscriptions[2].nextAt++;
  damaged.subscriptions[3].id = 'scope-1';
  damaged.subscriptions[4].minSuccessPercent = 101;
  const safe = normalizeRedriveSubscriptions(damaged, now);
  assert.equal(safe.subscriptions.length, 5);
  assert.doesNotMatch(JSON.stringify(safe), /PRIVATE_VALUE/);
  assert.equal(safe.subscriptions[1].reports[1].current, null);
  assert.deepEqual(normalizeRedriveSubscriptions(safe, now + 30 * DAY_MS).subscriptions[1].reports, []);
});
