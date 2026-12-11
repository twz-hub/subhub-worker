import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../static/app.js', import.meta.url), 'utf8');
function section(startMarker: string, endMarker: string) {
  const start = app.indexOf(startMarker), end = app.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing ${startMarker}`);
  return app.slice(start, end);
}

function harness() {
  const elements = new Map<string, any>();
  const handlers = new Map<string, (event: any) => void>();
  const posts: Array<{ path: string; payload: any }> = [];
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', type: 'text', autocomplete: '', hidden: true, textContent: '', className: '',
      focus() {}, select() {}, contains: () => false, onclick: null, onkeydown: null,
      addEventListener: (event: string, callback: (event: any) => void) => handlers.set(selector + ':' + event, callback),
    });
    return elements.get(selector)!;
  };
  const actions = runInNewContext(`(() => {
    let cancelActiveModal = null;
    ${section('function confirmModal(', 'async function copyText(')}
    ${section("$('#userList').addEventListener('click'", '/* ---------------- 启动 ---------------- */')}
    return { promptModal, cancel: () => cancelActiveModal?.() };
  })()`, {
    $: element, $$: () => [], authEpoch: 0, setTimeout: () => 1, clearTimeout() {},
    document: { activeElement: element('#previous'), addEventListener() {}, removeEventListener() {} },
    post: async (path: string, payload: any) => { posts.push({ path, payload }); return { ok: true }; },
    toast() {}, loadUsers() {}, loadSettings() {}, btnBusy() {}, isAdmin: () => true, state: { users: [] },
  }) as { promptModal: (title: string, body: string, placeholder: string, value: string, options?: any) => Promise<string | null>; cancel: () => void };
  return { ...actions, element, posts,
    reset: () => handlers.get('#userList:click')!({ target: { closest: (selector: string) => selector === '[data-resetpwd]' ? { dataset: { resetpwd: 'synthetic-user' } } : null } }),
  };
}

test('reset-password dialog masks input and sends the exact password on confirmation', async () => {
  const view = harness();
  const reset = view.reset();
  const field = view.element('#modalInput');
  assert.equal(field.type, 'password');
  assert.equal(field.autocomplete, 'new-password');
  field.value = '  synthetic secret  ';
  view.element('#modalOk').onclick();
  await reset;
  assert.equal(view.posts.length, 1);
  assert.equal(view.posts[0].path, '/api/users/password');
  assert.equal(view.posts[0].payload.password, '  synthetic secret  ');
  assert.equal(field.value, '');
});

test('reset-password keyboard confirmation preserves spaces and clears hidden input', async () => {
  const view = harness();
  const reset = view.reset();
  const field = view.element('#modalInput');
  field.value = '  synthetic secret  ';
  field.onkeydown({ key: 'Enter' });
  await reset;
  assert.equal(view.posts[0].payload.password, '  synthetic secret  ');
  assert.equal(field.value, '');
  assert.equal(view.element('#modalMask').hidden, true);
});

test('cancelled or replaced password prompts clear the password without submitting it', async () => {
  const view = harness();
  const cancelled = view.reset();
  view.element('#modalInput').value = 'synthetic cancelled secret';
  view.cancel();
  await cancelled;
  assert.equal(view.element('#modalInput').value, '');
  assert.equal(view.posts.length, 0);

  const replaced = view.reset();
  view.element('#modalInput').value = 'synthetic replaced secret';
  const normal = view.promptModal('分组', '设置分组', '分组名称', '  group  ');
  await replaced;
  assert.equal(view.element('#modalInput').type, 'text');
  assert.equal(view.element('#modalInput').autocomplete, 'off');
  view.element('#modalOk').onclick();
  assert.equal(await normal, 'group');
  assert.equal(view.posts.length, 0);
});

test('ordinary prompt keyboard confirmation still trims group and node names', async () => {
  const view = harness();
  const prompt = view.promptModal('分组', '设置分组', '分组名称', '');
  view.element('#modalInput').value = '  synthetic group  ';
  view.element('#modalInput').onkeydown({ key: 'Enter' });
  assert.equal(await prompt, 'synthetic group');
  assert.equal(view.element('#modalInput').value, '');
});
