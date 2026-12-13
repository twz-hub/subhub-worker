'use strict';

(() => {
  const pages = Object.freeze({
    dashboard: ['总览', 'Overview'], nodes: ['节点工作区', 'Node workspace'], import: ['导入', 'Import'], sub: ['订阅', 'Subscriptions'], settings: ['设置', 'Settings'],
    'my-home': ['个人总览', 'Personal overview'], 'my-subscription': ['我的订阅', 'My subscription'], 'my-nodes': ['线路状态', 'Route status'],
    'my-tools': ['连接工具', 'Connection tools'], 'my-account': ['账户中心', 'Account center'],
  });
  const preferenceKey = 'subhub_a11y_display_v1';
  const motionPreferenceKey = 'subhub_a11y_motion_v1';
  let dependencies = {}, root = null, button = null, status = null, contrastButton = null, motionButton = null, settingNote = null, motionNote = null, owner = null, revision = 0;
  let highContrast = false;
  let reduceMotion = false;
  const allowed = () => dependencies.authorized?.() === true;
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, translated) => english() ? translated : chinese;
  let motionQuery, followSystemMotion = true;
  const page = () => Object.hasOwn(pages, dependencies.getPage?.()) ? dependencies.getPage() : null;
  const visible = element => !!element && element.isConnected !== false && !element.hidden && !element.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
    (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0);
  const create = (tag, className) => { const element = document.createElement(tag); element.className = className; return element; };

  function readPreferences() {
    try { motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)'); } catch { }
    try { highContrast = localStorage.getItem(preferenceKey) === 'true'; } catch { }
    let savedMotion;
    try { savedMotion = localStorage.getItem(motionPreferenceKey); } catch { }
    followSystemMotion = savedMotion !== 'true' && savedMotion !== 'false';
    reduceMotion = followSystemMotion ? motionQuery?.matches === true : savedMotion === 'true';
    const updateSystemMotion = event => {
      if (!followSystemMotion) return;
      reduceMotion = event.matches;
      applyPreferences();
      updateLabels();
    };
    if (typeof motionQuery?.addEventListener === 'function') motionQuery.addEventListener('change', updateSystemMotion);
    else motionQuery?.addListener?.(updateSystemMotion);
  }

  function syncStoredPreferences(event) {
    if (event.storageArea !== localStorage || (event.key !== null && event.key !== preferenceKey && event.key !== motionPreferenceKey)) return;
    try {
      highContrast = localStorage.getItem(preferenceKey) === 'true';
      const savedMotion = localStorage.getItem(motionPreferenceKey);
      followSystemMotion = savedMotion !== 'true' && savedMotion !== 'false';
      reduceMotion = followSystemMotion ? motionQuery?.matches === true : savedMotion === 'true';
    } catch { return; }
    applyPreferences();
    updateLabels();
  }

  function applyPreferences() {
    if (!document.body) return;
    if (document.body.dataset) {
      if (highContrast) document.body.dataset.panelContrast = 'high'; else delete document.body.dataset.panelContrast;
      if (reduceMotion) document.body.dataset.panelMotion = 'reduced'; else delete document.body.dataset.panelMotion;
    }
  }

  function savePreferences() {
    applyPreferences();
    try { localStorage.setItem(preferenceKey, JSON.stringify(highContrast)); } catch { }
    updateLabels();
  }

  function saveMotionPreference() {
    followSystemMotion = false;
    applyPreferences();
    try { localStorage.setItem(motionPreferenceKey, JSON.stringify(reduceMotion)); } catch { }
    updateLabels();
  }

  function updateLabels() {
    if (contrastButton) {
      contrastButton.textContent = highContrast
        ? text('关闭高对比度', 'Turn off high contrast') : text('开启高对比度', 'Turn on high contrast');
      contrastButton.setAttribute('aria-pressed', String(highContrast));
    }
    if (motionButton) {
      motionButton.textContent = reduceMotion
        ? text('关闭减少动态效果', 'Turn off reduced motion') : text('减少动态效果', 'Reduce motion');
      motionButton.setAttribute('aria-pressed', String(reduceMotion));
    }
  }

  function clear() {
    revision++; owner = null; button = status = contrastButton = motionButton = settingNote = motionNote = null;
    if (root) { root.replaceChildren(); root.hidden = true; }
  }

  function jump() {
    if (!allowed() || owner !== dependencies.epoch?.() || !page()) return false;
    const dialog = Array.from(document.querySelectorAll?.('[role="dialog"], [role="alertdialog"], dialog[open]') || []).find(visible);
    if (dialog) return false;
    const section = document.getElementById('page-' + page());
    if (!visible(section)) return false;
    const heading = section.querySelector?.('h1, h2');
    const target = visible(heading) ? heading : section;
    target.setAttribute('tabindex', '-1');
    target.focus?.();
    return true;
  }

  function update() {
    if (!root) return false;
    if (!allowed()) { clear(); return false; }
    if (owner !== dependencies.epoch?.() || !button) {
      clear(); owner = dependencies.epoch?.();
      const captured = owner, version = revision;
      button = create('button', 'panel-accessibility-skip'); button.type = 'button';
      button.addEventListener('click', () => {
        if (version === revision && captured === dependencies.epoch?.()) jump();
      });
      status = create('p', 'panel-accessibility-context');
      status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
      root.append(button, status);
      contrastButton = create('button', 'btn btn-ghost btn-sm panel-accessibility-setting'); contrastButton.type = 'button';
      contrastButton.addEventListener('click', () => {
        if (version !== revision || captured !== dependencies.epoch?.()) return;
        highContrast = !highContrast; savePreferences();
      });
      root.append(contrastButton);
      settingNote = create('p', 'panel-accessibility-setting-note');
      settingNote.id = 'panelAccessibilitySettingNote';
      settingNote.setAttribute('role', 'note');
      root.append(settingNote);
      motionButton = create('button', 'btn btn-ghost btn-sm panel-accessibility-setting'); motionButton.type = 'button';
      motionButton.addEventListener('click', () => {
        if (version !== revision || captured !== dependencies.epoch?.()) return;
        reduceMotion = !reduceMotion; saveMotionPreference();
      });
      root.append(motionButton);
      motionNote = create('p', 'panel-accessibility-setting-note');
      motionNote.id = 'panelAccessibilityMotionNote'; motionNote.setAttribute('role', 'note');
      root.append(motionNote);
    }
    const currentPage = page();
    root.hidden = !currentPage;
    root.setAttribute('aria-label', text('页面辅助导航', 'Page accessibility navigation'));
    button.textContent = text('跳过导航，前往当前页面内容', 'Skip navigation to current page content');
    if (currentPage) button.setAttribute('aria-controls', 'page-' + currentPage);
    else button.removeAttribute('aria-controls');
    const message = currentPage ? text('当前页面：', 'Current page: ') + pages[currentPage][english() ? 1 : 0] : '';
    if (status.textContent !== message) status.textContent = message;
    applyPreferences();
    updateLabels();
    contrastButton.setAttribute('aria-describedby', settingNote.id);
    settingNote.textContent = text('高对比度仅保存在此浏览器，不会更改账号或系统设置。', 'High contrast is saved only in this browser; it does not change account or system settings.');
    motionButton.setAttribute('aria-describedby', motionNote.id);
    motionNote.textContent = text('减少动态效果仅保存在此浏览器；系统的减少动态效果偏好始终生效。', 'Reduced motion is saved only in this browser; your operating system preference always remains in effect.');
    return !!currentPage;
  }

  function mount(parent = document.body) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('nav', 'panel-accessibility');
    parent.prepend(root); update(); return root;
  }

  readPreferences(); applyPreferences();
  window.addEventListener?.('storage', syncStoredPreferences);
  window.SubHubPanelAccessibility = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, clear, jump });
})();
