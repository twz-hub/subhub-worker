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
  for (const id of ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected', 'btnExportSelected']) {
    const button = { disabled: false, attributes: {} as Record<string, string>, click: undefined as (() => Promise<void>) | undefined,
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      addEventListener(_event: string, callback: () => Promise<void>) { this.click = callback; } };
    buttons.set(id, button);
  }
  let admin = true, prompts = 0, confirmations = 0, refreshed = 0;
  const prompt = deferred<string | null>(), confirmation = deferred<boolean | null>();
  const request = deferred<{ updated: number }>();
  const posted = deferred<void>();
  const calls: Array<{ path: string; payload: unknown }> = [];
  const messages: string[] = [];
  const promptArguments: unknown[][] = [];
  const state = { nodes: [{ id: 'node-a', name: 'Alpha' }, { id: 'node-b', name: 'Beta' }, { id: 'node-c', name: 'Gamma' }], selected: new Set(['node-a', 'node-b', 'ghost-id']) };
  const dialogBodies: string[] = [];
  const context = {
    window: {} as { SubHubNodeBatch?: { update: () => void; selectedIds: () => string[]; preview: (ids: string[], limit?: number) => string; confirmAction: (action: string, ids?: string[]) => Promise<boolean | null>; toCsv: (ids?: string[]) => string } },
    document: { getElementById: (id: string) => buttons.get(id) },
    state, authEpoch: 0, isAdmin: () => admin,
    promptModal: (...args: unknown[]) => { prompts++; promptArguments.push(args); return prompt.promise; },
    confirmModal: (_title: string, body: string) => { confirmations++; dialogBodies.push(body); return confirmation.promise; },
    post: (path: string, payload: unknown) => { calls.push({ path, payload: JSON.parse(JSON.stringify(payload)) }); posted.resolve(); return request.promise; },
    toast: (message: string) => { messages.push(message); },
    loadNodes: async () => { refreshed++; }, loadCountries: async () => { refreshed++; },
    refreshSummary: async () => { refreshed++; }, refreshPreview: async () => { refreshed++; },
  };
  runInNewContext(source, context);
  return { buttons, context, state, calls, messages, prompt, promptArguments, confirmation, request, posted, dialogBodies,
    get prompts() { return prompts; }, get confirmations() { return confirmations; }, get refreshed() { return refreshed; },
    setAdmin(value: boolean) { admin = value; context.window.SubHubNodeBatch!.update(); } };
}

test('batch grouping uses a captured visible selection, allows clearing, and prevents duplicate submissions', async () => {
  const view = fixture();
  const pending = view.buttons.get('btnGroupSelected')!.click!();
  const duplicate = view.buttons.get('btnGroupSelected')!.click!();
  await duplicate;
  assert.equal(view.prompts, 1);
  assert.equal(view.promptArguments[0][3], '');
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

test('batch grouping preselects a shared group and warns before replacing mixed groups', () => {
  const view = fixture();
  Object.assign(view.state.nodes[0], { node_group: 'Japan' });
  Object.assign(view.state.nodes[1], { node_group: 'Japan' });
  const batch = view.context.window.SubHubNodeBatch!;
  assert.equal(batch.groupState(['node-a', 'node-b']).value, 'Japan');
  assert.equal(batch.groupState(['node-a', 'node-b']).mixed, false);
  assert.equal(batch.groupState(['node-a', 'node-b']).count, 1);
  Object.assign(view.state.nodes[1], { node_group: 'Korea' });
  assert.equal(batch.groupState(['node-a', 'node-b']).value, '');
  assert.equal(batch.groupState(['node-a', 'node-b']).mixed, true);
  assert.equal(batch.groupState(['node-a', 'node-b']).count, 2);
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

test('batch confirmations preview a bounded readable selection and explain reversible changes', async () => {
  const view = fixture();
  const pending = view.buttons.get('btnDisableSelected')!.click!();
  assert.match(view.dialogBodies[0], /操作范围：2 个节点（Alpha、Beta）/);
  assert.match(view.dialogBodies[0], /可通过批量启用恢复/);
  view.confirmation.resolve(true); await view.posted.promise;
  view.request.resolve({ updated: 2 }); await pending;

  const many = fixture();
  many.state.nodes = Array.from({ length: 8 }, (_, index) => ({ id: 'node-' + index, name: 'Node ' + index }));
  many.state.selected = new Set(many.state.nodes.map(node => node.id));
  const bulk = many.buttons.get('btnEnableSelected')!.click!();
  assert.match(many.dialogBodies[0], /Node 0、Node 1、Node 2、Node 3、Node 4 等另 3 个/);
  many.confirmation.resolve(null); await bulk;
  assert.deepEqual(many.calls, []);
});

test('batch selection preview strips control characters and limits names', () => {
  const view = fixture();
  view.state.nodes[0].name = ' Alpha\n\u0000';
  assert.equal(view.context.window.SubHubNodeBatch!.preview(['node-a', 'node-b', 'missing']),
    '操作范围：2 个节点（Alpha、Beta） 另有 1 个所选 ID 不在当前加载列表中，未计入预览。');
  assert.deepEqual(Array.from(view.context.window.SubHubNodeBatch!.selectedIds()), ['node-a', 'node-b']);
});

test('delete and test previews explain irreversible impact and quota before confirmation', async () => {
  const deletion = fixture();
  const deletePrompt = deletion.context.window.SubHubNodeBatch!.confirmAction('delete');
  assert.match(deletion.dialogBodies[0], /Alpha、Beta/);
  assert.match(deletion.dialogBodies[0], /删除后无法撤销/);
  deletion.confirmation.resolve(null);
  assert.equal(await deletePrompt, null);

  const testRun = fixture();
  const testPrompt = testRun.context.window.SubHubNodeBatch!.confirmAction('test');
  assert.match(testRun.dialogBodies[0], /消耗测活额度/);
  testRun.confirmation.resolve(true);
  assert.equal(await testPrompt, true);
});

test('local CSV export contains only safe inventory fields and neutralizes formulas', () => {
  const view = fixture();
  Object.assign(view.state.nodes[0], { name: ' \t=HYPERLINK("https://bad.invalid")', type: 'vless', server: 'safe.invalid', port: 443, country: 'US', status: 'alive', source: 'secret-source', node_group: 'Asia', latency_ms: 42, fail_streak: 2 });
  const csv = view.context.window.SubHubNodeBatch!.toCsv(['node-a']);
  assert.match(csv, /name,type,server,port,country,status,latency_ms,fail_streak,node_group/);
  assert.match(csv, /"'=HYPERLINK\(""https:\/\/bad\.invalid""\)"/);
  assert.match(csv, /"42","2","Asia"/);
  assert.doesNotMatch(csv, /secret-source|node-a/);
});

test('export preview explains the exact selection and only the safe CSV inventory columns', () => {
  const view = fixture();
  const batch = view.context.window.SubHubNodeBatch!;
  assert.match(batch.exportPreview(['node-a', 'node-b', 'missing']), /操作范围：2 个节点（Alpha、Beta）/);
  assert.match(batch.exportPreview(['node-a']), /TCP 延迟（毫秒）/);
  assert.match(batch.exportPreview(['node-a']), /不含内部 ID、来源、连接密钥或 Clash 延迟/);
  const pending = view.buttons.get('btnExportSelected')!.click!();
  assert.match(view.dialogBodies.at(-1) || '', /CSV 列：/);
  view.confirmation.resolve(null);
  return pending;
});

test('export downloads the exact metadata snapshot shown before confirmation', async () => {
  const view = fixture();
  const files: Blob[] = [];
  Object.assign(view.context, { Blob, setTimeout(callback: () => void) { callback(); } });
  Object.assign(view.context.window, { URL: { createObjectURL(blob: Blob) { files.push(blob); return 'blob:local'; }, revokeObjectURL() {} } });
  Object.assign(view.context.document, { createElement() { return { click() {} }; } });
  const pending = view.buttons.get('btnExportSelected')!.click!();
  view.state.nodes[0].name = 'Changed after preview';
  view.state.nodes = [];
  view.state.selected.clear();
  view.confirmation.resolve(true);
  await pending;
  assert.equal(files.length, 1);
  const csv = await files[0].text();
  assert.match(csv, /Alpha/);
  assert.match(csv, /Beta/);
  assert.doesNotMatch(csv, /Changed after preview/);
  assert.match(view.messages[0], /已导出 2 个节点/);
});

test('export never downloads its captured snapshot after an account changes', async () => {
  const view = fixture();
  let downloads = 0;
  Object.assign(view.context, { Blob });
  Object.assign(view.context.window, { URL: { createObjectURL() { downloads++; return 'blob:local'; } } });
  Object.assign(view.context.document, { createElement() { return { click() {} }; } });
  const pending = view.buttons.get('btnExportSelected')!.click!();
  view.context.authEpoch++;
  view.confirmation.resolve(true);
  await pending;
  assert.equal(downloads, 0);
  assert.deepEqual(view.messages, []);
});

test('CSV strips invisible controls before neutralizing spreadsheet formulas', () => {
  const view = fixture();
  view.state.nodes[0].name = '\u202e\u200b=SUM(1,2)\u0000';
  const csv = view.context.window.SubHubNodeBatch!.toCsv(['node-a']);
  assert.match(csv, /"'=SUM\(1,2\)"/);
  assert.doesNotMatch(csv, /[\u0000\u202e\u200b]/);
});

test('contradictory update counts do not announce a partial success', async () => {
  const view = fixture();
  const pending = view.buttons.get('btnEnableSelected')!.click!();
  view.confirmation.resolve(true);
  await view.posted.promise;
  view.request.resolve({ updated: 3 });
  await pending;
  assert.match(view.messages[0], /操作结果格式无效/);
  assert.equal(view.refreshed, 0);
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

test('uniform group changes can be restored only after confirmation and exact inventory verification', async () => {
  const view = fixture();
  Object.assign(view.state.nodes[0], { group: 'Old' });
  Object.assign(view.state.nodes[1], { group: 'Old' });
  const pending = view.buttons.get('btnGroupSelected')!.click!();
  view.prompt.resolve('New'); await view.posted.promise;
  view.request.resolve({ updated: 2 }); await pending;
  const batch = view.context.window.SubHubNodeBatch as unknown as { undoAvailable(): boolean; undoGroup(): Promise<boolean> };
  assert.equal(batch.undoAvailable(), true);
  let reads = 0;
  Object.assign(view.context, { api: async (path: string) => {
    assert.equal(path, '/api/nodes'); reads++;
    return { nodes: [{ id: 'node-a', group: 'New' }, { id: 'node-b', group: 'New' }] };
  } });
  view.confirmation.resolve(true);
  assert.equal(await batch.undoGroup(), true);
  assert.equal(reads, 1);
  assert.deepEqual(view.calls[1], { path: '/api/nodes/batch-group', payload: { ids: ['node-a', 'node-b'], group: 'Old' } });
  assert.equal(batch.undoAvailable(), false);
  assert.match(view.dialogBodies.at(-1) || '', /没有条件写入/);
  assert.match(view.dialogBodies.at(-1) || '', /缓存最多5分钟/);
  assert.match(view.dialogBodies.at(-1) || '', /不保证最新/);
});

test('inventory changes while the grouping prompt is open prevent an inaccurate restoration record', async () => {
  for (const change of ['group', 'missing']) {
    const view = fixture();
    Object.assign(view.state.nodes[0], { group: 'Old' });
    Object.assign(view.state.nodes[1], { group: 'Old' });
    const pending = view.buttons.get('btnGroupSelected')!.click!();
    if (change === 'group') Object.assign(view.state.nodes[0], { group: 'External' });
    else view.state.nodes.splice(0, 1);
    view.prompt.resolve('New'); await view.posted.promise;
    view.request.resolve({ updated: 2 }); await pending;
    assert.equal((view.context.window.SubHubNodeBatch as unknown as { undoAvailable(): boolean }).undoAvailable(), false);
    assert.equal(view.calls.length, 1);
  }
});

test('mixed, partial and unchanged batch groups never offer misleading restoration', async () => {
  for (const scenario of ['mixed', 'partial', 'unchanged']) {
    const view = fixture();
    if (scenario === 'mixed') Object.assign(view.state.nodes[1], { group: 'Other' });
    const pending = view.buttons.get('btnGroupSelected')!.click!();
    view.prompt.resolve(scenario === 'unchanged' ? '' : 'New'); await view.posted.promise;
    view.request.resolve({ updated: scenario === 'partial' ? 1 : 2 }); await pending;
    assert.equal((view.context.window.SubHubNodeBatch as unknown as { undoAvailable(): boolean }).undoAvailable(), false);
  }
});

test('restoration rejects changed or missing nodes and never automatically retries uncertain writes', async () => {
  for (const failure of ['changed', 'missing', 'write']) {
    const view = fixture();
    const pending = view.buttons.get('btnGroupSelected')!.click!();
    view.prompt.resolve('New'); await view.posted.promise; view.request.resolve({ updated: 2 }); await pending;
    Object.assign(view.context, { api: async () => ({ nodes: failure === 'missing' ? [] : [
      { id: 'node-a', group: failure === 'changed' ? 'External' : 'New' }, { id: 'node-b', group: 'New' },
    ] }) });
    if (failure === 'write') Object.assign(view.context, { post: async () => { throw new Error('uncertain'); } });
    const batch = view.context.window.SubHubNodeBatch as unknown as { undoGroup(): Promise<boolean>; undoAvailable(): boolean };
    view.confirmation.resolve(true);
    assert.equal(await batch.undoGroup(), false);
    assert.equal(batch.undoAvailable(), false);
    assert.equal(await batch.undoGroup(), false);
    assert.equal(view.calls.length, 1);
    assert.match(view.messages.at(-1) || '', /刷新核对/);
  }
});

test('restoration expires and cannot cross an authentication epoch or run an old dialog', async () => {
  for (const stale of ['expired', 'epoch', 'dialog']) {
    const view = fixture();
    const pending = view.buttons.get('btnGroupSelected')!.click!();
    view.prompt.resolve('New'); await view.posted.promise; view.request.resolve({ updated: 2 }); await pending;
    const batch = view.context.window.SubHubNodeBatch as unknown as { undoGroup(): Promise<boolean>; undoAvailable(): boolean };
    if (stale === 'expired') Object.assign(view.context, { Date: { now: () => Date.now() + 121000 } });
    if (stale === 'epoch') view.context.authEpoch++;
    const undo = batch.undoGroup();
    if (stale === 'dialog') view.context.authEpoch++;
    view.confirmation.resolve(true);
    assert.equal(await undo, false);
    assert.equal(batch.undoAvailable(), false);
    assert.equal(view.calls.length, 1);
  }
});
