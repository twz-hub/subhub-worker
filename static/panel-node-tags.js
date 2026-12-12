'use strict';

(() => {
  const prefix = 'subhub_node_tags_v1:', maximum = 5000;
  let dependencies = {}, root = null, body = null, heading = null, owner = null, session = null;
  let entries = new Map(), pending = null, revision = 0, persisted = true, draft = '', message = '';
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
    revision++; entries = new Map(); pending = null; owner = session = null; draft = message = '';
    body?.replaceChildren(); if (root) root.hidden = true;
  }
  function synchronize() {
    const account = allowed() ? user() : null, epoch = dependencies.epoch?.();
    if (!account) { clear(); return false; }
    if (account === owner && epoch === session) return true;
    clear(); owner = account; session = epoch; persisted = true;
    try {
      const stored = localStorage.getItem(prefix + owner);
      if (stored && stored.length <= 5000000) {
        const clean = normalize(JSON.parse(stored));
        if (clean) entries = new Map(clean.entries);
      }
    } catch { persisted = false; }
    return true;
  }
  function selection() {
    const nodes = dependencies.getNodes?.(), selected = dependencies.getSelected?.();
    const loaded = new Set((Array.isArray(nodes) ? nodes.slice(0, maximum) : []).filter(node => node && validId(node.id)).map(node => node.id));
    return selected && typeof selected[Symbol.iterator] === 'function' ? [...selected].filter(validId).filter(id => loaded.has(id)).slice(0, maximum).filter((id, index, list) => list.indexOf(id) === index).sort() : [];
  }
  function preview(action, tag) {
    if (!synchronize() || !['add', 'remove'].includes(action) || !validTag(tag)) return false;
    const ids = selection();
    if (!ids.length) return false;
    const next = new Map([...entries].map(([id, tags]) => [id, tags.slice()]));
    let changed = 0, skipped = 0;
    for (const id of ids) {
      const tags = next.get(id) || [];
      if (action === 'add' && !tags.includes(tag)) {
        if (tags.length >= 8 || (!next.has(id) && next.size >= maximum)) { skipped++; continue; }
        next.set(id, [...tags, tag]); changed++;
      } else if (action === 'remove' && tags.includes(tag)) {
        const remaining = tags.filter(value => value !== tag);
        if (remaining.length) next.set(id, remaining); else next.delete(id);
        changed++;
      }
    }
    pending = { action, tag, ids: ids.join('\n'), next, changed, skipped, owner, session };
    draft = tag; message = ''; render(); return true;
  }
  function commit() {
    const plan = pending;
    if (!plan || !synchronize() || plan !== pending || plan.owner !== user() || plan.session !== dependencies.epoch?.() || plan.ids !== selection().join('\n')) { pending = null; render(); return false; }
    entries = plan.next; pending = null;
    try { localStorage.setItem(prefix + owner, JSON.stringify({ version: 1, entries: [...entries] })); persisted = true; }
    catch { persisted = false; }
    message = text('已更新本地标签：', 'Local labels updated: ') + plan.changed;
    render(); return true;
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
    const status = create('p', text('已选已加载节点：', 'Selected loaded nodes: ') + selection().length + text(' · 已标记节点：', ' · Labeled nodes: ') + entries.size + (message ? ' · ' + message : ''));
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); body.appendChild(status);
    if (!persisted) body.appendChild(create('p', text('浏览器存储不可用；改动仅在本页保留，刷新后可能丢失。请检查浏览器存储设置。', 'Browser storage unavailable. Changes remain in this page and may be lost on refresh. Check browser storage settings.')));
    const label = create('label', text('标签（1–24字符：文字、数字、空格、_、-）', 'Label (1–24 letters, numbers, spaces, _ or -)'));
    const input = create('input'); input.type = 'text'; input.maxLength = 24; input.value = draft; input.tagFocusKey = 'input'; focusTargets.set('input', input);
    input.addEventListener('input', () => { if (current()) { draft = input.value; pending = null; } }); label.appendChild(input); body.appendChild(label);
    const controls = create('div', undefined, 'node-tags-controls');
    function action(parent, caption, callback, key, disabled = false) {
      const button = create('button', caption, 'btn btn-ghost'); button.type = 'button'; button.disabled = disabled; button.tagFocusKey = key;
      if (!disabled) focusTargets.set(key, button);
      button.addEventListener('click', () => { if (current()) callback(); }); parent.appendChild(button); return button;
    }
    const start = actionType => {
      if (!preview(actionType, draft)) { message = text('请先选择节点并输入有效标签；不接受网址或控制字符。', 'Select nodes and enter a valid label; URLs and control characters are not accepted.'); render(); }
    };
    action(controls, text('预览添加', 'Preview add'), () => start('add'), 'add', !selection().length);
    action(controls, text('预览移除', 'Preview remove'), () => start('remove'), 'remove', !selection().length); body.appendChild(controls);
    if (pending) {
      const previewNode = create('div', undefined, 'node-tags-preview');
      previewNode.appendChild(create('p', (pending.action === 'add' ? text('添加「', 'Add “') : text('移除「', 'Remove “')) + pending.tag + text('」：将更改 ', '”: changes ') + pending.changed + text('，超出容量跳过 ', ', skipped due to limits ') + pending.skipped + text('。每节点最多8个标签。', '. Maximum 8 labels per node.')));
      action(previewNode, text('确认更新本地标签', 'Confirm local label update'), commit, 'confirm', !pending.changed);
      action(previewNode, text('取消', 'Cancel'), () => { pending = null; render(); }, 'cancel'); body.appendChild(previewNode);
    }
    const totals = new Map();
    for (const tags of entries.values()) for (const tag of tags) totals.set(tag, (totals.get(tag) || 0) + 1);
    if (!totals.size) body.appendChild(create('p', text('还没有本地标签。选择节点，预览后确认添加。', 'No local labels yet. Select nodes, preview, then confirm adding a label.')));
    const list = create('ul');
    for (const [tag, count] of [...totals].sort((first, second) => second[1] - first[1]).slice(0, 50)) list.appendChild(create('li', tag + ' · ' + count));
    if (totals.size > 50) list.appendChild(create('li', text('仅展示前50个标签。', 'Showing the first 50 labels.')));
    body.appendChild(list);
    if (focusKey) (focusTargets.get(focusKey) || focusTargets.get('input'))?.focus?.({ preventScroll: true });
  }
  function update() { if (synchronize()) { pending = null; render(); } }
  function mount(parent) {
    clear(); root?.remove(); if (!parent) return null;
    root = create('section', undefined, 'panel-node-tags'); heading = create('h2'); root.appendChild(heading);
    body = create('div'); root.appendChild(body); parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelNodeTags = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, preview, commit });
})();
