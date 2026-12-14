import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
const start = app.indexOf('let importPreviewOpen = false;');
const end = app.indexOf("\n$('#btnImportPaste')", start);
assert.ok(start >= 0 && end > start, 'import preview implementation must remain present');
const source = app.slice(start, end);

function harness(data: Record<string, unknown>) {
  const document = { activeElement: null as any, createElement: (_tag: string): any => ({ children: [] as any[], textContent: '', style: {},
    append(...items: any[]) { this.children.push(...items); }, appendChild(item: any) { this.children.push(item); return item; },
    replaceChildren(...items: any[]) { this.children = items; }, setAttribute() {}, get childElementCount() { return this.children.length; } }),
    addEventListener() {}, removeEventListener() {} };
  const elements = new Map<string, any>();
  for (const id of ['previewTitle', 'previewSummary', 'previewErrors', 'previewList', 'previewMask',
    'previewConfirm', 'previewCancel', 'previewGroup', 'pasteBox', 'pasteResult']) {
    elements.set(id, Object.defineProperty({ ...document.createElement('div'), ownerDocument: document, hidden: id === 'previewErrors' || id === 'previewMask', innerHTML: '', textContent: '',
      value: '', disabled: false, onclick: null, addEventListener() {}, focus() {}, getClientRects: () => [1] }, 'childElementCount', { get() { return this.children.length; } }));
  }
  const previousFocus = { focus() {}, getClientRects: () => [1] };
  const previewImport = runInNewContext('(() => { ' + source + '\nreturn previewImport; })()', {
    authEpoch: 0,
    cancelActiveModal: null,
    cancelImportPreview: null,
    isAdmin: () => true,
    $: (selector: string) => elements.get(selector.replace(/^#/, '')),
    post: async () => data,
    kindName: (kind: string) => kind,
    esc: (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
      char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!)),
    document: Object.assign(document, { activeElement: previousFocus }),
    openDialogFocus: (_mask: unknown, initial: any) => initial.focus(),
    closeDialogFocus: (mask: any) => { mask.hidden = true; },
    setTimeout() {},
    debounce: (handler: unknown) => handler,
  }) as (payload: unknown) => Promise<unknown>;
  return { elements, previewImport };
}
const text = (element: any): string => [element.textContent, ...(element.children || []).map(text)].join(' ');

test('manual import preview calls out successful and skipped entries separately', async () => {
  const errors = Array.from({ length: 9 }, (_, index) => `第 ${index + 1} 项节点配置无效`);
  const view = harness({ count: 132, new_count: 132, dup_count: 0, kind: 'clash', errors,
    items: Array.from({ length: 60 }, (_, index) => ({ name: `node-${index}`, type: 'vless',
      server: `node-${index}.example.invalid`, port: 443, dup: false })) });

  const pending = view.previewImport({ mode: 'text', value: 'synthetic input' });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.match(text(view.elements.get('previewSummary')), /132 解析成功.*9 跳过/);
  assert.match(text(view.elements.get('previewErrors')), /第 9 项节点配置无效/);
  assert.equal((text(view.elements.get('previewErrors')).match(/节点配置无效/g) || []).length, 9);
  assert.equal(view.elements.get('previewErrors').hidden, false);
  assert.equal(view.elements.get('previewList').hidden, false);
  assert.equal(view.elements.get('previewConfirm').disabled, false);

  view.elements.get('previewCancel').onclick();
  assert.equal(await pending, null);
});

test('all-invalid import preview retains escaped parser errors and prevents confirmation', async () => {
  const view = harness({ count: 0, new_count: 0, dup_count: 0, kind: 'clash',
    errors: ['第 1 项节点配置无效', '<img src=x onerror=alert(1)>'], items: [] });

  const pending = view.previewImport({ mode: 'text', value: 'invalid synthetic input' });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.match(text(view.elements.get('previewErrors')), /第 1 项节点配置无效/);
  assert.match(text(view.elements.get('previewErrors')), /<img src=x onerror=alert\(1\)>/);
  assert.doesNotMatch(view.elements.get('previewErrors').innerHTML, /<img/);
  assert.equal(view.elements.get('previewErrors').hidden, false);
  assert.equal(view.elements.get('previewList').hidden, true);
  assert.equal(view.elements.get('previewConfirm').disabled, true);

  view.elements.get('previewCancel').onclick();
  assert.equal(await pending, null);
});

test('preview labels the parser error cap as a lower bound', async () => {
  const view = harness({ count: 132, new_count: 132, dup_count: 0, kind: 'clash',
    errors: Array.from({ length: 50 }, (_, index) => `第 ${index + 1} 项节点配置无效`), items: [] });

  const pending = view.previewImport({ mode: 'text', value: 'synthetic input' });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.match(text(view.elements.get('previewSummary')), /≥50 跳过/);
  assert.match(text(view.elements.get('previewErrors')), /实际跳过数量可能更多/);

  view.elements.get('previewCancel').onclick();
  assert.equal(await pending, null);
});
