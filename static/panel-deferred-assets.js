'use strict';

(() => {
  const definitions = Object.freeze({
    panelSession: { script: 'panel-session' },
    userWorkspace: { mount: '', button: '', label: '个人工作区', script: 'user-workspace', style: 'user-workspace' },
    authRecovery: { script: 'auth-recovery', style: 'auth-recovery' },
    personalDownload: { mount: '', button: '', label: '个人订阅下载', script: 'personal-download', style: 'user-workspace' },
    healthAnalytics: { mount: '', button: '', label: '节点健康分析', script: 'health-analytics', style: 'health-analytics' },
    sourceCards: { script: 'source-cards', style: 'source-cards', failureStatus: 'sourceCardsLoadStatus', retryButton: 'retrySourceCards', successFocus: 'subSourceList', retryingStatus: '正在重试加载订阅源卡片增强…', successStatus: '订阅源卡片增强已加载。', failureStatusText: '订阅源卡片增强加载失败；订阅源列表仍可使用，可在此重试。' },
    importTemplates: { script: 'import-templates', style: 'import-templates', failureStatus: 'importTemplatesLoadStatus', retryButton: 'retryImportTemplates', successFocus: 'importTemplatesSummary', retryingStatus: '正在重试加载导入模板库…', successStatus: '导入模板库已加载；可展开使用。', failureStatusText: '导入模板库加载失败；可在此重试，未发出 API 请求。' },
    settingsBrowser: { script: 'settings-browser', style: 'settings-browser', failureStatus: 'settingsBrowserLoadStatus', retryButton: 'retrySettingsBrowser', successFocus: 'settingsSearch', retryingStatus: '正在重试加载设置搜索与分组…', successStatus: '设置搜索与分组已加载。', failureStatusText: '设置搜索与分组加载失败；全部设置仍可使用，可在此重试。' },
    nodeBatchEdit: { mount: 'nodeBatchEditMount', button: 'nodeBatchEditLoad', label: '批量编辑节点', script: 'node-batch-edit', style: 'node-batch-edit' },
    panelLayout: { mount: 'panelLayoutMount', button: 'panelLayoutLoad', label: '加载布局设置', script: 'panel-layout', style: 'panel-layout' },
    sharePage: { mount: 'panelSharePageMount', button: 'panelSharePageLoad', label: '订阅分享页二期', script: 'panel-share-page-v2', style: 'panel-share-page-v2' },
    panelKeyboardMacros: { mount: 'panelKeyboardMacrosMount', button: 'panelKeyboardMacrosLoad', label: '打开导航宏', script: 'panel-keyboard-macros', style: 'panel-keyboard-macros' },
    dashboardV2: { mount: 'panelDashboardV2Mount', button: 'panelDashboardV2Load', label: '查看仪表盘二期', script: 'panel-dashboard-v2', style: 'panel-dashboard-v2' },
    nodeCompareV2: { mount: 'nodeCompareV2Mount', button: 'nodeCompareV2Load', label: '加载对比二期', script: 'node-compare-v2', style: 'node-compare-v2' },
    shortcutsV2: { mount: 'panelShortcutsV2Mount', button: 'panelShortcutsV2Load', label: '快捷键参考与练习', script: 'panel-shortcuts-v2', style: 'panel-shortcuts-v2' },
    subTemplates: { mount: 'panelSubTemplatesMount', button: 'panelSubTemplatesLoad', label: '打开订阅模板库', script: 'panel-sub-templates', style: 'panel-sub-templates' },
    performanceBudget: { mount: 'panelPerformanceBudgetMount', button: 'panelPerformanceBudgetLoad', label: '查看本地性能预算', script: 'panel-performance-budget', style: 'panel-performance-budget' },
    subCalendar: { mount: 'panelSubCalendarMount', button: 'panelSubCalendarLoad', label: '查看订阅事件日历', script: 'panel-sub-calendar', style: 'panel-sub-calendar' },
    batchExport: { mount: 'panelBatchExportMount', button: 'panelBatchExportLoad', label: '打开批量导出向导', script: 'panel-batch-export', style: 'panel-batch-export' },
    themeEditor: { mount: 'panelThemeEditorMount', button: 'panelThemeEditorLoad', label: '编辑本地主题', script: 'panel-theme-editor', style: 'panel-theme-editor' },
    nodeMap: { mount: 'panelNodeMapMount', button: 'panelNodeMapLoad', label: '查看节点标签地图', script: 'panel-node-map', style: 'panel-node-map' },
    subHealth: { mount: 'panelSubHealthMount', button: 'panelSubHealthLoad', label: '查看订阅证据评分卡', script: 'panel-sub-health', style: 'panel-sub-health' },
    nodeTags: { mount: 'panelNodeTagsMount', button: 'panelNodeTagsLoad', label: '编辑本地节点标签', script: 'panel-node-tags', style: 'panel-node-tags' },
    pwa: { mount: 'panelPwaMount', button: 'panelPwaLoad', label: '配置安全离线说明', script: 'panel-pwa', style: 'panel-pwa' },
    observations: { mount: 'panelObservationsMount', button: 'panelObservationsLoad', label: '按需加载运维观察', script: 'panel-observations', style: 'panel-observations' },
    signedLinks: { mount: 'signedLinksMount', button: 'signedLinksLoad', label: '按需加载签名链接管理', script: 'signed-links', style: 'signed-links' },
    healthAlertRules: { mount: 'healthAlertRulesMount', button: 'healthAlertRulesLoad', label: '按需加载健康告警规则', script: 'health-alert-rules', style: 'health-alert-rules' },
    sourceSyncStatus: { mount: 'sourceSyncStatusMount', button: 'sourceSyncStatusLoad', label: '加载云端同步状态', script: 'source-sync-status', style: 'source-sync-status' },
    sourceSlaPreview: { script: 'panel-source-sla', style: 'panel-source-sla' },
    healthTrends: { mount: 'healthTrendsMount', button: 'healthTrendsLoad', label: '加载保留健康趋势', script: 'health-trends-api', style: 'health-trends-api' },
    regions: { mount: 'panelRegionsMount', button: 'panelRegionsLoad', label: '查看地区分布', script: 'panel-regions', style: 'panel-regions' },
    weeklyReport: { mount: 'panelWeeklyReportMount', button: 'panelWeeklyReportLoad', label: '生成本地健康周报', script: 'panel-weekly-report', style: 'panel-weekly-report' },
    dataWizard: { mount: 'panelDataWizardMount', button: 'panelDataWizardLoad', label: '打开数据导入导出向导', script: 'panel-data-wizard', style: 'panel-data-wizard' },
    healthCalendar: { mount: 'panelHealthCalendarMount', button: 'panelHealthCalendarLoad', label: '查看健康日历', script: 'panel-health-calendar', style: 'panel-health-calendar' },
    subscriptionTraffic: { mount: 'panelSubscriptionTrafficMount', button: 'panelSubscriptionTrafficLoad', label: '查看订阅流量图表', script: 'panel-subscription-traffic', style: 'panel-subscription-traffic' },
    settingsBackup: { mount: 'panelSettingsBackupMount', button: 'panelSettingsBackupLoad', label: '打开设置本地备份', script: 'panel-settings-backup', style: 'panel-settings-backup' },
    nodeFavorites: { mount: 'nodeFavoritesMount', button: 'nodeFavoritesLoad', label: '打开节点收藏夹', script: 'node-favorites', style: 'node-favorites' },
    nodeSavedViews: { script: 'node-saved-views', failureStatus: 'savedNodeViewStatus', retryButton: 'retrySavedNodeViews', successFocus: 'savedNodeViews' },
    subscriptionTools: { mount: '', button: '', label: '订阅来源工具', script: 'subscription-tools', style: 'subscription-tools' },
    onboardingStats: { mount: '', button: '', label: '首次使用引导统计', script: 'panel-onboarding-stats', style: 'panel-onboarding-stats' },
    syncTimeline: { mount: 'panelSyncTimelineMount', button: 'panelSyncTimelineLoad', label: '查看同步日志时间线', script: 'panel-sync-timeline', style: 'panel-sync-timeline' },
    chartPng: { mount: 'panelChartPngMount', button: 'panelChartPngLoad', label: '导出图表 PNG', script: 'panel-chart-png', style: 'panel-chart-png' },
    batchSpeed: { mount: 'panelBatchSpeedMount', button: 'panelBatchSpeedLoad', label: '预览批量测速', script: 'panel-batch-speed', style: 'panel-batch-speed' },
    shareCard: { mount: 'panelShareCardMount', button: 'panelShareCardLoad', label: '生成订阅分享摘要', script: 'panel-share-card', style: 'panel-share-card' },
    offlinePanel: { mount: 'panelOfflineMount', button: 'panelOfflineLoad', label: '加载离线参考状态', script: 'panel-offline', style: 'panel-offline' },
  });
  const records = new Map();

  function setFeedback(record, message) {
    if (record.status) record.status.textContent = message;
  }

  function loadStyle(record) {
    if (record.styleLoaded) return Promise.resolve();
    if (record.styleRequest) return record.styleRequest;
    let timeout = null, request;
    request = new Promise((resolve, reject) => {
      const existing = document.querySelector('link[data-panel-deferred-asset="' + record.name + '"]');
      if (existing?.dataset.loaded === 'true') {
        record.styleLoaded = true;
        resolve();
        return;
      }
      const link = existing || document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/' + record.definition.style + '.css';
      link.dataset.panelDeferredAsset = record.name;
      link.onload = () => {
        if (record.styleRequest !== request) return;
        if (timeout !== null) clearTimeout(timeout);
        link.dataset.loaded = 'true';
        record.styleLoaded = true;
        record.styleRequest = null;
        resolve();
      };
      link.onerror = () => {
        if (record.styleRequest !== request) return;
        if (timeout !== null) clearTimeout(timeout);
        link.remove();
        record.styleRequest = null;
        reject(new Error('style_unavailable'));
      };
      if (!existing) document.head.appendChild(link);
      if (record.name === 'userWorkspace' && typeof setTimeout === 'function') {
        timeout = setTimeout(() => {
          if (record.styleRequest !== request) return;
          link.remove();
          record.styleRequest = null;
          reject(new Error('style_timeout'));
        }, 5000);
      }
    });
    record.styleRequest = request;
    return request;
  }

  function loadScript(record) {
    if (record.scriptLoaded) return Promise.resolve();
    if (record.scriptRequest) return record.scriptRequest;
    let timeout = null, request;
    request = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/' + record.definition.script + '.js';
      script.async = true;
      script.dataset.panelDeferredAsset = record.name;
      script.onload = () => {
        if (record.scriptRequest !== request) return;
        if (timeout !== null) clearTimeout(timeout);
        if (record.name === 'panelSession' && !window.SubHubSessionBoundary ||
            record.name === 'userWorkspace' && typeof window.SubHubUserWorkspace?.bind !== 'function' ||
            record.name === 'userWorkspace' && typeof window.SubHubUserWorkspace?.load !== 'function') {
          script.remove();
          record.scriptRequest = null;
          reject(new Error('script_unavailable'));
          return;
        }
        record.scriptLoaded = true;
        record.scriptRequest = null;
        resolve();
      };
      script.onerror = () => {
        if (record.scriptRequest !== request) return;
        if (timeout !== null) clearTimeout(timeout);
        script.remove();
        record.scriptRequest = null;
        reject(new Error('script_unavailable'));
      };
      document.head.appendChild(script);
      if ((record.name === 'panelSession' || record.name === 'userWorkspace') && typeof setTimeout === 'function') {
        timeout = setTimeout(() => {
          if (record.scriptRequest !== request) return;
          script.remove();
          record.scriptRequest = null;
          reject(new Error('script_timeout'));
        }, 5000);
      }
    });
    record.scriptRequest = request;
    return request;
  }

  async function ensure(name) {
    const record = records.get(name);
    if (!record) return false;
    if (record.guard.authorized?.() === false) return false;
    if (record.loaded) return true;
    if (record.request) return record.request;
    const button = record.button;
    if (!button || !record.parent || typeof record.mount !== 'function') return false;
    record.failed = false;
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
    const transferFocus = document.activeElement === button;
    const owner = record.guard.epoch?.();
    const generation = record.generation || 0;
    const current = () => record.generation === generation && record.guard.authorized?.() !== false && record.guard.epoch?.() === owner;
    setFeedback(record, '正在按需加载；尚未发出 API 请求。');
    const request = (async () => {
      try {
        await loadStyle(record);
        await loadScript(record);
        if (record.generation !== generation || !record.parent.isConnected) return false;
        if (!current()) {
          button.disabled = false;
          button.setAttribute('aria-disabled', 'false');
          button.setAttribute('aria-busy', 'false');
          setFeedback(record, '会话已变化，请在登录后重新点击加载。');
          return false;
        }
        const focusRemains = transferFocus && document.activeElement === button;
        button.remove();
        record.status?.remove();
        record.mount(record.parent);
        if (focusRemains) {
          const visible = element => element && !element.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
            (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0);
          if (visible(record.parent)) {
            const control = [...(record.parent.querySelectorAll?.('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') || [])].find(visible);
            const target = control || record.parent.querySelector?.('h1, h2, h3') || record.parent;
            if (!control) target.setAttribute('tabindex', '-1');
            target.focus?.({ preventScroll: true });
          }
        }
        record.loaded = true;
        return true;
      } catch {
        if (!current()) return false;
        record.failed = true;
        if (!button.isConnected && record.parent.isConnected) record.parent.appendChild(button);
        if (record.status && !record.status.isConnected && record.parent.isConnected) record.parent.appendChild(record.status);
        button.disabled = false;
        button.setAttribute('aria-disabled', 'false');
        button.setAttribute('aria-busy', 'false');
        button.textContent = record.definition.label + '（重试）';
        setFeedback(record, '加载失败；检查网络后可手动重试。不会自动重试，也没有发出 API 请求。');
        return false;
      } finally {
        if (record.request === request) record.request = null;
      }
    })();
    record.request = request;
    return request;
  }

  function register(name, mount, guard = {}) {
    const definition = definitions[name];
    if (!definition || typeof mount !== 'function' || records.has(name)) return false;
    const button = document.getElementById(definition.button);
    const parent = document.getElementById(definition.mount);
    if (!button || !parent) return false;
    const status = document.getElementById(definition.button + 'Status');
    const record = { name, definition, button, parent, status, statusText: status?.textContent || '', mount, guard,
      loaded: false, failed: false, generation: 0, request: null, styleLoaded: false, styleRequest: null, scriptLoaded: false, scriptRequest: null };
    records.set(name, record);
    button.addEventListener('click', () => { void ensure(name); });
    return true;
  }

  function snapshot() {
    const counts = { registered: records.size, loaded: 0, loading: 0, failed: 0 };
    for (const record of records.values()) {
      if (record.loaded) counts.loaded++;
      else if (record.request) counts.loading++;
      else if (record.failed) counts.failed++;
    }
    return Object.freeze(counts);
  }

  async function loadAsset(name) {
    const definition = definitions[name];
    if (!definition) return false;
    let record = records.get(name);
    if (!record) {
      const status = definition.failureStatus && document.getElementById(definition.failureStatus);
      record = { name, definition, status, statusText: status?.textContent || '', guard: {}, loaded: false, generation: 0, styleLoaded: false, scriptLoaded: false };
      records.set(name, record);
    }
    if (record.loaded) return true;
    const generation = record.generation;
    try {
      if (record.definition.style) await loadStyle(record);
      await loadScript(record);
      if (record.generation !== generation || name === 'panelSession' && !window.SubHubSessionBoundary) return false;
      record.loaded = true;
      return true;
    } catch {
      return false;
    }
  }

  function reset() {
    for (const record of records.values()) {
      setFeedback(record, record.statusText);
      if (!record.definition.retryButton && (!record.button || record.loaded)) continue;
      record.generation++;
      record.loaded = record.failed = false;
      record.request = null;
      const { button, parent, status } = record;
      const retryButton = record.definition.retryButton && document.getElementById(record.definition.retryButton);
      if (retryButton) {
        retryButton.hidden = true;
        retryButton.disabled = false;
        retryButton.removeAttribute('aria-busy');
      }
      if (!button || !parent || parent.isConnected === false) continue;
      button.disabled = false;
      button.removeAttribute('aria-disabled');
      button.removeAttribute('aria-busy');
      if (!button.isConnected) parent.appendChild(button);
      if (status && !status.isConnected) parent.appendChild(status);
    }
  }

  async function loadPageModule(name, ready, restoreFocus = false) {
    const definition = definitions[name];
    const existing = records.get(name);
    const generation = existing?.generation || 0;
    const showFailure = () => {
      if (definition.failureStatus) {
        const status = document.getElementById(definition.failureStatus);
        const button = definition.retryButton && document.getElementById(definition.retryButton);
        if (status) status.textContent = definition.failureStatusText || '筛选视图加载失败；可在此重试，未发出 API 请求。';
        if (button) button.hidden = false;
      }
    };
    if (existing?.failed) {
      showFailure();
      return false;
    }
    const loaded = await loadAsset(name);
    const record = records.get(name);
    if (record?.generation !== generation) return false;
    if (loaded) {
      if (record) record.failed = false;
      const button = definition.retryButton && document.getElementById(definition.retryButton);
      const active = document.activeElement;
      const focusReleased = !active || active === document.body || active === document.documentElement;
      const focusTarget = button && (active === button || (restoreFocus && focusReleased)) && definition.successFocus
        ? document.getElementById(definition.successFocus) : null;
      if (button) button.hidden = true;
      const status = definition.failureStatus && document.getElementById(definition.failureStatus);
      if (status) status.textContent = definition.successStatus || '筛选视图已加载。';
      ready(name);
      focusTarget?.focus?.({ preventScroll: true });
      return true;
    }
    if (record) record.failed = true;
    showFailure();
    return false;
  }

  async function loadPage(page, ready) {
    const modules = page === 'nodes' ? ['nodeSavedViews'] : page === 'import' ? ['importTemplates', 'sourceCards'] : page === 'settings' ? ['settingsBrowser'] : [];
    for (const name of modules) {
      const definition = definitions[name];
      if (!definition.retryButton) continue;
      const button = document.getElementById(definition.retryButton);
      if (!button) continue;
      button.onclick = () => {
        if (button.disabled || button.hidden) return;
        const restoreFocus = document.activeElement === button;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        const status = document.getElementById(definition.failureStatus);
        if (status) status.textContent = definition.retryingStatus || '正在重试加载保存视图…';
        const record = records.get(name);
        const generation = record?.generation || 0;
        if (record) record.failed = false;
        return loadPageModule(name, ready, restoreFocus).finally(() => {
          if (records.get(name)?.generation !== generation) return;
          button.disabled = false;
          button.removeAttribute('aria-busy');
        });
      };
    }
    await Promise.all(modules.map(name => loadPageModule(name, ready)));
  }

  window.SubHubPanelDeferredAssets = Object.freeze({ register, ensure, loadAsset, loadPage, reset, snapshot, names: Object.freeze(Object.keys(definitions)) });
})();
