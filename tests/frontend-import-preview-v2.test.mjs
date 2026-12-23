import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../static/import-preview-v2.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/import-preview-v2.css', import.meta.url), 'utf8');
class Element { constructor(tag, document) { this.tagName = tag; this.ownerDocument = document; this.children = []; this.attributes = {}; this.disabled = false; this.inert = false; this.classList = { add: value => { this.className = (this.className || '') + ' ' + value; } }; this.events = {}; this._text = ''; } set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(' '); } append(...items) { items.forEach(item => this.appendChild(item)); } appendChild(item) { this.children.push(item); return item; } replaceChildren(...items) { this.children = []; this.append(...items); } setAttribute(key, value) { this.attributes[key] = String(value); } addEventListener(key, fn) { this.events[key] = fn; } focus() { this.ownerDocument.activeElement = this; } click() { this.events.click?.(); } }
function createApi(ElementType = Element) { const document = { activeElement: null, createElement: tag => new ElementType(tag, document) }; const window = {}; const blobs = [], revoked = []; const context = { document, window, Blob, URL: { createObjectURL: blob => { blobs.push(blob); return `blob:conflict-${blobs.length}`; }, revokeObjectURL: url => revoked.push(url) }, setTimeout: callback => callback(), globalThis: window, SubHubI18n: { getLang: () => 'zh' } }; context.globalThis.Blob = Blob; context.globalThis.URL = context.URL; context.globalThis.setTimeout = context.setTimeout; runInNewContext(source, context); return { api: window.SubHubImportPreviewV2, document, blobs, revoked, window }; }
const flatten = node => node.textContent;
const descendant = (node, predicate) => predicate(node) ? node : node.children?.map(child => descendant(child, predicate)).find(Boolean);
const metric = (section, text) => descendant(section, node => node.className === 'import-preview-conflict-statistics')
  .children.find(node => node.attributes.role === 'list').children.find(node => node.attributes.role === 'listitem' && node.textContent.startsWith(text));
const duplicatePreview = (duplicates, overrides = {}) => ({
  count: duplicates.length, dup_count: duplicates.filter(Boolean).length, new_count: duplicates.filter(value => !value).length,
  kind: 'links', errors: [], items: duplicates.slice(0, 60).map((dup, index) => ({ name: `Item-${index}`, type: 'ss', dup })), ...overrides,
});
const selectOption = (select, value) => { select.value = value; select.events.change(); };
const sectionControl = (section, zh, en) => section.children.find(child => child.tagName === 'button' && (child.textContent.includes(zh) || child.textContent.includes(en)));

test('all preview disclosures keep a visible 44px keyboard and touch target', () => {
  assert.match(stylesheet, /@media \(pointer: coarse\) \{ \.import-preview-v2 > details > summary \{[^}]*min-height: 44px;[^}]*cursor: pointer;/);
  assert.doesNotMatch(stylesheet, /@media \(pointer: coarse\) \{ \.import-preview-v2 > details > summary \{[^}]*display: flex;/);
  assert.match(stylesheet, /\.import-preview-v2-protocols summary \{[^}]*min-height: 44px;[^}]*display: flex;[^}]*align-items: center;/);
});

test('duplicate name diffs render with browser-like HTMLCollection children', () => {
  class CollectionElement extends Element {
    set children(value) { this._children = value; }
    get children() {
      const owner = this;
      return new Proxy({
        item(index) { return owner._children[index] || null; },
        [Symbol.iterator]() { return owner._children[Symbol.iterator](); },
      }, {
        get(target, key) {
          if (key === 'length') return owner._children.length;
          if (typeof key === 'string' && /^\d+$/.test(key)) return owner._children[Number(key)];
          return Reflect.get(target, key);
        },
      });
    }
    set textContent(value) { this._text = String(value); this._children = []; }
    get textContent() { return this._text + this._children.map(child => child.textContent).join(' '); }
    appendChild(item) { this._children.push(item); return item; }
  }
  const { api, document } = createApi(CollectionElement);
  const parent = document.createElement('main');
  assert.equal(parent.children.find, undefined);
  assert.equal(parent.children.map, undefined);
  assert.equal(parent.children.forEach, undefined);
  const payload = { mode: 'text', value: 'ss://private#Original\nss://private#Replacement' };
  const view = api.render(parent, duplicatePreview([false, true]), {}, payload);
  const row = view.list.children.item(1);
  const diff = Array.from(row.children).find(child => child.className === 'import-preview-v2-diff');
  const select = Array.from(row.children).find(child => child.tagName === 'select');
  assert.equal(select.attributes['aria-describedby'], diff.id);
  assert.equal(diff.children.item(0).textContent, '本批第 1 行新增名称：Item-0');
  assert.equal(diff.children.item(1).textContent, '第 2 行重复项拟用名称：Item-1');
  selectOption(select, 'overwrite');
  assert.equal(view.resolve(payload.value), 'ss://private#Replacement');
});

test('conflict choices follow original line numbers across filters and bulk changes affect visible duplicates only', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const confirm = document.createElement('button');
  const lines = ['ss://private#First', 'ss://private#Second', 'ss://other#Unrelated', 'ss://private#Last'];
  const payload = { mode: 'text', value: lines.join('\r\n') };
  const view = api.render(parent, duplicatePreview([false, true, true, true]), { confirm }, payload);
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const [, batch, apply, status, restore] = section.children;
  assert.doesNotMatch(parent.textContent, /private|Unrelated/);
  assert.equal(view.resolve(payload.value), payload.value);
  const second = view.list.children[1].children.at(-1);
  const unrelated = view.list.children[2].children.at(-1);
  assert.match(second.children.at(-1).textContent, /覆盖本批第 1 行/);
  const diff = view.list.children[1].children.find(child => child.className === 'import-preview-v2-diff');
  assert.equal(diff.children[0].textContent, '本批第 1 行新增名称：Item-0');
  assert.equal(diff.children[1].textContent, '第 2 行重复项拟用名称：Item-1');
  assert.equal(second.attributes['aria-describedby'], diff.id);
  assert.doesNotMatch(diff.textContent, /private|ss:\/\//);
  assert.equal(unrelated.children.at(-1).disabled, true);
  selectOption(unrelated, 'overwrite'); assert.equal(unrelated.value, 'keep');
  selectOption(second, 'overwrite');
  assert.equal(view.resolve(payload.value), lines.slice(1).join('\r\n'));
  selectOption(batch, 'overwrite'); assert.match(apply.textContent, /2 个重复项/); apply.click();
  assert.match(status.textContent, /合并 2 行，将提交 2 行/);
  assert.equal(view.resolve(payload.value), [lines[3], lines[2]].join('\r\n'));
  assert.match(status.textContent, /第 1 行采用第 4 行的名称/);
  const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(node => node.children).find(node => node.type === 'search');
  search.value = 'Item-2'; search.events.input();
  selectOption(batch, 'skip'); assert.match(apply.textContent, /1 个重复项/); apply.click();
  assert.equal(view.resolve(payload.value), lines[3]);
  selectOption(second, 'keep');
  search.value = ''; search.events.input();
  assert.equal(view.list.children[1].children.at(-1).value, 'overwrite');
  assert.equal(view.list.children[2].children.at(-1).value, 'skip');
  search.value = 'Item-1'; search.events.input();
  assert.equal(restore.disabled, false);
  restore.click();
  assert.equal(view.resolve(payload.value), payload.value);
  assert.doesNotMatch(status.textContent, /采用/);
  assert.equal(document.activeElement, batch);
  search.value = ''; search.events.input();
  assert.ok(view.list.children.slice(1).every(row => row.children.at(-1).value === 'keep'));
  assert.equal(restore.disabled, true);
  selectOption(batch, 'skip'); apply.click();
  assert.equal(view.resolve(payload.value), lines[0]);
  search.value = 'Item-0'; search.events.input();
  assert.equal(batch.disabled, true);
  restore.click();
  assert.equal(document.activeElement, confirm);
  assert.equal(search.value, 'Item-0');
  assert.equal(view.resolve(payload.value), payload.value);
  search.value = ''; search.events.input();
  selectOption(batch, 'keep'); apply.click();
  assert.equal(view.resolve(payload.value), payload.value);
  view.destroy(); selectOption(batch, 'skip'); apply.click();
  assert.equal(view.resolve(payload.value), '');
  assert.equal(confirm.disabled, false);
});

test('conflict statistics track preview decisions and export redacted JSON and CSV', async () => {
  const { api, document, blobs } = createApi(); const parent = new Element('main', document);
  const lines = [
    'ss://private-user:secret@host#Seed',
    'ss://private-user:secret@host#Private%20one',
    'ss://private-user:secret@host#Private%20two',
    'ss://private-user:secret@host#Private%20three',
  ];
  const preview = duplicatePreview([false, true, true, true], { count: 4, new_count: 1, dup_count: 3 });
  const view = api.render(parent, preview, {}, { mode: 'text', value: lines.join('\n') });
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const stats = descendant(section, node => node.className === 'import-preview-conflict-statistics');
  assert.equal(stats.attributes.role, 'region');
  assert.equal(metric(section, '接口报告重复总数').textContent, '接口报告重复总数 · 3');
  assert.equal(metric(section, '当前预览列出的重复').textContent, '当前预览列出的重复 · 3');
  assert.equal(metric(section, '保留原行').textContent, '保留原行 · 3');
  assert.equal(metric(section, '接口总数减预览列出数').textContent, '接口总数减预览列出数 · 0');

  selectOption(view.list.children[1].children.at(-1), 'overwrite');
  selectOption(view.list.children[2].children.at(-1), 'skip');
  const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(node => node.children || []).find(node => node.type === 'search');
  search.value = 'Item-2'; search.events.input();
  assert.equal(metric(section, '保留原行').textContent, '保留原行 · 1');
  assert.equal(metric(section, '跳过').textContent, '跳过 · 1');
  assert.equal(metric(section, '本批名称覆盖').textContent, '本批名称覆盖 · 1');
  assert.equal(metric(section, '筛选隐藏的已编辑项').textContent, '筛选隐藏的已编辑项 · 1');

  const json = stats.children[2].children[0];
  const csv = stats.children[2].children[1];
  assert.equal(json.className, 'btn btn-ghost import-preview-conflict-report-json');
  assert.equal(csv.className, 'btn btn-ghost import-preview-conflict-report-csv');
  view.setBusy(true);
  assert.equal(json.disabled, true);
  json.click();
  assert.equal(blobs.length, 0);
  view.setBusy(false);
  json.click();
  const report = JSON.parse(await blobs[0].text());
  assert.deepEqual(report, {
    schema: 'subhub.import-conflict-summary.v1', version: 1, editable: true,
    api_reported_duplicate_total: 3, preview_listed_duplicate_total: 3, duplicate_count_difference: 0,
    decisions: { kept: 1, skipped: 1, renamed_in_batch: 1, hidden_edited: 1 },
  });
  assert.doesNotMatch(await blobs[0].text(), /ss:\/\/|secret|Private|Seed|Item-/);
  csv.click();
  const csvText = await blobs[1].text();
  assert.match(csvText, /api_reported_duplicate_total,preview_listed_duplicate_total,duplicate_count_difference/);
  assert.match(csvText, /"subhub\.import-conflict-summary\.v1","1","true","3","3","0","1","1","1","1"/);
  assert.doesNotMatch(csvText, /ss:\/\/|secret|Private|Seed|Item-/);
  assert.equal(stats.children[4].tagName, 'a');
  assert.equal(stats.children[4].attributes.download, 'subhub-import-conflicts.csv');
  assert.match(stats.textContent, /报告仅含计数/);
  view.destroy();
  json.click();
  assert.equal(blobs.length, 2);
});

test('conflict reports keep API gaps unknown and report unlisted preview differences', async () => {
  const { api, document, blobs, window } = createApi(); const parent = new Element('main', document);
  const items = Array.from({ length: 4 }, (_, index) => ({ name: `Private-${index}`, type: 'ss', dup: index > 0 }));
  const view = api.render(parent, { kind: 'links', count: 10, new_count: 2, dup_count: 8, errors: [], items });
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const stats = descendant(section, node => node.className === 'import-preview-conflict-statistics');
  assert.equal(metric(section, '接口报告重复总数').textContent, '接口报告重复总数 · 8');
  assert.equal(metric(section, '当前预览列出的重复').textContent, '当前预览列出的重复 · 3');
  assert.equal(metric(section, '接口总数减预览列出数').textContent, '接口总数减预览列出数 · 5');
  assert.match(metric(section, '保留原行').textContent, /未知\/不适用/);
  const reportButton = stats.children[2].children[0];
  window.Blob = undefined;
  reportButton.click();
  assert.match(stats.children[3].textContent, /下载失败或当前浏览器不支持/);
  assert.equal(blobs.length, 0);
  window.Blob = Blob;
  reportButton.click();
  const report = JSON.parse(await blobs[0].text());
  assert.equal(report.editable, false);
  assert.equal(report.api_reported_duplicate_total, 8);
  assert.equal(report.preview_listed_duplicate_total, 3);
  assert.equal(report.duplicate_count_difference, 5);
  assert.deepEqual(report.decisions, { kept: null, skipped: null, renamed_in_batch: null, hidden_edited: null });
  assert.doesNotMatch(await blobs[0].text(), /Private-|ss:\/\//);
  view.destroy();

  const nextParent = new Element('main', document);
  api.render(nextParent, { kind: 'links', count: 2, new_count: 1, errors: [], items: [{ name: 'Secret name', type: 'ss', dup: true }] });
  const incomplete = nextParent.children.find(node => node.className === 'import-preview-conflicts');
  assert.match(metric(incomplete, '接口报告重复总数').textContent, /未知\/不适用/);
  assert.match(metric(incomplete, '接口总数减预览列出数').textContent, /未知\/不适用/);
});

test('replacement choices expose their visible name diff to assistive technology', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://same#Original\nss://same#Proposed' };
  api.render(parent, { ...duplicatePreview([false, true]), items: [
    { name: 'Original name', type: 'ss', dup: false }, { name: 'Proposed name', type: 'ss', dup: true },
  ] }, {}, payload);
  const row = parent.children.find(child => child.className === 'import-preview-v2-list').children[1];
  const diff = row.children.find(child => child.className === 'import-preview-v2-diff');
  const action = row.children.at(-1);
  assert.ok(diff.id);
  assert.equal(action.attributes['aria-describedby'], diff.id);
  assert.match(diff.textContent, /Original name/);
  assert.match(diff.textContent, /Proposed name/);
});

test('competing replacements use source order and report only the effective line numbers', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://same#private1\r\nss://same#private2\nss://other#private3\r\nss://same#private4' };
  const view = api.render(parent, duplicatePreview([false, true, false, true]), { language: 'en' }, payload);
  const status = parent.children.find(node => node.className === 'import-preview-conflicts').children[3];
  const last = view.list.children[3].children.at(-1);
  selectOption(last, 'overwrite');
  selectOption(view.list.children[1].children.at(-1), 'overwrite');
  assert.match(status.textContent, /Line 1 uses the name from line 4/);
  assert.doesNotMatch(status.textContent, /private|ss:\/\//);
  assert.equal(view.resolve(payload.value), 'ss://same#private4\r\nss://other#private3');
  selectOption(last, 'skip');
  assert.doesNotMatch(status.textContent, /line 4/);
  assert.equal(view.resolve(payload.value), 'ss://same#private2\r\nss://other#private3');
});

test('name diffs never expose duplicate URIs and batch replacement remains limited to visible matches', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://user:secret@host#Old%20Name\r\nss://user:secret@host#New%20Name\r\nss://other#Keep' };
  const view = api.render(parent, duplicatePreview([false, true, false], { items: [
    { name: 'Old Name', type: 'ss', dup: false },
    { name: 'New Name', type: 'ss', dup: true },
    { name: 'Keep', type: 'ss', dup: false },
  ] }), { language: 'en' }, payload);
  const row = view.list.children[1];
  const diff = row.children.find(child => child.className === 'import-preview-v2-diff');
  assert.equal(diff.children[0].textContent, 'New name on line 1: Old Name');
  assert.equal(diff.children[1].textContent, 'Duplicate name on line 2: New Name');
  assert.doesNotMatch(parent.textContent, /user:secret|ss:\/\/|host/);
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const batch = section.children[1], apply = section.children[2];
  const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(node => node.children).find(node => node.type === 'search');
  search.value = 'Item-2'; search.events.input();
  batch.value = 'overwrite'; batch.events.change(); apply.click();
  assert.equal(view.resolve(payload.value), payload.value);
  search.value = 'New Name'; search.events.input();
  batch.events.change(); apply.click();
  assert.equal(view.resolve(payload.value), 'ss://user:secret@host#New%20Name\r\nss://other#Keep');
  search.value = ''; search.events.input();
  assert.equal(view.resolve(payload.value), 'ss://user:secret@host#New%20Name\r\nss://other#Keep');
});

test('conflict controls lock during confirmation and stale views cannot restore choices', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://same#first\nss://same#second' };
  const view = api.render(parent, duplicatePreview([false, true]), {}, payload);
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const [, batch, apply, , restore] = section.children;
  const choice = view.list.children[1].children.at(-1);
  selectOption(choice, 'skip');
  assert.equal(view.resolve(payload.value), 'ss://same#first');
  view.setBusy(true);
  assert.equal(choice.disabled, true);
  assert.equal(batch.disabled, true);
  assert.equal(apply.disabled, true);
  assert.equal(restore.disabled, true);
  restore.click();
  assert.equal(view.resolve(payload.value), 'ss://same#first');
  view.setBusy(false);
  assert.equal(choice.disabled, false);
  assert.equal(restore.disabled, false);
  view.destroy();
  view.setBusy(true);
  restore.click();
  assert.equal(choice.value, 'skip');
  assert.equal(choice.disabled, false);
});

test('hidden conflict edits are disclosed and can be reviewed with keyboard focus', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://same#first\nss://same#second\nss://other#third' };
  const view = api.render(parent, duplicatePreview([false, true, false]), {}, payload);
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const review = sectionControl(section, '清除筛选并查看隐藏的改动', 'Clear filters and review hidden changes');
  const navigationStatus = section.children.find(node => node.className === 'import-preview-conflict-nav').children[2];
  const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(node => node.children || []).find(node => node.type === 'search');
  const duplicate = view.list.children[1].children.at(-1);
  assert.equal(review.hidden, true);
  selectOption(duplicate, 'skip');
  search.value = 'does-not-match'; search.events.input();
  assert.equal(review.hidden, false);
  assert.match(section.children[3].textContent, /改动已被筛选隐藏|filtered-out lines/);
  assert.doesNotMatch(parent.textContent, /ss:\/\/same/);
  review.click();
  assert.equal(search.value, '');
  assert.equal(document.activeElement, view.list.children[1].children.at(-1));
  assert.match(navigationStatus.textContent, /第 1\/1 条重复项/);
  assert.equal(review.hidden, true);
  assert.equal(view.resolve(payload.value), 'ss://same#first\nss://other#third');
});

test('duplicate navigation crosses preview filters, follows conflict order and preserves decisions', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const lines = ['ss://one#First', 'ss://one#Second', 'ss://two#Third', 'ss://two#Fourth', 'ss://two#Fifth'];
  const payload = { mode: 'text', value: lines.join('\n') };
  const view = api.render(parent, duplicatePreview([false, true, false, true, true]), {}, payload);
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const navigation = section.children.find(node => node.className === 'import-preview-conflict-nav');
  const [previous, next, status] = navigation.children;
  const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(node => node.children || []).find(node => node.type === 'search');
  assert.equal(navigation.attributes.role, 'group');
  assert.equal(previous.disabled, false);
  assert.equal(next.disabled, false);
  assert.match(status.textContent, /3 条重复项/);

  view.setFilter('new');
  assert.equal(view.list.children.length, 2);
  next.click();
  assert.equal(search.value, '');
  assert.equal(view.list.children.length, 5);
  assert.equal(document.activeElement, view.list.children[1].children.at(-1));
  assert.match(status.textContent, /第 1\/3 条重复项/);

  next.click();
  assert.equal(document.activeElement, view.list.children[3].children.at(-1));
  assert.match(status.textContent, /第 2\/3 条重复项/);
  next.click();
  const finalConflict = view.list.children[4].children.at(-1);
  assert.equal(document.activeElement, finalConflict);
  assert.match(status.textContent, /第 3\/3 条重复项/);
  assert.equal(next.disabled, true);
  selectOption(finalConflict, 'skip');

  view.setFilter('new');
  assert.match(status.textContent, /当前被筛选隐藏/);
  assert.equal(previous.disabled, false);
  previous.click();
  assert.equal(document.activeElement, view.list.children[3].children.at(-1));
  assert.equal(view.list.children[4].children.at(-1).value, 'skip');
  assert.match(status.textContent, /第 2\/3 条重复项/);

  view.setBusy(true);
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  const active = document.activeElement;
  next.click();
  assert.equal(document.activeElement, active);
  view.setBusy(false);
  view.destroy();
  const afterDestroy = document.activeElement;
  next.click();
  assert.equal(document.activeElement, afterDestroy);
});

test('read-only duplicate previews remain navigable without enabling unsupported conflict edits', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, duplicatePreview([false, true, true]), { language: 'en' }, {
    mode: 'subscription', source_url: 'https://provider.invalid/feed', value: 'ss://same#first\nss://same#second\nss://same#third',
  });
  const section = parent.children.find(node => node.className === 'import-preview-conflicts');
  const navigation = section.children.find(node => node.className === 'import-preview-conflict-nav');
  const [previous, next, status] = navigation.children;
  assert.equal(view.resolve, undefined);
  assert.match(section.textContent, /Existing nodes cannot be overwritten/);
  next.click();
  const firstDuplicate = view.list.children[1];
  assert.equal(firstDuplicate.tabIndex, -1);
  assert.equal(document.activeElement, firstDuplicate);
  assert.match(status.textContent, /Duplicate 1 of 2, focused/);
  view.setBusy(true);
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  view.setBusy(false);
  view.destroy();
  const active = document.activeElement;
  next.click();
  assert.equal(document.activeElement, active);
});

test('skipping every duplicate blocks empty imports and keeps unlisted rows outside bulk scope', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  for (const total of [2, 61]) {
    const lines = Array.from({ length: total }, (_, index) => `ss://same#${index}`);
    const confirm = document.createElement('button');
    const payload = { mode: 'text', value: lines.join('\n') };
    const view = api.render(parent, duplicatePreview(lines.map(() => true)), { language: 'en', confirm }, payload);
    const [, batch, apply] = parent.children.find(node => node.className === 'import-preview-conflicts').children;
    assert.equal(batch.children.at(-1).disabled, true);
    assert.match(batch.children.at(-1).textContent, /unsupported/);
    selectOption(batch, 'skip'); apply.click();
    assert.equal(view.resolve(payload.value), lines.slice(60).join('\n'));
    assert.equal(confirm.disabled, total <= 60);
    const section = parent.children.find(node => node.className === 'import-preview-conflicts');
    const status = section.children.find(node => node.attributes.role === 'status');
    if (total <= 60) {
      assert.match(status.textContent, /Every preview line is skipped, so an empty import cannot be submitted/);
      assert.match(status.textContent, /Reset all duplicates to Keep line/);
      const restore = sectionControl(section, '恢复所有重复项为保留原行', 'Reset all duplicates to Keep line');
      const review = sectionControl(section, '清除筛选并查看隐藏的改动', 'Clear filters and review hidden changes');
      assert.equal(restore.disabled, false);
      const controls = parent.children.find(node => node.className === 'import-preview-v2-controls');
      const search = controls.children.flatMap(node => node.children || []).find(node => node.type === 'search');
      search.value = 'Item-0'; search.events.input();
      assert.match(status.textContent, /filtered-out lines/);
      assert.equal(review.hidden, false);
      view.setBusy(true);
      assert.equal(restore.disabled, true);
      view.setBusy(false);
      search.value = ''; search.events.input();
      restore.click();
      assert.equal(confirm.disabled, false);
      assert.equal(view.resolve(payload.value), payload.value);
      selectOption(batch, 'skip'); apply.click();
      assert.equal(confirm.disabled, true);
    }
    selectOption(view.list.children[0].children.at(-1), 'keep');
    assert.equal(confirm.disabled, false);
    assert.equal(view.resolve(payload.value), [lines[0], ...lines.slice(60)].join('\n'));
  }
});

test('resumable import cursor advances only after accepted chunks and can reset', async () => {
  const { api, document } = createApi();
  const session = api.createResumeSession('a\nb\nc\nd\ne', { chunkSize: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(session.snapshot())), { cursor: 0, committed: 0, total: 5, chunkSize: 2, progress: 0, done: false });
  assert.deepEqual([...session.next().lines], ['a', 'b']);
  assert.deepEqual([...session.retry().lines], ['a', 'b']);
  session.commit();
  assert.equal(session.snapshot().progress, 40);
  assert.deepEqual([...session.next().lines], ['c', 'd']);
  session.commit(); session.commit();
  assert.equal(session.snapshot().done, true);
  assert.equal(session.snapshot().progress, 100);
  session.reset(); assert.equal(session.snapshot().cursor, 0);
  const parent = new Element('main', document);
  const rendered = api.render(parent, duplicatePreview([false]), { resumable: true, resumeSession: session }, { mode: 'text', value: 'ss://one' });
  assert.ok(rendered.resume);
  assert.match(parent.textContent, /断点|0%/);
});

test('empty-import block explains a manual keep-line recovery in English and for individual choices', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://one#one\nss://two#two' };
  const confirm = document.createElement('button');
  const view = api.render(parent, duplicatePreview([true, true]), { language: 'en', confirm }, payload);
  const status = parent.children.find(node => node.className === 'import-preview-conflicts').children.find(node => node.attributes.role === 'status');
  const keep = view.list.children[0].children.at(-1);
  selectOption(keep, 'skip');
  selectOption(view.list.children[1].children.at(-1), 'skip');
  assert.equal(confirm.disabled, true);
  assert.match(status.textContent, /Every preview line is skipped, so an empty import cannot be submitted/);
  assert.match(status.textContent, /Reset all duplicates to Keep line/);
  selectOption(keep, 'keep');
  assert.equal(confirm.disabled, false);
  assert.doesNotMatch(status.textContent, /Every preview line is skipped/);
});

test('subscription inputs, encoded formats and unreliable preview mappings retain server deduplication', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const value = 'ss://example#one\nss://example#two';
  for (const [input, payload] of [
    [{ kind: 'base64' }, {}], [{ errors: ['invalid line'] }, {}], [{ dup_count: 0 }, {}],
    [{ items: [{ dup: false }, null] }, {}], [{ items: [{ dup: false }, { dup: true }, { dup: false }] }, {}],
    [{}, { mode: 'sub' }], [{}, { source_url: 'https://example.invalid' }], [{}, { value: 'ss://example' }],
    [{}, { value: 'ss://example\n# comment' }],
  ]) {
    const view = api.render(parent, duplicatePreview([false, true], input), {}, { mode: 'text', value, ...payload });
    assert.equal(view.resolve, undefined);
    assert.match(parent.textContent, /仅可处理预览中标为重复的本地链接/);
  }
});

test('inventory duplicates stay non-overwritable without an earlier new item in this batch', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://existing#Old\nss://existing#New' };
  const view = api.render(parent, duplicatePreview([true, true]), {}, payload);
  assert.equal(view.list.children[0].children.at(-1).children.at(-1).disabled, true);
  assert.equal(view.list.children[1].children.at(-1).children.at(-1).disabled, true);
  assert.equal(view.resolve(payload.value), payload.value);
});
test('conflict mapping preserves blank, comment, and parse-error lines and targets original lines', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const lines = ['ss://same#First', '', '# comment', 'not-a-link', 'ss://same#Second'];
  const payload = { mode: 'text', value: lines.join('\n') };
  const data = duplicatePreview([false, true], { errors: ['第 4 行链接无法解析'] });
  const view = api.render(parent, data, {}, payload);
  assert.equal(view.resolve(payload.value), payload.value);
  const row = view.list.children[1];
  const diff = row.children.find(child => child.className === 'import-preview-v2-diff');
  assert.match(diff.children[0].textContent, /第 1 行/);
  assert.match(diff.children[1].textContent, /第 5 行/);
  assert.match(row.children.at(-1).attributes['aria-label'], /处理第 5 行/);
  selectOption(row.children.at(-1), 'skip');
  assert.equal(view.resolve(payload.value), ['ss://same#First', '', '# comment', 'not-a-link'].join('\n'));
});

test('unrecognized error line mappings disable local conflict edits', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { mode: 'text', value: 'ss://same#First\nss://same#Second' };
  const view = api.render(parent, duplicatePreview([false, true], { errors: ['parse failed'] }), {}, payload);
  assert.equal(view.resolve, undefined);
  assert.match(parent.textContent, /仅可处理预览中标为重复的本地链接/);
});
test('normalize bounds fields, flags partial API item lists and does not invent rename or removal data', () => { const { api } = createApi(); const value = api.normalize({ kind: 'x', count: 132, new_count: 132, dup_count: 0, errors: ['bad', '<img>'], items: [{ name: '<x>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }] }); assert.equal(value.countsKnown, true); assert.equal(value.truncated, true); assert.equal(value.items[0].name, '<x>'); assert.equal(value.items[0].duplicate, true); assert.equal('renamed' in value, false); assert.equal('removed' in value, false); });
test('inconsistent parsed, new, and duplicate totals remain unknown', () => { const { api } = createApi(); const value = api.normalize({ count: 3, new_count: 1, dup_count: 1, items: [] }); assert.equal(value.countsKnown, false); });
test('render uses text nodes, reports unknown counts, protocol sample and filters duplicates', () => { const { api, document } = createApi(); const parent = new Element('main', document); const view = api.render(parent, { count: null, errors: ['<img onerror=x>'], items: [{ name: '<script>', type: 'vless', server: 'safe.invalid', port: 443, dup: true }, { name: 'new', type: 'ss', server: 'new.invalid', port: 8443, dup: false }] }); assert.match(flatten(parent), /计数缺失或新增与重复之和不一致/); assert.match(flatten(parent), /已列跳过原因/); assert.match(flatten(parent), /不是跳过总数/); assert.match(flatten(parent), /协议构成（仅当前最多 60 项预览）/); assert.match(flatten(parent), /vless: 1/); assert.match(flatten(parent), /<script>/); assert.equal(parent.querySelector, undefined); view.setFilter('duplicate'); assert.match(flatten(view.list), /<script>/); assert.doesNotMatch(flatten(view.list), /new/); });
test('invalid payload is inert', () => { const { api, document } = createApi(); const parent = new Element('main', document); assert.equal(api.render(parent, null), null); assert.equal(parent.children.length, 0); });
test('server addresses are hidden by default and revealed only by explicit accessible toggle', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, new_count: 1, dup_count: 0, items: [{ name: 'edge', type: 'vless', server: 'private.example', port: 443 }] });
  assert.doesNotMatch(flatten(view.list), /private\.example/);
  const toggle = parent.children.flatMap(node => node.children).find(child => child.textContent.includes('服务器地址'));
  assert.equal(toggle.attributes['aria-pressed'], 'false');
  toggle.click();
  assert.equal(toggle.attributes['aria-pressed'], 'true');
  assert.match(flatten(view.list), /private\.example:443/);
  toggle.click();
  assert.doesNotMatch(flatten(view.list), /private\.example/);
});
test('revealed IPv6 endpoints bracket the host before appending the port', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, items: [{ name: 'ipv6', type: 'vless', server: '2001:db8::7', port: 443 }] });
  const toggle = parent.children.flatMap(node => node.children).find(child => child.className?.includes('address-toggle'));
  toggle.click();
  assert.match(flatten(view.list), /\[2001:db8::7\]:443/);
});
test('local name and protocol search composes with status filters without changing import scope', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 3, new_count: 2, dup_count: 1, items: [
    { name: 'Tokyo edge', type: 'vless', server: 'one.invalid', port: 443, dup: true },
    { name: 'Osaka exit', type: 'ss', server: 'two.invalid', port: 8443 },
    { name: 'Kyoto relay', type: 'vless', server: 'three.invalid', port: 443 },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const count = parent.children.find(child => child.className === 'import-preview-v2-result-count');
  assert.equal(view.list.attributes.role, 'list');
  assert.equal(view.list.attributes['aria-label'], '预览节点列表');
  assert.ok(view.list.children.every(row => row.attributes.role === 'listitem'));
  assert.equal(view.list.attributes['aria-live'], undefined);
  assert.equal(count.attributes.role, 'status');
  assert.equal(search.type, 'search');
  assert.equal(search.maxLength, 80);
  assert.equal(search.attributes['aria-label'], '按名称、协议或地区查找预览节点');
  const filterButtons = controls.children.filter(child => child.tagName === 'button' && child.className === 'btn btn-ghost');
  assert.deepEqual(filterButtons.map(button => button.textContent), ['全部 (3)', '新增 (2)', '重复 (1)']);
  assert.equal(filterButtons[2].textContent, '重复 (1)');
  search.value = 'VLESS'; search.events.input();
  assert.match(flatten(view.list), /Tokyo edge/); assert.match(flatten(view.list), /Kyoto relay/);
  assert.doesNotMatch(flatten(view.list), /Osaka exit/);
  assert.match(count.textContent, /显示 2 \/ 3 个预览节点/);
  assert.match(count.textContent, /筛选不改变导入范围/);
  controls.children.find(child => child.textContent.startsWith('重复')).click();
  assert.match(flatten(view.list), /Tokyo edge/); assert.doesNotMatch(flatten(view.list), /Kyoto relay/);
  assert.match(count.textContent, /显示 1 \/ 3 个预览节点/);
  search.value = 'Osaka'; search.events.input();
  assert.match(flatten(view.list), /当前筛选没有可展示的节点/);
  assert.equal(view.list.attributes.role, 'group');
  assert.equal(view.list.children[0].attributes.role, undefined);
  assert.match(count.textContent, /显示 0 \/ 3 个预览节点/);
});
test('local import preview search includes normalized region without revealing hidden addresses', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [
    { name: 'edge-a', type: 'vless', country: 'JP', server: 'secret-a.invalid', port: 443 },
    { name: 'edge-b', type: 'ss', country: 'US', server: 'secret-b.invalid', port: 443 },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  search.value = 'jp'; search.events.input();
  assert.match(flatten(view.list), /edge-a/);
  assert.doesNotMatch(flatten(view.list), /edge-b|secret-a/);
});

test('local import preview search matches canonically equivalent composed and decomposed accents', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [
    { name: 'Café Tokyo', type: 'vless', country: 'JP', server: 'secret-a.invalid' },
    { name: 'Cafe Osaka', type: 'ss', country: 'JP', server: 'secret-b.invalid' },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.type === 'search');
  search.value = 'Cafe\u0301'; search.events.input();
  assert.match(flatten(view.list), /Café Tokyo/);
  assert.doesNotMatch(flatten(view.list), /Cafe Osaka/);
  search.value = 'Café'; search.events.input();
  assert.match(flatten(view.list), /Café Tokyo/);
  assert.doesNotMatch(flatten(view.list), /Cafe Osaka/);
  assert.doesNotMatch(flatten(view.list), /secret-/);
});
test('unordered preview keywords must all match the same name, protocol and region sample', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 4, items: [
    { name: 'Tokyo edge', type: 'vless', country: 'JP', server: 'private.invalid', port: 8443, dup: true },
    { name: 'Tokyo exit', type: 'ss', country: 'JP' },
    { name: 'Tokyo relay', type: 'vless', country: 'US' },
    { name: 'Osaka exit', type: 'vless', country: 'JP' },
  ] }, { language: 'en' });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children).find(child => child.tagName === 'input');
  assert.match(search.placeholder, /keywords/);
  search.value = ' JP  \t tokYo　VLESS '; search.events.input();
  assert.equal(view.list.children.length, 1);
  assert.match(view.list.textContent, /Tokyo edge/);
  assert.doesNotMatch(view.list.textContent, /private/);
  view.setFilter('new');
  assert.match(view.list.textContent, /No nodes match/);
  view.setFilter('duplicate');
  controls.children.find(child => child.className?.includes('address-toggle')).click();
  assert.match(view.list.textContent, /private.invalid:8443/);
  for (const term of ['private.invalid', '8443']) {
    search.value = 'Tokyo ' + term; search.events.input();
    assert.match(view.list.textContent, /No nodes match/);
  }
});

test('preview search waits for IME commit without consuming Escape or repeating the redraw', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [{ name: '东京' }, { name: '大阪' }] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children).find(child => child.tagName === 'input');
  const initial = view.list.children[0];
  search.events.compositionstart();
  search.value = 'dong'; search.events.input();
  search.events.keydown({ key: 'Escape', preventDefault() { assert.fail('IME owns Escape'); } });
  assert.equal(search.value, 'dong');
  assert.equal(view.list.children[0], initial);
  search.value = '东京'; search.events.compositionend();
  assert.equal(view.list.children.length, 1);
  const committed = view.list.children[0];
  assert.match(committed.textContent, /东京/);
  search.events.input();
  assert.equal(view.list.children[0], committed);
});

test('import preview strips bidi and control characters from displayed names without changing payload lines', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const hostileName = 'Alpha\u202e\n\u0000Beta';
  const payload = { mode: 'text', value: `ss://same#${hostileName}` };
  const data = { kind: 'links', count: 1, new_count: 1, dup_count: 0, errors: [], items: [
    { name: hostileName, type: 'ss', dup: false },
  ] };
  const view = api.render(parent, data, {}, payload);
  const row = view.list.children[0];
  assert.equal(row.children[0].textContent, 'Alpha Beta');
  assert.doesNotMatch(parent.textContent, /\u202e|\u0000/);
  assert.equal(payload.value, `ss://same#${hostileName}`);

  const blank = api.normalize({ ...data, items: [{ name: '\u202e\u0000\n', type: 'ss' }] });
  assert.equal(blank.items[0].name, '未命名节点');
});

test('Escape clears import preview search while preserving the selected status filter', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 2, items: [
    { name: 'edge-a', type: 'ss', dup: true },
    { name: 'edge-b', type: 'vless' },
  ] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const duplicate = controls.children.find(child => child.textContent.startsWith('重复'));
  duplicate.click(); search.focus(); search.value = 'missing'; search.events.input();
  assert.match(view.list.textContent, /当前筛选没有可展示/);
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    search.events.keydown({ key: 'Escape', ...composing, preventDefault() { assert.fail('IME owns Escape'); } });
    assert.equal(search.value, 'missing');
  }
  let prevented = 0, stopped = 0;
  search.events.keydown({ key: 'Escape', preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  assert.equal(search.value, ''); assert.equal(document.activeElement, search);
  assert.equal(prevented, 1); assert.equal(stopped, 1);
  assert.equal(view.list.attributes.role, 'list');
  assert.equal(view.list.children[0].attributes.role, 'listitem');
  assert.match(view.list.textContent, /edge-a/); assert.doesNotMatch(view.list.textContent, /edge-b/);
  search.events.keydown({ key: 'Escape', preventDefault() { assert.fail('empty search should not consume Escape'); } });
});
test('local search never searches or reveals server-address data', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const view = api.render(parent, { count: 1, new_count: 1, dup_count: 0, items: [{ name: 'edge', type: 'vless', server: 'private.example', port: 443 }] });
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const addressToggle = controls.children.find(child => child.className?.includes('import-preview-v2-address-toggle'));
  search.value = 'private.example'; search.events.input();
  assert.match(flatten(view.list), /没有可展示/);
  assert.equal(addressToggle.attributes['aria-pressed'], 'false');
  search.value = 'edge'; search.events.input();
  assert.match(flatten(view.list), /edge/);
  assert.doesNotMatch(flatten(view.list), /private\.example/);
  addressToggle.click();
  assert.match(flatten(view.list), /private\.example/);
});
test('stale preview controls and destroy cannot alter a later render', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const oldView = api.render(parent, { count: 1, items: [{ name: 'old', type: 'ss', dup: true }] });
  const oldControls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const oldSearch = oldControls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const newView = api.render(parent, { count: 1, items: [{ name: 'current', type: 'vless' }] });
  oldView.setFilter('duplicate'); oldSearch.value = 'old'; oldSearch.events.input(); oldView.destroy();
  assert.match(flatten(newView.list), /current/);
  assert.equal(parent.children.find(child => child.className === 'import-preview-v2-result-count').textContent, '显示 1 / 1 个预览节点；筛选不改变导入范围。');
  newView.destroy();
  oldSearch.events.input();
  assert.equal(parent.children.length, 0);
});

test('reset recovers an empty filtered preview, hides addresses and returns focus to search', () => {
  const { api, document } = createApi(); const parent = new Element('main', document);
  const payload = { count: 2, items: [
    { name: 'edge-a', type: 'ss', server: 'secret.invalid', dup: true },
    { name: 'edge-b', type: 'vless' },
  ] };
  const view = api.render(parent, payload);
  const controls = parent.children.find(child => child.className === 'import-preview-v2-controls');
  const search = controls.children.flatMap(child => child.children || []).find(child => child.tagName === 'input');
  const toggle = controls.children.find(child => child.className?.includes('address-toggle'));
  const reset = controls.children.find(child => child.className?.includes('preview-v2-reset'));
  toggle.click(); view.setFilter('duplicate'); search.value = 'missing'; search.events.input();
  assert.match(view.list.textContent, /没有可展示/);
  reset.click();
  assert.equal(search.value, ''); assert.equal(toggle.attributes['aria-pressed'], 'false');
  assert.equal(document.activeElement, search);
  assert.match(view.list.textContent, /edge-a/); assert.match(view.list.textContent, /edge-b/);
  assert.doesNotMatch(view.list.textContent, /secret\.invalid/);
  const filters = controls.children.filter(child => child.className === 'btn btn-ghost');
  assert.deepEqual(filters.map(button => button.attributes['aria-pressed']), ['true', 'false', 'false']);
  const next = api.render(parent, { count: 1, items: [{ name: 'replacement', type: 'ss' }] });
  reset.click();
  assert.match(next.list.textContent, /replacement/);
  assert.doesNotMatch(next.list.textContent, /edge-a/);
});
