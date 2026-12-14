'use strict';

(() => {
  const maxName = 256;
  const renameLimit = 50;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const printable = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');
  let dependencies = {}, root = null, session = null;

  function selectedNodes() {
    const selected = new Set(dependencies.getSelected?.());
    const rows = [];
    for (const node of dependencies.getNodes?.() || []) {
      if (node && selected.delete(node.id)) rows.push(node);
      if (rows.length === 5000 || !selected.size) break;
    }
    return rows;
  }

  function previewRename(rule, nodes = selectedNodes()) {
    const prefix = printable(rule.prefix), suffix = printable(rule.suffix);
    const find = printable(rule.find), replace = printable(rule.replace);
    return nodes.map(node => {
      const before = printable(node.name).trim();
      const middle = find ? before.split(find).join(replace) : before;
      const after = (prefix + middle + suffix).trim();
      const changed = before !== after;
      return { id: node.id, before, after, changed, invalid: changed && (!after || after.length > maxName) };
    });
  }

  function current(view) {
    return view && view === session && dependencies.authorized?.() === true &&
      view.epoch === dependencies.epoch?.() && view.owner === dependencies.getUser?.();
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function planFor(view, nodes) {
    const rule = Object.fromEntries(Object.entries(view.fields).map(([name, input]) => [name, input.value]));
    return previewRename(rule, nodes);
  }

  function preview(view) {
    if (!current(view) || view.busy) return;
    const nodes = selectedNodes();
    view.disable.disabled = view.enable.disabled = !nodes.length;
    view.results.replaceChildren();
    if (nodes.length > renameLimit) {
      view.summary.textContent = text(`已选 ${nodes.length} 个。请每次选择不超过 ${renameLimit} 个节点改名。`,
        `Selected ${nodes.length}. Select up to ${renameLimit} nodes per rename.`);
      view.results.hidden = view.submit.disabled = true;
      return;
    }
    const rows = planFor(view, nodes);
    const changes = rows.filter(row => row.changed);
    const invalid = changes.filter(row => row.invalid).length;
    view.summary.textContent = text(`已选 ${rows.length} 个，改名 ${changes.length} 个，未变 ${rows.length - changes.length} 个。`,
      `Selected ${rows.length}, changes ${changes.length}, unchanged ${rows.length - changes.length}.`) +
      (invalid ? text(`有 ${invalid} 个新名称为空或超过 256 字符，请调整规则。`, `Fix ${invalid} empty or oversized names (limit 256).`) : '');
    view.submit.disabled = invalid > 0 || !changes.length;
    view.results.hidden = !changes.length;
    for (const row of changes) {
      const item = element('li');
      const next = row.invalid ? text('无效名称', 'Invalid name') : row.after;
      item.append(element('del', row.before), element('span', ' → '), element('ins', next));
      view.results.appendChild(item);
    }
  }

  function lock(view, busy) {
    view.busy = busy;
    for (const input of Object.values(view.fields)) input.readOnly = busy;
    for (const button of view.buttons) button.disabled = busy;
    if (!busy) {
      view.progress.hidden = view.cancel.hidden = true;
      preview(view);
    }
  }

  async function rename(view) {
    if (!current(view) || view.busy) return;
    const nodes = selectedNodes();
    if (nodes.length > renameLimit) return;
    const plan = planFor(view, nodes);
    const changes = plan.filter(row => row.changed);
    if (!changes.length || changes.some(row => row.invalid)) return;
    lock(view, true);
    let success = 0, failures = 0;
    try {
      const accepted = await dependencies.confirm(text('确认批量改名', 'Confirm batch rename'),
        text(`按预览逐个提交 ${changes.length} 次改名。可停止后续操作，已经提交的改名无法自动撤销。`,
          `Submit ${changes.length} individual rename requests. You can stop remaining requests. Submitted changes cannot be undone automatically.`),
        text('开始改名', 'Rename'));
      if (!accepted || !current(view)) return;
      const latest = selectedNodes();
      if (latest.length !== plan.length || JSON.stringify(plan) !== JSON.stringify(planFor(view, latest))) {
        view.status.textContent = text('选择或名称有变，请重新查看预览。', 'Selection or names changed. Check the new preview.');
        return;
      }
      view.cancel.hidden = view.cancel.disabled = view.stopped = false;
      view.progress.max = changes.length;
      view.progress.value = 0;
      view.progress.hidden = false;
      for (const row of changes) {
        if (!current(view) || view.stopped) break;
        view.status.textContent = text(`正在改名 ${success + failures + 1} / ${changes.length}`, `Renaming ${success + failures + 1} of ${changes.length}`);
        try {
          await dependencies.post('/api/nodes/rename', { id: row.id, name: row.after });
          success++;
        } catch { failures++; }
        if (!current(view)) return;
        view.progress.value = success + failures;
      }
      if (!current(view)) return;
      const remaining = changes.length - success - failures;
      view.status.textContent = text(`已改名 ${success} 个，失败 ${failures} 个，未提交 ${remaining} 个。`,
        `Renamed ${success}, failed ${failures}, unsubmitted ${remaining}.`);
      for (const field of Object.values(view.fields)) field.value = '';
      await dependencies.refresh();
    } catch {
      if (current(view)) view.status.textContent = text('未能完成操作，请刷新核对已提交的改名。', 'Operation incomplete. Refresh to verify submitted names.');
    } finally {
      if (current(view)) lock(view, false);
    }
  }

  function build() {
    const view = { owner: dependencies.getUser(), epoch: dependencies.epoch(), fields: {}, buttons: [], busy: false };
    session = view;
    const controls = element('div', undefined, 'node-batch-edit-controls');
    for (const [name, caption] of [['find', text('查找文字', 'Find text')], ['replace', text('替换为', 'Replace with')],
      ['prefix', text('添加前缀', 'Add prefix')], ['suffix', text('添加后缀', 'Add suffix')]]) {
      const label = element('label', caption);
      const input = element('input', undefined, 'input');
      input.type = 'text'; input.maxLength = maxName;
      input.addEventListener('input', () => preview(view));
      view.fields[name] = input;
      label.appendChild(input);
      controls.appendChild(label);
    }
    const actions = element('div', undefined, 'node-batch-edit-actions');
    const action = (caption, callback, style = 'btn-ghost') => {
      const button = element('button', caption, 'btn ' + style);
      button.type = 'button';
      button.addEventListener('click', () => { if (current(view) && !view.busy) return callback(); });
      view.buttons.push(button);
      actions.appendChild(button);
      return button;
    };
    view.submit = action(text('确认批量改名', 'Confirm batch rename'), () => rename(view), 'btn-primary');
    action(text('清空规则', 'Clear rule'), () => {
      for (const field of Object.values(view.fields)) field.value = '';
      preview(view);
      view.fields.find.focus();
    });
    action(text('批量标签', 'Batch labels'), async () => {
      const loaded = await globalThis.SubHubPanelDeferredAssets?.ensure('nodeTags');
      if (!current(view)) return;
      if (loaded) globalThis.SubHubPanelNodeTags?.focusInput();
      else view.status.textContent = text('未能加载标签编辑器，请重试。', 'Could not load labels. Try again.');
    });
    view.enable = action(text('预览启用所选', 'Preview enable'), () => globalThis.SubHubNodeBatch.toggleSelected(false));
    view.disable = action(text('预览停用所选', 'Preview disable'), () => globalThis.SubHubNodeBatch.toggleSelected(true), 'btn-danger-ghost');
    view.summary = element('p'); view.summary.setAttribute('role', 'status');
    view.results = element('ol', undefined, 'node-batch-edit-results');
    view.results.setAttribute('aria-label', text('改名前后对照', 'Rename comparison'));
    view.results.tabIndex = 0;
    view.status = element('p'); view.status.setAttribute('role', 'status');
    view.progress = element('progress');
    view.progress.setAttribute('aria-label', text('批量改名进度', 'Batch rename progress'));
    view.cancel = element('button', text('停止后续改名', 'Stop remaining renames'), 'btn btn-ghost');
    view.cancel.type = 'button';
    view.cancel.addEventListener('click', () => { view.stopped = true; view.cancel.disabled = true; });
    view.progress.hidden = view.cancel.hidden = true;
    root.append(element('h2', text('批量编辑所选节点', 'Edit selected nodes')),
      element('p', text('先替换全部匹配文字，再添加前后缀。留空查找可仅添加前后缀。',
        'Replace all matching text, then add a prefix and suffix. Leave Find empty to keep the original names.')),
      controls, view.summary, view.results, actions, view.status, view.progress, view.cancel);
    root.hidden = false;
  }

  function clear() {
    session = null;
    if (root) { root.hidden = true; root.replaceChildren(); }
  }

  function update() {
    if (!root) return;
    if (!current(session)) {
      clear();
      if (!dependencies.authorized?.() || !dependencies.getUser?.()) return;
      build();
    }
    preview(session);
  }

  function mount(parent) {
    clear(); root?.remove();
    if (!parent) return null;
    root = element('section', undefined, 'node-batch-edit');
    parent.appendChild(root);
    update();
    return root;
  }

  globalThis.SubHubNodeBatchEdit = Object.freeze({ bind(value) { clear(); dependencies = value; }, mount, update, clear, previewRename });
})();
