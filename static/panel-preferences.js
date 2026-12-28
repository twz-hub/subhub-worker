'use strict';

(() => {
  const themeKey = 'subhub_theme';
  const densityKey = 'subhub_density';
  const motionKey = 'subhub_motion';
  const layoutKey = 'subhub_layout_mode';
  let theme = 'dark';
  let density = 'comfortable';
  let motion = 'system';
  let layout = 'auto';
  const persistenceFailures = new Set();
  let root = null;
  let themeControl = null;
  let densityControl = null;
  let languageControl = null;
  let motionControl = null;
  let transferStatus = null;
  let transferInput = null;
  let transferPreview = null;
  let applyButton = null;
  let pendingImport = null;
  let transferRevision = 0;
  let status = null;
  let dependencies = {};
  const layoutProfiles = Object.freeze({
    auto: { maxWidth: '', nav: 'expanded', columns: 'auto' },
    wide: { maxWidth: '96rem', nav: 'expanded', columns: 'wide' },
    focus: { maxWidth: '72rem', nav: 'compact', columns: 'single' },
  });
  let layoutControl = null;
  let layoutStatus = null;
  const languages = ['zh-CN', 'en'];
  const languageApi = () => globalThis.SubHubI18n || window.SubHubI18n;
  const language = () => languages.includes(languageApi()?.getLang?.()) ? languageApi().getLang() : 'zh-CN';
  const media = query => {
    try { return typeof window.matchMedia === 'function' ? window.matchMedia(query) : null; }
    catch { return null; }
  };
  const darkQuery = media('(prefers-color-scheme: dark)');
  const motionQuery = media('(prefers-reduced-motion: reduce)');
  const effectiveTheme = () => theme === 'system' ? (darkQuery ? darkQuery.matches ? 'dark' : 'light' : 'dark') : theme;

  function snapshot() {
    return { version: 2, preferences: { theme, density, language: language(), motion } };
  }

  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'version') || !Object.hasOwn(value, 'preferences') || ![1, 2].includes(value.version)) return null;
    const preferences = value.preferences;
    const legacy = value.version === 1;
    if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences) || Object.keys(preferences).length !== (legacy ? 3 : 4) ||
      !['theme', 'density', 'language'].every(key => Object.hasOwn(preferences, key)) ||
      !(legacy ? ['dark', 'light'] : ['dark', 'light', 'system']).includes(preferences.theme) || !['comfortable', 'compact'].includes(preferences.density) ||
      !languages.includes(preferences.language) || !legacy && (!Object.hasOwn(preferences, 'motion') || !['system', 'reduce'].includes(preferences.motion))) return null;
    return { version: 2, preferences: { theme: preferences.theme, density: preferences.density, language: preferences.language, motion: legacy ? 'system' : preferences.motion } };
  }

  function previewImport(text) {
    transferRevision++;
    pendingImport = null;
    if (applyButton) applyButton.disabled = true;
    if (transferPreview) { transferPreview.textContent = ''; transferPreview.tabIndex = -1; }
    let value = null;
    if (typeof text === 'string' && text.length > 0 && text.length <= 4096) {
      try { value = normalize(JSON.parse(text)); } catch {}
    }
    if (!value) {
      if (transferStatus) transferStatus.textContent = '无法预览：请粘贴不超过 4096 字符的版本 1 或 2 偏好 JSON，仅允许主题、密度、语言及动态效果。';
      return null;
    }
    pendingImport = value;
    if (transferPreview) { transferPreview.textContent = JSON.stringify(value, null, 2); transferPreview.tabIndex = 0; }
    if (applyButton) applyButton.disabled = false;
    if (transferStatus) transferStatus.textContent = '预览已就绪。确认后覆盖本浏览器的主题、密度、语言及动态效果；不修改服务端设置。';
    return normalize(value);
  }

  function applyImport() {
    const value = normalize(pendingImport);
    if (!value) return false;
    if (typeof languageApi()?.setLang !== 'function') {
      if (transferStatus) transferStatus.textContent = '语言工具尚未就绪，请刷新面板后重新预览；偏好尚未应用。';
      return false;
    }
    const initiator = applyButton, mountedRoot = root, wasFocused = !!initiator && document.activeElement === initiator;
    setTheme(value.preferences.theme);
    setDensity(value.preferences.density);
    setMotion(value.preferences.motion);
    languageApi().setLang(value.preferences.language);
    pendingImport = null;
    transferRevision++;
    const restoreFocus = wasFocused && applyButton === initiator && root === mountedRoot && document.activeElement === initiator;
    if (applyButton) applyButton.disabled = true;
    render();
    if (transferStatus) transferStatus.textContent = '已应用本地偏好。语言与外观的保存状态请查看对应提示；未修改云端设置。';
    if (restoreFocus && applyButton === initiator && root === mountedRoot && !document.hidden && document.visibilityState !== 'hidden' && [initiator, document.body].includes(document.activeElement)) {
      const target = [transferPreview, transferInput].find(candidate => candidate?.isConnected && mountedRoot?.contains?.(candidate) && !candidate.disabled && !candidate.closest?.('[hidden], [inert]') && candidate.getClientRects?.().length);
      target?.focus?.({ preventScroll: true });
    }
    return true;
  }

  function exportSettings() {
    transferRevision++;
    pendingImport = null;
    if (applyButton) applyButton.disabled = true;
    const text = JSON.stringify(snapshot(), null, 2);
    if (transferPreview) { transferPreview.textContent = text; transferPreview.tabIndex = 0; }
    if (transferStatus) transferStatus.textContent = '已生成本地偏好 JSON，可复制保存。不包含账号、节点、凭证、保存视图或云端设置。';
    return text;
  }

  async function copySettings() {
    const text = exportSettings(), revision = transferRevision;
    try {
      if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(text) === false) throw new Error('copy_failed');
      if (revision === transferRevision && transferStatus) transferStatus.textContent = '偏好 JSON 已复制，可在另一浏览器粘贴预览后应用。';
      return true;
    } catch {
      if (revision === transferRevision && transferStatus) transferStatus.textContent = '复制未完成，请选中下方 JSON 手动复制，再保存为文本。';
      return false;
    }
  }

  function loadPreferences(changedKey = null) {
    function read(key, current, fallback, allowed) {
      if (changedKey !== null && changedKey !== key && persistenceFailures.has(key)) return current;
      try {
        const value = localStorage.getItem(key);
        persistenceFailures.delete(key);
        return allowed.includes(value) ? value : fallback;
      } catch { persistenceFailures.add(key); return current; }
    }
    theme = read(themeKey, theme, 'dark', ['dark', 'light', 'system']);
    density = read(densityKey, density, 'comfortable', ['comfortable', 'compact']);
    motion = read(motionKey, motion, 'system', ['system', 'reduce']);
    layout = read(layoutKey, layout, 'auto', ['auto', 'wide', 'focus']);
  }

  function save(key, value) {
    try { localStorage.setItem(key, value); persistenceFailures.delete(key); }
    catch { persistenceFailures.add(key); }
  }

  function render() {
    const resolvedTheme = effectiveTheme();
    document.body.classList.toggle('light', resolvedTheme === 'light');
    document.body.dataset.density = density;
    document.body.dataset.layout = layout;
    const profile = layoutProfiles[layout] || layoutProfiles.auto;
    document.body.dataset.layoutNav = profile.nav;
    document.body.dataset.layoutColumns = profile.columns;
    document.documentElement.style?.setProperty?.('--panel-max-width', profile.maxWidth || '');
    document.body.dataset.motion = motion === 'reduce' || motionQuery?.matches ? 'reduce' : 'normal';
    document.documentElement.style.colorScheme = resolvedTheme;
    for (const button of document.querySelectorAll('#btnTheme, #btnAuthTheme')) {
      if (typeof dependencies.iconHTML === 'function') button.innerHTML = dependencies.iconHTML(resolvedTheme === 'light' ? 'sun' : 'moon');
      button.setAttribute('aria-label', resolvedTheme === 'light' ? '切换为深色主题' : '切换为浅色主题');
      button.setAttribute('aria-pressed', String(resolvedTheme === 'light'));
    }
    if (themeControl) themeControl.value = theme;
    if (densityControl) densityControl.value = density;
    if (languageControl) languageControl.value = language();
    if (motionControl) motionControl.value = motion;
    if (layoutControl) layoutControl.value = layout;
    if (layoutStatus) layoutStatus.textContent = '布局模式：' + ({ auto: '自适应', wide: '宽屏', focus: '专注' }[layout] || '自适应') + '。仅保存在当前浏览器。';
    if (status) status.textContent = !persistenceFailures.size
      ? '外观偏好保存在当前浏览器，对所有页面生效。' + (theme === 'system' ? ' 主题跟随系统，当前为' + (resolvedTheme === 'light' ? '浅色。' : '深色。') : '')
      : '当前浏览器无法保存偏好；本次页面内仍可使用，刷新后可能恢复默认。';
  }

  function setTheme(value) {
    if (!['dark', 'light', 'system'].includes(value)) return false;
    theme = value;
    save(themeKey, value);
    render();
    return true;
  }

  function setDensity(value) {
    if (!['comfortable', 'compact'].includes(value)) return false;
    density = value;
    save(densityKey, value);
    render();
    return true;
  }

  function setMotion(value) {
    if (!['system', 'reduce'].includes(value)) return false;
    motion = value;
    save(motionKey, value);
    render();
    return true;
  }
  function setLayout(value) {
    if (!['auto', 'wide', 'focus'].includes(value)) return false;
    layout = value; save(layoutKey, value); render(); return true;
  }

  function cycleLayout(step = 1) {
    const values = Object.keys(layoutProfiles);
    const index = Math.max(0, values.indexOf(layout));
    return setLayout(values[(index + step + values.length) % values.length]);
  }

  function resetPreferences() {
    setTheme('dark'); setDensity('comfortable'); setMotion('system'); setLayout('auto');
    try { languageApi()?.setLang?.('zh-CN'); } catch {}
    render();
    if (status && !persistenceFailures.size) status.textContent = '已恢复本浏览器默认外观偏好。';
    return true;
  }

  function mount(parent) {
    if (!parent) return null;
    if (root) root.remove();
    root = document.createElement('section');
    root.className = 'panel-preferences';
    root.setAttribute('aria-labelledby', 'panelPreferencesTitle');
    const title = document.createElement('h3');
    title.id = 'panelPreferencesTitle';
    title.textContent = '面板偏好中心';
    root.appendChild(title);
    const fields = document.createElement('div');
    fields.className = 'panel-preferences-fields';
    function control(labelText, options, change) {
      const label = document.createElement('label');
      const caption = document.createElement('span');
      caption.textContent = labelText;
      const select = document.createElement('select');
      select.className = 'input';
      for (const [value, text] of options) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      select.addEventListener('change', () => change(select.value));
      label.append(caption, select);
      fields.appendChild(label);
      return select;
    }
    themeControl = control('主题', [['dark', '深色'], ['light', '浅色'], ['system', '跟随系统']], setTheme);
    densityControl = control('节点列表密度', [['comfortable', '舒适'], ['compact', '紧凑']], setDensity);
    languageControl = control('界面语言', [['zh-CN', '简体中文'], ['en', 'English']], value => {
      if (languages.includes(value)) languageApi()?.setLang?.(value);
      render();
    });
    motionControl = control('动态效果', [['system', '跟随系统'], ['reduce', '始终减少动态效果']], setMotion);
    layoutControl = control('布局模式', [['auto', '自适应'], ['wide', '宽屏'], ['focus', '专注']], setLayout);
    status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    layoutStatus = document.createElement('p'); layoutStatus.setAttribute('role', 'status'); layoutStatus.setAttribute('aria-live', 'polite');
    status.appendChild(layoutStatus);
    root.append(fields, status);
    const tools = document.createElement('div');
    tools.className = 'panel-preferences-transfer';
    const note = document.createElement('p');
    note.textContent = '仅迁移本浏览器外观偏好，不导入云端设置、账号、节点或凭证。粘贴 JSON 后先预览，再确认覆盖。';
    const inputLabel = document.createElement('label');
    const caption = document.createElement('span'); caption.textContent = '待导入的偏好 JSON（最多 4096 字符）';
    transferInput = document.createElement('textarea'); transferInput.className = 'input'; transferInput.maxLength = 4096; transferInput.rows = 5;
    transferInput.spellcheck = false;
    transferInput.addEventListener('input', () => {
      transferRevision++; pendingImport = null; applyButton.disabled = true; transferPreview.textContent = ''; transferPreview.tabIndex = -1;
      transferStatus.textContent = '内容已修改，请重新预览后应用。';
    });
    inputLabel.append(caption, transferInput);
    const actions = document.createElement('div'); actions.className = 'panel-preferences-actions';
    const action = (label, callback) => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost'; button.textContent = label;
      button.addEventListener('click', callback); actions.appendChild(button); return button;
    };
    action('预览导入', () => previewImport(transferInput.value));
    applyButton = action('确认应用预览', applyImport); applyButton.disabled = true;
    action('导出偏好 JSON', exportSettings);
    action('复制偏好 JSON', copySettings);
    action('预览恢复默认', () => previewImport(JSON.stringify({ version: 2, preferences: { theme: 'dark', density: 'comfortable', language: 'zh-CN', motion: 'system' } })));
    action('立即恢复默认', resetPreferences);
    transferStatus = document.createElement('p'); transferStatus.setAttribute('role', 'status'); transferStatus.setAttribute('aria-live', 'polite');
    transferPreview = document.createElement('pre'); transferPreview.tabIndex = -1; transferPreview.setAttribute('aria-label', '偏好导入或导出 JSON 预览');
    tools.append(note, inputLabel, actions, transferStatus, transferPreview); root.appendChild(tools);
    pendingImport = null; transferRevision++;
    parent.appendChild(root);
    render();
    return root;
  }

  loadPreferences();
  for (const query of [darkQuery, motionQuery]) {
    if (typeof query?.addEventListener === 'function') query.addEventListener('change', render);
    else if (typeof query?.addListener === 'function') query.addListener(render);
  }
  window.addEventListener('storage', event => {
    if (event.key !== null && ![themeKey, densityKey, motionKey, layoutKey].includes(event.key)) return;
    loadPreferences(event.key);
    render();
  });
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'l') return;
    if (event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    if (dependencies.authorized?.() !== true) return;
    event.preventDefault(); cycleLayout();
    if (status && !persistenceFailures.size) status.textContent = '已切换布局模式；可在偏好中心查看当前值。';
  });
  window.SubHubPanelPreferences = Object.freeze({
    bind(value) { dependencies = value || {}; render(); },
    applyTheme: render,
    toggleTheme: () => setTheme(effectiveTheme() === 'light' ? 'dark' : 'light'),
    setTheme, setDensity, setMotion, setLayout, cycleLayout, resetPreferences, getLayout: () => layout, getEffectiveTheme: effectiveTheme, mount, snapshot, normalize, previewImport, applyImport, exportSettings, copySettings,
  });
  render();
})();
