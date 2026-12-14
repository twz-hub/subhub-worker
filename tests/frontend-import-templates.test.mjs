import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/import-templates.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
const template = { name: '办公', format: 'clash', group: '工作', minimum: 12 };

function fixture() {
  class Element {
    children = []; events = {}; hidden = false;
    constructor(text = '', value = '') { this.textContent = text; this.value = value; }
    replaceChildren(...items) { this.children = items; }
    appendChild(item) { this.children.push(item); return item; }
    addEventListener(type, listener) { this.events[type] = listener; }
    focus() { document.activeElement = this; }
  }
  const fields = Object.fromEntries([...html.matchAll(/id="(importTemplates|template\w+|pasteBox)"/g)]
    .map(([, id]) => [id, new Element()]));
  const document = { getElementById: id => fields[id], createElement: () => new Element() };
  const storage = new Map();
  const context = { document, Option: Element, localStorage: storage };
  storage.getItem = key => storage.get(key) ?? null;
  storage.setItem = (key, value) => storage.set(key, value);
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
  return { api, fields, storage, document, pick, save };
}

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
