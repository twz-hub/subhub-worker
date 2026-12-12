'use strict';

(() => {
  const themeKey = 'subhub_theme';
  const densityKey = 'subhub_density';
  let theme = 'dark';
  let density = 'comfortable';
  let persisted = true;
  let root = null;
  let themeControl = null;
  let densityControl = null;
  let status = null;
  let dependencies = {};

  function read(key, fallback, allowed) {
    try {
      const value = localStorage.getItem(key);
      return allowed.includes(value) ? value : fallback;
    } catch { persisted = false; return fallback; }
  }

  function save(key, value) {
    try { localStorage.setItem(key, value); persisted = true; }
    catch { persisted = false; }
  }

  function render() {
    document.body.classList.toggle('light', theme === 'light');
    document.body.dataset.density = density;
    document.documentElement.style.colorScheme = theme;
    for (const button of document.querySelectorAll('#btnTheme, #btnAuthTheme')) {
      if (typeof dependencies.iconHTML === 'function') button.innerHTML = dependencies.iconHTML(theme === 'light' ? 'sun' : 'moon');
      button.setAttribute('aria-label', theme === 'light' ? '切换为深色主题' : '切换为浅色主题');
      button.setAttribute('aria-pressed', String(theme === 'light'));
    }
    if (themeControl) themeControl.value = theme;
    if (densityControl) densityControl.value = density;
    if (status) status.textContent = persisted
      ? '外观偏好保存在当前浏览器，对所有页面生效。'
      : '当前浏览器无法保存偏好；本次页面内仍可使用，刷新后可能恢复默认。';
  }

  function setTheme(value) {
    if (!['dark', 'light'].includes(value)) return false;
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

  function mount(parent) {
    if (!parent) return null;
    if (root) root.remove();
    root = document.createElement('section');
    root.className = 'panel-preferences';
    root.setAttribute('aria-labelledby', 'panelPreferencesTitle');
    const title = document.createElement('h3');
    title.id = 'panelPreferencesTitle';
    title.textContent = '外观与列表密度';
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
    themeControl = control('主题', [['dark', '深色'], ['light', '浅色']], setTheme);
    densityControl = control('节点列表密度', [['comfortable', '舒适'], ['compact', '紧凑']], setDensity);
    status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    root.append(fields, status);
    parent.appendChild(root);
    render();
    return root;
  }

  theme = read(themeKey, 'dark', ['dark', 'light']);
  density = read(densityKey, 'comfortable', ['comfortable', 'compact']);
  window.addEventListener('storage', event => {
    if (event.key !== null && ![themeKey, densityKey].includes(event.key)) return;
    const themeFallback = event.key === null ? 'dark' : theme;
    const densityFallback = event.key === null ? 'comfortable' : density;
    theme = read(themeKey, themeFallback, ['dark', 'light']);
    density = read(densityKey, densityFallback, ['comfortable', 'compact']);
    render();
  });
  window.SubHubPanelPreferences = Object.freeze({
    bind(value) { dependencies = value || {}; render(); },
    applyTheme: render,
    toggleTheme: () => setTheme(theme === 'light' ? 'dark' : 'light'),
    setTheme, setDensity, mount,
  });
  render();
})();
