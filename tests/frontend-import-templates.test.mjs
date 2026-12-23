import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/import-templates.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/import-templates.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const template = { name: '办公', format: 'clash', group: '工作', minimum: 12 };

function fixture(clipboard, clock = Date, strictFocus = false) {
  const download = {};
  const timers = new Map();
  const windowEvents = {};
  let sequence = 0;
  function tick() {
    for (const [id, timer] of [...timers]) {
      if (timer.at <= clock.now() && timers.delete(id)) timer.callback();
    }
  }
  class Element {
    children = []; events = {}; hidden = false;
    constructor(text = '', value = '') { this.textContent = text; this.value = value; }
    replaceChildren(...items) { this.children = items; }
    appendChild(item) { this.children.push(item); return item; }
    after(item) { this.nextElementSibling = item; }
    set id(value) { fields[value] = this; }
    addEventListener(type, listener) { this.events[type] = listener; }
    setAttribute(name, value) { this[name] = value; }
    click() { download.filename = this.download; download.clicks = (download.clicks || 0) + 1; }
    set disabled(value) {
      this.isDisabled = Boolean(value);
      if (strictFocus && this.isDisabled && document.activeElement === this) document.activeElement = document.body;
    }
    get disabled() { return this.isDisabled; }
    focus() { if (!strictFocus || !this.disabled && !this.hidden) document.activeElement = this; }
    select() { this.selected = true; }
  }
  const fields = Object.fromEntries([...html.matchAll(/id="(importTemplates|template\w+|pasteBox)"/g)]
    .map(([, id]) => [id, new Element()]));
  const document = { getElementById: id => fields[id], createElement: () => new Element(), body: new Element() };
  const storage = new Map();
  const context = {
    document, Option: Element, localStorage: storage, Blob, TextEncoder, TextDecoder, btoa, atob, Date: clock, navigator: { clipboard },
    window: {
      addEventListener(type, listener) { windowEvents[type] = listener; },
      setTimeout(callback, delay) {
        assert.ok(delay > 0 && delay <= 2147483647);
        timers.set(++sequence, { callback, at: clock.now() + delay });
        return sequence;
      },
      clearTimeout(id) { timers.delete(id); },
    },
    setTimeout: callback => callback(),
    URL: {
      createObjectURL(blob) { if (download.fail) throw new Error('download blocked'); download.content = blob; return 'blob:templates'; },
      revokeObjectURL(url) { download.revoked = url; },
    },
  };
  storage.getItem = key => storage.get(key) ?? null;
  storage.setItem = (key, value) => storage.set(key, value);
  storage.removeItem = key => storage.delete(key);
  runInNewContext(source, context);
  const api = context.SubHubImportTemplates;
  const pick = index => {
    fields.templatePicker.value = String(index);
    fields.templatePicker.events.change();
  };
  const save = (row = template) => {
    fields.templateName.value = row.name;
    fields.templateFormat.value = row.format;
    fields.templateGroup.value = row.group;
    fields.templateMinimum.value = String(row.minimum);
    fields.templateSave.events.click();
  };
  const openFile = (data, options) => {
    const content = typeof data === 'string' ? data : JSON.stringify(data);
    fields.templateImportFile.files = [{ size: Buffer.byteLength(content), text: async () => content, ...options }];
    return fields.templateImportFile.events.change();
  };
  const preview = () => fields.templateImportPreview.children[0].children;
  const openCode = code => {
    fields.templateShareInput.value = code;
    fields.templateShareInput.events.input();
    fields.templateShareRead.events.click();
  };
  return { api, fields, storage, document, pick, save, openFile, openCode, preview, download, timers, tick, windowEvents };
}

const shareCode = row => 'SHT1.' + Buffer.from(JSON.stringify(row)).toString('base64url');
const timedShareCode = payload => 'SHT2.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
const registryKey = 'subhub.import-template-shares.v1.alice';
const reminderKey = (interval, user = 'alice') => `subhub.import-template-trend-reminder.v1.${encodeURIComponent(user)}.${interval}`;

function shareClock() {
  let now = 1800000000000;
  return {
    Date: class extends Date {
      constructor(value) { super(value === undefined ? now : value); }
      static now() { return now; }
    },
    advance(milliseconds) { now += milliseconds; },
  };
}

function batchFixture(strictFocus = false) {
  const clock = shareClock();
  const copies = [];
  const clipboard = { writeText: async code => copies.push(code) };
  const panel = fixture(clipboard, clock.Date, strictFocus);
  const { fields } = panel;
  const issue = (duration, note = '') => {
    fields.templateShareDuration.value = duration;
    fields.templateShareDuration.events.change();
    fields.templateShareNote.value = note;
    fields.templateShareNote.events.input();
    return fields.templateShareExport.events.click();
  };
  const item = index => {
    const [box, text] = fields.templateBatchList.children[index].children[0].children;
    return { box, text };
  };
  return { ...panel, clock, copies, clipboard, issue, item };
}

test('share group statistics separate renewable, soon, expired and blocked original codes across all folders', async () => {
  const { api, fields, issue, item, save, openCode, pick, clock, tick, timers, storage, document } = batchFixture();
  api.mount('alice');
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  pick(6);
  await issue('1', '停用备注');
  save({ ...template, name: '备选' });
  await issue('1', '短期备注');
  await issue('24', '临界备注');
  await issue('168', '长期备注');
  fields.templateBatchRenewal.open = true;
  fields.templateBatchRenewal.events.toggle();
  fields.templateBatchAll.events.click();
  item(3).box.checked = false;
  item(3).box.events.change();
  fields.templateBatchGroupName.value = '项目';
  fields.templateBatchCreate.events.click();
  fields.templateBatchMove.events.click();
  fields.templateRegistryList.children[0].children[1].events.click();
  const stored = [...storage];
  const stats = fields.templateBatchStatsCards;
  assert.equal(stats.role, 'group');
  assert.equal(stats['aria-describedby'], 'templateBatchStatsHelp');
  const [all, ungrouped, project] = stats.children;
  const content = button => button.children.map(child => child.textContent).join(' ');
  assert.match(content(all), /全部分组 · 4 个 可续期 3 · 跳过 1 24 小时内到期 2 · 已过期 0/);
  assert.match(content(ungrouped), /未分组 · 1 个 可续期 1 · 跳过 0 24 小时内到期 0 · 已过期 0 最近到期/);
  assert.match(content(project), /项目 · 3 个 可续期 2 · 跳过 1 24 小时内到期 2 · 已过期 0/);
  assert.doesNotMatch(content(project), /办公|备选|备注|SHT2/);
  assert.equal(project['aria-pressed'], 'true');
  assert.equal(project['aria-controls'], 'templateBatchFilter templateBatchList');
  ungrouped.focus();
  ungrouped.events.click();
  assert.equal(fields.templateBatchFilter.value, '');
  assert.equal(fields.templateBatchList.children.length, 1);
  assert.equal(ungrouped['aria-pressed'], 'true');
  assert.equal(project['aria-pressed'], 'false');
  assert.equal(timers.size, 1);
  clock.advance(3600000);
  tick();
  assert.equal(document.activeElement, ungrouped);
  assert.equal(stats.children[1], ungrouped);
  assert.match(content(project), /24 小时内到期 1 · 已过期 1/);
  clock.advance(23 * 3600000);
  tick();
  assert.match(content(project), /已过期 2 暂无待到期的可续期码/);
  assert.match(fields.templateBatchStatsTitle.textContent, /可续期 3 · 24 小时内到期 0 · 已过期 2/);
  clock.advance(5 * 24 * 3600000);
  tick();
  assert.match(content(ungrouped), /24 小时内到期 1 · 已过期 0/);
  assert.equal(timers.size, 1);
  assert.deepEqual([...storage], stored);
});

test('share group trends track changed counts, cap recent observations and clear on account changes', async () => {
  const { api, fields, issue, openCode, pick, clock } = batchFixture();
  api.mount('alice');
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  pick(6);
  fields.templateBatchRenewal.open = true;
  fields.templateBatchRenewal.events.toggle();

  for (let index = 0; index < 14; index++) {
    clock.advance(1000);
    await issue('24');
  }

  const metric = fields.templateBatchTrendMetric;
  const title = fields.templateBatchTrendTitle;
  const summary = fields.templateBatchTrendSummary;
  const bars = fields.templateBatchTrendBars;
  const history = fields.templateBatchTrendHistory;
  const rows = fields.templateBatchTrendList;
  assert.equal(bars.role, 'img');
  assert.equal(metric['aria-describedby'], 'templateBatchTrendHelp');
  assert.equal(bars.children.length, 12);
  assert.equal(rows.children.length, 12);
  assert.match(title.textContent, /分组趋势 · 全部分组/);
  assert.match(summary.textContent, /24 小时内到期 14 个.*12 次记录/);
  assert.match(bars['aria-label'], /24 小时内到期（从早到晚）：3、4、5.*14$/);
  assert.match(rows.children[0].textContent, /总数 3 · 可续期 3 · 跳过 0/);
  assert.doesNotMatch(rows.textContent, /办公|备注|SHT2/);

  metric.value = 'total';
  metric.events.change();
  assert.match(summary.textContent, /总数 14 个 · 较上次 \+1 · 峰值 14 个 · 12 次记录/);
  assert.match(bars['aria-label'], /总数（从早到晚）/);
  assert.equal(rows.children.length, 12);
  history.open = true;

  const ungrouped = fields.templateBatchStatsCards.children[1];
  ungrouped.events.click();
  assert.equal(ungrouped['aria-pressed'], 'true');
  assert.match(title.textContent, /分组趋势 · 未分组/);
  assert.equal(rows.children.length, 12);

  api.mount('bob');
  assert.equal(fields.templateBatchTrendTitle.textContent, '当前分组趋势');
  assert.equal(fields.templateBatchTrendSummary.textContent, '');
  assert.equal(fields.templateBatchTrendBars.children.length, 0);
  assert.equal(fields.templateBatchTrendList.children.length, 0);
  assert.equal(fields.templateBatchStatsCards.children.length, 0);
});

test('group trend CSV and JSON exports are scoped, privacy-safe and reject stale account state', async () => {
  const { api, fields, openCode, clock, download, pick, issue } = batchFixture();
  const secondTemplate = { ...template, name: '备用', format: 'base64' };
  api.mount('alice');
  for (const row of [template, secondTemplate]) {
    openCode(shareCode(row));
    fields.templateImportApply.events.click();
  }
  pick(6);
  await issue('24', 'private note');
  pick(7);
  await issue('24', 'private note');
  fields.templateBatchRenewal.open = true;
  fields.templateBatchRenewal.events.toggle();
  fields.templateBatchGroupName.value = '=报告, 数据';
  fields.templateBatchCreate.events.click();

  fields.templateBatchList.children[0].children[0].children[0].checked = true;
  fields.templateBatchList.children[0].children[0].children[0].events.change();
  fields.templateBatchTarget.value = '1';
  fields.templateBatchTarget.events.change();
  fields.templateBatchMove.events.click();

  fields.templateBatchFilter.value = 'all';
  fields.templateBatchFilter.events.change();
  fields.templateBatchList.children[1].children[0].children[0].checked = true;
  fields.templateBatchList.children[1].children[0].children[0].events.change();
  fields.templateBatchTarget.value = '1';
  fields.templateBatchTarget.events.change();
  fields.templateBatchMove.events.click();

  fields.templateBatchTrendMetric.value = 'total';
  fields.templateBatchTrendMetric.events.change();
  assert.match(fields.templateBatchTrendTitle.textContent, /分组趋势 · =报告, 数据/);
  assert.equal(fields.templateBatchTrendList.children.length, 3);

  fields.templateBatchTrendExportCsv.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-total.csv');
  const csv = await download.content.text();
  assert.match(csv, /^schema,version,group,metric,metric_label,sample,observed_at,value\r\n/);
  assert.match(csv, /"'=报告, 数据",total,总数,1,[^,]+,0\r\n/);
  assert.match(csv, /"'=报告, 数据",total,总数,2,[^,]+,1\r\n/);
  assert.match(csv, /"'=报告, 数据",total,总数,3,[^,]+,2\r\n/);
  assert.doesNotMatch(csv, /SHT2|private note|办公|备用|template.*format|account/i);
  assert.match(fields.templateBatchTrendExportStatus.textContent, /文件不含分享码或模板内容/);

  fields.templateBatchTrendExportJson.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-total.json');
  const json = JSON.parse(await download.content.text());
  assert.deepEqual(JSON.parse(JSON.stringify(json)), {
    schema: 'subhub.template-group-trend.v1', version: 1, group: '=报告, 数据', metric: 'total',
    metricLabel: '总数', sampleCount: 3,
    rows: json.rows,
  });
  assert.equal(json.rows[0].sample, 1);
  assert.equal(json.rows[1].sample, 2);
  assert.equal(json.rows[2].sample, 3);
  assert.equal(json.rows[0].value, 0);
  assert.equal(json.rows[1].value, 1);
  assert.equal(json.rows[2].value, 2);
  assert.ok(json.rows.every(row => Number.isFinite(Date.parse(row.observedAt))));
  assert.doesNotMatch(JSON.stringify(json), /SHT2|private note|办公|备用|account/i);

  const completedDownloads = download.clicks;
  api.mount('bob');
  fields.templateBatchTrendExportJson.events.click();
  assert.equal(download.clicks, completedDownloads);
  assert.match(fields.templateBatchTrendExportStatus.textContent, /账号已切换/);
});

test('trend plans capture expiry changes once, keep the due snapshot and restart only after a user download', async () => {
  const { api, fields, save, issue, clock, timers, tick, download, storage, document } = batchFixture();
  const hour = 3600000;
  api.mount('alice');
  const start = fields.templateBatchTrendPlanStart;
  const cancel = fields.templateBatchTrendPlanCancel;
  const snapshot = fields.templateBatchTrendPlanDownload;
  const status = fields.templateBatchTrendPlanStatus;
  assert.equal(start.disabled, true);
  assert.equal(snapshot.disabled, true);
  assert.equal(status.role, 'status');
  assert.equal(snapshot['aria-describedby'], 'templateBatchTrendPlanStatus');
  assert.match(fields.templateBatchTrendPlanHelp.textContent, /仅本页生效.*手动下载.*取消计划/);
  save();
  await issue('1', 'private note');
  const stored = [...storage];
  fields.templateBatchTrendMetric.value = 'expired';
  fields.templateBatchTrendMetric.events.change();
  fields.templateBatchTrendPlanFormat.value = 'json';
  assert.equal(start.disabled, false);
  const dueAt = clock.Date.now() + hour;
  start.events.click();
  assert.equal(start.disabled, true);
  assert.equal(fields.templateBatchTrendPlanFormat.disabled, true);
  assert.equal(fields.templateBatchTrendPlanInterval.disabled, true);
  assert.match(status.textContent, /全部分组.*已过期.*JSON.*每小时.*下次生成/);
  assert.ok(status.textContent.includes(new Date(dueAt).toLocaleString()));
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, dueAt);
  clock.advance(hour - 1);
  tick();
  start.events.click();
  snapshot.events.click();
  assert.equal(download.clicks, undefined);
  fields.templateBatchTitle.focus();
  clock.advance(1);
  tick();
  assert.equal(document.activeElement, fields.templateBatchTitle);
  assert.match(status.textContent, /快照已就绪.*2 次记录/);
  assert.match(fields.templateBatchStatsTitle.textContent, /趋势快照待下载/);
  assert.match(fields.templateBatchTitle.textContent, /趋势快照待下载/);
  assert.equal(snapshot.disabled, false);
  assert.equal(timers.size, 0);
  clock.advance(4 * hour);
  tick();
  await issue('1', 'later note');
  assert.equal(fields.templateBatchTrendList.children.length, 3);
  assert.equal(download.content, undefined);
  snapshot.events.click();
  snapshot.events.click();
  assert.equal(download.clicks, 1);
  assert.equal(download.filename, 'subhub-template-group-trend-expired.json');
  const content = await download.content.text();
  const json = JSON.parse(content);
  assert.equal(json.schema, 'subhub.template-group-trend.v1');
  assert.equal(json.group, '全部分组');
  assert.deepEqual(json.rows.map(row => row.value), [0, 1]);
  assert.equal(json.rows[1].observedAt, new Date(dueAt).toISOString());
  assert.doesNotMatch(content, /alice|SHT2|note|办公|account|format/);
  assert.equal(snapshot.disabled, true);
  assert.match(status.textContent, /已请求下载快照.*下次生成/);
  assert.doesNotMatch(fields.templateBatchTitle.textContent, /待下载/);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, clock.Date.now() + hour);
  clock.advance(hour);
  tick();
  assert.equal(snapshot.disabled, false);
  assert.equal(download.clicks, 1);
  snapshot.events.click();
  assert.equal(download.clicks, 2);
  assert.deepEqual(JSON.parse(await download.content.text()).rows.map(row => row.value), [0, 1, 1, 2]);
  cancel.events.click();
  assert.equal(timers.size, 0);
  assert.equal(document.activeElement, start);
  assert.equal(start.disabled, false);
  assert.equal(cancel.disabled, true);
  assert.match(status.textContent, /已取消/);
  assert.deepEqual([...storage], stored);
});

test('trend plans reject empty groups and bad settings, retry CSV failures and discard snapshots on rename', async () => {
  const { api, fields, save, issue, clock, timers, tick, download, document } = batchFixture();
  api.mount('alice');
  save();
  await issue('24', 'private note');
  const start = fields.templateBatchTrendPlanStart;
  const snapshot = fields.templateBatchTrendPlanDownload;
  const status = fields.templateBatchTrendPlanStatus;
  fields.templateBatchGroupName.value = '=报告, 数据';
  fields.templateBatchCreate.events.click();
  const [all, ungrouped, group] = fields.templateBatchStatsCards.children;
  group.events.click();
  assert.equal(start.disabled, true);
  assert.match(status.textContent, /暂无分享码记录/);
  all.events.click();
  fields.templateBatchAll.events.click();
  fields.templateBatchMove.events.click();
  assert.equal(group['aria-pressed'], 'true');
  assert.equal(ungrouped['aria-pressed'], 'false');
  fields.templateBatchTrendPlanInterval.value = '0';
  start.events.click();
  assert.match(status.textContent, /请选择快照格式和生成周期/);
  fields.templateBatchTrendPlanInterval.value = '5';
  fields.templateBatchTrendPlanFormat.value = 'other';
  start.events.click();
  assert.equal(start.disabled, false);
  fields.templateBatchTrendPlanFormat.value = 'csv';
  start.events.click();
  assert.match(status.textContent, /=报告, 数据.*CSV.*每 5 分钟/);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, clock.Date.now() + 300000);
  clock.advance(17 * 60000);
  tick();
  assert.equal(snapshot.disabled, false);
  assert.equal(download.content, undefined);
  const createElement = document.createElement;
  document.createElement = tag => {
    const element = createElement(tag);
    if (tag === 'a') element.click = () => { throw new Error('download blocked'); };
    return element;
  };
  snapshot.events.click();
  assert.match(status.textContent, /下载失败.*已保留快照.*重试/);
  assert.equal(snapshot.disabled, false);
  assert.equal(download.revoked, 'blob:templates');
  assert.equal(download.clicks, undefined);
  document.createElement = createElement;
  snapshot.events.click();
  assert.equal(download.clicks, 1);
  assert.equal(download.filename, 'subhub-template-group-trend-soon.csv');
  const csv = await download.content.text();
  assert.match(csv, /"'=报告, 数据",soon,24 小时内到期,2,[^,]+,1\r\n/);
  assert.doesNotMatch(csv, /alice|SHT2|private note|办公/);
  clock.advance(300000);
  tick();
  fields.templateBatchGroupName.value = '更名';
  fields.templateBatchRename.events.click();
  assert.match(status.textContent, /已取消计划并清除快照/);
  assert.equal(fields.templateBatchTrendPlanInterval.disabled, false);
  snapshot.events.click();
  assert.equal(download.clicks, 1);
});

test('trend plans release the shared timer and reject stale downloads on scope changes, clears and account switches', async () => {
  const { api, fields, save, issue, clock, timers, tick, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  clock.advance(3600000);
  tick();
  const start = fields.templateBatchTrendPlanStart;
  const snapshot = fields.templateBatchTrendPlanDownload;
  const status = fields.templateBatchTrendPlanStatus;
  fields.templateBatchTrendPlanInterval.value = '5';
  start.events.click();
  assert.equal(timers.size, 1);
  fields.templateBatchTrendMetric.value = 'total';
  fields.templateBatchTrendMetric.events.change();
  assert.equal(timers.size, 0);
  assert.match(status.textContent, /已取消计划/);
  start.events.click();
  clock.advance(300000);
  tick();
  assert.equal(snapshot.disabled, false);
  fields.templateBatchStatsCards.children[1].events.click();
  assert.equal(snapshot.disabled, true);
  snapshot.events.click();
  start.events.click();
  clock.advance(300000);
  tick();
  fields.templateBatchTrendMetric.value = 'soon';
  snapshot.events.click();
  assert.equal(snapshot.disabled, true);
  assert.equal(download.clicks, undefined);
  assert.match(status.textContent, /已取消计划/);
  fields.templateBatchStatsCards.children[0].events.click();
  start.events.click();
  fields.templateBatchClear.events.click();
  assert.equal(timers.size, 0);
  assert.equal(start.disabled, true);
  assert.equal(status.textContent, '');
  await issue('1');
  fields.templateBatchTrendPlanFormat.value = 'json';
  start.events.click();
  const stale = [...timers.values()][0].callback;
  clock.advance(3600000);
  tick();
  assert.equal(snapshot.disabled, false);
  api.mount('bob');
  stale();
  snapshot.events.click();
  assert.equal(timers.size, 0);
  assert.equal(download.clicks, undefined);
  assert.equal(status.textContent, '');
  assert.equal(fields.templateBatchTrendPlanFormat.value, 'csv');
  save();
  await issue('1');
  start.events.click();
  assert.equal(timers.size, 1);
  api.clear();
  assert.equal(timers.size, 0);
  assert.equal(snapshot.disabled, true);
  assert.equal(status.textContent, '');
});

test('trend reminders announce each stage once, open folded controls and reset after a manual download', async () => {
  const { api, fields, save, issue, clock, timers, tick, download, storage, document } = batchFixture();
  const minute = 60000;
  api.mount('alice');
  save();
  await issue('1', 'private note');
  clock.advance(60 * minute);
  tick();
  const stored = [...storage];
  fields.templateBatchGroupName.value = '周报';
  fields.templateBatchCreate.events.click();
  fields.templateBatchAll.events.click();
  fields.templateBatchMove.events.click();
  fields.templateBatchTrendMetric.value = 'expired';
  fields.templateBatchTrendMetric.events.change();
  const reminder = fields.templateBatchTrendPlanReminder;
  const notice = fields.templateBatchTrendPlanNotice;
  const message = fields.templateBatchTrendPlanMessage;
  const jump = fields.templateBatchTrendPlanJump;
  const dismiss = fields.templateBatchTrendPlanDismiss;
  const snapshot = fields.templateBatchTrendPlanDownload;
  assert.equal(reminder.value, '0');
  assert.equal(reminder['aria-describedby'], 'templateBatchTrendPlanReminderHelp');
  assert.equal(fields.importTemplates.nextElementSibling, notice);
  assert.equal(message.role, 'status');
  assert.equal(message['aria-atomic'], 'true');
  assert.equal(jump['aria-controls'], 'templateBatchTrendPlan');
  assert.equal(dismiss['aria-describedby'], 'templateBatchTrendPlanMessage');
  const updates = [];
  Object.defineProperty(message, 'textContent', {
    get() { return updates.at(-1) ?? ''; },
    set(value) { updates.push(value); },
  });
  fields.templateBatchTrendPlanInterval.value = '5';
  fields.templateBatchTrendPlanInterval.events.change();
  reminder.value = '1';
  const due = clock.Date.now() + 5 * minute;
  fields.templateBatchTrendPlanStart.events.click();
  fields.importTemplates.open = false;
  fields.templatePicker.focus();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, due - minute);
  clock.advance(4 * minute - 1);
  tick();
  assert.equal(notice.hidden, true);
  clock.advance(1);
  tick();
  assert.equal(document.activeElement, fields.templatePicker);
  assert.equal(fields.importTemplates.open, false);
  assert.equal(notice.hidden, false);
  assert.match(message.textContent, /周报.*已过期.*CSV.*即将生成/);
  assert.ok(message.textContent.includes(new Date(due).toLocaleString()));
  assert.doesNotMatch(message.textContent, /alice|private note|办公|SHT2/);
  assert.match(fields.templateBatchTitle.textContent, /即将生成/);
  assert.match(fields.templateBatchStatsTitle.textContent, /即将生成/);
  assert.equal(snapshot.disabled, true);
  jump.events.click();
  assert.equal(fields.importTemplates.open, true);
  assert.equal(fields.templateBatchRenewal.open, true);
  assert.equal(fields.templateBatchStats.open, true);
  assert.equal(document.activeElement, reminder);
  fields.templateBatchRenewal.events.toggle();
  fields.templateBatchTrendMetric.events.change();
  assert.equal(updates.length, 1);
  dismiss.events.click();
  fields.templateBatchRenewal.events.toggle();
  assert.equal(notice.hidden, true);
  assert.equal(message.textContent, '');
  assert.doesNotMatch(fields.templateBatchTitle.textContent, /即将生成/);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, due);
  clock.advance(minute);
  tick();
  fields.templateBatchRenewal.events.toggle();
  assert.equal(updates.filter(Boolean).length, 2);
  assert.match(message.textContent, /周报.*已过期.*CSV.*已就绪.*手动下载/);
  assert.equal(document.activeElement, reminder);
  assert.equal(timers.size, 0);
  jump.events.click();
  assert.equal(document.activeElement, snapshot);
  dismiss.events.click();
  fields.templateBatchTrendMetric.events.change();
  assert.equal(notice.hidden, true);
  assert.equal(snapshot.disabled, false);
  assert.equal(download.clicks, undefined);
  snapshot.events.click();
  assert.equal(download.clicks, 1);
  assert.equal([...timers.values()][0].at, due + 4 * minute);
  clock.advance(4 * minute);
  tick();
  assert.match(message.textContent, /即将生成/);
  clock.advance(minute);
  tick();
  assert.match(message.textContent, /已就绪/);
  assert.equal(updates.filter(Boolean).length, 4);
  assert.deepEqual([...storage], stored);
});

test('trend reminders validate lead times, share expiry checks and allow silencing a running plan', async () => {
  const { api, fields, save, issue, clock, timers, tick, download } = batchFixture();
  const hour = 3600000;
  api.mount('alice');
  save();
  await issue('1');
  const interval = fields.templateBatchTrendPlanInterval;
  const reminder = fields.templateBatchTrendPlanReminder;
  const start = fields.templateBatchTrendPlanStart;
  const notice = fields.templateBatchTrendPlanNotice;
  const message = fields.templateBatchTrendPlanMessage;
  const snapshot = fields.templateBatchTrendPlanDownload;
  reminder.value = '15';
  interval.value = '5';
  interval.events.change();
  assert.equal(reminder.value, '0');
  assert.deepEqual(reminder.children.filter(option => !option.disabled).map(option => option.value), ['off', '0', '1']);
  for (const value of ['5', '15', '-1', 'other']) {
    reminder.value = value;
    start.events.click();
    assert.match(fields.templateBatchTrendPlanStatus.textContent, /提前时间须短于生成周期/);
    assert.equal(start.disabled, false);
  }
  interval.value = '1440';
  interval.events.change();
  assert.ok(reminder.children.every(option => !option.disabled));
  reminder.value = '60';
  const due = clock.Date.now() + 24 * hour;
  start.events.click();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, clock.Date.now() + hour);
  clock.advance(hour);
  tick();
  assert.equal([...timers.values()][0].at, due - hour);
  clock.advance(22 * hour);
  tick();
  assert.match(message.textContent, /即将生成/);
  reminder.value = 'off';
  reminder.events.change();
  assert.equal(notice.hidden, true);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, due);
  clock.advance(hour);
  tick();
  assert.equal(message.textContent, '');
  assert.equal(snapshot.disabled, false);
  assert.equal(timers.size, 0);
  snapshot.events.click();
  reminder.value = '15';
  reminder.events.change();
  assert.equal([...timers.values()][0].at, due + 24 * hour - 15 * 60000);
  clock.advance(25 * hour);
  tick();
  assert.match(message.textContent, /已就绪/);
  assert.doesNotMatch(message.textContent, /即将生成/);
  assert.equal(download.clicks, 1);
});

test('trend reminders release notices and stale timer callbacks on cancellation, scope changes, clearing and account switches', async () => {
  const { api, fields, save, issue, clock, timers, tick } = batchFixture();
  api.mount('alice');
  save();
  const reminder = fields.templateBatchTrendPlanReminder;
  const notice = fields.templateBatchTrendPlanNotice;
  const message = fields.templateBatchTrendPlanMessage;
  const metric = fields.templateBatchTrendMetric;
  const showReminder = () => {
    reminder.value = '5';
    fields.templateBatchTrendPlanStart.events.click();
    clock.advance(55 * 60000);
    tick();
    assert.equal(notice.hidden, false);
    assert.match(message.textContent, /即将生成/);
    assert.equal(timers.size, 1);
    return [...timers.values()][0].callback;
  };
  const released = callback => {
    assert.equal(timers.size, 0);
    clock.advance(5 * 60000);
    callback();
    assert.equal(notice.hidden, true);
    assert.equal(message.textContent, '');
    assert.equal(fields.templateBatchTrendPlanDownload.disabled, true);
    assert.equal(timers.size, 0);
  };
  await issue('1');
  clock.advance(3600000);
  tick();
  let callback = showReminder();
  fields.templateBatchTrendPlanCancel.events.click();
  released(callback);
  callback = showReminder();
  metric.value = 'total';
  metric.events.change();
  released(callback);
  callback = showReminder();
  fields.templateBatchStatsCards.children[1].events.click();
  released(callback);
  fields.templateBatchStatsCards.children[0].events.click();
  callback = showReminder();
  fields.templateBatchClear.events.click();
  released(callback);
  assert.equal(reminder.value, '0');
  await issue('1');
  callback = showReminder();
  api.mount('bob');
  released(callback);
  assert.equal(reminder.value, '0');
  save();
  await issue('1');
  callback = showReminder();
  api.clear();
  released(callback);
});

test('trend reminder preferences persist only explicit choices by account and interval, never the plan or share data', async () => {
  const { api, fields, storage, issue, save, timers } = batchFixture();
  api.mount('alice');
  const interval = fields.templateBatchTrendPlanInterval;
  const reminder = fields.templateBatchTrendPlanReminder;
  const remember = fields.templateBatchTrendPreferenceSave;
  const reset = fields.templateBatchTrendPreferenceReset;
  const preview = fields.templateBatchTrendPreferencePreview;
  const status = fields.templateBatchTrendPreferenceStatus;
  assert.equal(remember.disabled, true);
  assert.equal(reset.disabled, true);
  assert.equal(remember.type, 'button');
  assert.equal(reset['aria-describedby'], 'templateBatchTrendPreferenceHelp templateBatchTrendPreferencePreview');
  assert.equal(status.role, 'status');
  save();
  await issue('24', 'private note');
  const before = [...storage];
  assert.equal(remember.disabled, false);
  assert.equal(preview.children.length, 3);
  assert.equal(preview.children[1]['aria-current'], 'true');
  reminder.value = '15';
  reminder.events.change();
  assert.match(status.textContent, /仅在本页.*尚未保存/);
  assert.deepEqual([...storage], before);
  remember.events.click();
  assert.match(status.textContent, /每小时.*已保存.*提前 15 分钟/);
  interval.value = '5';
  interval.events.change();
  assert.equal(reminder.value, '0');
  reminder.value = 'off';
  reminder.events.change();
  remember.events.click();
  interval.value = '1440';
  interval.events.change();
  assert.equal(reminder.value, '0');
  remember.events.click();
  assert.deepEqual([...storage], [...before, [reminderKey('60'), '15'], [reminderKey('5'), 'off'], [reminderKey('1440'), '0']]);
  assert.match(preview.children[0].textContent, /每 5 分钟.*已保存.*关闭提醒/);
  assert.match(preview.children[1].textContent, /每小时.*已保存.*提前 15 分钟/);
  assert.match(preview.children[2].textContent, /每 24 小时.*已保存.*仅就绪时/);
  interval.value = '5';
  interval.events.change();
  assert.equal(reminder.value, 'off');
  reset.events.click();
  assert.equal(reminder.value, '0');
  assert.equal(storage.has(reminderKey('5')), false);
  assert.match(preview.children[0].textContent, /默认.*仅就绪时/);
  fields.templateBatchClear.events.click();
  assert.equal(interval.value, '60');
  assert.equal(reminder.value, '15');
  await issue('1');
  fields.templateBatchTrendPlanStart.events.click();
  api.mount('同事 / bob');
  assert.equal(reminder.value, '0');
  assert.equal(timers.size, 0);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, '');
  assert.ok(preview.children.every(row => /默认/.test(row.textContent)));
  remember.events.click();
  assert.equal(storage.has(reminderKey('60', '同事 / bob')), false);
  save();
  await issue('1');
  reminder.value = 'off';
  reminder.events.change();
  remember.events.click();
  assert.equal(storage.get(reminderKey('60', '同事 / bob')), 'off');
  api.clear();
  assert.equal(preview.children.length, 0);
  assert.equal(status.textContent, '');
  reset.events.click();
  assert.equal(storage.get(reminderKey('60', '同事 / bob')), 'off');
  api.mount('alice');
  assert.equal(reminder.value, '15');
  assert.equal(storage.get(reminderKey('1440')), '0');
  assert.equal(timers.size, 0);
  assert.equal(fields.templateBatchTrendPlanDownload.disabled, true);
});

test('saving, resetting and syncing reminders preserve a running deadline and its pending snapshot', async () => {
  const { api, fields, clock, issue, save, storage, windowEvents, timers, tick, download, document } = batchFixture();
  const minute = 60000;
  const key = reminderKey('5');
  storage.set(key, '1');
  api.mount('alice');
  save();
  await issue('1');
  clock.advance(60 * minute);
  tick();
  const interval = fields.templateBatchTrendPlanInterval;
  const reminder = fields.templateBatchTrendPlanReminder;
  const reset = fields.templateBatchTrendPreferenceReset;
  const snapshot = fields.templateBatchTrendPlanDownload;
  const notice = fields.templateBatchTrendPlanNotice;
  interval.value = '5';
  interval.events.change();
  assert.equal(reminder.value, '1');
  fields.templateBatchTrendPlanStart.events.click();
  const due = clock.Date.now() + 5 * minute;
  assert.equal([...timers.values()][0].at, due - minute);
  clock.advance(minute);
  reset.focus();
  reset.events.click();
  assert.equal(document.activeElement, reset);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, due);
  assert.equal(storage.has(key), false);
  storage.set(key, 'off');
  windowEvents.storage({ key });
  assert.equal(reminder.value, '0');
  assert.match(fields.templateBatchTrendPreferenceStatus.textContent, /其他标签页.*本页选择不变/);
  reminder.value = '1';
  reminder.events.change();
  fields.templateBatchTrendPreferenceSave.events.click();
  assert.equal(storage.get(key), '1');
  assert.equal([...timers.values()][0].at, due - minute);
  clock.advance(3 * minute);
  tick();
  assert.equal(notice.hidden, false);
  clock.advance(minute);
  tick();
  const ready = fields.templateBatchTrendPlanStatus.textContent;
  assert.match(ready, /快照已就绪/);
  reminder.value = 'off';
  reminder.events.change();
  fields.templateBatchTrendPreferenceSave.events.click();
  assert.equal(notice.hidden, true);
  assert.equal(snapshot.disabled, false);
  assert.equal(timers.size, 0);
  reset.events.click();
  assert.equal(notice.hidden, false);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, ready);
  assert.equal(download.clicks, undefined);
  snapshot.events.click();
  assert.equal(download.clicks, 1);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].at, due + 5 * minute);
});

test('trend preference conflicts compare choices and allow a local-only decision or loading the latest value', async () => {
  const { api, fields, storage, windowEvents, save, issue, document } = batchFixture();
  const key = reminderKey('60');
  api.mount('alice');
  const reminder = fields.templateBatchTrendPlanReminder;
  const sync = fields.templateBatchTrendPreferenceSync;
  const status = fields.templateBatchTrendPreferenceStatus;
  const keep = fields.templateBatchTrendPreferenceKeep;
  const load = fields.templateBatchTrendPreferenceLoad;
  assert.equal(load.disabled, true);
  assert.equal(keep.hidden, true);
  assert.equal(sync['aria-live'], 'polite');
  assert.equal(keep['aria-describedby'], 'templateBatchTrendPreferenceSync');
  assert.equal(load['aria-describedby'], 'templateBatchTrendPreferenceSync');
  save();
  await issue('1');
  assert.equal(load.disabled, false);
  assert.match(sync.textContent, /每小时.*已同步.*仅就绪时/);
  reminder.value = 'off';
  reminder.events.change();
  assert.match(sync.textContent, /尚未保存.*关闭提醒.*默认/);
  storage.set(key, '15');
  windowEvents.storage({ key });
  assert.equal(keep.hidden, false);
  assert.match(sync.textContent, /同步冲突.*本页.*关闭提醒.*本机.*提前 15 分钟/);
  assert.match(fields.templateBatchTrendPreferenceSave.textContent, /覆盖本机偏好/);
  assert.match(fields.templateBatchTrendPreferenceReset.textContent, /清除本机偏好/);
  const conflict = sync.textContent;
  storage.set(reminderKey('5'), '1');
  windowEvents.storage({ key: reminderKey('5') });
  assert.match(fields.templateBatchTrendPreferencePreview.children[0].textContent, /提前 1 分钟/);
  assert.equal(sync.textContent, conflict);
  const before = [...storage];
  keep.focus();
  keep.events.click();
  assert.equal(document.activeElement, reminder);
  assert.equal(keep.hidden, true);
  assert.equal(reminder.value, 'off');
  assert.match(status.textContent, /已保留本页选择.*未修改/);
  assert.match(sync.textContent, /尚未保存.*关闭提醒.*提前 15 分钟/);
  windowEvents.storage({ key });
  assert.equal(keep.hidden, true);
  load.events.click();
  assert.equal(reminder.value, '15');
  assert.match(sync.textContent, /已同步.*提前 15 分钟/);
  assert.match(status.textContent, /已加载.*本机最新偏好/);
  assert.deepEqual([...storage], before);
  storage.delete(key);
  windowEvents.storage({ key });
  assert.equal(reminder.value, '0');
  assert.match(sync.textContent, /已同步.*仅就绪时/);
});

test('trend preference decisions recheck the preview, never apply unreadable values and clear on account switch', async () => {
  const { api, fields, storage, windowEvents, save, issue } = batchFixture();
  const key = reminderKey('60');
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  const sync = fields.templateBatchTrendPreferenceSync;
  const status = fields.templateBatchTrendPreferenceStatus;
  const keep = fields.templateBatchTrendPreferenceKeep;
  const load = fields.templateBatchTrendPreferenceLoad;
  reminder.value = '5';
  reminder.events.change();
  storage.set(key, 'off');
  windowEvents.storage({ key });
  for (const [button, value] of [[load, '1'], [keep, '15'], [fields.templateBatchTrendPreferenceSave, '0']]) {
    storage.set(key, value);
    button.events.click();
    assert.equal(storage.get(key), value);
    assert.equal(reminder.value, '5');
    assert.equal(keep.hidden, false);
    assert.match(status.textContent, /已变化.*核对预览/);
  }
  storage.set(key, 'private note');
  windowEvents.storage({ key });
  load.events.click();
  assert.equal(reminder.value, '5');
  assert.match(sync.textContent, /无法同步.*偏好已损坏/);
  assert.doesNotMatch(sync.textContent + status.textContent, /private note/);
  const read = storage.getItem;
  storage.getItem = () => { throw Error('denied'); };
  load.events.click();
  assert.equal(reminder.value, '5');
  assert.match(sync.textContent, /无法同步.*无法读取/);
  storage.getItem = read;
  storage.delete(key);
  windowEvents.storage({ key });
  assert.match(sync.textContent, /同步冲突.*提前 5 分钟.*默认/);
  api.mount('bob');
  assert.equal(keep.hidden, true);
  assert.equal(load.disabled, true);
  assert.equal(reminder.value, '0');
  assert.doesNotMatch(sync.textContent, /提前 5 分钟/);
  api.clear();
  assert.equal(sync.textContent, '');
});

test('trend conflict history compares only real conflicts and records each successful decision once', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock } = batchFixture();
  const key = reminderKey('60');
  api.mount('alice');
  save();
  await issue('1', 'private note');
  const reminder = fields.templateBatchTrendPlanReminder;
  const history = fields.templateBatchTrendPreferenceHistory;
  const rows = fields.templateBatchTrendPreferenceHistoryList;
  const clear = fields.templateBatchTrendPreferenceHistoryClear;
  const remember = fields.templateBatchTrendPreferenceSave;
  assert.equal(clear.disabled, true);
  assert.equal(clear['aria-controls'], 'templateBatchTrendPreferenceHistoryList');
  assert.equal(rows['aria-labelledby'], 'templateBatchTrendPreferenceHistoryTitle');
  assert.match(fields.templateBatchTrendPreferenceHistoryHelp.textContent, /仅本页.*最近 10 条.*切换账号/);
  storage.set(key, '5');
  windowEvents.storage({ key });
  assert.equal(reminder.value, '5');
  reminder.value = 'off';
  reminder.events.change();
  storage.set(reminderKey('5'), '1');
  windowEvents.storage({ key: reminderKey('5') });
  storage.set(key, '15');
  windowEvents.storage({ key: reminderKey('60', 'bob') });
  assert.equal(rows.children.length, 0);
  const before = [...storage];
  windowEvents.storage({ key });
  windowEvents.storage({ key });
  windowEvents.storage({ key: null });
  assert.equal(history.open, true);
  assert.equal(clear.disabled, false);
  assert.equal(rows.children.length, 1);
  assert.ok(rows.children[0].textContent.startsWith(new clock.Date().toLocaleString()));
  assert.match(rows.children[0].textContent, /每小时.*本页.*关闭提醒.*本机已保存.*提前 15 分钟.*待处理/);
  fields.templateBatchTrendPreferenceKeep.events.click();
  assert.match(rows.children[0].textContent, /已保留本页选择/);
  assert.deepEqual([...storage], before);
  storage.delete(key);
  windowEvents.storage({ key });
  fields.templateBatchTrendPreferenceLoad.events.click();
  assert.match(rows.children[0].textContent, /本机默认.*仅就绪时.*已加载本机偏好/);
  reminder.value = '1';
  reminder.events.change();
  storage.set(key, 'off');
  remember.events.click();
  windowEvents.storage({ key });
  assert.equal(rows.children.length, 3);
  const write = storage.setItem;
  storage.setItem = () => { throw Error('quota'); };
  remember.events.click();
  assert.match(rows.children[0].textContent, /待处理/);
  storage.setItem = write;
  reminder.value = '5';
  reminder.events.change();
  remember.events.click();
  assert.match(rows.children[0].textContent, /本页.*提前 1 分钟.*关闭提醒.*已覆盖本机偏好.*提前 5 分钟/);
  reminder.value = '1';
  reminder.events.change();
  storage.set(key, '15');
  windowEvents.storage({ key });
  fields.templateBatchTrendPreferenceReset.events.click();
  assert.equal(rows.children.length, 4);
  assert.match(rows.children[0].textContent, /已恢复默认/);
  assert.match(rows.children[3].textContent, /已保留本页选择/);
  assert.doesNotMatch(rows.children.map(row => row.textContent).join(''), /private note|alice|SHT2|办公/);
});

test('reminder conflict trends bucket local hours and days, drill into rows and leave exports unfiltered', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, download, timers, tick } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  const history = fields.templateBatchTrendPreferenceHistory;
  const chart = fields.templateBatchTrendPreferenceHistoryTrendChart;
  const rows = fields.templateBatchTrendPreferenceHistoryList;
  const hours = fields.templateBatchTrendPreferenceHistoryTrendHours;
  const days = fields.templateBatchTrendPreferenceHistoryTrendDays;
  const all = fields.templateBatchTrendPreferenceHistoryTrendAll;
  const key = reminderKey('60');
  assert.equal(chart.role, 'group');
  assert.equal(chart['aria-describedby'], 'templateBatchTrendPreferenceHistoryTrendHelp templateBatchTrendPreferenceHistoryTrendSummary');
  assert.equal(hours['aria-pressed'], 'true');
  assert.equal(days['aria-pressed'], 'false');
  assert.equal(chart.children.length, 0);
  assert.equal(hours.disabled, true);
  assert.equal(days.disabled, true);
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendLegend.hidden, true);
  assert.doesNotMatch(stylesheet, /\.template-conflict-snapshots(?![\w-])/);
  assert.match(stylesheet, /\.template-conflict-snapshot-compare\s*\{/);
  assert.match(fields.templateBatchTrendPreferenceHistoryTrendSummary.textContent, /暂无冲突.*全部 0 条最近记录/);
  assert.match(fields.templateBatchTrendPreferenceHistoryHelp.textContent, /所有周期.*导出.*全部最近 10 条记录/);
  assert.match(fields.templateBatchTrendPreferenceHistoryTrendHelp.textContent, /本机整点.*本地日历日.*空柱/);

  reminder.value = 'off';
  reminder.events.change();
  fields.templateBatchTrendPlanStart.events.click();
  storage.set(key, '5');
  windowEvents.storage({ key });
  assert.equal(hours.disabled, false);
  assert.equal(days.disabled, false);
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendLegend.hidden, false);
  const runningDeadlines = [...timers];
  const runningStatus = fields.templateBatchTrendPlanStatus.textContent;
  history.open = true;
  let selected = chart.children.find(bucket => /待处理 1 条/.test(bucket['aria-label']));
  const firstConflictTime = clock.Date.now();
  const expectedHour = new clock.Date(firstConflictTime);
  expectedHour.setMinutes(0, 0, 0);
  assert.equal(selected.conflictBucket, expectedHour.getTime());
  assert.match(selected['aria-label'], /待处理 1 条.*共 1 条/);
  selected.events.click();
  assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].textContent, /待处理/);
  assert.match(fields.templateBatchTrendPreferenceHistoryTrendSummary.textContent, /合并所有周期.*显示 1 条.*导出始终包含全部 1 条/);
  assert.equal(all.disabled, false);
  assert.deepEqual([...timers], runningDeadlines);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, runningStatus);

  fields.templateBatchTrendPreferenceKeep.events.click();
  clock.advance(60 * 60 * 1000);
  tick();
  storage.set(key, '15');
  windowEvents.storage({ key });
  selected = chart.children.find(bucket => Number(bucket.conflictBucket) === expectedHour.getTime());
  assert.ok(selected);
  assert.match(selected['aria-label'], /已保留本页 1 条/);
  assert.match(selected['aria-label'], /共 1 条/);
  assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].textContent, /已保留本页选择/);
  const readyStatus = fields.templateBatchTrendPlanStatus.textContent;
  const readyDeadlines = [...timers];
  assert.match(readyStatus, /快照已就绪/);
  fields.templateBatchTrendPreferenceHistoryExportJson.events.click();
  assert.match(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, /已导出 2 条冲突记录.*JSON/);
  assert.equal(JSON.parse(await download.content.text()).count, 2);

  all.events.click();
  assert.equal(rows.children.length, 2);
  assert.equal(all.disabled, true);
  days.events.click();
  assert.equal(chart.children.length, 7);
  assert.equal(days['aria-pressed'], 'true');
  assert.equal(hours['aria-pressed'], 'false');
  assert.ok(chart.children.some(bucket => /共 0 条/.test(bucket['aria-label'])));
  assert.ok(chart.children.some(bucket => /已保留本页 1 条/.test(bucket['aria-label'])));
  assert.ok(chart.children.some(bucket => /待处理 1 条/.test(bucket['aria-label'])));
  assert.equal(rows.children.length, 2);
  assert.equal(JSON.parse(await download.content.text()).count, 2);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, readyStatus);
  assert.deepEqual([...timers], readyDeadlines);

  api.mount('bob');
  assert.equal(rows.children.length, 0);
  assert.equal(chart.children.length, 0);
  assert.equal(hours.disabled, true);
  assert.equal(days.disabled, true);
  assert.equal(hours['aria-pressed'], 'true');
  assert.equal(days['aria-pressed'], 'false');
  assert.match(fields.templateBatchTrendPreferenceHistoryTrendSummary.textContent, /暂无冲突/);
});

test('conflict trend snapshots freeze selected buckets, compare only aligned windows, download retries and clear safely', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('1', 'private note');
  const reminder = fields.templateBatchTrendPlanReminder;
  const storageKey = reminderKey('60');
  const history = fields.templateBatchTrendPreferenceHistory;
  const capture = fields.templateBatchTrendSnapshotCapture;
  const picker = fields.templateBatchTrendSnapshotPicker;
  const summary = fields.templateBatchTrendSnapshotSummary;
  const rows = fields.templateBatchTrendSnapshotRows;
  const exportSnapshot = fields.templateBatchTrendSnapshotExport;
  const remove = fields.templateBatchTrendSnapshotRemove;
  const createConflict = (value, result) => {
    reminder.value = value;
    reminder.events.change();
    storage.set(storageKey, result);
    windowEvents.storage({ key: storageKey });
  };

  assert.equal(capture.disabled, true);
  assert.equal(exportSnapshot.disabled, true);
  createConflict('off', '5');
  assert.equal(capture.disabled, false);
  const pending = fields.templateBatchTrendPreferenceHistoryTrendChart.children.find(button => /待处理 1 条/.test(button['aria-label']));
  pending.events.click();
  capture.events.click();
  assert.match(fields.templateBatchTrendSnapshotsTitle.textContent, /1\/8/);
  assert.equal(picker.value, '1');
  assert.equal(picker.disabled, true);
  assert.equal(exportSnapshot.disabled, false);
  assert.equal(remove.disabled, false);
  assert.equal(rows.children.length, 6);
  assert.ok(rows.children.some(row => /保存时选中/.test(row.textContent)));
  assert.match(summary.textContent, /窗口内 1 条，窗口外 0 条.*快照 → 当前.*待处理 1 → 1/);
  assert.equal(picker['aria-controls'], 'templateBatchTrendSnapshotSummary templateBatchTrendSnapshotRows');

  fields.templateBatchTrendPreferenceKeep.events.click();
  assert.match(summary.textContent, /待处理 1 → 0/);
  assert.ok(rows.children.some(row => /保存时选中.*待处理 1/.test(row.textContent)));
  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  assert.match(summary.textContent, /时间窗口.*仅显示快照/);
  assert.ok(rows.children.some(row => /保存时选中.*待处理 1/.test(row.textContent)));
  fields.templateBatchTrendPreferenceHistoryTrendHours.events.click();
  assert.match(summary.textContent, /快照 → 当前.*已保留本页 0 → 1/);

  exportSnapshot.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflict-snapshot-hours.json');
  const content = await download.content.text();
  const snapshot = JSON.parse(content);
  assert.equal(snapshot.schema, 'subhub.reminder-conflict-snapshot.v1');
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.summary.totals.total, 1);
  const savedRow = snapshot.summary.rows.find(row => row.selected);
  assert.equal(savedRow.pending, 1);
  assert.doesNotMatch(content, /alice|SHT2|private note|办公|工作|clash|关闭提醒|本机默认/);

  createConflict('off', '15');
  assert.equal(JSON.parse(await download.content.text()).summary.totals.pending, 1);
  assert.match(summary.textContent, /当前/);
  download.fail = true;
  exportSnapshot.events.click();
  assert.match(fields.templateBatchTrendSnapshotStatus.textContent, /下载失败.*已保留/);
  assert.equal(remove.disabled, false);
  download.fail = false;
  exportSnapshot.events.click();
  assert.equal(download.clicks, 2);

  remove.events.click();
  assert.equal(rows.children.length, 0);
  assert.equal(exportSnapshot.disabled, true);
  createConflict('1', '5');
  capture.events.click();
  assert.equal(rows.children.length, 6);
  fields.templateBatchTrendPreferenceHistoryClear.events.click();
  assert.match(fields.templateBatchTrendSnapshotStatus.textContent, /清空冲突记录及对应快照/);
  assert.equal(picker.disabled, true);
  assert.equal(capture.disabled, true);
  assert.equal(rows.children.length, 0);
  assert.equal(storage.has(storageKey), true);
  assert.equal(history.open, true);
});

test('snapshot selection enables for multiple choices and single-snapshot actions remain usable', async () => {
  const { api, fields, storage, windowEvents, save, issue, download, document } = batchFixture(true);
  api.mount('alice');
  save();
  await issue('1');
  fields.templateBatchTrendPlanReminder.value = 'off';
  fields.templateBatchTrendPlanReminder.events.change();
  const key = reminderKey('60');
  storage.set(key, '5');
  windowEvents.storage({ key });
  const capture = fields.templateBatchTrendSnapshotCapture;
  const picker = fields.templateBatchTrendSnapshotPicker;
  const remove = fields.templateBatchTrendSnapshotRemove;
  const exportSnapshot = fields.templateBatchTrendSnapshotExport;
  capture.events.click();
  assert.equal(picker.children.length, 1);
  assert.equal(picker.disabled, true);
  assert.equal(remove.disabled, false);
  assert.equal(exportSnapshot.disabled, false);
  exportSnapshot.events.click();
  assert.equal(download.clicks, 1);
  capture.events.click();
  assert.equal(picker.children.length, 2);
  assert.equal(picker.disabled, false);
  remove.focus();
  remove.events.click();
  assert.equal(picker.children.length, 1);
  assert.equal(picker.disabled, true);
  assert.equal(remove.disabled, false);
  assert.equal(exportSnapshot.disabled, false);
  assert.equal(document.activeElement, capture);
  remove.events.click();
  assert.equal(picker.children.length, 0);
  assert.equal(picker.disabled, true);
});

test('conflict snapshots are isolated to the active page and cap retention without changing scheduled exports', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, timers, tick } = batchFixture();
  const storageKey = reminderKey('60');
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  reminder.value = 'off';
  reminder.events.change();
  fields.templateBatchTrendPlanStart.events.click();
  storage.set(storageKey, '5');
  windowEvents.storage({ key: storageKey });
  clock.advance(3600000);
  tick();
  assert.equal(fields.templateBatchTrendPlanDownload.disabled, false);
  fields.templateBatchTrendSnapshotCapture.events.click();
  for (let index = 1; index < 10; index++) {
    clock.advance(60000);
    storage.set(storageKey, index % 2 ? '15' : '1');
    windowEvents.storage({ key: storageKey });
    fields.templateBatchTrendSnapshotCapture.events.click();
  }
  assert.match(fields.templateBatchTrendSnapshotsTitle.textContent, /8\/8/);
  assert.match(fields.templateBatchTrendSnapshotStatus.textContent, /最早的一份已移出/);
  assert.equal(fields.templateBatchTrendSnapshotPicker.children.length, 8);
  assert.equal(fields.templateBatchTrendPlanDownload.disabled, false);
  assert.equal(timers.size, 0);
  api.mount('bob');
  assert.equal(fields.templateBatchTrendSnapshotSummary.textContent, '本页尚无冲突趋势快照。');
  assert.equal(fields.templateBatchTrendSnapshotPicker.children.length, 0);
  assert.equal(fields.templateBatchTrendSnapshotExport.disabled, true);
  assert.equal(fields.templateBatchTrendPlanDownload.disabled, true);
  api.clear();
  assert.equal(fields.templateBatchTrendSnapshotSummary.textContent, '本页尚无冲突趋势快照。');
});

test('conflict snapshot comparison aligns only overlapping buckets and labels missing periods without zero filling', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock } = batchFixture();
  api.mount('alice');
  save();
  await issue('1', 'private note');
  const preference = fields.templateBatchTrendPlanReminder;
  const key = reminderKey('60');
  preference.value = 'off';
  preference.events.change();
  storage.set(key, '5');
  windowEvents.storage({ key });
  const capture = fields.templateBatchTrendSnapshotCapture;
  capture.events.click();

  fields.templateBatchTrendPreferenceKeep.events.click();
  clock.advance(60 * 60 * 1000);
  storage.set(key, '15');
  windowEvents.storage({ key });
  capture.events.click();

  const base = fields.templateBatchTrendSnapshotCompareBase;
  const target = fields.templateBatchTrendSnapshotCompareTarget;
  const summary = fields.templateBatchTrendSnapshotCompareSummary;
  const rows = fields.templateBatchTrendSnapshotCompareRows;
  assert.equal(base.value, '1');
  assert.equal(target.value, '2');
  assert.match(summary.textContent, /重合 5\/7 个时段/);
  const comparisonRows = rows.children.map(row => row.textContent).join(' ');
  assert.match(comparisonRows, /基准缺失/);
  assert.match(comparisonRows, /目标缺失/);
  for (const row of rows.children.filter(item => /缺失/.test(item.textContent))) assert.doesNotMatch(row.textContent, /→/);

  fields.templateBatchTrendSnapshotCompareSwap.events.click();
  assert.equal(base.value, '2');
  assert.equal(target.value, '1');
  assert.match(summary.textContent, /重合 5\/7 个时段/);
  assert.match(rows.children.map(row => row.textContent).join(' '), /待处理 \+1/);

  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  capture.events.click();
  target.value = '3';
  target.events.change();
  assert.match(summary.textContent, /粒度不同/);
  assert.equal(rows.children.length, 0);
  assert.equal(fields.templateBatchTrendSnapshotCompareSwap.disabled, false);
});

test('reminder conflict trend native buttons preserve focus, empty hours and every terminal result', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, document, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('168', 'private note');
  const reminder = fields.templateBatchTrendPlanReminder;
  const chart = fields.templateBatchTrendPreferenceHistoryTrendChart;
  const rows = fields.templateBatchTrendPreferenceHistoryList;
  const summary = fields.templateBatchTrendPreferenceHistoryTrendSummary;
  const key = reminderKey('60');
  reminder.value = 'off';
  reminder.events.change();
  storage.set(key, '5');
  windowEvents.storage({ key });
  fields.templateBatchTrendPreferenceKeep.events.click();
  clock.advance(2 * 60 * 60 * 1000);
  storage.set(key, '15');
  windowEvents.storage({ key });
  fields.templateBatchTrendPreferenceLoad.events.click();
  reminder.value = 'off';
  reminder.events.change();
  clock.advance(2 * 60 * 60 * 1000);
  storage.set(key, '1');
  windowEvents.storage({ key });
  fields.templateBatchTrendPreferenceReset.events.click();
  reminder.value = 'off';
  reminder.events.change();
  clock.advance(60 * 60 * 1000);
  storage.set(key, '5');
  windowEvents.storage({ key });
  const before = [...storage];
  assert.equal(chart.children.length, 6);
  assert.equal(rows.children.length, 4);
  assert.ok(chart.children.some(button => /待处理 1 条/.test(button['aria-label'])));
  assert.ok(chart.children.some(button => /已保留本页 1 条/.test(button['aria-label'])));
  assert.ok(chart.children.some(button => /已加载本机 1 条/.test(button['aria-label'])));
  assert.ok(chart.children.some(button => /其他结束结果 1 条/.test(button['aria-label'])));
  assert.deepEqual(fields.templateBatchTrendPreferenceHistoryTrendLegend.children.map(item => item.textContent),
    ['待处理 1', '已保留本页 1', '已加载本机 1', '其他结束结果 1']);
  const empty = chart.children.find(button => /共 0 条/.test(button['aria-label']));
  assert.ok(empty);
  assert.equal(empty.type, 'button');
  assert.equal(empty['aria-controls'], 'templateBatchTrendPreferenceHistoryList');
  empty.focus();
  empty.events.click();
  let active = document.activeElement;
  assert.equal(active.conflictBucket, empty.conflictBucket);
  assert.equal(active['aria-pressed'], 'true');
  assert.equal(rows.children.length, 0);
  assert.match(summary.textContent, /显示 0 条.*全部 4 条最近记录/);
  assert.equal(fields.templateBatchTrendPreferenceHistoryExportJson.disabled, false);
  fields.templateBatchTrendPreferenceHistoryExportJson.events.click();
  assert.equal(JSON.parse(await download.content.text()).count, 4);
  const exported = fields.templateBatchTrendPreferenceHistoryExportStatus.textContent;
  active.events.click();
  assert.equal(rows.children.length, 4);
  assert.equal(document.activeElement.conflictBucket, empty.conflictBucket);
  assert.equal(document.activeElement['aria-pressed'], 'false');
  assert.equal(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, exported);

  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  assert.equal(chart.children.length, 7);
  active = chart.children.find(button => /共 0 条/.test(button['aria-label']));
  active.focus();
  active.events.click();
  fields.templateBatchTrendPreferenceHistoryTrendAll.events.click();
  assert.equal(document.activeElement, rows);
  assert.equal(rows.children.length, 4);
  fields.templateBatchTrendPreferenceHistoryTrendHours.events.click();
  clock.advance(8 * 24 * 60 * 60 * 1000);
  storage.set(key, '15');
  windowEvents.storage({ key });
  assert.match(summary.textContent, /图内 1 条，窗口外 4 条.*全部 5 条最近记录/);
  assert.equal(rows.children.length, 5);
  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  assert.match(summary.textContent, /最近 7 个本地自然日.*图内 1 条，窗口外 4 条/);
  for (const button of chart.children) assert.equal(new clock.Date(button.conflictBucket).getHours(), 0);
  const graphText = summary.textContent + chart.children.map(button => button['aria-label']).join('');
  assert.doesNotMatch(graphText, /private note|alice|SHT2|办公|clash/);
  assert.equal(download.clicks, 1);
  assert.deepEqual([...storage].filter(([storedKey]) => storedKey !== key), before.filter(([storedKey]) => storedKey !== key));
  const stale = chart.children[0];
  api.mount('bob');
  stale.events.click();
  assert.equal(rows.children.length, 0);
  assert.match(summary.textContent, /暂无冲突.*全部 0 条最近记录/);
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendAll.disabled, true);
});

test('consecutive reminder conflicts expire stale decisions, bound history and clear it across accounts', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, pick } = batchFixture();
  const key = reminderKey('60');
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  const interval = fields.templateBatchTrendPlanInterval;
  const rows = fields.templateBatchTrendPreferenceHistoryList;
  reminder.value = 'off';
  reminder.events.change();
  for (let index = 0; index < 12; index++) {
    clock.advance(1000);
    storage.set(key, index % 2 ? '15' : '1');
    if (index) fields.templateBatchTrendPreferenceKeep.events.click();
    windowEvents.storage({ key });
  }
  assert.equal(rows.children.length, 10);
  assert.match(rows.children[0].textContent, /提前 15 分钟.*待处理/);
  assert.ok(rows.children[9].textContent.startsWith(new clock.Date(clock.Date.now() - 9000).toLocaleString()));
  assert.ok(rows.children.slice(1).every(row => /本机偏好再次变化/.test(row.textContent)));
  storage.set(key, 'off');
  windowEvents.storage({ key });
  assert.match(rows.children[0].textContent, /已与本页一致/);
  reminder.value = '5';
  reminder.events.change();
  storage.set(key, 'private note');
  windowEvents.storage({ key });
  assert.match(rows.children[0].textContent, /已与本页一致/);
  assert.ok(rows.children.every(row => !row.textContent.includes('private note')));
  storage.set(key, '1');
  windowEvents.storage({ key });
  interval.value = '5';
  interval.events.change();
  assert.match(rows.children[0].textContent, /每小时.*已切换周期/);
  api.mount('bob');
  assert.equal(rows.children.length, 0);
  assert.equal(fields.templateBatchTrendPreferenceHistory.open, false);
  assert.equal(fields.templateBatchTrendPreferenceHistoryClear.disabled, true);
  api.mount('alice');
  assert.equal(rows.children.length, 0);
  pick(6);
  await issue('24');
  reminder.value = 'off';
  reminder.events.change();
  storage.delete(key);
  windowEvents.storage({ key });
  assert.equal(rows.children.length, 1);
  api.clear();
  assert.equal(rows.children.length, 0);
});

test('reminder conflict exports share a privacy-safe UTC history with the latest decisions first', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('1', 'private note');
  const reminder = fields.templateBatchTrendPlanReminder;
  const interval = fields.templateBatchTrendPlanInterval;
  const json = fields.templateBatchTrendPreferenceHistoryExportJson;
  const csv = fields.templateBatchTrendPreferenceHistoryExportCsv;
  const status = fields.templateBatchTrendPreferenceHistoryExportStatus;
  assert.equal(status.role, 'status');
  assert.match(fields.templateBatchTrendPreferenceHistoryHelp.textContent, /UTC/);
  const firstAt = new clock.Date().toISOString();
  reminder.value = 'off';
  reminder.events.change();
  storage.set(reminderKey('60'), '15');
  windowEvents.storage({ key: reminderKey('60') });
  fields.templateBatchTrendPreferenceKeep.events.click();
  clock.advance(1000);
  storage.set(reminderKey('5'), 'off');
  interval.value = '5';
  interval.events.change();
  reminder.value = '1';
  reminder.events.change();
  storage.delete(reminderKey('5'));
  windowEvents.storage({ key: reminderKey('5') });
  const latestAt = new clock.Date().toISOString();
  const before = [...storage];
  assert.equal(json.disabled, false);
  assert.equal(csv.disabled, false);
  assert.equal(download.clicks, undefined);
  json.events.click();
  assert.match(status.textContent, /已导出 2 条冲突记录.*JSON/);
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflicts.json');
  assert.equal(download.content.type, 'application/json');
  const schema = 'subhub.template-group-trend-reminder-conflicts.v1';
  const text = await download.content.text();
  assert.deepEqual(JSON.parse(text), {
    schema, version: 1, count: 2, rows: [
      { observedAt: latestAt, intervalMinutes: 5, pageReminder: '提前 1 分钟', localReminder: '默认（仅就绪时）', result: '待处理' },
      { observedAt: firstAt, intervalMinutes: 60, pageReminder: '关闭提醒', localReminder: '已保存（提前 15 分钟）', result: '已保留本页选择（关闭提醒）' },
    ],
  });
  fields.templateBatchTrendPreferenceLoad.events.click();
  csv.events.click();
  assert.match(status.textContent, /已导出 2 条冲突记录.*CSV/);
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflicts.csv');
  assert.equal(download.content.type, 'text/csv;charset=utf-8');
  assert.deepEqual([...new Uint8Array(await download.content.slice(0, 3).arrayBuffer())], [239, 187, 191]);
  const table = await download.content.text();
  assert.equal(table, 'schema,version,observed_at,interval_minutes,page_reminder,local_reminder,result\r\n' +
    `${schema},1,${latestAt},5,提前 1 分钟,默认（仅就绪时）,已加载本机偏好\r\n` +
    `${schema},1,${firstAt},60,关闭提醒,已保存（提前 15 分钟）,已保留本页选择（关闭提醒）\r\n`);
  assert.doesNotMatch(text + table, /alice|SHT2|private note|办公|工作|clash|account/i);
  assert.deepEqual([...storage], before);
});

test('conflict trend summaries export every local bucket with UTC bounds, result totals and selection only', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, download, document } = batchFixture();
  api.mount('alice');
  save();
  await issue('720', 'private note');
  const key = reminderKey('60');
  const reminder = fields.templateBatchTrendPlanReminder;
  const chart = fields.templateBatchTrendPreferenceHistoryTrendChart;
  const json = fields.templateBatchTrendPreferenceHistoryTrendExportJson;
  const csv = fields.templateBatchTrendPreferenceHistoryTrendExportCsv;
  const status = fields.templateBatchTrendPreferenceHistoryTrendExportStatus;
  assert.equal(status.role, 'status');
  assert.equal(status['aria-atomic'], 'true');
  assert.match(fields.templateBatchTrendPreferenceHistoryTrendExportHelp.textContent, /全部时段.*空时段.*窗口外.*UTC.*选中时段/);
  for (const button of [json, csv]) {
    assert.equal(button.type, 'button');
    assert.equal(button['aria-describedby'], 'templateBatchTrendPreferenceHistoryTrendExportHelp templateBatchTrendPreferenceHistoryTrendSummary');
  }
  const change = value => {
    storage.set(key, value);
    windowEvents.storage({ key });
  };
  const hour = 3600000;
  reminder.value = 'off';
  reminder.events.change();
  change('1');
  fields.templateBatchTrendPreferenceKeep.events.click();
  clock.advance(8 * 24 * hour);
  change('5');
  fields.templateBatchTrendPreferenceKeep.events.click();
  change('15');
  fields.templateBatchTrendPreferenceLoad.events.click();
  reminder.value = 'off';
  reminder.events.change();
  clock.advance(2 * hour);
  change('1');
  change('5');
  const before = [...storage];
  chart.children[4].events.click();
  assert.equal(fields.templateBatchTrendPreferenceHistoryList.children.length, 0);
  assert.equal(download.clicks, undefined);
  fields.templateBatchTrendPreferenceHistoryExportJson.events.click();
  assert.equal(JSON.parse(await download.content.text()).count, 5);
  const detailStatus = fields.templateBatchTrendPreferenceHistoryExportStatus.textContent;
  chart.children[4].title = '=injected';
  json.focus();
  json.events.click();
  assert.equal(document.activeElement, json);
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflict-summary-hours.json');
  assert.equal(download.content.type, 'application/json');
  assert.match(status.textContent, /已导出 6 个时段.*JSON.*窗口内 4 条，窗口外 1 条/);
  const schema = 'subhub.template-group-trend-reminder-conflict-summary.v1';
  const totals = { total: 4, pending: 1, kept: 1, loaded: 1, other: 1 };
  const rows = chart.children.map(({ conflictBucket }, index) => ({
    startAt: new Date(conflictBucket).toISOString(), endAt: new Date(conflictBucket + hour).toISOString(), selected: index === 4,
    total: index === 3 || index === 5 ? 2 : 0, pending: Number(index === 5), kept: Number(index === 3),
    loaded: Number(index === 3), other: Number(index === 5),
  }));
  const text = await download.content.text();
  assert.deepEqual(JSON.parse(text), { schema, version: 1, window: 'hours', totals, outsideCount: 1, rows });
  csv.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflict-summary-hours.csv');
  assert.equal(download.content.type, 'text/csv;charset=utf-8');
  assert.deepEqual([...new Uint8Array(await download.content.slice(0, 3).arrayBuffer())], [239, 187, 191]);
  const table = await download.content.text();
  assert.equal(table, 'schema,version,window,window_total,window_pending,window_kept,window_loaded,window_other,outside_count,start_at,end_at,selected,total,pending,kept,loaded,other\r\n' +
    rows.map(row => `${schema},1,hours,4,1,1,1,1,1,${Object.values(row).join(',')}\r\n`).join(''));
  assert.doesNotMatch(text + table, /alice|SHT2|private note|办公|工作|clash|injected|关闭提醒|已保留|account|intervalMinutes/i);
  assert.equal(chart.children[4]['aria-pressed'], 'true');
  assert.equal(fields.templateBatchTrendPreferenceHistoryList.children.length, 0);
  assert.equal(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, detailStatus);

  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  assert.equal(status.textContent, '');
  json.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflict-summary-days.json');
  const daily = JSON.parse(await download.content.text());
  assert.equal(daily.window, 'days');
  assert.equal(daily.outsideCount, 1);
  assert.deepEqual(daily.totals, totals);
  assert.equal(daily.rows.length, 7);
  daily.rows.forEach((row, index) => {
    const start = new Date(chart.children[index].conflictBucket);
    assert.equal(row.startAt, start.toISOString());
    start.setDate(start.getDate() + 1);
    assert.equal(row.endAt, start.toISOString());
    assert.equal(row.selected, false);
  });
  chart.children[6].events.click();
  csv.events.click();
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflict-summary-days.csv');
  const lines = (await download.content.text()).trimEnd().split('\r\n');
  assert.equal(lines.length, 8);
  assert.match(lines[7], /,days,4,1,1,1,1,1,.*Z,.*Z,true,/);
  assert.deepEqual([...storage], before);
});

test('reminder conflict downloads reject empty history and stale clicks after clearing or switching accounts', async () => {
  const { api, fields, storage, windowEvents, save, issue, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  const key = reminderKey('60');
  const json = fields.templateBatchTrendPreferenceHistoryExportJson;
  const csv = fields.templateBatchTrendPreferenceHistoryExportCsv;
  const summaryJson = fields.templateBatchTrendPreferenceHistoryTrendExportJson;
  const summaryCsv = fields.templateBatchTrendPreferenceHistoryTrendExportCsv;
  const expectEmpty = () => {
    assert.equal(json.disabled, true);
    assert.equal(csv.disabled, true);
    assert.match(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, /暂无可导出/);
    assert.equal(summaryJson.disabled, true);
    assert.equal(summaryCsv.disabled, true);
    assert.match(fields.templateBatchTrendPreferenceHistoryTrendExportStatus.textContent, /暂无可导出/);
    assert.equal(fields.templateBatchTrendPreferenceHistoryTrendChart.children.length, 0);
    assert.equal(fields.templateBatchTrendPreferenceHistoryTrendHours.disabled, true);
    assert.equal(fields.templateBatchTrendPreferenceHistoryTrendDays.disabled, true);
    assert.equal(fields.templateBatchTrendPreferenceHistoryTrendLegend.hidden, true);
    summaryJson.events.click();
    summaryCsv.events.click();
    json.events.click();
    csv.events.click();
    assert.equal(download.clicks, undefined);
    assert.equal(download.content, undefined);
  };
  expectEmpty();
  fields.templateBatchTrendPreferenceHistoryTrendDays.events.click();
  fields.templateBatchTrendPlanReminder.value = 'off';
  fields.templateBatchTrendPlanReminder.events.change();
  storage.set(key, '5');
  windowEvents.storage({ key });
  assert.equal(json.disabled, false);
  assert.equal(summaryJson.disabled, false);
  assert.equal(summaryCsv.disabled, false);
  fields.templateBatchTrendPreferenceHistoryClear.events.click();
  expectEmpty();
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendHours['aria-pressed'], 'true');
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendDays['aria-pressed'], 'false');
  assert.equal(fields.templateBatchTrendPreferenceHistoryTrendChart.children.length, 0);
  storage.set(key, '15');
  windowEvents.storage({ key });
  assert.equal(csv.disabled, false);
  fields.templateBatchClear.events.click();
  expectEmpty();
  await issue('1');
  fields.templateBatchTrendPlanReminder.value = 'off';
  fields.templateBatchTrendPlanReminder.events.change();
  storage.delete(key);
  windowEvents.storage({ key });
  assert.equal(json.disabled, false);
  api.mount('bob');
  expectEmpty();
  api.clear();
  expectEmpty();
});

test('retrying conflict exports keeps the ten newest records, running deadline and ready snapshot', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, timers, tick, download } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  const interval = fields.templateBatchTrendPlanInterval;
  interval.value = '5';
  interval.events.change();
  fields.templateBatchTrendPlanStart.events.click();
  const deadlines = [...timers];
  const key = reminderKey('5');
  for (let index = 0; index < 12; index++) {
    clock.advance(1000);
    storage.set(key, index % 2 ? 'off' : '1');
    windowEvents.storage({ key });
  }
  assert.equal(fields.templateBatchTrendPreferenceHistoryList.children.length, 10);
  assert.deepEqual([...timers], deadlines);
  const summaryJson = fields.templateBatchTrendPreferenceHistoryTrendExportJson;
  const summaryCsv = fields.templateBatchTrendPreferenceHistoryTrendExportCsv;
  const summaryStatus = fields.templateBatchTrendPreferenceHistoryTrendExportStatus;
  const running = fields.templateBatchTrendPlanStatus.textContent;
  download.fail = true;
  summaryJson.events.click();
  assert.match(summaryStatus.textContent, /导出失败.*重试/);
  assert.equal(summaryJson.disabled, false);
  assert.deepEqual([...timers], deadlines);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, running);
  assert.equal(download.clicks, undefined);
  download.fail = false;
  clock.advance(5 * 60000);
  tick();
  const ready = fields.templateBatchTrendPlanStatus.textContent;
  assert.match(ready, /快照已就绪/);
  const readyDeadlines = [...timers];
  const json = fields.templateBatchTrendPreferenceHistoryExportJson;
  const csv = fields.templateBatchTrendPreferenceHistoryExportCsv;
  download.fail = true;
  json.events.click();
  assert.match(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, /导出失败.*重试/);
  assert.equal(download.clicks, undefined);
  download.fail = false;
  csv.events.click();
  assert.match(fields.templateBatchTrendPreferenceHistoryExportStatus.textContent, /已导出 10 条冲突记录.*CSV/);
  assert.equal(download.filename, 'subhub-template-group-trend-reminder-conflicts.csv');
  assert.match(await download.content.text(), /schema,version,observed_at,interval_minutes,page_reminder,local_reminder,result/);
  summaryJson.events.click();
  const summary = JSON.parse(await download.content.text());
  assert.deepEqual(summary.totals, { total: 10, pending: 1, kept: 0, loaded: 0, other: 9 });
  assert.equal(summary.outsideCount, 0);
  assert.match(summaryStatus.textContent, /已导出 6 个时段.*JSON/);
  fields.templateBatchTrendPreferenceKeep.events.click();
  summaryCsv.events.click();
  assert.match(await download.content.text(), /,hours,10,0,1,0,9,0,/);
  assert.match(summaryStatus.textContent, /已导出 6 个时段.*CSV/);
  assert.equal(fields.templateBatchTrendPlanStatus.textContent, ready);
  assert.deepEqual([...timers], readyDeadlines);
  assert.equal(fields.templateBatchTrendPlanDownload.disabled, false);
  assert.equal(download.revoked, 'blob:templates');
});

test('clearing reminder conflict history leaves live choices, deadlines and ready snapshots intact', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, timers, tick, download, document } = batchFixture();
  const key = reminderKey('5');
  api.mount('alice');
  save();
  await issue('1');
  const interval = fields.templateBatchTrendPlanInterval;
  const rows = fields.templateBatchTrendPreferenceHistoryList;
  const clear = fields.templateBatchTrendPreferenceHistoryClear;
  const keep = fields.templateBatchTrendPreferenceKeep;
  const status = fields.templateBatchTrendPlanStatus;
  const snapshot = fields.templateBatchTrendPlanDownload;
  interval.value = '5';
  interval.events.change();
  fields.templateBatchTrendPlanStart.events.click();
  const running = status.textContent;
  const deadlines = [...timers];
  storage.set(key, 'off');
  windowEvents.storage({ key });
  assert.match(rows.children[0].textContent, /每 5 分钟.*仅就绪时.*关闭提醒.*待处理/);
  clear.focus();
  clear.events.click();
  assert.equal(document.activeElement, fields.templateBatchTrendPreferenceHistoryTitle);
  assert.equal(clear.disabled, true);
  assert.equal(keep.hidden, false);
  assert.equal(status.textContent, running);
  assert.deepEqual([...timers], deadlines);
  keep.events.click();
  assert.equal(rows.children.length, 0);
  clock.advance(5 * 60000);
  tick();
  const ready = status.textContent;
  assert.match(ready, /快照已就绪/);
  storage.set(key, '1');
  const before = [...storage];
  windowEvents.storage({ key });
  assert.equal(rows.children.length, 1);
  clear.events.click();
  assert.equal(rows.children.length, 0);
  assert.equal(status.textContent, ready);
  assert.equal(snapshot.disabled, false);
  assert.equal(download.clicks, undefined);
  assert.deepEqual([...storage], before);
  snapshot.events.click();
  assert.equal(download.clicks, 1);
});

test('loading trend preferences changes only reminders during a running plan and after its snapshot is ready', async () => {
  const { api, fields, storage, windowEvents, save, issue, clock, timers, tick, download } = batchFixture();
  const key = reminderKey('5');
  const minute = 60000;
  api.mount('alice');
  save();
  await issue('1');
  const interval = fields.templateBatchTrendPlanInterval;
  const reminder = fields.templateBatchTrendPlanReminder;
  const load = fields.templateBatchTrendPreferenceLoad;
  const status = fields.templateBatchTrendPlanStatus;
  const notice = fields.templateBatchTrendPlanNotice;
  const snapshot = fields.templateBatchTrendPlanDownload;
  interval.value = '5';
  interval.events.change();
  fields.templateBatchTrendPlanStart.events.click();
  const due = clock.Date.now() + 5 * minute;
  clock.advance(minute);
  storage.set(key, '1');
  windowEvents.storage({ key });
  assert.equal(reminder.value, '0');
  assert.equal([...timers.values()][0].at, due);
  load.events.click();
  assert.equal(reminder.value, '1');
  assert.equal([...timers.values()][0].at, due - minute);
  clock.advance(4 * minute);
  tick();
  const ready = status.textContent;
  assert.match(ready, /快照已就绪/);
  storage.set(key, 'off');
  windowEvents.storage({ key });
  assert.equal(notice.hidden, false);
  load.events.click();
  assert.equal(notice.hidden, true);
  assert.equal(snapshot.disabled, false);
  assert.equal(download.clicks, undefined);
  assert.equal(status.textContent, ready);
  assert.equal(storage.get(key), 'off');
  snapshot.events.click();
  assert.equal(download.clicks, 1);
  assert.equal([...timers.values()][0].at, due + 5 * minute);
});

test('trend preferences reject invalid values and isolate a damaged interval until explicit reset', async () => {
  const { api, fields, storage, save, issue } = batchFixture();
  const key = reminderKey('60');
  storage.set(key, '60');
  storage.set(reminderKey('5'), '{private note');
  storage.set(reminderKey('1440'), '60');
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  const interval = fields.templateBatchTrendPlanInterval;
  const remember = fields.templateBatchTrendPreferenceSave;
  const status = fields.templateBatchTrendPreferenceStatus;
  const preview = fields.templateBatchTrendPreferencePreview;
  assert.equal(reminder.value, '0');
  assert.match(status.textContent, /已损坏.*恢复本周期默认/);
  assert.doesNotMatch(preview.children[0].textContent, /private note/);
  assert.match(preview.children[2].textContent, /提前 1 小时/);
  remember.events.click();
  assert.equal(storage.get(key), '60');
  fields.templateBatchTrendPreferenceReset.events.click();
  assert.equal(storage.has(key), false);
  assert.equal(storage.get(reminderKey('5')), '{private note');
  assert.equal(storage.get(reminderKey('1440')), '60');
  const before = [...storage];
  for (const [period, lead] of [['5', '5'], ['60', '60'], ['0', 'off'], ['1440', '01'], ['other', '0']]) {
    interval.value = period;
    reminder.value = lead;
    remember.events.click();
    assert.match(status.textContent, /未修改/);
  }
  assert.deepEqual([...storage], before);
});

test('trend preferences detect competing writes, sync clean selections and keep unsaved choices on storage errors', async () => {
  const { api, fields, storage, windowEvents, save, issue } = batchFixture();
  const key = reminderKey('60');
  api.mount('alice');
  save();
  await issue('1');
  const reminder = fields.templateBatchTrendPlanReminder;
  const remember = fields.templateBatchTrendPreferenceSave;
  const reset = fields.templateBatchTrendPreferenceReset;
  const status = fields.templateBatchTrendPreferenceStatus;
  storage.set(key, '5');
  windowEvents.storage({ key: reminderKey('60', 'bob') });
  assert.equal(reminder.value, '0');
  windowEvents.storage({ key });
  assert.equal(reminder.value, '5');
  reminder.value = 'off';
  reminder.events.change();
  storage.set(key, '15');
  remember.events.click();
  assert.match(status.textContent, /已变化.*核对预览/);
  assert.equal(storage.get(key), '15');
  assert.equal(reminder.value, 'off');
  storage.set(key, '1');
  reset.events.click();
  assert.equal(storage.get(key), '1');
  assert.match(status.textContent, /已变化/);
  storage.set(key, '0');
  windowEvents.storage({ key });
  assert.equal(reminder.value, 'off');
  assert.match(status.textContent, /本页选择不变/);
  storage.setItem = storage.removeItem = () => { throw Error('quota'); };
  for (const button of [remember, reset]) {
    button.events.click();
    assert.match(status.textContent, /无法修改.*已保留本页选择/);
    assert.equal(storage.get(key), '0');
    assert.equal(reminder.value, 'off');
  }
  storage.getItem = () => { throw Error('denied'); };
  fields.templateBatchTrendPlanInterval.events.change();
  assert.match(status.textContent, /无法读取/);
  assert.equal(reminder.value, '0');
  reminder.value = '5';
  reminder.events.change();
  remember.events.click();
  assert.match(status.textContent, /无法修改/);
  fields.templateBatchTrendPlanStart.events.click();
  assert.match(fields.templateBatchTrendPlanStatus.textContent, /已启用计划/);
  assert.equal(storage.get(key), '0');
});

test('group statistic cards track empty groups, preserve active choices, and clear stale plans on group changes', async () => {
  const { api, fields, issue, save, item, copies, storage } = batchFixture();
  api.mount('alice');
  save();
  await issue('24');
  const stored = [...storage];
  const cards = fields.templateBatchStatsCards;
  fields.templateBatchStats.open = true;
  fields.templateBatchGroupName.value = '初始';
  fields.templateBatchCreate.events.click();
  const [all, ungrouped, group] = cards.children;
  assert.equal(group.children[3].textContent, '空组');
  group.events.click();
  assert.equal(fields.templateBatchEmpty.hidden, false);
  fields.templateBatchGroupName.value = '新名称';
  fields.templateBatchRename.events.click();
  assert.equal(group.children[0].textContent, '新名称 · 0 个');
  all.events.click();
  fields.templateBatchAll.events.click();
  fields.templateBatchMove.events.click();
  assert.equal(group.children[0].textContent, '新名称 · 1 个');
  assert.equal(ungrouped.children[3].textContent, '空组');
  fields.templateBatchAll.events.click();
  fields.templateBatchGroupStart.events.click();
  group.events.click();
  assert.equal(item(0).box.checked, true);
  assert.equal(fields.templateBatchGroupPreview.hidden, false);
  all.events.click();
  assert.equal(item(0).box.checked, false);
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  await fields.templateBatchGroupConfirm.events.click();
  assert.equal(copies.length, 1);
  group.events.click();
  fields.templateBatchDissolve.events.click();
  fields.templateBatchDissolve.events.click();
  assert.equal(cards.children.length, 2);
  assert.equal(ungrouped['aria-pressed'], 'true');
  group.events.click();
  assert.equal(fields.templateBatchFilter.value, '');
  assert.deepEqual([...storage], stored);
  api.mount('bob');
  assert.equal(cards.children.length, 0);
  assert.equal(fields.templateBatchStats.open, false);
  assert.equal(fields.templateBatchStatsTitle.textContent, '分组统计');
  save();
  await issue('24');
  ungrouped.events.click();
  assert.equal(fields.templateBatchFilter.value, 'all');
  fields.templateBatchClear.events.click();
  assert.equal(cards.children.length, 0);
});

test('batch share groups scope moves and renewals without changing shared codes or storage', async () => {
  const { api, fields, issue, item, save, storage, copies } = batchFixture();
  api.mount('alice');
  save();
  await issue('24', '甲');
  await issue('24', '乙');
  save({ ...template, name: '另一个' });
  await issue('24', '丙');
  const stored = [...storage];

  fields.templateBatchAll.events.click();
  item(2).box.checked = false;
  item(2).box.events.change();
  fields.templateBatchGroupName.value = '  工作   组  ';
  fields.templateBatchCreate.events.click();
  const group = fields.templateBatchTarget.value;
  assert.ok(group);
  assert.equal(fields.templateBatchFilter.value, 'all');
  assert.match(fields.templateBatchPreview.textContent, /已选 2\/3/);
  fields.templateBatchMove.events.click();
  assert.equal(fields.templateBatchFilter.value, group);
  assert.equal(fields.templateBatchList.children.length, 2);
  assert.match(item(0).text.textContent, /^工作 组/);
  assert.match(fields.templateBatchGroupStatus.textContent, /已移动 2 个/);
  assert.deepEqual([item(0).box.checked, item(1).box.checked], [false, false]);

  fields.templateBatchFilter.value = 'all';
  fields.templateBatchFilter.events.change();
  const ungrouped = item(2).box;
  fields.templateBatchFilter.value = group;
  fields.templateBatchFilter.events.change();
  ungrouped.checked = true;
  ungrouped.events.change();
  assert.equal(ungrouped.checked, false);
  fields.templateBatchAll.events.click();
  assert.match(fields.templateBatchPreview.textContent, /已选 2\/2/);
  await fields.templateBatchCopy.events.click();
  const renewed = copies.at(-1).split('\n').map(code => JSON.parse(Buffer.from(code.slice(5), 'base64url').toString()));
  assert.deepEqual(renewed.map(row => row.note), ['甲', '乙']);
  assert.equal(renewed.length, 2);
  assert.ok(renewed.every(row => !Object.hasOwn(row, 'group') && !Object.hasOwn(row, 'folder')));
  assert.deepEqual([...storage], stored);

  api.mount('bob');
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.deepEqual(fields.templateBatchFilter.children.map(option => option.textContent), ['全部分组（0）', '未分组（0）']);
});

test('batch share groups support empty groups, safe rename, and deliberate dissolution', async () => {
  const { api, fields, issue, item, save } = batchFixture();
  api.mount('alice');
  save();
  await issue('24', '要保留');

  fields.templateBatchGroupName.value = '项目组';
  fields.templateBatchCreate.events.click();
  const group = fields.templateBatchTarget.value;
  fields.templateBatchFilter.value = group;
  fields.templateBatchFilter.events.change();
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.equal(fields.templateBatchEmpty.hidden, false);

  fields.templateBatchFilter.value = 'all';
  fields.templateBatchFilter.events.change();
  fields.templateBatchAll.events.click();
  fields.templateBatchMove.events.click();
  assert.equal(fields.templateBatchFilter.value, group);
  assert.equal(fields.templateBatchList.children.length, 1);
  fields.templateBatchGroupName.value = '项目组重命名';
  fields.templateBatchRename.events.click();
  assert.match(fields.templateBatchFilter.children.at(-1).textContent, /项目组重命名（1）/);

  fields.templateBatchGroupName.value = '空组';
  fields.templateBatchCreate.events.click();
  const emptyGroup = fields.templateBatchTarget.value;
  fields.templateBatchFilter.value = emptyGroup;
  fields.templateBatchFilter.events.change();
  assert.equal(fields.templateBatchEmpty.hidden, false);
  fields.templateBatchDissolve.events.click();
  assert.match(fields.templateBatchGroupStatus.textContent, /全部 0 个码/);
  fields.templateBatchKeepGroup.events.click();
  assert.equal(fields.templateBatchDissolve.textContent, '解散当前组');
  fields.templateBatchGroupName.value = '空组已改名';
  fields.templateBatchRename.events.click();
  assert.match(fields.templateBatchFilter.children.at(-1).textContent, /空组已改名（0）/);
  fields.templateBatchDissolve.events.click();
  fields.templateBatchDissolve.events.click();
  assert.equal(fields.templateBatchFilter.value, '');
  assert.equal(fields.templateBatchEmpty.hidden, false);

  fields.templateBatchFilter.value = group;
  fields.templateBatchFilter.events.change();
  fields.templateBatchDissolve.events.click();
  assert.match(fields.templateBatchGroupStatus.textContent, /不会改变原码有效期/);
  fields.templateBatchKeepGroup.events.click();
  assert.equal(fields.templateBatchList.children.length, 1);
  fields.templateBatchDissolve.events.click();
  fields.templateBatchDissolve.events.click();
  assert.equal(fields.templateBatchFilter.value, '');
  assert.equal(fields.templateBatchList.children.length, 1);
  assert.match(item(0).text.textContent, /^未分组/);
  assert.equal(fields.templateBatchClear.disabled, true);
  fields.templateBatchFilter.value = 'all';
  fields.templateBatchFilter.events.change();
  assert.equal(fields.templateBatchClear.disabled, false);
  assert.equal(fields.templateBatchList.children.length, 1);
});

test('batch share group names are normalized, validated, and capped at twenty', async () => {
  const { api, fields, issue, save } = batchFixture();
  api.mount('alice');
  save();
  await issue('24', '组名验证');
  const initialChoices = fields.templateBatchFilter.children.length;

  for (const name of ['', '全部分组', '未分组', 'https://example.com', 'token=private', '组\n名', '组'.repeat(33)]) {
    fields.templateBatchGroupName.value = name;
    fields.templateBatchCreate.events.click();
    assert.equal(fields.templateBatchFilter.children.length, initialChoices, `rejected group name: ${JSON.stringify(name)}`);
  }

  fields.templateBatchGroupName.value = '  Work   Group  ';
  fields.templateBatchCreate.events.click();
  assert.equal(fields.templateBatchFilter.children.length, initialChoices + 1);
  assert.match(fields.templateBatchFilter.children.at(-1).textContent, /Work Group（0）/);
  fields.templateBatchGroupName.value = 'work group';
  fields.templateBatchCreate.events.click();
  assert.equal(fields.templateBatchFilter.children.length, initialChoices + 1);
  assert.match(fields.templateBatchGroupStatus.textContent, /组名已存在/);

  for (let index = 1; index < 20; index++) {
    fields.templateBatchGroupName.value = `组${index}`;
    fields.templateBatchCreate.events.click();
  }
  assert.equal(fields.templateBatchFilter.children.length, initialChoices + 20);
  fields.templateBatchGroupName.value = '第 21 组';
  fields.templateBatchCreate.events.click();
  assert.equal(fields.templateBatchFilter.children.length, initialChoices + 20);
  assert.match(fields.templateBatchGroupStatus.textContent, /最多 20 个自定义分组/);
});

test('whole-group renewal previews the filtered group, preserves individual picks and issues reviewed rows once', async () => {
  const { api, fields, issue, item, save, copies, clock, document, storage } = batchFixture();
  const hour = 3600000;
  const start = clock.Date.now();
  api.mount('alice');
  save();
  await issue('1', '甲');
  await issue('24', '隐藏行');
  await issue('24', '乙');
  const before = [...storage];
  assert.equal(fields.templateBatchGroupStart.hidden, true);
  fields.templateBatchGroupStart.events.click();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchAll.events.click();
  item(1).box.checked = false;
  item(1).box.events.change();
  fields.templateBatchGroupName.value = '周报';
  fields.templateBatchCreate.events.click();
  fields.templateBatchMove.events.click();
  item(1).box.checked = true;
  item(1).box.events.change();
  clock.advance(2 * hour);
  fields.templateBatchDuration.value = '168';
  fields.templateBatchDuration.events.change();
  fields.templateBatchGroupStart.events.click();
  assert.equal(document.activeElement, fields.templateBatchGroupSummary);
  assert.equal(fields.templateBatchGroupConfirm['aria-describedby'], 'templateBatchGroupSummary');
  assert.equal(fields.templateBatchGroupPreview.hidden, false);
  assert.match(fields.templateBatchGroupSummary.textContent, /周报.*预览.*2\/2.*7 天.*1 个已过期.*与勾选无关/);
  assert.match(item(0).text.textContent, /甲.*第 1 行.*预计/);
  assert.match(item(1).text.textContent, /乙.*第 2 行.*预计/);
  assert.ok(item(0).text.textContent.includes(new Date(start + 170 * hour).toLocaleString()));
  assert.equal(fields.templateBatchCopy.hidden, true);
  await fields.templateBatchCopy.events.click();
  assert.equal(copies.length, 3);
  fields.templateBatchGroupCancel.events.click();
  assert.equal(document.activeElement, fields.templateBatchGroupStart);
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  assert.equal(fields.templateBatchCopy.hidden, false);
  assert.match(fields.templateBatchPreview.textContent, /已选 1\/2/);
  assert.doesNotMatch(item(0).text.textContent, /新码/);
  fields.templateBatchGroupStart.events.click();
  clock.advance(hour);
  await fields.templateBatchGroupConfirm.events.click();
  await fields.templateBatchGroupConfirm.events.click();
  assert.equal(copies.length, 4);
  assert.equal(copies.at(-1), [
    timedShareCode({ template, expiresAt: start + 171 * hour, note: '甲' }),
    timedShareCode({ template, expiresAt: start + 192 * hour, note: '乙' }),
  ].join('\n'));
  assert.equal(fields.templateBatchOutput.value, copies.at(-1));
  assert.match(fields.templateBatchResult.textContent, /周报.*已复制 2 个/);
  assert.match(fields.templateBatchGroupSummary.textContent, /整组结果/);
  assert.ok(item(0).text.textContent.includes(new Date(start + 171 * hour).toLocaleString()));
  assert.equal(document.activeElement, fields.templateBatchGroupCancel);
  fields.templateBatchGroupCancel.events.click();
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  assert.equal(item(0).box.checked, false);
  assert.equal(item(1).box.checked, true);
  assert.deepEqual([...storage], before);
});

test('blocks overlapping copy actions until a deferred clipboard write settles', async () => {
  const { api, fields, issue, save, clipboard, clock, document } = batchFixture();
  api.mount('alice');
  save();
  await issue('24');
  fields.templateBatchAll.events.click();

  const writes = [];
  let clipboardValue = '';
  clipboard.writeText = text => {
    const deferred = Promise.withResolvers();
    writes.push({ text, ...deferred });
    return deferred.promise.then(() => { clipboardValue = text; });
  };

  const first = fields.templateBatchCopy.events.click();
  assert.equal(writes.length, 1);
  assert.equal(fields.templateBatchCopy.disabled, true);
  assert.equal(fields.templateShareExport.disabled, true);
  fields.templateBatchCopy.events.click();
  fields.templateShareExport.events.click();
  assert.equal(writes.length, 1);

  writes[0].resolve();
  await first;
  assert.equal(clipboardValue, fields.templateBatchOutput.value);
  assert.match(fields.templateBatchResult.textContent, /已复制 1 个续期新码/);
  assert.equal(fields.templateBatchCopy.disabled, false);
  assert.equal(fields.templateShareExport.disabled, false);

  clock.advance(60000);
  fields.templateBatchCopy.focus();
  const retry = fields.templateBatchCopy.events.click();
  assert.equal(writes.length, 2);
  assert.equal(fields.templateBatchCopy.disabled, true);
  fields.templateBatchDuration.focus();
  writes[1].reject(new Error('clipboard unavailable'));
  await retry;
  assert.match(fields.templateBatchResult.textContent, /无法自动复制/);
  assert.equal(document.activeElement, fields.templateBatchDuration, 'a user focus move during clipboard failure is preserved');
  assert.equal(fields.templateBatchCopy.disabled, false);
  assert.equal(fields.templateShareExport.disabled, false);
});

test('successful share, renewal and batch copies restore the focused trigger after disabled blur', async () => {
  const { api, fields, save, clipboard, document } = batchFixture(true);
  api.mount('alice');
  fields.importTemplates.open = true;
  save();
  fields.templateShareDuration.value = '24';
  fields.templateShareDuration.events.change();
  const copy = async trigger => {
    const pending = Promise.withResolvers();
    clipboard.writeText = () => pending.promise;
    trigger.focus();
    const copying = trigger.events.click();
    assert.equal(trigger.disabled, true);
    assert.equal(document.activeElement, document.body);
    pending.resolve();
    await copying;
    assert.equal(trigger.disabled, false);
    assert.equal(document.activeElement, trigger);
  };
  await copy(fields.templateShareExport);
  await copy(fields.templateRenewCopy);
  fields.templateBatchRenewal.open = true;
  fields.templateBatchAll.events.click();
  await copy(fields.templateBatchCopy);

  fields.templateBatchFilter.value = '';
  fields.templateBatchFilter.events.change();
  fields.templateBatchGroupStart.events.click();
  const pending = Promise.withResolvers();
  clipboard.writeText = () => pending.promise;
  fields.templateBatchGroupConfirm.focus();
  const copying = fields.templateBatchGroupConfirm.events.click();
  assert.equal(document.activeElement, fields.templateBatchGroupCancel);
  pending.resolve();
  await copying;
  assert.equal(document.activeElement, fields.templateBatchGroupCancel);
});

test('copy focus recovery respects moved focus, collapsed panels, invalidated output and account ownership', async () => {
  for (const change of ['focus', 'closed', 'hidden', 'output', 'account', 'failure', 'unfocused']) {
    const { api, fields, save, clipboard, document } = batchFixture(true);
    api.mount('alice');
    fields.importTemplates.open = true;
    save();
    const pending = Promise.withResolvers();
    clipboard.writeText = () => pending.promise;
    if (change === 'unfocused') document.activeElement = document.body;
    else fields.templateShareExport.focus();
    const copying = fields.templateShareExport.events.click();
    assert.equal(document.activeElement, document.body);
    if (change === 'focus') fields.templateName.focus();
    if (change === 'closed') fields.importTemplates.open = false;
    if (change === 'hidden') fields.importTemplates.hidden = true;
    if (change === 'output') fields.templateShareNote.events.input();
    if (change === 'account') {
      api.clear();
      api.mount('bob');
      fields.importTemplates.open = true;
      save({ ...template, name: '另一个账号' });
    }
    if (change === 'failure') pending.reject(new Error('clipboard unavailable'));
    else pending.resolve();
    await copying;
    assert.equal(document.activeElement, change === 'focus' ? fields.templateName :
      change === 'failure' ? fields.templateShareOutput : document.body, change);
    if (change === 'failure') assert.equal(fields.templateShareOutput.selected, true);
  }
});

test('successful batch copy focus recovery respects its disclosure, selection and user focus', async () => {
  for (const change of ['focus', 'closed', 'hidden', 'output', 'account', 'unfocused']) {
    const { api, fields, save, issue, clipboard, document } = batchFixture(true);
    api.mount('alice');
    fields.importTemplates.open = true;
    save();
    await issue('24');
    fields.templateBatchRenewal.open = true;
    fields.templateBatchAll.events.click();
    const pending = Promise.withResolvers();
    clipboard.writeText = () => pending.promise;
    if (change === 'unfocused') document.activeElement = document.body;
    else fields.templateBatchCopy.focus();
    const copying = fields.templateBatchCopy.events.click();
    assert.equal(document.activeElement, document.body);
    if (change === 'focus') fields.templateName.focus();
    if (change === 'closed') fields.templateBatchRenewal.open = false;
    if (change === 'hidden') fields.templateBatchRenewal.hidden = true;
    if (change === 'output') fields.templateBatchDuration.events.change();
    if (change === 'account') { api.clear(); api.mount('bob'); }
    pending.resolve();
    await copying;
    assert.equal(document.activeElement, change === 'focus' ? fields.templateName : document.body, change);
  }
});

test('whole-group renewal skips blocked entries and provides a manual copy fallback', async () => {
  const { api, fields, issue, item, save, openCode, pick, clipboard, document, clock } = batchFixture();
  api.mount('alice');
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  pick(6);
  await issue('1', '停用');
  const other = { ...template, name: '可用' };
  save(other);
  await issue('24');
  fields.templateBatchAll.events.click();
  fields.templateBatchGroupName.value = '测试组';
  fields.templateBatchCreate.events.click();
  fields.templateBatchMove.events.click();
  fields.templateBatchGroupStart.events.click();
  fields.templateRegistryList.children[0].children[1].events.click();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  assert.equal(item(0).box.disabled, true);
  assert.equal(item(1).box.disabled, false);
  fields.templateBatchGroupStart.events.click();
  assert.match(fields.templateBatchGroupSummary.textContent, /测试组.*1\/2.*跳过 1/);
  assert.doesNotMatch(item(0).text.textContent, /新码/);
  assert.match(item(1).text.textContent, /第 1 行/);
  clipboard.writeText = async () => { throw Error(); };
  fields.templateBatchGroupConfirm.focus();
  await fields.templateBatchGroupConfirm.events.click();
  assert.match(fields.templateBatchResult.textContent, /测试组.*手动复制 1 个/);
  assert.equal(fields.templateBatchOutput.value, timedShareCode({ template: other, expiresAt: clock.Date.now() + 48 * 3600000, note: '' }));
  assert.equal(document.activeElement, fields.templateBatchOutput);
  assert.equal(fields.templateBatchOutput.selected, true);
});

test('whole-group confirmation expires after deadline boundaries, changed choices and storage drift', async () => {
  const { api, fields, issue, item, save, clock, tick, document, storage, copies } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  await issue('24');
  fields.templateBatchFilter.value = '';
  fields.templateBatchFilter.events.change();
  fields.templateBatchRenewal.open = true;
  fields.templateBatchRenewal.events.toggle();
  fields.templateBatchGroupStart.events.click();
  assert.match(fields.templateBatchGroupSummary.textContent, /未分组.*2\/2/);
  fields.templateBatchDuration.value = '168';
  fields.templateBatchDuration.events.change();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchGroupStart.events.click();
  clock.advance(3600000);
  tick();
  assert.match(fields.templateBatchResult.textContent, /重新预览整组/);
  assert.equal(document.activeElement, fields.templateBatchGroupStart);
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchGroupStart.events.click();
  clock.advance(23 * 3600000);
  await fields.templateBatchGroupConfirm.events.click();
  assert.match(fields.templateBatchResult.textContent, /重新预览整组/);
  fields.templateBatchGroupStart.events.click();
  item(0).box.checked = true;
  item(0).box.events.change();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchGroupStart.events.click();
  storage.set(registryKey, '[]');
  await fields.templateBatchGroupConfirm.events.click();
  assert.match(fields.templateBatchResult.textContent, /记录已变更/);
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  assert.equal(copies.length, 2);
});

test('whole-group preview and delayed clipboard callbacks cannot cross group or account changes', async () => {
  const { api, fields, issue, save, clipboard, document } = batchFixture();
  api.mount('alice');
  save();
  await issue('1', '本页');
  fields.templateBatchAll.events.click();
  fields.templateBatchGroupName.value = '项目';
  fields.templateBatchCreate.events.click();
  fields.templateBatchMove.events.click();
  const project = fields.templateBatchFilter.value;
  const switchGroup = folder => {
    fields.templateBatchFilter.value = folder;
    fields.templateBatchFilter.events.change();
  };
  fields.templateBatchGroupStart.events.click();
  fields.templateBatchGroupName.value = '项目二';
  fields.templateBatchRename.events.click();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchGroupStart.events.click();
  fields.templateBatchDissolve.events.click();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchKeepGroup.events.click();
  let pending = Promise.withResolvers();
  clipboard.writeText = () => pending.promise;
  fields.templateBatchGroupStart.events.click();
  const copying = fields.templateBatchGroupConfirm.events.click();
  switchGroup('');
  assert.equal(fields.templateBatchGroupStart.disabled, true);
  fields.templateBatchGroupStart.events.click();
  assert.equal(fields.templateBatchGroupPreview.hidden, true);
  fields.templateBatchFilter.focus();
  pending.reject(Error());
  await copying;
  assert.equal(document.activeElement, fields.templateBatchFilter);
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchResult.textContent, '');
  switchGroup(project);
  fields.templateBatchGroupStart.events.click();
  pending = Promise.withResolvers();
  const switched = fields.templateBatchGroupConfirm.events.click();
  api.mount('bob');
  pending.resolve();
  await switched;
  assert.equal(fields.templateBatchRenewal.hidden, true);
  assert.equal(fields.templateBatchGroupSummary.textContent, '');
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchResult.textContent, '');
});

test('batch renewal previews the selected rows in list order and rechecks the clock once at issue time', async () => {
  const { api, fields, clock, copies, issue, item, save, storage, document, timers, tick } = batchFixture();
  const hour = 3600000;
  const start = clock.Date.now();
  const other = { ...template, name: '备选', group: '测试' };
  api.mount('alice');
  save();
  await issue('1', '  周一 🧭  ');
  await issue('168', '跳过');
  save(other);
  const before = [...storage];
  await issue('24', '备选备注');
  assert.equal(fields.templateRenewal.nextElementSibling, fields.templateBatchRenewal);
  assert.equal(fields.templateBatchRenewal.hidden, false);
  assert.equal(fields.templateBatchCopy.disabled, true);
  assert.equal(fields.templateBatchList.children.length, 3);
  fields.templateBatchRenewal.open = true;
  fields.templateBatchRenewal.events.toggle();
  fields.templateBatchAll.events.click();
  assert.match(fields.templateBatchPreview.textContent, /已选 3\/3/);
  assert.match(fields.templateBatchAll.textContent, /取消全选/);
  item(1).box.checked = false;
  item(1).box.events.change();
  fields.templateBatchDuration.value = '168';
  fields.templateBatchDuration.events.change();
  assert.match(fields.templateBatchPreview.textContent, /已选 2\/3.*7 天.*原码不变/);
  assert.match(item(0).text.textContent, /办公.*周一 🧭.*第 1 行.*预计/);
  assert.doesNotMatch(item(1).text.textContent, /新码/);
  assert.match(item(2).text.textContent, /备选.*备选备注.*第 2 行.*预计/);
  assert.ok(item(0).text.textContent.includes(new Date(start + hour).toLocaleString()));
  assert.ok(item(0).text.textContent.includes(new Date(start + 169 * hour).toLocaleString()));
  assert.ok(item(2).text.textContent.includes(new Date(start + 192 * hour).toLocaleString()));
  assert.equal(copies.length, 3);
  assert.equal(timers.size, 1);
  const focused = item(2).box;
  focused.focus();
  clock.advance(hour);
  tick();
  assert.match(item(0).text.textContent, /已过期/);
  assert.match(fields.templateBatchPreview.textContent, /已过期 1/);
  assert.equal(document.activeElement, focused);
  assert.equal(item(2).box, focused);
  clock.advance(hour);
  await fields.templateBatchCopy.events.click();
  const renewed = [
    timedShareCode({ template, expiresAt: start + 170 * hour, note: '周一 🧭' }),
    timedShareCode({ template: other, expiresAt: start + 192 * hour, note: '备选备注' }),
  ];
  assert.equal(copies[3], renewed.join('\n'));
  assert.equal(fields.templateBatchOutput.value, copies[3]);
  assert.equal(fields.templateBatchOutput.readOnly, true);
  assert.equal(fields.templateBatchOutput.hidden, false);
  assert.match(fields.templateBatchResult.textContent, /已复制 2 个续期新码.*每行一个/);
  assert.ok(item(0).text.textContent.includes(new Date(start + 170 * hour).toLocaleString()));
  assert.doesNotMatch(item(0).text.textContent, /预计/);
  assert.equal(fields.templateShareOutput.value, copies[2]);
  assert.equal(fields.templateBatchList.children.length, 3);
  await fields.templateBatchCopy.events.click();
  assert.equal(copies[4], copies[3]);
  assert.equal(timers.size, 1);
  assert.deepEqual([...storage], before);
  api.mount('bob');
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchRenewal.hidden, true);
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.equal(timers.size, 0);
});

test('only locally issued timed codes enter the bounded list and removing a template revokes its codes', async () => {
  const { api, fields, clock, copies, issue, item, save, pick, openCode, storage } = batchFixture();
  api.mount('alice');
  openCode(timedShareCode({ template, expiresAt: clock.Date.now() + 3600000, note: '收到的备注' }));
  fields.templateImportApply.events.click();
  assert.equal(fields.templateBatchRenewal.hidden, true);
  assert.equal(fields.templateBatchList.children.length, 0);
  pick(6);
  await issue('0');
  await issue('0', '永久');
  await issue('1', 'token=private');
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.equal(copies.length, 2);
  const before = [...storage];
  await issue('24', '本页生成');
  await issue('24', '本页生成');
  assert.equal(fields.templateBatchList.children.length, 1);
  assert.doesNotMatch(item(0).text.textContent, /收到的备注/);
  await fields.templateRenewCopy.events.click();
  assert.equal(fields.templateBatchList.children.length, 2);
  for (let index = 1; index <= 21; index++) await issue('1', '编号' + index);
  assert.equal(fields.templateBatchList.children.length, 20);
  assert.match(item(0).text.textContent, /编号2」/);
  assert.match(item(19).text.textContent, /编号21」/);
  assert.deepEqual([...storage], before);
  save({ ...template, name: '另一个' });
  await issue('1', '保留');
  fields.templateBatchAll.events.click();
  await fields.templateBatchCopy.events.click();
  assert.equal(copies.at(-1).split('\n').length, 20);
  pick(6);
  fields.templateGroup.value = '已修改';
  fields.templateVersionSave.events.click();
  assert.equal(fields.templateBatchList.children.length, 1);
  assert.match(item(0).text.textContent, /另一个.*保留/);
  assert.equal(fields.templateBatchOutput.value, '');
  pick(7);
  fields.templateDelete.events.click();
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.equal(fields.templateBatchRenewal.hidden, true);
  assert.equal(fields.templateBatchCopy.disabled, true);
  api.clear();
  api.mount('alice');
  assert.equal(fields.templateBatchList.children.length, 0);
});

test('batch renewal excludes disabled content, rejects tampered choices and clears output when selection changes', async () => {
  const { api, fields, issue, item, openCode, save, pick, copies, storage } = batchFixture();
  api.mount('alice');
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  pick(6);
  await issue('1', '工作日');
  save({ ...template, name: '第二个' });
  await issue('24');
  fields.templateBatchAll.events.click();
  await fields.templateBatchCopy.events.click();
  assert.equal(copies.length, 3);
  fields.templateRegistryList.children[0].children[1].events.click();
  assert.equal(item(0).box.disabled, true);
  assert.equal(item(0).box.checked, false);
  assert.match(item(0).text.textContent, /本机已停用/);
  assert.match(fields.templateBatchPreview.textContent, /已选 1\/1/);
  assert.equal(fields.templateBatchOutput.value, '');
  const before = [...storage];
  item(0).box.checked = true;
  await fields.templateBatchCopy.events.click();
  assert.match(fields.templateBatchResult.textContent, /本次未复制/);
  assert.equal(copies.length, 3);
  assert.equal(item(0).box.checked, false);
  for (const duration of ['0', '180', '1e0', '-1']) {
    fields.templateBatchDuration.value = duration;
    fields.templateBatchDuration.events.change();
    assert.equal(fields.templateBatchCopy.disabled, true);
    await fields.templateBatchCopy.events.click();
  }
  assert.equal(copies.length, 3);
  fields.templateBatchDuration.value = '720';
  fields.templateBatchDuration.events.change();
  await fields.templateBatchCopy.events.click();
  assert.equal(copies.length, 4);
  assert.doesNotMatch(copies[3], /\n/);
  fields.templateBatchAll.events.click();
  assert.equal(fields.templateBatchCopy.disabled, true);
  assert.equal(fields.templateBatchOutput.value, '');
  fields.templateBatchAll.events.click();
  assert.equal(item(0).box.checked, false);
  assert.equal(item(1).box.checked, true);
  assert.deepEqual([...storage], before);
  fields.templateRegistryList.children[0].children[1].events.click();
  assert.equal(item(0).box.disabled, false);
  assert.equal(item(0).box.checked, false);
  api.clear();
  storage.set(registryKey, '{');
  api.mount('alice');
  pick(6);
  await issue('1');
  assert.equal(item(0).box.disabled, true);
  assert.match(item(0).text.textContent, /记录异常/);
  assert.equal(fields.templateBatchAll.disabled, true);
});

test('batch copy detects competing storage writes at click time and invalidates visible output on a storage event', async () => {
  const { api, fields, issue, save, copies, storage, windowEvents } = batchFixture();
  api.mount('alice');
  save();
  await issue('1');
  await issue('24');
  fields.templateBatchAll.events.click();
  const key = 'subhub.import-templates.v1.alice';
  const original = storage.get(key);
  storage.set(key, '[]');
  await fields.templateBatchCopy.events.click();
  assert.match(fields.templateBatchResult.textContent, /模板已变更.*未续期/);
  storage.set(key, original);
  storage.set(registryKey, '[]');
  await fields.templateBatchCopy.events.click();
  assert.match(fields.templateBatchResult.textContent, /记录已变更/);
  assert.equal(copies.length, 2);
  storage.delete(registryKey);
  await fields.templateBatchCopy.events.click();
  assert.equal(fields.templateBatchOutput.value, copies[2]);
  windowEvents.storage({ key: 'subhub.import-templates.v1.bob' });
  assert.equal(fields.templateBatchList.children.length, 2);
  storage.delete(key);
  windowEvents.storage({ key });
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.equal(fields.templateBatchRenewal.hidden, true);
  await fields.templateBatchCopy.events.click();
  assert.equal(copies.length, 3);
});

test('manual batch copy and pending clipboard completions respect edits, clearing and account changes', async () => {
  const { api, fields, issue, item, save, clipboard, document, storage } = batchFixture();
  api.mount('alice');
  save();
  await issue('24', '第一项');
  await issue('1', '第二项');
  fields.templateBatchAll.events.click();
  clipboard.writeText = async () => { throw Error(); };
  await fields.templateBatchCopy.events.click();
  assert.match(fields.templateBatchResult.textContent, /手动复制 2 个/);
  assert.equal(document.activeElement, fields.templateBatchOutput);
  assert.equal(fields.templateBatchOutput.selected, true);
  assert.equal(fields.templateBatchOutput.value.split('\n').length, 2);
  let finish, fail;
  clipboard.writeText = () => new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  const pending = fields.templateBatchCopy.events.click();
  fields.templateBatchDuration.value = '1';
  fields.templateBatchDuration.events.change();
  finish();
  await pending;
  assert.equal(fields.templateBatchResult.textContent, '');
  assert.equal(fields.templateBatchOutput.value, '');
  const cleared = fields.templateBatchCopy.events.click();
  const stale = item(0).box;
  fields.templateBatchClear.events.click();
  fail(Error());
  await cleared;
  assert.equal(document.activeElement, fields.templatePicker);
  assert.equal(fields.templateBatchOutput.hidden, true);
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.match(fields.templateStatus.textContent, /已清空/);
  clipboard.writeText = async () => {};
  await issue('1', '本机');
  fields.templateBatchAll.events.click();
  clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
  const switched = fields.templateBatchCopy.events.click();
  api.mount('bob');
  stale.events.change();
  finish();
  await switched;
  assert.equal(fields.templateBatchOutput.value, '');
  assert.equal(fields.templateBatchResult.textContent, '');
  assert.equal(fields.templateBatchRenewal.hidden, true);
  assert.equal(fields.templateBatchList.children.length, 0);
  assert.doesNotMatch(JSON.stringify([...storage]), /SHT2|第一项|第二项|本机/);
});

test('clearing an account releases a pending clipboard operation before the next account copies', async () => {
  const { api, fields, save, issue, clipboard } = batchFixture();
  api.mount('alice');
  save();
  const writes = [];
  clipboard.writeText = text => {
    const deferred = Promise.withResolvers();
    writes.push({ text, ...deferred });
    return deferred.promise;
  };

  const first = issue('24');
  assert.equal(writes.length, 1);
  api.clear();
  api.mount('bob');
  save({ ...template, name: '新账号模板' });
  const second = issue('24');
  assert.equal(writes.length, 2, 'the new account can start copying while the old promise is pending');

  writes[0].resolve();
  await first;
  assert.equal(fields.templateShareExport.disabled, true, 'the stale completion cannot unlock the new operation');
  writes[1].resolve();
  await second;
  assert.equal(fields.templateShareExport.disabled, false);
});

test('sender can extend a timed code from its deadline, then reissue from the local clock after expiry', async () => {
  const clock = shareClock();
  const copies = [];
  const { api, fields, storage, save, timers, tick } = fixture({ writeText: async code => copies.push(code) }, clock.Date);
  const hour = 3600000;
  const started = clock.Date.now();
  api.mount('alice');
  save();
  const before = [...storage];
  fields.templateShareDuration.value = '1';
  fields.templateShareNote.value = '留存备注';
  await fields.templateShareExport.events.click();
  assert.equal(fields.templateShareGenerated.nextElementSibling, fields.templateRenewal);
  assert.equal(fields.templateRenewal.hidden, false);
  assert.match(fields.templateShareDeadline.textContent, /24 小时内到期/);
  assert.equal(timers.size, 1);
  clock.advance(hour / 2);
  fields.templateRenewDuration.value = '24';
  fields.templateRenewDuration.events.change();
  const expiresAt = started + 25 * hour;
  assert.ok(fields.templateRenewPreview.textContent.includes(new Date(expiresAt).toLocaleString()));
  assert.match(fields.templateRenewPreview.textContent, /原码不变/);
  await fields.templateRenewCopy.events.click();
  assert.equal(copies[0], timedShareCode({ template, expiresAt: started + hour, note: '留存备注' }));
  assert.equal(copies[1], timedShareCode({ template, expiresAt, note: '留存备注' }));
  assert.equal(fields.templateShareOutput.value, copies[1]);
  assert.match(fields.templateStatus.textContent, /续期新码.*原码不变/);
  assert.doesNotMatch(fields.templateShareDeadline.textContent, /24 小时内到期/);
  assert.equal(timers.size, 1);
  clock.advance(hour / 2);
  tick();
  assert.match(fields.templateShareDeadline.textContent, /24 小时内到期/);
  clock.advance(24 * hour);
  tick();
  assert.match(fields.templateShareDeadline.textContent, /已过期/);
  assert.match(fields.templateRenewCopy.textContent, /重新生成/);
  assert.equal(timers.size, 0);
  clock.advance(3 * hour);
  await fields.templateRenewCopy.events.click();
  assert.equal(copies[2], timedShareCode({ template, expiresAt: clock.Date.now() + 24 * hour, note: '留存备注' }));
  assert.deepEqual([...storage], before);
  assert.equal(timers.size, 1);
  api.mount('bob');
  assert.equal(timers.size, 0);
  assert.equal(fields.templateRenewal.hidden, true);
  assert.equal(fields.templateRenewPreview.textContent, '');
  await fields.templateRenewCopy.events.click();
  assert.equal(copies.length, 3);
});

test('unlimited output, invalid durations, stale templates and changed notes cannot renew a timed code', async () => {
  const clock = shareClock();
  const copies = [];
  const { api, fields, storage, save, timers } = fixture({ writeText: async code => copies.push(code) }, clock.Date);
  api.mount('alice');
  save();
  await fields.templateShareExport.events.click();
  assert.equal(fields.templateRenewal.hidden, true);
  await fields.templateRenewCopy.events.click();
  assert.deepEqual(copies, [shareCode(template)]);
  fields.templateShareDuration.value = '720';
  await fields.templateShareExport.events.click();
  assert.equal(timers.size, 1);
  fields.templateRenewDuration.value = '0';
  fields.templateRenewDuration.events.change();
  assert.equal(fields.templateRenewCopy.disabled, true);
  await fields.templateRenewCopy.events.click();
  fields.templateRenewDuration.value = '1';
  storage.delete('subhub.import-templates.v1.alice');
  await fields.templateRenewCopy.events.click();
  assert.match(fields.templateStatus.textContent, /本机模板已变更.*未续期/);
  fields.templateShareNote.events.input();
  assert.equal(fields.templateRenewal.hidden, true);
  await fields.templateRenewCopy.events.click();
  assert.equal(timers.size, 0);
  assert.equal(copies.length, 2);
});

test('one local timer warns in registry and preview without disturbing focus, and disables pending acceptance at expiry', () => {
  const clock = shareClock();
  const { api, fields, timers, tick, storage, openCode, document } = fixture(undefined, clock.Date);
  const hour = 3600000;
  api.mount('alice');
  const expiresAt = clock.Date.now() + 25 * hour;
  openCode(timedShareCode({ template, expiresAt, note: '' }));
  fields.templateImportApply.events.click();
  const before = [...storage];
  const row = fields.templateRegistryList.children[0];
  openCode(timedShareCode({ template: { ...template, name: '另一个' }, expiresAt, note: '' }));
  assert.equal(timers.size, 1);
  row.children[1].focus();
  clock.advance(hour - 1);
  tick();
  assert.doesNotMatch(fields.templateRegistryTitle.textContent, /24 小时内/);
  clock.advance(1);
  tick();
  assert.match(fields.templateRegistryTitle.textContent, /24 小时内到期 1/);
  assert.match(row.children[0].textContent, /24 小时内到期/);
  assert.match(fields.templateSharePreview.textContent, /24 小时内到期/);
  assert.equal(fields.templateImportApply.disabled, false);
  assert.equal(timers.size, 1);
  clock.advance(24 * hour);
  tick();
  assert.equal(document.activeElement, row.children[1]);
  assert.equal(row, fields.templateRegistryList.children[0]);
  assert.match(fields.templateRegistryTitle.textContent, /已过期 1/);
  assert.match(row.children[0].textContent, /已过期/);
  assert.match(fields.templateSharePreview.textContent, /已过期/);
  assert.equal(fields.templateImportApply.disabled, true);
  assert.equal(timers.size, 0);
  fields.templateImportApply.events.click();
  assert.deepEqual([...storage], before);
  openCode(timedShareCode({ template, expiresAt: expiresAt + hour, note: '' }));
  assert.equal(timers.size, 1);
  api.clear();
  assert.equal(timers.size, 0);
  assert.doesNotMatch(fields.templateRegistryTitle.textContent, /已过期/);
});

test('a matching longer code updates the local record only after explicit confirmation without changing drafts or versions', () => {
  const clock = shareClock();
  const { api, fields, storage, openCode, preview, pick } = fixture(undefined, clock.Date);
  api.mount('alice');
  const expiresAt = clock.Date.now() + 3600000;
  const initial = timedShareCode({ template, expiresAt, note: '原备注' });
  const renewed = timedShareCode({ template, expiresAt: expiresAt + 3600000, note: '新备注' });
  openCode(initial);
  fields.templateImportApply.events.click();
  pick(6);
  fields.templateGroup.value = '未保存草稿';
  const before = [...storage];
  for (const deadline of [expiresAt, expiresAt - 1]) {
    openCode(timedShareCode({ template, expiresAt: deadline, note: '只改变备注' }));
    assert.equal(fields.templateImportApply.disabled, true);
  }
  clock.advance(3600000);
  openCode(renewed);
  assert.match(preview()[0].children[0].textContent, /收到续期码.*原备注.*新备注/);
  assert.equal(fields.templateImportApply.textContent, '确认更新分享码记录');
  assert.equal(fields.templateImportApply.disabled, false);
  fields.templateImportCancel.events.click();
  assert.deepEqual([...storage], before);
  openCode(renewed);
  fields.templateImportApply.events.click();
  assert.equal(fields.templateImportApply.textContent, '确认合并');
  const entries = JSON.parse(storage.get(registryKey));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].expiresAt, expiresAt + 3600000);
  assert.equal(entries[0].note, '新备注');
  assert.equal(fields.templateGroup.value, '未保存草稿');
  assert.deepEqual([...storage].filter(([key]) => key !== registryKey), before.filter(([key]) => key !== registryKey));
  assert.doesNotMatch(storage.get(registryKey), /SHT2/);
  assert.doesNotMatch(fields.templateRegistryTitle.textContent, /已过期/);
  openCode(initial);
  assert.match(fields.templateSharePreview.textContent, /已过期/);
  assert.equal(fields.templateImportApply.disabled, true);
});

test('renewal checks disabled records, expiry and competing writes even after preview', async () => {
  const clock = shareClock();
  const copies = [];
  const { api, fields, storage, openCode, pick } = fixture({ writeText: async code => copies.push(code) }, clock.Date);
  api.mount('alice');
  const started = clock.Date.now();
  const timed = duration => timedShareCode({ template, expiresAt: started + duration, note: '' });
  openCode(timed(1000));
  fields.templateImportApply.events.click();
  const initial = storage.get(registryKey);
  openCode(timed(2000));
  assert.equal(fields.templateImportApply.disabled, false);
  clock.advance(2000);
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /已过期/);
  assert.equal(storage.get(registryKey), initial);
  fields.templateRegistryList.children[0].children[1].events.click();
  openCode(timed(3000));
  assert.equal(fields.templateImportApply.disabled, true);
  assert.match(fields.templateSharePreview.textContent, /已在本机停用/);
  pick(6);
  fields.templateShareDuration.value = '1';
  await fields.templateShareExport.events.click();
  await fields.templateRenewCopy.events.click();
  assert.match(fields.templateStatus.textContent, /本机已停用/);
  assert.equal(copies.length, 1);
  fields.templateRegistryList.children[0].children[1].events.click();
  openCode(timed(3000));
  storage.set(registryKey, '[]');
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /刷新后核对/);
  assert.equal(storage.get(registryKey), '[]');
});

test('timed template codes include saved values, readonly expiry and Unicode notes while keeping the raw code out of storage', async () => {
  const clock = shareClock();
  const copies = [];
  const { api, fields, storage, save, openCode, document } = fixture({ writeText: async code => copies.push(code) }, clock.Date);
  api.mount('alice');
  assert.equal(fields.templateShareDuration.disabled, true);
  save();
  fields.templateShareDuration.value = '24';
  fields.templateShareDuration.events.change();
  fields.templateShareNote.value = '  周一核对 🧭  ';
  fields.templateShareNote.events.input();
  const expiresAt = clock.Date.now() + 24 * 60 * 60 * 1000;
  await fields.templateShareExport.events.click();
  assert.deepEqual(copies, [timedShareCode({ template, expiresAt, note: '周一核对 🧭' })]);
  assert.match(fields.templateShareDeadline.textContent, /有效至.*本机时间/);
  assert.match(fields.templateStatus.textContent, /已复制.*有效至/);
  api.mount('bob');
  assert.equal(fields.templateShareDuration.value, '0');
  assert.equal(fields.templateShareNote.value, '');
  assert.equal(fields.templateShareDeadline.textContent, '');
  const before = [...storage];
  openCode(copies[0]);
  assert.equal(document.activeElement, fields.templateSharePreview);
  assert.match(fields.templateSharePreview.textContent, /只读预览.*办公.*有效至.*备注「周一核对 🧭」/);
  assert.equal(fields.templateSharePreview.children.length, 0);
  assert.deepEqual([...storage], before);
  fields.templateImportApply.events.click();
  const registry = JSON.parse(storage.get('subhub.import-template-shares.v1.bob'));
  assert.equal(registry[0].expiresAt, expiresAt);
  assert.equal(registry[0].note, '周一核对 🧭');
  assert.doesNotMatch(JSON.stringify([...storage]), /SHT2/);
  assert.match(fields.templateRegistryList.children[0].children[0].textContent, /有效至.*周一核对 🧭/);
  api.mount('alice');
  api.mount('bob');
  assert.match(fields.templateRegistryList.children[0].children[0].textContent, /有效至.*周一核对 🧭/);
  clock.advance(24 * 60 * 60 * 1000);
  api.mount('alice');
  api.mount('bob');
  assert.match(fields.templateRegistryList.children[0].children[0].textContent, /已过期/);
  assert.match(storage.get('subhub.import-templates.v1.bob'), /办公/);
});

test('expiry blocks a code both before readonly preview and at exact deadline after preview without writing anything', () => {
  const clock = shareClock();
  const { api, fields, storage, openCode, preview, document } = fixture(undefined, clock.Date);
  api.mount('alice');
  const expired = timedShareCode({ template, expiresAt: clock.Date.now(), note: '核对分组' });
  openCode(expired);
  assert.match(fields.templateSharePreview.textContent, /核对分组.*已过期/);
  assert.equal(fields.templateImportApply.disabled, true);
  fields.templateImportApply.events.click();
  assert.equal(storage.size, 0);
  const expiresAt = clock.Date.now() + 3600000;
  openCode(timedShareCode({ template, expiresAt, note: '' }));
  assert.equal(fields.templateImportApply.disabled, false);
  const choice = preview()[0].children[1];
  clock.advance(3600000);
  choice.events.change();
  assert.equal(fields.templateImportApply.disabled, true);
  assert.match(fields.templateStatus.textContent, /已过期.*未修改/);
  fields.templateImportApply.events.click();
  assert.equal(document.activeElement, fields.templateSharePreview);
  assert.equal(storage.size, 0);
  openCode(timedShareCode({ template, expiresAt: clock.Date.now() + 1000, note: '' }));
  clock.advance(1000);
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /已过期/);
  assert.equal(storage.size, 0);
});

test('notes-only codes have no expiry and editing outgoing metadata invalidates copied output and late clipboard status', async () => {
  const clock = shareClock();
  let finish;
  const copies = [];
  const clipboard = { writeText: code => { copies.push(code); return new Promise(resolve => { finish = resolve; }); } };
  const { api, fields, save, openCode, storage } = fixture(clipboard, clock.Date);
  api.mount('alice');
  save();
  fields.templateShareNote.value = '后续使用';
  const copying = fields.templateShareExport.events.click();
  assert.equal(copies[0], timedShareCode({ template, expiresAt: 0, note: '后续使用' }));
  assert.equal(fields.templateShareDeadline.textContent, '不限期');
  fields.templateShareNote.value = '已修订';
  fields.templateShareNote.events.input();
  assert.equal(fields.templateShareOutput.value, '');
  assert.equal(fields.templateShareGenerated.hidden, true);
  finish();
  await copying;
  assert.match(fields.templateStatus.textContent, /选项已变更.*重新复制/);
  clock.advance(365 * 24 * 3600000);
  api.mount('bob');
  openCode(copies[0]);
  assert.match(fields.templateSharePreview.textContent, /不限期.*后续使用/);
  fields.templateImportApply.events.click();
  assert.equal(JSON.parse(storage.get('subhub.import-template-shares.v1.bob'))[0].expiresAt, 0);
});

test('outgoing metadata enforces allowlisted durations and non-sensitive bounded notes without leaking input', async () => {
  const copies = [];
  const { api, fields, save } = fixture({ writeText: async code => copies.push(code) });
  api.mount('alice');
  save();
  for (const note of ['a'.repeat(81), 'secret=private', 'https://private.invalid', '<script>', '\ud800', 'hidden\u202evalue', 'a\nb']) {
    fields.templateShareNote.value = note;
    await fields.templateShareExport.events.click();
    assert.equal(fields.templateShareGenerated.hidden, true);
    assert.equal(fields.templateShareOutput.value, '');
    assert.match(fields.templateStatus.textContent, /无法生成.*备注/);
    assert.doesNotMatch(fields.templateStatus.textContent, /private|script|hidden/);
  }
  fields.templateShareNote.value = '';
  for (const duration of ['2', '-1', 'Infinity', '1e3', '']) {
    fields.templateShareDuration.value = duration;
    await fields.templateShareExport.events.click();
    assert.equal(fields.templateShareOutput.value, '');
  }
  assert.equal(copies.length, 0);
});

test('malformed timed envelopes cannot bypass template, metadata, canonical encoding or registry validation', () => {
  const clock = shareClock();
  const { api, fields, openCode, storage } = fixture(undefined, clock.Date);
  api.mount('alice');
  const payload = { template, expiresAt: clock.Date.now() + 3600000, note: '核对' };
  for (const changed of [
    { ...payload, expiresAt: -1 }, { ...payload, expiresAt: '1800003600000' },
    { ...payload, expiresAt: 8640000000000001 }, { ...payload, expiresAt: 1.5 },
    { ...payload, note: 'token=private' }, { ...payload, note: 'n'.repeat(81) },
    { ...payload, note: ' 尾空格 ' }, { ...payload, note: '\ud800' },
    { ...payload, note: 'hidden\u200bvalue' }, { ...payload, note: '<b>标签</b>' },
    { ...payload, template: { ...template, password: 'private' } },
    { ...payload, extra: true }, { template }, [], null,
  ]) {
    openCode(timedShareCode(payload));
    openCode(timedShareCode(changed));
    assert.equal(fields.templateSharePreview.hidden, true);
    assert.equal(fields.templateImportApply.disabled, true);
    assert.match(fields.templateStatus.textContent, /分享码无效/);
    assert.doesNotMatch(fields.templateStatus.textContent, /private|hidden/);
    fields.templateImportApply.events.click();
    assert.equal(storage.size, 0);
  }
  openCode(timedShareCode({ template, expiresAt: 0, note: '' }));
  assert.equal(fields.templateImportApply.disabled, true);
  const invalid = { id: '0000000000000000', name: '办公', time: 1, disabled: false, expiresAt: 0, note: 'key=private' };
  storage.set(registryKey, JSON.stringify([invalid]));
  api.mount('bob');
  api.mount('alice');
  assert.match(fields.templateRegistryTitle.textContent, /记录异常/);
  openCode(timedShareCode(payload));
  assert.match(fields.templateStatus.textContent, /记录异常/);
});

test('only confirmed share merges register metadata and account changes revoke old registry controls', async () => {
  const { api, fields, storage, openCode, openFile, save, preview, document } = fixture();
  api.mount('alice');
  save();
  const changed = { ...template, group: '业务', minimum: 5 };
  const code = shareCode(changed);
  openCode(code);
  fields.templateImportApply.events.click();
  assert.equal(storage.has(registryKey), false);
  const choice = preview()[0].children[1];
  choice.value = 'replace';
  choice.events.change();
  fields.templateImportApply.events.click();
  const saved = storage.get(registryKey);
  const [entry] = JSON.parse(saved);
  assert.deepEqual(Object.keys(entry).sort(), ['disabled', 'id', 'name', 'time']);
  assert.equal(entry.name, template.name);
  assert.match(entry.id, /^[a-f0-9]{16}$/);
  assert.doesNotMatch(saved, /SHT1|业务|clash|工作/);
  const rows = fields.templateRegistryList;
  assert.match(rows.children[0].children[0].textContent, /办公.*与本机模板一致/);
  const remove = rows.children[0].children[2];
  api.mount('bob');
  assert.equal(rows.children.length, 0);
  await openFile({ version: 1, templates: [template] });
  fields.templateImportApply.events.click();
  assert.equal(rows.children.length, 0);
  remove.events.click();
  assert.equal(storage.get(registryKey), saved);
  api.mount('alice');
  assert.match(fields.templateRegistryTitle.textContent, /1\/20/);
  rows.children[0].children[2].events.click();
  assert.equal(document.activeElement, fields.templateRegistryTitle);
  assert.equal(storage.has(registryKey), false);
  assert.equal(fields.templatePicker.children.length, 7);
});

test('deleted and changed templates show stale links and a disabled code stays blocked across sessions and key order', () => {
  const { api, fields, storage, openCode, pick } = fixture();
  api.mount('alice');
  const rows = fields.templateRegistryList;
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  pick(6);
  fields.templateGroup.value = '变更';
  fields.templateVersionSave.events.click();
  assert.match(rows.children[0].children[0].textContent, /关联失效.*已变更/);
  fields.templateDelete.events.click();
  assert.match(rows.children[0].children[0].textContent, /关联失效.*已删除/);
  openCode(shareCode(template));
  assert.equal(fields.templateImportApply.disabled, false);
  rows.children[0].children[1].events.click();
  assert.equal(fields.templateImportApply.disabled, true);
  assert.equal(JSON.parse(storage.get(registryKey))[0].disabled, true);
  api.clear();
  assert.equal(rows.children.length, 0);
  api.mount('alice');
  const reordered = { minimum: 12, group: '工作', format: 'clash', name: '办公' };
  openCode(shareCode(reordered));
  assert.match(fields.templateSharePreview.textContent, /只读预览.*本机停用/);
  fields.templateImportApply.events.click();
  assert.equal(fields.templatePicker.children.length, 6);
  rows.children[0].children[1].events.click();
  openCode(shareCode(reordered));
  fields.templateImportApply.events.click();
  assert.equal(rows.children.length, 1);
  assert.match(rows.children[0].children[0].textContent, /与本机模板一致/);
  assert.equal(fields.templatePicker.children.length, 7);
});

test('corrupt, oversized and conflicting registries reject share writes until reset or reload', () => {
  const { api, fields, storage, openCode } = fixture();
  const entry = { id: '123456789abcdeff', name: '工作', disabled: false, time: Date.now() };
  for (const raw of ['{', JSON.stringify([{ ...entry, name: 'token=private' }]), JSON.stringify([entry, entry]),
    JSON.stringify(Array.from({ length: 21 }, (_, index) => ({ ...entry, id: String(index).padStart(16, '0') })))]) {
    storage.set(registryKey, raw);
    api.mount('alice');
    assert.equal(fields.templateRegistryList.children.length, 0);
    openCode(shareCode(template));
    fields.templateImportApply.events.click();
    assert.equal(storage.get(registryKey), raw);
    assert.equal(storage.size, 1);
    assert.match(fields.templateStatus.textContent, /记录异常/);
    fields.templateRegistryReset.events.click();
    assert.equal(storage.size, 0);
    api.clear();
  }
  api.mount('alice');
  openCode(shareCode(template));
  storage.set(registryKey, JSON.stringify([entry]));
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /刷新后核对/);
  assert.equal(storage.size, 1);
  assert.deepEqual(JSON.parse(storage.get(registryKey)), [entry]);
});

test('registry evicts the oldest enabled code and preserves disabled entries at capacity', () => {
  const { api, fields, storage, openCode } = fixture();
  const original = Array.from({ length: 20 }, (_, index) => ({
    id: String(index).padStart(16, '0'), name: `历史${index}`, time: Date.now() - index, disabled: index !== 12,
  }));
  storage.set(registryKey, JSON.stringify(original));
  api.mount('alice');
  openCode(shareCode(template));
  fields.templateImportApply.events.click();
  const entries = JSON.parse(storage.get(registryKey));
  assert.equal(entries.length, 20);
  assert.equal(entries[0].name, template.name);
  assert.deepEqual(entries.slice(1), original.filter(entry => entry.disabled));
  fields.templateRegistryList.children[0].children[1].events.click();
  openCode(shareCode({ ...template, name: '新码' }));
  assert.match(fields.templateStatus.textContent, /停用记录已满/);
  assert.equal(fields.templateImportApply.disabled, true);
});

test('a failed template write rolls back both registry and version records and leaves the preview retryable', () => {
  const { api, fields, storage, openCode, save, preview } = fixture();
  api.mount('alice');
  save();
  const before = [...storage];
  openCode(shareCode({ ...template, group: '修订' }));
  const choice = preview()[0].children[1];
  choice.value = 'replace';
  choice.events.change();
  const write = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === before[0][0]) throw Error('full');
    write(key, value);
  };
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /未修改/);
  assert.deepEqual([...storage], before);
  assert.equal(fields.templateRegistryList.children.length, 0);
  storage.setItem = write;
  fields.templateImportApply.events.click();
  assert.equal(fields.templateRegistryList.children.length, 1);
  assert.equal(fields.templateVersionPicker.children.length, 1);
});

test('sharing copies only one saved Unicode template and receiving it leaves the library untouched until confirmation', async () => {
  const copies = [];
  const { api, fields, document, storage, save, openCode, pick } = fixture({ writeText: async code => copies.push(code) });
  api.mount('alice');
  assert.equal(fields.templateShareExport.disabled, true);
  save({ ...template, name: '另一个模板' });
  save();
  const updated = { ...template, group: '研发 🔬' };
  fields.templateGroup.value = updated.group;
  fields.templateVersionSave.events.click();
  fields.templateGroup.value = '私人草稿';
  fields.pasteBox.value = 'private import body';
  await fields.templateShareExport.events.click();
  assert.deepEqual(copies, [shareCode(updated)]);
  assert.equal(fields.templateShareOutput.value, copies[0]);
  assert.match(fields.templateStatus.textContent, /已复制/);
  api.mount('bob');
  assert.equal(fields.templateShareOutput.value, '');
  assert.equal(fields.templateShareGenerated.hidden, true);
  const before = [...storage];
  openCode(` ${copies[0]} `);
  assert.equal(document.activeElement, fields.templateSharePreview);
  assert.match(fields.templateSharePreview.textContent, /只读预览.*办公.*Clash YAML.*研发 🔬.*12/);
  assert.equal(fields.templateSharePreview.children.length, 0);
  assert.deepEqual([...storage], before);
  assert.equal(api.snapshot().format, 'auto');
  fields.templateImportCancel.events.click();
  assert.equal(document.activeElement, fields.templateShareInput);
  assert.equal(fields.templateShareInput.value, '');
  assert.deepEqual([...storage], before);
  openCode(copies[0]);
  fields.templateImportApply.events.click();
  assert.equal(fields.templateSharePreview.hidden, true);
  pick(6);
  assert.deepEqual({ ...api.snapshot() }, updated);
  assert.equal(fields.pasteBox.value, 'private import body');
});

test('shared conflicts default to keeping local settings and explicit replacements are versioned', () => {
  const { api, fields, save, openCode, preview } = fixture();
  api.mount('alice');
  save();
  const changed = { ...template, group: '工作室', minimum: 13 };
  openCode(shareCode(changed));
  const [summary, choice] = preview()[0].children;
  assert.match(summary.textContent, /同名冲突.*工作.*12.*分享码.*工作室.*13/);
  assert.equal(choice.value, 'keep');
  fields.templateImportApply.events.click();
  assert.deepEqual({ ...api.snapshot() }, template);
  choice.value = 'replace';
  choice.events.change();
  fields.templateImportApply.events.click();
  assert.deepEqual({ ...api.snapshot() }, changed);
  assert.match(fields.templateVersionDiff.children[1].textContent, /工作室 → 工作/);
  openCode(shareCode(changed));
  assert.equal(fields.templateImportApply.disabled, true);
  assert.match(preview()[0].children[0].textContent, /内容相同/);
});

test('invalid, oversized, sensitive or modified codes clear the previous preview and cannot be imported', () => {
  const { api, fields, storage, openCode } = fixture();
  api.mount('alice');
  for (const code of ['SHT2.bad', 'SHT1.____', 'SHT1.' + 'A'.repeat(1020), shareCode([template]),
    shareCode({ ...template, body: 'private' }), shareCode({ ...template, group: 'key=private' }),
    shareCode({ ...template, name: '\ud800' }), shareCode({ ...template, minimum: 5001 })]) {
    openCode(shareCode(template));
    openCode(code);
    assert.equal(fields.templateSharePreview.hidden, true);
    assert.equal(fields.templateImportApply.disabled, true);
    assert.match(fields.templateStatus.textContent, /分享码无效/);
    assert.doesNotMatch(fields.templateStatus.textContent, /private/);
    fields.templateImportApply.events.click();
    assert.equal(storage.size, 0);
  }
  openCode(shareCode(template));
  fields.templateShareInput.value = '';
  fields.templateImportApply.events.click();
  assert.equal(storage.size, 0);
  assert.match(fields.templateStatus.textContent, /重新预览/);
});

test('template sharing supports manual copy and invalidates pending clipboard and file callbacks on account or preview changes', async () => {
  let finish;
  const clipboard = { writeText: async () => { throw Error(); } };
  const { api, fields, document, save, openCode, openFile, storage } = fixture(clipboard);
  api.mount('alice');
  save();
  await fields.templateShareExport.events.click();
  assert.equal(document.activeElement, fields.templateShareOutput);
  assert.equal(fields.templateShareOutput.selected, true);
  assert.match(fields.templateStatus.textContent, /手动复制/);
  const file = openFile('pending', { text: () => new Promise(resolve => { finish = resolve; }) });
  openCode(shareCode({ ...template, name: '新模板' }));
  finish('{');
  await file;
  assert.match(fields.templateSharePreview.textContent, /新模板/);
  clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
  const copy = fields.templateShareExport.events.click();
  api.clear();
  api.mount('bob');
  finish();
  await copy;
  fields.templateImportApply.events.click();
  assert.equal(fields.templateShareInput.value, '');
  assert.equal(fields.templateShareOutput.value, '');
  assert.equal(fields.templateSharePreview.textContent, '');
  assert.doesNotMatch(fields.templateStatus.textContent, /已复制|办公/);
  assert.equal(storage.size, 1);
});

test('template library reuses and deletes account-local presets without storing import content', () => {
  const { api, fields, document, storage, save, pick } = fixture();
  api.mount('alice');
  fields.pasteBox.value = 'synthetic secret configuration';
  const picker = fields.templatePicker;
  const builtinCount = picker.children.length;
  assert.equal(builtinCount, 6);
  assert.equal(fields.templateDelete.disabled, true);
  save();
  assert.equal(storage.size, 1);
  assert.deepEqual(JSON.parse([...storage.values()][0]), [template]);
  pick(0);
  assert.equal(api.snapshot().format, 'auto');
  assert.equal(fields.templateGroup.value, '');
  pick(builtinCount);
  assert.deepEqual({ ...api.snapshot() }, template);
  fields.templateGroup.value = '临时';
  assert.equal(api.snapshot().name, '自定义');
  api.clear();
  assert.equal(api.snapshot(), null);
  assert.equal(fields.templateGroup.value, '');
  assert.equal(picker.children.length, 0);
  api.mount('bob');
  assert.equal(picker.children.length, builtinCount);
  api.mount('alice');
  pick(builtinCount);
  assert.deepEqual({ ...api.snapshot() }, template);
  assert.equal(fields.templateDelete.disabled, false);
  fields.templateDelete.events.click();
  assert.equal(picker.children.length, builtinCount);
  assert.equal(document.activeElement, picker);
  assert.equal(api.snapshot().format, 'auto');
  assert.deepEqual(JSON.parse([...storage.values()][0]), []);
  assert.equal(fields.pasteBox.value, 'synthetic secret configuration');
});

test('template validation rejects unsafe, invalid, duplicate and excess presets', () => {
  const { api, fields, storage, save } = fixture();
  api.mount('alice');
  for (const invalid of [{ name: ' ' }, { name: 'https://example.invalid' }, { group: '?token=example' },
    { group: 'a'.repeat(41) }, { minimum: -1 }, { minimum: 1.2 }, { minimum: 5001 }, { format: 'other' }]) {
    save({ ...template, ...invalid });
    assert.equal(storage.size, 0);
  }
  save();
  save();
  assert.match(fields.templateStatus.textContent, /不同的短名称/);
  for (let index = 1; index <= 20; index++) save({ ...template, name: '模板' + index });
  assert.match(fields.templateStatus.textContent, /已保存 20/);
  assert.equal(JSON.parse([...storage.values()][0]).length, 20);
});

test('invalid local data and storage failures preserve builtin templates and do not claim success', () => {
  const { api, fields, storage, save, pick } = fixture();
  storage.getItem = () => '{';
  api.mount('alice');
  assert.match(fields.templateStatus.textContent, /无法读取/);
  assert.equal(fields.templatePicker.children.length, 6);
  storage.getItem = () => JSON.stringify([null, { ...template, minimum: -1 }, { ...template, body: 'not allowed' }]);
  api.mount('bob');
  assert.equal(fields.templatePicker.children.length, 7);
  pick(6);
  assert.deepEqual({ ...api.snapshot() }, template);
  storage.setItem = () => { throw Error('quota'); };
  fields.templateDelete.events.click();
  assert.match(fields.templateStatus.textContent, /未修改/);
  assert.deepEqual({ ...api.snapshot() }, template);
  save({ ...template, name: '失败' });
  assert.match(fields.templateStatus.textContent, /未修改/);
  assert.equal(fields.templatePicker.children.length, 7);
});

test('preview compares actual format and count, withholding suggested group on mismatch', () => {
  const { api, document } = fixture();
  const preview = data => {
    const summary = document.createElement('div');
    const group = api.preview(template, data, summary);
    return { group, lines: summary.children[0].children.map(row => row.textContent).join('\n') };
  };
  const different = preview({ kind: 'links', new_count: 7 });
  assert.equal(different.group, '');
  assert.match(different.lines, /Clash YAML → 分享链接列表 · 格式不符/);
  assert.match(different.lines, /少 5 个/);
  assert.match(different.lines, /请手动选择分组/);
  const matching = preview({ kind: 'clash', new_count: 12 });
  assert.equal(matching.group, template.group);
  assert.doesNotMatch(matching.lines, /格式不符|少 \d+ 个/);
  assert.match(preview({ kind: 'clash' }).lines, /未知 · 无法核对/);
});

test('templates round-trip in a versioned JSON download without account, import content or drafts', async () => {
  const { api, fields, save, download, openFile, storage, document, pick } = fixture();
  api.mount('alice');
  assert.equal(fields.templateExport.disabled, true);
  save();
  fields.pasteBox.value = 'private subscription text';
  fields.templateGroup.value = 'draft only';
  assert.equal(fields.templateExport.disabled, false);
  fields.templateExport.events.click();
  assert.equal(download.filename, 'subhub-templates.json');
  assert.equal(download.revoked, 'blob:templates');
  assert.equal(download.content.type, 'application/json');
  const text = await download.content.text();
  assert.deepEqual(JSON.parse(text), { version: 1, templates: [template] });
  api.mount('bob');
  await openFile('\uFEFF' + text);
  assert.equal(storage.size, 1);
  assert.equal(fields.templateImportApply.disabled, false);
  fields.templateImportApply.events.click();
  assert.equal(storage.size, 2);
  assert.equal(fields.templateImportPreview.hidden, true);
  assert.equal(document.activeElement, fields.templatePicker);
  pick(6);
  assert.deepEqual({ ...api.snapshot() }, template);
  assert.equal(fields.pasteBox.value, 'private subscription text');
});

test('merge previews each conflict, defaults to local values and applies only the chosen replacements', async () => {
  const { api, save, fields, storage, openFile, preview, document } = fixture();
  api.mount('alice');
  save();
  const changed = { ...template, minimum: 35, group: '测试' };
  const other = { ...template, name: '备用' };
  const payload = { version: 1, templates: [changed, other] };
  await openFile(payload);
  const [conflict, incoming] = preview();
  assert.match(conflict.children[0].textContent, /同名冲突.*工作.*12.*测试.*35/);
  assert.match(conflict.children[1]['aria-label'], /办公/);
  assert.equal(conflict.children[1].value, 'keep');
  assert.equal(incoming.children[1].value, 'add');
  assert.match(fields.templateStatus.textContent, /新增 1 · 替换 0 · 跳过 1/);
  fields.templateImportCancel.events.click();
  assert.equal(document.activeElement, fields.templateImportFile);
  assert.deepEqual(JSON.parse([...storage.values()][0]), [template]);
  await openFile(payload);
  const choice = preview()[0].children[1];
  choice.value = 'replace';
  choice.events.change();
  assert.match(fields.templateStatus.textContent, /新增 1 · 替换 1/);
  fields.templateImportApply.events.click();
  assert.deepEqual(JSON.parse([...storage.values()][0]), [changed, other]);
  assert.deepEqual({ ...api.snapshot() }, changed);
  assert.equal(fields.templatePicker.value, '6');
  assert.match(fields.templateStatus.textContent, /已应用/);
  await openFile(payload);
  assert.match(preview()[0].children[0].textContent, /内容相同/);
  assert.equal(fields.templateImportApply.disabled, true);
});

test('replacing a template keeps edits made during preview and allows selecting its new values directly', async () => {
  const { api, fields, save, pick, openFile, preview, storage } = fixture();
  api.mount('alice');
  save();
  const changed = { ...template, format: 'links', group: '新值', minimum: 30 };
  await openFile({ version: 1, templates: [changed] });
  preview()[0].children[1].value = 'replace';
  preview()[0].children[1].events.change();
  fields.templateGroup.value = '未保存';
  fields.templateName.value = '草稿名';
  fields.templateImportApply.events.click();
  assert.deepEqual(JSON.parse([...storage.values()][0]), [changed]);
  assert.deepEqual({ ...api.snapshot() }, { ...template, name: '自定义', group: '未保存' });
  assert.equal(fields.templateName.value, '草稿名');
  assert.equal(fields.templatePicker.value, 'draft');
  assert.equal(fields.templateDelete.disabled, true);
  assert.match(fields.templateStatus.textContent, /保留草稿/);
  pick(6);
  assert.deepEqual({ ...api.snapshot() }, changed);
  assert.equal(fields.templatePicker.children.length, 7);
  assert.equal(fields.templateDelete.disabled, false);
});

test('save and delete in a stale tab cannot erase templates merged in another tab', () => {
  const { api, fields, save, storage } = fixture();
  api.mount('alice');
  save();
  const key = [...storage.keys()][0];
  const newer = JSON.stringify([template, { ...template, name: '新导入' }]);
  storage.set(key, newer);
  fields.templateDelete.events.click();
  assert.equal(storage.get(key), newer);
  assert.match(fields.templateStatus.textContent, /刷新核对/);
  assert.deepEqual({ ...api.snapshot() }, template);
  save({ ...template, name: '尝试另存' });
  assert.equal(storage.get(key), newer);
  assert.equal(fields.templateName.value, '尝试另存');
  assert.match(fields.templateStatus.textContent, /刷新核对/);
});

test('template exchange rejects invalid files atomically and reports bad indices without echoing sensitive values', async () => {
  const { api, fields, openFile, storage } = fixture();
  api.mount('alice');
  for (const data of ['{', { version: 2, templates: [template] }, { version: 1, templates: [template], body: 'hidden' },
    { version: 1, templates: [] }, { version: 1, templates: [template, template] },
    { version: 1, templates: Array.from({ length: 21 }, (_, index) => ({ ...template, name: String(index) })) }]) {
    await openFile(data);
    assert.equal(fields.templateImportPreview.hidden, true);
    assert.equal(fields.templateImportApply.disabled, true);
  }
  await openFile({ version: 1, templates: [template, { ...template, name: 'https://example.invalid' },
    { ...template, group: 'token=private' }, { ...template, name: 'hidden', url: 'secret' },
    { ...template, format: 'other' }, { ...template, minimum: -1 }] });
  assert.match(fields.templateStatus.textContent, /第 2 项.*第 3 项.*第 4 项.*第 5 项.*第 6 项/);
  assert.doesNotMatch(fields.templateStatus.textContent, /private|secret|example/);
  await openFile('{', { size: 65537 });
  assert.match(fields.templateStatus.textContent, /64 KiB/);
  await openFile('x'.repeat(65537), { size: 1 });
  assert.match(fields.templateStatus.textContent, /64 KiB/);
  fields.templateImportApply.events.click();
  assert.equal(storage.size, 0);
});

test('merge cap, storage errors and cross-tab changes preserve the current library', async () => {
  const { api, fields, save, storage, openFile, preview } = fixture();
  api.mount('alice');
  save();
  const additional = Array.from({ length: 20 }, (_, index) => ({ ...template, name: '外部' + index }));
  await openFile({ version: 1, templates: additional });
  assert.equal(fields.templateImportApply.disabled, true);
  assert.match(fields.templateStatus.textContent, /21\/20/);
  const choice = preview()[0].children[1];
  choice.value = 'skip';
  choice.events.change();
  assert.equal(fields.templateImportApply.disabled, false);
  storage.setItem = () => { throw Error('quota'); };
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /未修改/);
  assert.deepEqual(JSON.parse([...storage.values()][0]), [template]);
  assert.equal(fields.templateImportPreview.hidden, false);
  storage.set([...storage.keys()][0], '[]');
  fields.templateImportApply.events.click();
  assert.match(fields.templateStatus.textContent, /刷新核对/);
  assert.equal([...storage.values()][0], '[]');
});

test('late template file reads cannot replace a newer preview or outlive the account', async () => {
  const { api, fields, storage, openFile, preview } = fixture();
  api.mount('alice');
  let finish;
  const read = () => openFile('pending', { text: () => new Promise(resolve => { finish = resolve; }) });
  const first = read();
  await openFile({ version: 1, templates: [template] });
  finish('{');
  await first;
  assert.match(preview()[0].children[0].textContent, /办公/);
  const second = read();
  api.clear();
  api.mount('bob');
  finish(JSON.stringify({ version: 1, templates: [template] }));
  await second;
  assert.equal(fields.templateImportPreview.hidden, true);
  assert.equal(fields.templateImportPreview.children.length, 0);
  assert.equal(storage.size, 0);
});

test('template versions compare all settings and require explicit, reversible rollback after reload', () => {
  const { api, fields, save, pick, document } = fixture();
  api.mount('alice');
  save();
  assert.equal(fields.templateVersionPicker.hidden, true);
  assert.equal(fields.templateVersionPicker.disabled, true);
  fields.templateFormat.value = 'links';
  fields.templateGroup.value = '外出';
  fields.templateMinimum.value = '24';
  fields.templateVersionSave.events.click();
  const updated = { ...api.snapshot() };
  assert.deepEqual(updated, { name: template.name, format: 'links', group: '外出', minimum: 24 });
  assert.equal(fields.templateVersionPicker.children.length, 1);
  assert.equal(fields.templateVersionPicker.disabled, true);
  assert.equal(fields.templateVersionRollback.disabled, false);
  assert.equal(document.activeElement, fields.templateVersionRollback);
  api.clear();
  assert.equal(fields.templateVersionPicker.children.length, 0);
  assert.equal(fields.templateVersionDiff.children.length, 0);
  api.mount('bob');
  save();
  assert.equal(fields.templateVersionPicker.children.length, 0);
  api.mount('alice');
  pick(6);
  assert.deepEqual({ ...api.snapshot() }, updated);
  const diff = fields.templateVersionDiff.children.map(row => row.textContent).join('\n');
  assert.match(diff, /分享链接列表 → Clash YAML/);
  assert.match(diff, /外出 → 工作/);
  assert.match(diff, /24 → 12/);
  fields.templateVersionRollback.events.click();
  assert.equal(document.activeElement, fields.templateVersionCancel);
  fields.templateVersionCancel.events.click();
  fields.templateVersionApply.events.click();
  assert.deepEqual({ ...api.snapshot() }, updated);
  fields.templateVersionRollback.events.click();
  fields.templateVersionApply.events.click();
  assert.deepEqual({ ...api.snapshot() }, template);
  assert.equal(fields.templateVersionPicker.children.length, 2);
  assert.equal(fields.templateVersionPicker.disabled, false);
  assert.equal(document.activeElement, fields.templateVersionPicker);
  assert.match(fields.templateVersionDiff.children[1].textContent, /工作 → 外出/);
  fields.templateVersionRollback.events.click();
  fields.templateVersionApply.events.click();
  assert.deepEqual({ ...api.snapshot() }, updated);
});

test('confirmed file replacements archive previous versions but JSON exports omit history and drafts', async () => {
  const { api, fields, save, pick, openFile, preview, download, storage } = fixture();
  api.mount('alice');
  save();
  const changed = { ...template, group: '新分组' };
  await openFile({ version: 1, templates: [changed] });
  preview()[0].children[1].value = 'replace';
  assert.equal(fields.templateVersionPicker.children.length, 0);
  fields.templateGroup.value = 'private draft';
  fields.templateImportApply.events.click();
  assert.equal(fields.templatePicker.value, 'draft');
  assert.equal(fields.templateVersionPicker.children.length, 0);
  pick(6);
  assert.equal(fields.templateVersionPicker.children.length, 1);
  assert.match(fields.templateVersionDiff.children[0].textContent, /相同/);
  assert.match(fields.templateVersionDiff.children[1].textContent, /新分组 → 工作/);
  assert.doesNotMatch([...storage.values()].join(''), /private draft/);
  fields.templateExport.events.click();
  assert.deepEqual(JSON.parse(await download.content.text()), { version: 1, templates: [changed] });
});

test('version bounds apply per template, deletion clears its history and selection invalidates rollback', () => {
  const { api, fields, save, pick, storage } = fixture();
  api.mount('alice');
  save();
  for (let minimum = 13; minimum <= 24; minimum++) {
    fields.templateMinimum.value = String(minimum);
    fields.templateVersionSave.events.click();
  }
  assert.equal(fields.templateVersionPicker.children.length, 10);
  fields.templateVersionPicker.value = '9';
  fields.templateVersionPicker.events.change();
  assert.match(fields.templateVersionDiff.children[2].textContent, /24 → 14/);
  fields.templateVersionRollback.events.click();
  fields.templateVersionPicker.value = '0';
  fields.templateVersionPicker.events.change();
  fields.templateVersionApply.events.click();
  assert.equal(api.snapshot().minimum, 24);
  save({ ...template, name: '备份' });
  assert.equal(fields.templateVersionPicker.children.length, 0);
  fields.templateGroup.value = '备份 A';
  fields.templateVersionSave.events.click();
  pick(6);
  fields.templateDelete.events.click();
  assert.doesNotMatch([...storage.values()].join(''), /办公/);
  pick(6);
  assert.equal(fields.templateVersionPicker.children.length, 1);
  fields.templateDelete.events.click();
  assert.equal(storage.size, 1);
});

test('rollback protects drafts and detects history changes made by another tab', () => {
  const { api, fields, save, pick, storage } = fixture();
  api.mount('alice');
  save();
  fields.templateGroup.value = '新';
  fields.templateVersionSave.events.click();
  fields.templateVersionRollback.events.click();
  fields.templateName.value = '另存草稿';
  fields.templateVersionApply.events.click();
  assert.match(fields.templateStatus.textContent, /未保存的草稿/);
  assert.equal(fields.templateName.value, '另存草稿');
  pick(6);
  fields.templateVersionRollback.events.click();
  const key = [...storage.keys()].find(name => name.includes('history'));
  storage.set(key, '[]');
  fields.templateVersionApply.events.click();
  assert.match(fields.templateStatus.textContent, /刷新核对/);
  assert.equal(storage.get(key), '[]');
  assert.equal(api.snapshot().group, '新');
});

test('failed library writes undo the accompanying version write and preserve edited fields', () => {
  const { api, fields, save, storage } = fixture();
  api.mount('alice');
  save();
  const key = [...storage.keys()][0];
  storage.setItem = (name, value) => {
    if (name === key) throw Error('quota');
    storage.set(name, value);
  };
  fields.templateGroup.value = '待保存';
  fields.templateVersionSave.events.click();
  assert.match(fields.templateStatus.textContent, /未修改/);
  assert.equal(fields.templateGroup.value, '待保存');
  assert.equal(fields.templateVersionPicker.children.length, 0);
  assert.equal(storage.size, 1);
  assert.deepEqual(JSON.parse(storage.get(key)), [template]);
});
