'use strict';

(() => {
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const storageKey = 'subhub_navigation_macros_v1';
  const actions = { overview: '总览', nodes: '节点', search: '节点搜索', subscriptions: '订阅', settings: '设置' };
  const englishActions = { overview: 'Overview', nodes: 'Nodes', search: 'Node search', subscriptions: 'Subscriptions', settings: 'Settings' };
  let dependencies = {}, root = null, feedback = null, editor = null, nameInput = null, selector = null, saveButton = null, runButton = null, deleteButton = null;
  let macros = [], generation = 0, owner = null, persisted = true;
  const allowed = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const create = (tag, text) => { const element = document.createElement(tag); if (text !== undefined) element.textContent = text; return element; };
  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 || value.version !== 1 ||
      !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'macros') || !Array.isArray(value.macros) || value.macros.length > 3) return null;
    const clean = [];
    for (const macro of value.macros) {
      if (!macro || typeof macro !== 'object' || Array.isArray(macro) || Object.keys(macro).length !== 2 ||
        !Object.hasOwn(macro, 'name') || !Object.hasOwn(macro, 'steps') || typeof macro.name !== 'string' ||
        !/^[\p{L}\p{N} _-]{1,32}$/u.test(macro.name) || !macro.name.trim() || !Array.isArray(macro.steps) ||
        macro.steps.length < 1 || macro.steps.length > 5 || !macro.steps.every(step => typeof step === 'string' && Object.hasOwn(actions, step))) return null;
      clean.push({ name: macro.name.trim(), steps: macro.steps.slice() });
    }
    return { version: 1, macros: clean };
  }
  function read() {
    persisted = true; macros = [];
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw && raw.length <= 4096) macros = normalize(JSON.parse(raw))?.macros || [];
    } catch { persisted = false; }
  }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify({ version: 1, macros })); persisted = true; }
    catch { persisted = false; }
  }
  function run(index) {
    if (!allowed() || owner !== epoch() || !Number.isInteger(index) || !macros[index] || typeof dependencies.runAction !== 'function') return false;
    const session = owner, render = generation, steps = macros[index].steps.slice();
    try {
      for (const step of steps) {
        if (!allowed() || session !== epoch() || render !== generation || dependencies.runAction(step) === false) throw new Error('stopped');
        if (!allowed() || session !== epoch() || render !== generation) throw new Error('stopped');
      }
      if (feedback) feedback.textContent = text('导航步骤已执行；未运行测活、删除或提交操作。', 'Navigation completed. No health checks, deletions or submissions were run.');
      return true;
    } catch { if (feedback && session === epoch() && render === generation) feedback.textContent = text('导航已停止，请检查当前页面后重试。', 'Navigation stopped. Check the current page and retry.'); return false; }
  }
  function update() {
    if (!root) return;
    if (!allowed() || owner !== epoch()) { clear(); return; }
    selector.replaceChildren();
    if (macros.length) {
      for (const [index, macro] of macros.entries()) { const option = create('option', macro.name + text('：', ': ') + macro.steps.map(step => text(actions[step], englishActions[step])).join(' → ')); option.value = String(index); selector.appendChild(option); }
      selector.value = '0';
    } else {
      const empty = create('option', text('暂无已保存的宏', 'No saved macros'));
      empty.value = ''; empty.disabled = true; selector.appendChild(empty); selector.value = '';
    }
    selector.disabled = macros.length < 2;
    runButton.disabled = deleteButton.disabled = !macros.length;
    feedback.textContent = !macros.length ? text('尚无已保存宏；先输入名称和步骤并保存。', 'No saved macros yet. Enter a name and steps, then save one.')
      : persisted ? text('宏仅在本浏览器保存，最多 3 个，每个最多 5 步。', 'Macros are saved only in this browser: up to 3 macros with 5 steps each.') : text('浏览器无法保存，本页仍可使用；刷新后可能丢失。', 'Browser storage is unavailable. Macros work in this page but may be lost after refresh.');
  }
  function clear() {
    generation++; owner = null; macros = []; root?.replaceChildren(); if (root) root.hidden = true; feedback = editor = nameInput = selector = saveButton = runButton = deleteButton = null;
  }
  function mount(parent) {
    if (!parent || !allowed()) return null;
    const existing = root;
    if (existing) { clear(); root = existing; root.hidden = false; }
    else root = create('section');
    owner = epoch(); read(); const render = generation;
    const current = () => allowed() && owner === epoch() && render === generation;
    root.className = 'panel-keyboard-macros';
    root.append(create('h3', text('导航宏', 'Navigation macros')), create('p', text('仅串联固定导航动作，不记录键盘输入或执行脚本。请勿在名称中填写账号或敏感信息。执行后停留在最后一步；搜索动作聚焦节点搜索框。', 'Chain fixed navigation actions without recording keystrokes or running scripts. Keep account details and sensitive information out of names. Execution ends at the last step; search focuses the node search field.')));
    const nameLabel = create('label', text('宏名称', 'Macro name')); nameInput = create('input'); nameInput.className = 'input'; nameInput.maxLength = 32; nameInput.autocomplete = 'off'; nameLabel.appendChild(nameInput);
    const stepsLabel = create('label', text('步骤（用英文逗号分隔）', 'Steps (comma-separated)')); editor = create('input'); editor.className = 'input'; editor.maxLength = 128; editor.placeholder = 'nodes,search'; editor.setAttribute('aria-describedby', 'panelMacroActions'); stepsLabel.appendChild(editor);
    const note = create('p', text('允许动作：overview、nodes、search、subscriptions、settings。', 'Allowed actions: overview, nodes, search, subscriptions, settings.')); note.id = 'panelMacroActions';
    const choice = create('label', text('已保存的宏', 'Saved macros')); selector = create('select'); selector.className = 'input'; choice.appendChild(selector);
    const buttons = create('div'); buttons.className = 'panel-keyboard-macros-actions';
    const button = (label, callback) => { const element = create('button', label); element.type = 'button'; element.className = 'btn btn-ghost'; element.addEventListener('click', () => { if (current()) callback(); }); buttons.appendChild(element); return element; };
    saveButton = button(text('保存为新宏', 'Save as new macro'), () => {
      const value = normalize({ version: 1, macros: [...macros, { name: nameInput.value, steps: editor.value.split(',').map(step => step.trim()) }] });
      if (!value) { feedback.textContent = text('无法保存：最多 3 个宏；名称为 1–32 个文字、数字、空格、横线或下划线；步骤仅允许列出的 1–5 项。', 'Cannot save: use up to 3 macros, a 1–32 character name containing letters, numbers, spaces, hyphens or underscores, and 1–5 allowed steps.'); return; }
      macros = value.macros; save(); update();
    });
    runButton = button(text('执行所选导航宏', 'Run selected navigation macro'), () => run(Number(selector.value)));
    deleteButton = button(text('删除所选宏', 'Delete selected macro'), () => {
      const index = Number(selector.value);
      if (!Number.isInteger(index) || !macros[index]) return;
      const restoreFocus = document.activeElement === deleteButton;
      macros.splice(index, 1); save(); update();
      if (restoreFocus && !macros.length) saveButton.focus?.({ preventScroll: true });
    });
    feedback = create('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    root.append(nameLabel, stepsLabel, note, choice, buttons, feedback); if (!existing) parent.appendChild(root); update(); return root;
  }
  globalThis.SubHubPanelKeyboardMacros = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, normalize, run });
})();
