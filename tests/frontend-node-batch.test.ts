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
  const buttons = new Map<string, { disabled: boolean; click?: () => Promise<void>; addEventListener: (event: string, callback: () => Promise<void>) => void; focus?: () => void }>();
  for (const id of ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected', 'btnExportSelected']) {
    const button = { disabled: false, attributes: {} as Record<string, string>, click: undefined as (() => Promise<void>) | undefined,
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      focus() { document.activeElement = this; },
      addEventListener(_event: string, callback: () => Promise<void>) { this.click = callback; } };
    buttons.set(id, button);
  }
  const timers = new Map<number, { callback: () => void; due: number }>(); let timerId = 0, now = Date.now();
  const body = { tag: 'body' };
  const toolbar = { children: [] as any[], dataset: {} as Record<string, string>, attributes: {} as Record<string, string>,
    setAttribute(name: string, value: string) { this.attributes[name] = value; },
    appendChild(child: any) { this.children.push(child); return child; } };
  const document = { body, activeElement: body as unknown,
    getElementById: (id: string) => id === 'nodeBatch' ? toolbar : buttons.get(id),
    createElement(tag: string) {
      return { tag, inactive: false, hidden: false, open: false, className: '', attributes: {} as Record<string, string>, children: [] as any[], textContent: '',
        get disabled() { return this.inactive; },
        set disabled(value: boolean) { this.inactive = value; if (value && document.activeElement === this) document.activeElement = body; },
        setAttribute(name: string, value: string) { this.attributes[name] = value; },
        addEventListener(_event: string, callback: () => Promise<boolean>) { this.click = callback; },
        appendChild(child: any) { this.children.push(child); return child; },
        replaceChildren(...children: any[]) { this.children = children; },
        focus() { document.activeElement = this; }, click: undefined as (() => Promise<boolean>) | undefined };
    } };
  let admin = true, prompts = 0, confirmations = 0, refreshed = 0;
  const prompt = deferred<string | null>(), confirmation = deferred<boolean | null>();
  const request = deferred<{ updated: number }>();
  const requestQueue = [request];
  const posted = deferred<void>();
  const calls: Array<{ path: string; payload: unknown }> = [];
  const messages: string[] = [];
  const promptArguments: unknown[][] = [];
  const state = { nodes: [{ id: 'node-a', name: 'Alpha' }, { id: 'node-b', name: 'Beta' }, { id: 'node-c', name: 'Gamma' }], selected: new Set(['node-a', 'node-b', 'ghost-id']) };
  const dialogBodies: string[] = [];
  const context = {
    window: {} as { SubHubNodeBatch?: { update: () => void; selectedIds: () => string[]; preview: (ids: string[], limit?: number) => string; confirmAction: (action: string, ids?: string[]) => Promise<boolean | null>; toCsv: (ids?: string[]) => string } },
    document,
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback: () => void, delay: number) => { const id = ++timerId; timers.set(id, { callback, due: now + delay }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    state, authEpoch: 0, isAdmin: () => admin,
    promptModal: (...args: unknown[]) => { prompts++; promptArguments.push(args); return prompt.promise; },
    confirmModal: (_title: string, body: string) => { confirmations++; dialogBodies.push(body); return confirmation.promise; },
    post: (path: string, payload: unknown) => { calls.push({ path, payload: JSON.parse(JSON.stringify(payload)) }); posted.resolve(); return (requestQueue.shift() || request).promise; },
    toast: (message: string) => { messages.push(message); },
    loadNodes: async () => { refreshed++; }, loadCountries: async () => { refreshed++; },
    refreshSummary: async () => { refreshed++; }, refreshPreview: async () => { refreshed++; },
  };
  runInNewContext(source, context);
  return { buttons, context, state, calls, messages, prompt, promptArguments, confirmation, request, posted, dialogBodies, timers, toolbar, document,
    get prompts() { return prompts; }, get confirmations() { return confirmations; }, get refreshed() { return refreshed; },
    queueRequest(next: ReturnType<typeof deferred<{ updated: number }>>) { requestQueue.push(next); },
    setAdmin(value: boolean) { admin = value; context.window.SubHubNodeBatch!.update(); },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.due > now) continue;
        timers.delete(id); timer.callback();
      }
    } };
}

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('timed out waiting for batch request');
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

test('a new session releases stale busy state and an old request cannot unlock its newer batch', async () => {
  const view = fixture();
  const oldRun = view.buttons.get('btnDisableSelected')!.click!();
  view.confirmation.resolve(true);
  await view.posted.promise;
  assert.equal(view.toolbar.attributes['aria-busy'], 'true');

  view.context.authEpoch++;
  view.setAdmin(false);
  assert.equal(view.toolbar.attributes['aria-busy'], 'false');
  view.setAdmin(true);
  assert.equal([...view.buttons.values()].every(button => !button.disabled), true);

  const nextRequest = deferred<{ updated: number }>();
  view.queueRequest(nextRequest);
  const newRun = view.buttons.get('btnDisableSelected')!.click!();
  await waitFor(() => view.calls.length === 2);
  assert.equal(view.toolbar.attributes['aria-busy'], 'true');
  view.request.resolve({ updated: 2 });
  await oldRun;
  assert.equal(view.toolbar.attributes['aria-busy'], 'true');
  assert.equal([...view.buttons.values()].every(button => button.disabled), true);

  nextRequest.resolve({ updated: 2 });
  await newRun;
  assert.equal(view.toolbar.attributes['aria-busy'], 'false');
  assert.equal([...view.buttons.values()].every(button => !button.disabled), true);
});

test('a stale failed batch cannot clear a newer session undo record', async () => {
  const view = fixture();
  const oldRun = view.buttons.get('btnGroupSelected')!.click!();
  view.prompt.resolve('New');
  await view.posted.promise;

  view.context.authEpoch++;
  view.setAdmin(false);
  view.setAdmin(true);
  const nextRequest = deferred<{ updated: number }>();
  view.queueRequest(nextRequest);
  const newRun = view.buttons.get('btnGroupSelected')!.click!();
  await waitFor(() => view.calls.length === 2);
  nextRequest.resolve({ updated: 2 });
  await newRun;
  const batch = view.context.window.SubHubNodeBatch as unknown as { undoAvailable(): boolean };
  assert.equal(batch.undoAvailable(), true);

  view.request.reject(new Error('old session failed'));
  await oldRun;
  assert.equal(batch.undoAvailable(), true);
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

test('editor and toolbar share the enable confirmation, state totals, and busy lock', async () => {
  const view = fixture();
  Object.assign(view.state.nodes[0], { disabled: true, fail_streak: 2 });
  const batch = view.context.window.SubHubNodeBatch as unknown as { toggleSelected: (disabled: boolean) => Promise<void> };
  const pending = batch.toggleSelected(false);
  await view.buttons.get('btnDisableSelected')!.click!();
  assert.equal(view.confirmations, 1);
  assert.match(view.dialogBodies[0], /当前启用 1 个、禁用 1 个/);
  assert.match(view.dialogBodies[0], /其中 1 个节点的连续失效次数将归零/);
  view.confirmation.resolve(false); await pending;
  assert.deepEqual(view.calls, []);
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
  const batch = view.context.window.SubHubNodeBatch as unknown as { undoAvailable(): boolean; redoAvailable(): boolean; undoGroup(): Promise<boolean> };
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
  assert.equal(batch.redoAvailable(), true);
  assert.match(view.dialogBodies.at(-1) || '', /没有条件写入/);
  assert.match(view.dialogBodies.at(-1) || '', /缓存最多5分钟/);
  assert.match(view.dialogBodies.at(-1) || '', /不保证最新/);
});

function groupHistory(targets = ['New', 'Final']) {
  const view = fixture();
  let serverGroup = 'Old';
  const syncNodes = async () => {
    for (const node of view.state.nodes.slice(0, 2)) Object.assign(node, { group: serverGroup });
  };
  syncNodes();
  Object.assign(view.context, {
    loadNodes: syncNodes,
    promptModal: async () => targets.shift() || null,
    post: async (path: string, payload: { ids: string[]; group: string }) => {
      view.calls.push({ path, payload }); serverGroup = payload.group; return { updated: 2 };
    },
    api: async () => ({ nodes: [{ id: 'node-a', group: serverGroup }, { id: 'node-b', group: serverGroup }] }),
  });
  const batch = view.context.window.SubHubNodeBatch as unknown as { undoGroup(): Promise<boolean>; undoAvailable(): boolean };
  const undoButton = view.toolbar.children[0];
  return { view, batch, undoButton, group: () => serverGroup, change: () => view.buttons.get('btnGroupSelected')!.click!() };
}

test('uniform group changes form a reverse-order undo stack and identify each restoration', async () => {
  const { view, batch, undoButton, group, change } = groupHistory();
  await change(); await change();
  assert.match(view.toolbar.children[1].textContent, /2 项分组操作/);
  view.confirmation.resolve(true);
  undoButton.focus();
  const restoring = undoButton.click();
  assert.equal(view.document.activeElement, view.document.body);
  assert.equal(await restoring, true);
  assert.equal(view.document.activeElement, undoButton);
  assert.equal(group(), 'New');
  assert.match(view.dialogBodies[0], /从 “Final” 改为 “New”/);
  assert.equal(batch.undoAvailable(), true);
  assert.equal(await undoButton.click(), true);
  assert.equal(view.document.activeElement, view.buttons.get('btnGroupSelected'));
  assert.equal(group(), 'Old');
  assert.match(view.dialogBodies[1], /将 2 个节点从 “New” 改为 “Old”/);
  assert.equal(batch.undoAvailable(), false);
  assert.equal((view.context.window.SubHubNodeBatch as unknown as { redoAvailable(): boolean }).redoAvailable(), true);
  assert.equal(view.timers.size, 1);
});

test('restore status tracks the latest captured count and local deadline across selection changes and undo', async () => {
  const { view, batch, change } = groupHistory();
  const status = view.toolbar.children[1];
  await change();
  const deadline = new Date(view.context.Date.now() + 120000).toTimeString().slice(0, 8);
  assert.ok(status.textContent.includes(`最近一次涉及 2 个节点，本地时间 ${deadline} 到期`));
  view.advance(30000);
  await change();
  view.state.selected.clear();
  Object.assign(view.context, { SubHubI18n: { getLang: () => 'en' } });
  view.context.window.SubHubNodeBatch!.update();
  const latest = new Date(view.context.Date.now() + 120000).toTimeString().slice(0, 8);
  assert.ok(status.textContent.includes(`2 nodes, expires at ${latest} local time`));
  view.confirmation.resolve(true);
  assert.equal(await batch.undoGroup(), true);
  assert.match(status.textContent, /1 group changes can be undone; 1 can be redone/);
  assert.doesNotMatch(status.textContent, /node-a|Old|New|Final/);
});

test('expiry during confirmation or verification explains why no restore was sent', async () => {
  for (const phase of ['confirmation', 'verification']) {
    const { view, batch, change } = groupHistory();
    await change();
    const checking = deferred<void>();
    const inventory = deferred<unknown>();
    Object.assign(view.context, { api: () => { checking.resolve(); return inventory.promise; } });
    const restoring = batch.undoGroup();
    if (phase === 'verification') {
      view.confirmation.resolve(true);
      await checking.promise;
    }
    view.advance(120000);
    view.confirmation.resolve(true);
    inventory.resolve({ nodes: view.state.nodes });
    assert.equal(await restoring, false);
    assert.match(view.messages.at(-1) || '', /期限已过，未提交/);
    assert.equal(view.calls.length, 1);
  }
});

test('undo records expire independently and the last expiry restores keyboard focus', async () => {
  const { view, batch, undoButton, change } = groupHistory();
  await change(); view.advance(60000); await change();
  undoButton.focus();
  view.advance(60000);
  assert.match(view.toolbar.children[1].textContent, /1 项分组操作/);
  assert.equal(batch.undoAvailable(), true);
  assert.equal(view.document.activeElement, undoButton);
  view.advance(60000);
  assert.equal(view.document.activeElement, view.buttons.get('btnGroupSelected'));
  assert.equal(undoButton.disabled, true);
  assert.equal(view.timers.size, 0);
  assert.equal(view.calls.length, 2);
});

test('group history exposes each safe summary and restores a selected independent record', async () => {
  const view = fixture();
  const groups = new Map([['node-a', 'Old'], ['node-b', 'Old'], ['node-c', 'Legacy']]);
  const destinations = ['New', 'Custom'];
  Object.assign(view.context, {
    promptModal: async () => destinations.shift() || null,
    post: async (_path: string, payload: { ids: string[]; group: string }) => {
      view.calls.push({ path: '/api/nodes/batch-group', payload });
      payload.ids.forEach(id => groups.set(id, payload.group));
      return { updated: payload.ids.length };
    },
    api: async () => ({ nodes: [...groups].map(([id, group]) => ({ id, group })) }),
    loadNodes: async () => {},
  });
  Object.assign(view.state.nodes[0], { group: 'Old' }); Object.assign(view.state.nodes[1], { group: 'Old' });
  await view.buttons.get('btnGroupSelected')!.click!();
  view.state.selected.clear(); view.state.selected.add('node-c');
  view.state.nodes[2].group = 'Legacy';
  await view.buttons.get('btnGroupSelected')!.click!();

  const history = view.toolbar.children[2];
  const historySummary = history.children[0];
  const list = history.children[1];
  assert.equal(history.hidden, false);
  assert.match(historySummary.textContent, /2 项可撤销，0 项可重做/);
  assert.match(list.children[0].children[0].textContent, /1 个节点：“Legacy” → “Custom”/);
  assert.match(list.children[1].children[0].textContent, /2 个节点：“Old” → “New”/);
  assert.doesNotMatch(list.textContent, /Alpha|Beta|Gamma|node-a|node-b|node-c/);

  view.confirmation.resolve(true);
  const restoreOlder = list.children[1].children[1];
  assert.equal(await restoreOlder.click!(), true);
  assert.equal(groups.get('node-a'), 'Old');
  assert.equal(groups.get('node-c'), 'Custom');
  assert.equal(list.children.length, 1);
  assert.match(historySummary.textContent, /1 项可撤销，1 项可重做/);
  assert.equal(view.calls.at(-1)?.payload && (view.calls.at(-1)?.payload as { group: string }).group, 'Old');
});

test('history restores keyboard focus by record with browser-like children and no implicit switch to a different restore action', async () => {
  const { view, change } = groupHistory();
  await change(); await change();
  const history = view.toolbar.children[2];
  history.open = true;
  const list = history.children[1];
  const restore = (index: number) => list.children[index].children[1];
  restore(1).focus();
  list.children = { 0: list.children[0], 1: list.children[1], length: 2 };
  view.context.window.SubHubNodeBatch!.update();
  assert.equal(view.document.activeElement, restore(1));
  view.confirmation.resolve(false);
  assert.equal(await restore(1).click(), false);
  assert.equal(view.document.activeElement, restore(1));
  assert.equal(view.calls.length, 2);
  Object.assign(view.context, { confirmModal: async () => true });
  restore(0).focus();
  assert.equal(await restore(0).click(), true);
  const redoList = history.children[2];
  const redo = redoList.children[0].children[1];
  assert.equal(view.document.activeElement, redo);
  redo.focus();
  assert.equal(await redo.click(), true);
  assert.equal(view.document.activeElement, history.children[1].children[0].children[1]);
});

test('history expiry and cancellation never redirect focus to another change or away from external controls', async () => {
  const { view, change } = groupHistory();
  await change(); view.advance(60000); await change();
  const history = view.toolbar.children[2];
  history.open = true;
  const list = history.children[1];
  list.children[1].children[1].focus();
  view.advance(60000);
  assert.equal(view.document.activeElement, history.children[0]);
  const latest = list.children[0].children[1];
  latest.focus();
  const pending = latest.click();
  const external = { tag: 'external' };
  view.document.activeElement = external;
  view.confirmation.resolve(false);
  assert.equal(await pending, false);
  assert.equal(view.document.activeElement, external);
  assert.equal(view.calls.length, 2);
  history.children[0].focus();
  view.advance(60000);
  assert.equal(view.document.activeElement, view.buttons.get('btnGroupSelected'));
});

test('history expiry removes only expired entries and never submits writes', async () => {
  const { view, change } = groupHistory();
  await change(); view.advance(60000); await change();
  const history = view.toolbar.children[2];
  assert.equal(history.children[1].children.length, 2);
  view.advance(60000);
  assert.equal(history.children[1].children.length, 1);
  assert.match(history.children[0].textContent, /1 项可撤销，0 项可重做/);
  view.advance(60000);
  assert.equal(history.hidden, true);
  assert.equal(history.children[1].children.length, 0);
  assert.equal(history.children[2].children.length, 0);
  assert.equal(view.calls.length, 2);
  assert.equal(view.timers.size, 0);
});

test('restoring after a throttled expiry clears stale history with an explanation', async () => {
  const { view, change } = groupHistory();
  await change();
  const history = view.toolbar.children[2];
  history.open = true;
  const restore = history.children[1].children[0].children[1];
  restore.focus();
  view.advance(120000);
  assert.equal(await restore.click(), false);
  assert.equal(history.hidden, true);
  assert.equal(history.children[1].children.length, 0);
  assert.match(view.messages.at(-1) || '', /恢复期限已过，未提交恢复操作/);
  assert.equal(view.document.activeElement, view.buttons.get('btnGroupSelected'));
  assert.equal(view.calls.length, 1);
  assert.equal(view.timers.size, 0);
});

test('clearing undo history hides all entries on role loss and explicit invalidation', async () => {
  const { view, batch, change } = groupHistory();
  await change();
  const history = view.toolbar.children[2];
  assert.equal(history.hidden, false);
  view.setAdmin(false);
  assert.equal(history.hidden, true);
  assert.equal(history.children[1].children.length, 0);
  view.setAdmin(true);
  assert.equal(batch.undoAvailable(), false);
  await change();
  batch.clearUndo();
  assert.equal(history.hidden, true);
  assert.equal(history.children[1].children.length, 0);
  assert.equal(view.calls.length, 2);
});

test('undo keeps the newest ten changes and preserves focus outside the toolbar on cancellation', async () => {
  const { view, batch, undoButton, change } = groupHistory(Array.from({ length: 11 }, (_, index) => `Group ${index}`));
  for (let index = 0; index < 11; index++) await change();
  assert.match(view.toolbar.children[1].textContent, /10 项分组操作/);
  assert.equal(view.timers.size, 1);
  undoButton.focus();
  const restoring = batch.undoGroup();
  const external = { tag: 'external' };
  view.document.activeElement = external;
  view.confirmation.resolve(false);
  assert.equal(await restoring, false);
  assert.equal(view.document.activeElement, external);
  assert.equal(batch.undoAvailable(), true);
  assert.equal(view.calls.length, 11);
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
