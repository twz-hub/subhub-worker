import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../static/node-batch.js', import.meta.url), 'utf8');
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function fixture() {
  const buttons = new Map<string, { disabled: boolean; click?: () => Promise<void>; addEventListener: (event: string, callback: () => Promise<void>) => void }>();
  for (const id of ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected']) {
    const button = { disabled: false, click: undefined as (() => Promise<void>) | undefined,
      addEventListener(_event: string, callback: () => Promise<void>) { this.click = callback; } };
    buttons.set(id, button);
  }
  let admin = true, prompts = 0, confirmations = 0, refreshed = 0;
  const prompt = deferred<string | null>(), confirmation = deferred<boolean | null>();
  const request = deferred<{ updated: number }>();
  const posted = deferred<void>();
  const calls: Array<{ path: string; payload: unknown }> = [];
  const messages: string[] = [];
  const state = { nodes: [{ id: 'node-a' }, { id: 'node-b' }, { id: 'node-c' }], selected: new Set(['node-a', 'node-b', 'ghost-id']) };
  const context = {
    window: {} as { SubHubNodeBatch?: { update: () => void } },
    document: { getElementById: (id: string) => buttons.get(id) },
    state, authEpoch: 0, isAdmin: () => admin,
    promptModal: () => { prompts++; return prompt.promise; },
    confirmModal: () => { confirmations++; return confirmation.promise; },
    post: (path: string, payload: unknown) => { calls.push({ path, payload: JSON.parse(JSON.stringify(payload)) }); posted.resolve(); return request.promise; },
    toast: (message: string) => { messages.push(message); },
    loadNodes: async () => { refreshed++; }, loadCountries: async () => { refreshed++; },
    refreshSummary: async () => { refreshed++; }, refreshPreview: async () => { refreshed++; },
  };
  runInNewContext(source, context);
  return { buttons, context, state, calls, messages, prompt, confirmation, request, posted,
    get prompts() { return prompts; }, get confirmations() { return confirmations; }, get refreshed() { return refreshed; },
    setAdmin(value: boolean) { admin = value; context.window.SubHubNodeBatch!.update(); } };
}

test('batch grouping uses a captured visible selection, allows clearing, and prevents duplicate submissions', async () => {
  const view = fixture();
  const pending = view.buttons.get('btnGroupSelected')!.click!();
  const duplicate = view.buttons.get('btnGroupSelected')!.click!();
  await duplicate;
  assert.equal(view.prompts, 1);
  assert.equal([...view.buttons.values()].every(button => button.disabled), true);
  view.state.selected.clear(); view.state.selected.add('node-c');
  view.prompt.resolve('  ');
  await view.posted.promise;
  assert.deepEqual(view.calls, [{ path: '/api/nodes/batch-group', payload: { ids: ['node-a', 'node-b'], group: '' } }]);
  view.request.resolve({ updated: 2 });
  await pending;
  assert.equal(view.refreshed, 4);
  assert.deepEqual(view.messages, ['已清除自定义分组：2 个节点']);
  assert.equal([...view.buttons.values()].every(button => !button.disabled), true);
});

test('batch actions cancel cleanly and reject excessive group names before writing', async () => {
  const cancelled = fixture();
  const cancel = cancelled.buttons.get('btnDisableSelected')!.click!();
  cancelled.confirmation.resolve(null); await cancel;
  assert.deepEqual(cancelled.calls, []);
  const invalid = fixture();
  const group = invalid.buttons.get('btnGroupSelected')!.click!();
  invalid.prompt.resolve('x'.repeat(41)); await group;
  assert.deepEqual(invalid.calls, []);
  assert.deepEqual(invalid.messages, ['分组名称不能超过 40 个字符']);
});

test('batch enabling sends an explicit state and recovers buttons after failure', async () => {
  const view = fixture();
  const pending = view.buttons.get('btnEnableSelected')!.click!();
  view.confirmation.resolve(true); await view.posted.promise;
  assert.deepEqual(view.calls, [{ path: '/api/nodes/batch-disable', payload: { ids: ['node-a', 'node-b'], disabled: false } }]);
  view.request.reject(new Error('synthetic failure')); await pending;
  assert.deepEqual(view.messages, ['synthetic failure']);
  assert.equal(view.refreshed, 0);
  assert.equal([...view.buttons.values()].every(button => !button.disabled), true);
});

test('batch actions cannot submit or apply feedback after administrator login changes', async () => {
  const pendingDialog = fixture();
  const grouping = pendingDialog.buttons.get('btnGroupSelected')!.click!();
  pendingDialog.context.authEpoch++;
  pendingDialog.prompt.resolve('new group'); await grouping;
  assert.deepEqual(pendingDialog.calls, []);

  const pendingWrite = fixture();
  const disabling = pendingWrite.buttons.get('btnDisableSelected')!.click!();
  pendingWrite.confirmation.resolve(true); await pendingWrite.posted.promise;
  pendingWrite.context.authEpoch++;
  pendingWrite.setAdmin(false);
  pendingWrite.request.resolve({ updated: 2 }); await disabling;
  assert.deepEqual(pendingWrite.messages, []);
  assert.equal(pendingWrite.refreshed, 0);
  assert.equal([...pendingWrite.buttons.values()].every(button => button.disabled), true);
});
