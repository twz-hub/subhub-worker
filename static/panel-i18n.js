'use strict';

(() => {
  const dict = Object.freeze({
    'zh-CN': Object.freeze({
      'nav.label': '主导航', 'nav.overview': '总览', 'nav.nodes': '节点管理', 'nav.import': '导入', 'nav.subscription': '订阅', 'nav.settings': '设置', 'nav.mine': '我的订阅',
      'overview.total': '节点总数', 'overview.alive': '存活', 'overview.dead': '失效', 'overview.unknown': '未检测', 'overview.countries': '地区', 'overview.tokens': '订阅密钥',
      'overview.loading': '正在读取运行状态…', 'overview.count': '当前列表 {count} 个节点',
      'nodes.title': '节点工作区', 'nodes.search': '搜索节点', 'nodes.searchPlaceholder': '名称、地址、地区或分组',
      'nodes.region': '地区或分组', 'nodes.protocol': '协议', 'nodes.source': '来源', 'nodes.quality': '质量等级', 'nodes.status': '检测状态', 'nodes.sort': '排序',
      'nodes.qualityReason': '评分依据', 'nodes.allQualityReasons': '全部评分依据',
      'nodes.reasonCount': '{label} · {count}',
      'nodes.all': '全部', 'nodes.allRegions': '不限地区或分组', 'nodes.allProtocols': '全部协议', 'nodes.allSources': '全部来源', 'nodes.allQuality': '全部质量等级',
      'nodes.reset': '清除筛选', 'nodes.refresh': '刷新', 'nodes.testVisible': '测活当前列表', 'nodes.selectAll': '全选当前结果',
      'nodes.testSelected': '测活所选', 'nodes.exportSelected': '导出所选清单', 'nodes.deleteSelected': '删除所选', 'nodes.clearSelection': '清除选择',
      'nodes.pinSelected': '置顶所选', 'nodes.groupSelected': '批量分组', 'nodes.enableSelected': '启用所选', 'nodes.disableSelected': '禁用所选',
      'nodes.selectedCount': '已选 {count} 个节点', 'nodes.details': '查看节点详情：{name}',
      'quality.excellent': '优秀', 'quality.good': '良好', 'quality.fair': '一般', 'quality.poor': '较差', 'quality.unknown': '待评估',
      'sort.default': '默认排序', 'sort.quality': '质量评分优先', 'sort.latency': '延迟优先', 'sort.name': '名称 A-Z',
      'subscription.title': '订阅与导出', 'subscription.sources': '已保存的订阅源', 'subscription.copy': '复制链接', 'subscription.download': '下载配置',
      'settings.title': '设置', 'settings.appearance': '外观与列表密度', 'settings.theme': '主题', 'settings.density': '节点列表密度',
      'settings.dark': '深色', 'settings.light': '浅色', 'settings.compact': '紧凑', 'settings.comfortable': '舒适',
      'empty.nodes': '还没有节点', 'empty.filtered': '没有符合筛选条件的节点', 'empty.sources': '暂无已保存的订阅源',
      'empty.import': '去导入', 'empty.adjust': '清除筛选可返回完整列表。', 'empty.sample': '预览示例数据',
      'shortcuts.title': '键盘快捷键', 'shortcuts.trigger': '快捷键 ?', 'shortcuts.close': '关闭帮助',
      'shortcuts.help': '节点工作区：/ 聚焦搜索；↑ / ↓ 或 j / k 移动到已渲染节点；x 切换当前节点选择；a 全选或取消已渲染节点（不包含尚未展开的节点）。? 显示帮助；Esc 关闭帮助。输入框与其他弹窗内暂停快捷键。快捷键不会删除、测活或提交变更。',
      'language.title': '界面语言', 'language.label': '语言', 'language.saved': '语言偏好保存在当前浏览器。',
      'language.unsaved': '当前浏览器无法保存语言偏好；本次页面内仍可切换，刷新后可能恢复中文。',
    }),
    en: Object.freeze({
      'nav.label': 'Main navigation', 'nav.overview': 'Overview', 'nav.nodes': 'Nodes', 'nav.import': 'Import', 'nav.subscription': 'Subscriptions', 'nav.settings': 'Settings', 'nav.mine': 'My subscription',
      'overview.total': 'Total nodes', 'overview.alive': 'Alive', 'overview.dead': 'Unavailable', 'overview.unknown': 'Untested', 'overview.countries': 'Regions', 'overview.tokens': 'Subscription keys',
      'overview.loading': 'Loading runtime status…', 'overview.count': '{count} nodes in the current list',
      'nodes.title': 'Node workspace', 'nodes.search': 'Search nodes', 'nodes.searchPlaceholder': 'Name, address, region or group',
      'nodes.region': 'Region or group', 'nodes.protocol': 'Protocol', 'nodes.source': 'Source', 'nodes.quality': 'Quality grade', 'nodes.status': 'Probe status', 'nodes.sort': 'Sort',
      'nodes.qualityReason': 'Scoring evidence', 'nodes.allQualityReasons': 'All scoring evidence',
      'nodes.reasonCount': '{label} · {count}',
      'nodes.all': 'All', 'nodes.allRegions': 'All regions or groups', 'nodes.allProtocols': 'All protocols', 'nodes.allSources': 'All sources', 'nodes.allQuality': 'All quality grades',
      'nodes.reset': 'Clear filters', 'nodes.refresh': 'Refresh', 'nodes.testVisible': 'Probe current list', 'nodes.selectAll': 'Select current results',
      'nodes.testSelected': 'Probe selected', 'nodes.exportSelected': 'Export selected inventory', 'nodes.deleteSelected': 'Delete selected', 'nodes.clearSelection': 'Clear selection',
      'nodes.pinSelected': 'Pin selected', 'nodes.groupSelected': 'Set group', 'nodes.enableSelected': 'Enable selected', 'nodes.disableSelected': 'Disable selected',
      'nodes.selectedCount': '{count} nodes selected', 'nodes.details': 'View node details: {name}',
      'quality.excellent': 'Excellent', 'quality.good': 'Good', 'quality.fair': 'Fair', 'quality.poor': 'Poor', 'quality.unknown': 'Unrated',
      'sort.default': 'Default order', 'sort.quality': 'Quality first', 'sort.latency': 'Latency first', 'sort.name': 'Name A–Z',
      'subscription.title': 'Subscriptions and export', 'subscription.sources': 'Saved subscription sources', 'subscription.copy': 'Copy link', 'subscription.download': 'Download configuration',
      'settings.title': 'Settings', 'settings.appearance': 'Appearance and list density', 'settings.theme': 'Theme', 'settings.density': 'Node list density',
      'settings.dark': 'Dark', 'settings.light': 'Light', 'settings.compact': 'Compact', 'settings.comfortable': 'Comfortable',
      'empty.nodes': 'No nodes yet', 'empty.filtered': 'No nodes match these filters', 'empty.sources': 'No saved subscription sources',
      'empty.import': 'Import nodes', 'empty.adjust': 'Clear filters to return to the full list.', 'empty.sample': 'Preview sample data',
      'shortcuts.title': 'Keyboard shortcuts', 'shortcuts.trigger': 'Shortcuts ?', 'shortcuts.close': 'Close help',
      'shortcuts.help': 'Node workspace: / focuses search; ↑ / ↓ or j / k moves between rendered nodes; x toggles the current selection; a selects or clears rendered nodes (excluding rows not yet expanded). ? opens help; Esc closes it. Shortcuts pause in editable fields and other dialogs. Shortcuts never delete, probe or submit changes.',
      'language.title': 'Interface language', 'language.label': 'Language', 'language.saved': 'Language preference is saved in this browser.',
      'language.unsaved': 'This browser cannot save the language preference. You can still switch for this page; reloading may restore Chinese.',
    }),
  });
  let language = 'zh-CN';
  let persisted = true;
  let dependencies = {};
  let mounted = null;
  const allowedAttributes = new Set(['aria-label', 'aria-description', 'title', 'placeholder', 'alt']);
  const selectors = {
    '#countryFilter option[value=""]': 'nodes.allRegions', '#protocolFilter option[value=""]': 'nodes.allProtocols',
    '#sourceFilter option[value=""]': 'nodes.allSources', '#qualityFilter option[value=""]': 'nodes.allQuality',
    '#qualityReasonFilter option[value=""]': 'nodes.allQualityReasons',
    '#qualityFilter option[value="excellent"]': 'quality.excellent', '#qualityFilter option[value="good"]': 'quality.good',
    '#qualityFilter option[value="fair"]': 'quality.fair', '#qualityFilter option[value="poor"]': 'quality.poor',
    '#qualityFilter option[value="unknown"]': 'quality.unknown', '#sortMode option[value="default"]': 'sort.default',
    '#sortMode option[value="quality"]': 'sort.quality', '#sortMode option[value="latency"]': 'sort.latency',
    '#sortMode option[value="name"]': 'sort.name', '#page-settings > .page-head h2': 'settings.title',
    '#page-sub > .page-head h2': 'subscription.title',
  };

  function read() {
    try { const value = localStorage.getItem('subhub_lang'); return Object.hasOwn(dict, value) ? value : 'zh-CN'; }
    catch { persisted = false; return language; }
  }

  function t(key, parameters = {}, fallback) {
    const text = Object.hasOwn(dict[language], key) ? dict[language][key]
      : Object.hasOwn(dict['zh-CN'], key) ? dict['zh-CN'][key] : typeof fallback === 'string' ? fallback : String(key ?? '');
    return text.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (match, name) => parameters && Object.hasOwn(parameters, name) && ['string', 'number'].includes(typeof parameters[name]) ? String(parameters[name]) : match);
  }

  function apply(root = document) {
    if (!root) return;
    window.SubHubBusinessCopy?.apply(root, language);
    for (const [selector, key] of Object.entries(selectors)) {
      for (const node of root.querySelectorAll?.(selector) || []) node.textContent = t(key);
    }
    const nodes = Array.from(root.querySelectorAll?.('[data-i18n], [data-i18n-attr]') || []);
    if (root.matches?.('[data-i18n], [data-i18n-attr]')) nodes.unshift(root);
    for (const node of nodes) {
      const key = node.getAttribute('data-i18n');
      if (key && Object.hasOwn(dict['zh-CN'], key)) node.textContent = t(key);
      const attributes = node.getAttribute('data-i18n-attr') || '';
      for (const declaration of attributes.split(';').slice(0, 8)) {
        const separator = declaration.indexOf(':');
        if (separator < 0) continue;
        const attribute = declaration.slice(0, separator).trim(), attributeKey = declaration.slice(separator + 1).trim();
        if (allowedAttributes.has(attribute) && Object.hasOwn(dict['zh-CN'], attributeKey)) node.setAttribute(attribute, t(attributeKey));
      }
    }
  }

  function render() {
    document.documentElement.lang = language;
    apply(document);
    if (mounted) {
      mounted.select.value = language;
      mounted.status.textContent = t(persisted ? 'language.saved' : 'language.unsaved');
    }
  }

  function setLang(value) {
    if (!Object.hasOwn(dict, value)) return false;
    language = value;
    try { localStorage.setItem('subhub_lang', language); persisted = true; } catch { persisted = false; }
    render();
    dependencies.onChange?.(language);
    return true;
  }

  function mount(parent) {
    if (!parent) return null;
    mounted?.root.remove();
    const root = document.createElement('section'); root.className = 'panel-language';
    const heading = document.createElement('h3'); heading.setAttribute('data-i18n', 'language.title'); heading.textContent = t('language.title');
    const label = document.createElement('label'), caption = document.createElement('span'); caption.setAttribute('data-i18n', 'language.label'); caption.textContent = t('language.label');
    const select = document.createElement('select'); select.className = 'input';
    for (const [value, text] of [['zh-CN', '简体中文'], ['en', 'English']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; select.appendChild(option);
    }
    select.addEventListener('change', () => setLang(select.value));
    const status = document.createElement('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    label.append(caption, select); root.append(heading, label, status); parent.appendChild(root); mounted = { root, select, status }; render(); return root;
  }

  language = read();
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== 'subhub_lang') return;
    language = read(); render(); dependencies.onChange?.(language);
  });
  window.SubHubI18n = Object.freeze({
    bind(value) { dependencies = value || {}; render(); }, getLang: () => language, setLang,
    toggleLang: () => setLang(language === 'zh-CN' ? 'en' : 'zh-CN'), t, apply, mount, dict,
    business: value => window.SubHubBusinessCopy?.text(value, language) ?? value,
    translateQuality: result => window.SubHubBusinessCopy?.translateQuality(result, language) ?? result,
  });
  render();
})();
