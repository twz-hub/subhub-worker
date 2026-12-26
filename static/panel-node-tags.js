'use strict';

(() => {
  const prefix = 'subhub_node_tags_v1:', maximum = 5000;
  let dependencies = {}, root = null, body = null, heading = null, owner = null, session = null;
  let entries = new Map(), pending = null, revision = 0, persisted = true, storageSnapshot = null, draft = '', message = '';
  let staged = [], inputField = null;
  const text = (chinese, english) => globalThis.SubHubI18n?.getLang?.() === 'en' ? english : chinese;
  const validId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
  const validTag = value => typeof value === 'string' && value.length > 0 && value.length <= 24 && /^[\p{L}\p{N} _-]+$/u.test(value) && value === value.trim();
  const user = () => validId(dependencies.getUser?.()) ? dependencies.getUser() : null;
  const allowed = () => dependencies.authorized?.() === true;
  const create = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = String(value);
    if (className) element.className = className;
    return element;
  };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > maximum) return null;
    const seen = new Set(), clean = [];
    for (const item of value.entries) {
      if (!Array.isArray(item) || item.length !== 2 || !validId(item[0]) || seen.has(item[0]) || !Array.isArray(item[1]) || !item[1].length || item[1].length > 8 || !item[1].every(validTag) || new Set(item[1]).size !== item[1].length) return null;
      seen.add(item[0]); clean.push([item[0], item[1].slice()]);
    }
    return { version: 1, entries: clean };
  }
  function clear() {
    revision++; entries = new Map(); pending = null; owner = session = null; storageSnapshot = null; draft = message = '';
    staged = []; inputField = null;
    body?.replaceChildren(); if (root) root.hidden = true;
  }
  function synchronize() {
    const account = allowed() ? user() : null, epoch = dependencies.epoch?.();
    if (!account) { clear(); return false; }
    if (account === owner && epoch === session) return true;
    clear(); owner = account; session = epoch;
    loadStored();
    return true;
  }
  function loadStored() {
    entries = new Map(); storageSnapshot = null; persisted = true;
    try {
      storageSnapshot = localStorage.getItem(prefix + owner);
      if (storageSnapshot && storageSnapshot.length <= 5000000) {
        const clean = normalize(JSON.parse(storageSnapshot));
        if (clean) entries = new Map(clean.entries);
      }
    } catch { persisted = false; }
  }
  function selection() {
    const nodes = dependencies.getNodes?.(), selected = dependencies.getSelected?.();
    const loaded = new Set((Array.isArray(nodes) ? nodes.slice(0, maximum) : []).filter(node => node && validId(node.id)).map(node => node.id));
    return selected && typeof selected[Symbol.iterator] === 'function' ? [...new Set(selected)].filter(id => loaded.has(id)).slice(0, maximum).sort() : [];
  }
  function preview(action, tag) {
    return previewLabels(action, [tag]);
  }
  function previewLabels(action, labels) {
    if (!synchronize() || !['add', 'remove'].includes(action) || !labels.length || labels.length > 8 || !labels.every(validTag)) return false;
    const ids = selection();
    if (!ids.length) return false;
    const next = new Map(entries);
    let changed = 0, skipped = 0;
    for (const id of ids) {
      const tags = next.get(id) || [];
      const updated = action === 'add' ? [...new Set([...tags, ...labels])] : tags.filter(tag => !labels.includes(tag));
      if (tags.length === updated.length) continue;
      if (updated.length > 8 || (!next.has(id) && next.size >= maximum)) { skipped++; continue; }
      if (updated.length) next.set(id, updated); else next.delete(id);
      changed++;
    }
    pending = { action, labels, ids: ids.join('\n'), next, changed, skipped, owner, session };
    staged = labels.slice(0, -1); draft = labels.at(-1); message = ''; render(); return true;
  }
  function commit() {
    const plan = pending;
    if (!plan || !synchronize() || plan !== pending || plan.owner !== user() || plan.session !== dependencies.epoch?.() || plan.ids !== selection().join('\n')) { pending = null; render(); return false; }
    const key = prefix + owner;
    const write = () => {
      if (!synchronize() || plan !== pending || plan.owner !== user() || plan.session !== dependencies.epoch?.() || plan.ids !== selection().join('\n')) {
        if (plan === pending) { pending = null; render(); }
        return false;
      }
      try {
        if (localStorage.getItem(key) !== storageSnapshot) {
          loadStored(); pending = null;
          message = text('其他标签页已更新本地标签；未覆盖新数据，请刷新预览后重试。', 'Another tab updated local labels. Newer data was preserved; preview again before retrying.');
          render(); return false;
        }
        const serialized = JSON.stringify({ version: 1, entries: [...plan.next] });
        localStorage.setItem(key, serialized); storageSnapshot = serialized; persisted = true; entries = plan.next;
      } catch { entries = plan.next; persisted = false; }
      pending = null; staged = []; draft = '';
      message = text('已更新本地标签：', 'Local labels updated: ') + plan.changed;
      render(); return true;
    };
    const locks = globalThis.navigator?.locks;
    if (!locks?.request) return write();
    return locks.request(key, { mode: 'exclusive' }, write).catch(() => {
      if (plan === pending && plan.owner === user() && plan.session === dependencies.epoch?.()) {
        message = text('浏览器无法协调跨标签写入；预览仍保留，请重试。', 'The browser could not coordinate cross-tab writes. The preview is preserved; retry.');
        render();
      }
      return false;
    });
  }
  function render() {
    if (!root || !body || !owner) return;
    heading.textContent = text('批量本地标签', 'Batch local labels');
    const focusKey = document.activeElement?.tagFocusKey;
    const captured = ++revision, account = owner, epoch = session;
    const current = () => allowed() && account === user() && epoch === dependencies.epoch?.() && captured === revision;
    const focusTargets = new Map();
    root.hidden = false; body.replaceChildren();
    body.appendChild(create('p', text('仅本浏览器当前账号的本地标签；不写入云端、不改变来源标签或节点分组。仅保存节点标识与标签，请勿输入敏感信息。', 'Browser-local labels for this account only. No cloud, source-label or node-group changes. Only identifiers and labels are stored; do not enter sensitive information.')));
    const selected = new Set(selection());
    const status = create('p', text('已选已加载节点：', 'Selected loaded nodes: ') + selected.size + text(' · 已标记节点：', ' · Labeled nodes: ') + entries.size + (message ? ' · ' + message : ''));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); body.appendChild(status);
    if (!persisted) body.appendChild(create('p', text('浏览器存储不可用；改动仅在本页保留，刷新后可能丢失。请检查浏览器存储设置。', 'Browser storage unavailable. Changes remain in this page and may be lost on refresh. Check browser storage settings.')));
    const label = create('label', text('标签（1–24字符：文字、数字、空格、_、-）', 'Label (1–24 letters, numbers, spaces, _ or -)'));
    const input = create('input'); input.type = 'text'; input.maxLength = 24; input.value = draft; input.tagFocusKey = 'input'; focusTargets.set('input', input);
    inputField = input;
    let previewNode = null;
    input.addEventListener('input', () => {
      if (!current()) return;
      draft = input.value; pending = null;
      previewNode?.remove();
    });
    label.appendChild(input); body.appendChild(label);
    const controls = create('div', undefined, 'node-tags-controls');
    function action(parent, caption, callback, key, disabled = false) {
      const button = create('button', caption, 'btn btn-ghost'); button.type = 'button'; button.disabled = disabled; button.tagFocusKey = key;
      if (!disabled) focusTargets.set(key, button);
      button.addEventListener('click', () => { if (current()) callback(); }); parent.appendChild(button); return button;
    }
    const stage = tag => {
      pending = null;
      if (!validTag(tag) || staged.length >= 8) message = text('请输入有效标签，一次最多处理 8 个。', 'Enter a valid label. Up to 8 at a time.');
      else {
        if (!staged.includes(tag)) staged.push(tag);
        if (tag === draft) draft = '';
        message = '';
      }
      render(); focusInput();
    };
    action(controls, text('再加一个标签', 'Add another label'), () => stage(draft), 'stage', staged.length === 8);
    for (const tag of staged) {
      const remove = action(controls, tag + ' ×', () => {
        pending = null; staged = staged.filter(value => tag !== value); render(); focusInput();
      }, 'unstage:' + tag);
      remove.setAttribute('aria-label', text('从待处理列表移除 ', 'Remove from pending labels: ') + tag);
    }
    const start = actionType => {
      const labels = [...new Set(draft ? [...staged, draft] : staged)];
      if (!previewLabels(actionType, labels)) {
        message = text('请先选择节点并输入 1–8 个有效标签；不接受网址或控制字符。', 'Select nodes and enter 1–8 valid labels; URLs and control characters are not accepted.');
        render();
      }
    };
    action(controls, text('预览添加', 'Preview add'), () => start('add'), 'add', !selected.size);
    action(controls, text('预览移除', 'Preview remove'), () => start('remove'), 'remove', !selected.size); body.appendChild(controls);
    if (pending) {
      previewNode = create('div', undefined, 'node-tags-preview');
      previewNode.appendChild(create('p', (pending.action === 'add' ? text('添加「', 'Add “') : text('移除「', 'Remove “')) + pending.labels.join(' · ') + text('」：将更改 ', '”: changes ') + pending.changed + text('，超出容量跳过 ', ', skipped due to limits ') + pending.skipped + text('。每节点最多8个标签，超限时该节点整组跳过。', '. Maximum 8 labels per node. Over-limit nodes are skipped entirely.')));
      action(previewNode, text('确认更新本地标签', 'Confirm local label update'), commit, 'confirm', !pending.changed);
      action(previewNode, text('取消', 'Cancel'), () => { pending = null; render(); }, 'cancel'); body.appendChild(previewNode);
    }
    const totals = new Map(), counts = new Map();
    for (const [id, tags] of entries) for (const tag of tags) {
      totals.set(tag, (totals.get(tag) || 0) + 1);
      if (selected.has(id)) counts.set(tag, (counts.get(tag) || 0) + 1);
    }
    if (!totals.size) body.appendChild(create('p', text('还没有本地标签。选择节点，预览后确认添加。', 'No local labels yet. Select nodes, preview, then confirm adding a label.')));
    const list = create('ul');
    for (const [tag, count] of [...totals].sort((first, second) => second[1] - first[1]).slice(0, 50)) {
      const item = create('li');
      action(item, text('复用 ', 'Reuse ') + tag + text(' · 所选 ', ' · Selected ') + (counts.get(tag) || 0) + text(' / 全部 ', ' / Total ') + count,
        () => stage(tag), 'reuse:' + tag, staged.length === 8 || staged.includes(tag));
      list.appendChild(item);
    }
    if (totals.size > 50) list.appendChild(create('li', text('仅展示前50个标签。', 'Showing the first 50 labels.')));
    body.appendChild(list);
    if (focusKey) (focusTargets.get(focusKey) || focusTargets.get('input'))?.focus?.({ preventScroll: true });
  }
  function focusInput() { if (synchronize()) inputField?.focus(); }
  function update() { if (synchronize()) { pending = null; render(); } }
  function mount(parent) {
    clear(); root?.remove(); if (!parent) return null;
    root = create('section', undefined, 'panel-node-tags'); heading = create('h2'); root.appendChild(heading);
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  globalThis.window?.addEventListener?.('storage', event => {
    if (!synchronize() || event?.key !== null && event?.key !== prefix + owner) return;
    try { if (event.storageArea !== localStorage) return; } catch { return; }
    loadStored(); pending = null;
    message = text('已载入其他标签页的本地标签更新；请重新预览待处理操作。', 'Loaded local-label changes from another tab. Preview pending changes again.');
    render();
  });
  globalThis.SubHubPanelNodeTags = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, preview, commit, focusInput });
})();
