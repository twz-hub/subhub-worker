'use strict';

(() => {
  const SAMPLE_PREVIEW = Object.freeze([
    Object.freeze({ name: '示例 · 东京节点', type: 'vless', endpoint: 'jp-demo.invalid:443', country: 'JP', status: 'alive', latency: '42 ms' }),
    Object.freeze({ name: '示例 · 新加坡节点', type: 'trojan', endpoint: 'sg-demo.invalid:443', country: 'SG', status: 'alive', latency: '68 ms' }),
    Object.freeze({ name: '示例 · 洛杉矶节点', type: 'ss', endpoint: 'us-demo.invalid:8388', country: 'US', status: 'unknown', latency: '待测活' }),
  ]);

  let dependencies = {};
  let root = null;
  let titleNode = null;
  let summaryNode = null;
  let stepsList = null;
  let actionsRow = null;
  let sampleToggle = null;
  let samplePanel = null;
  let statsDisclosure = null;
  let statsLoadStatus = null;
  let statsPanel = null;
  let statsLoading = null;
  let ownerEpoch = null;
  let sampleOpen = false;
  let activeGuide = false;
  let sessionStats = createStats();
  let generation = 0;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const authorized = () => typeof dependencies.authorized === 'function' && dependencies.authorized();
  const epoch = () => typeof dependencies.epoch === 'function' ? dependencies.epoch() : null;
  const readState = () => typeof dependencies.getState === 'function' ? (dependencies.getState() || {}) : {};
  const validCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

  function createStats() {
    return { guideStarts: 0, completions: 0, navigationClicks: 0,
      recommendations: { refresh: 0, resetFilters: 0, wizard: 0 }, trend: [] };
  }

  function resetStats() {
    sessionStats = createStats();
    statsPanel?.cancelClear();
  }

  function syncStats() {
    statsPanel?.update(sessionStats);
  }

  function recordTrend(event) {
    const trend = sessionStats.trend;
    trend.push([event, sessionStats.guideStarts, sessionStats.completions]);
    if (trend.length > 24) trend.shift();
  }

  function recordTransition(plan) {
    let event = '';
    if (plan.showSteps && !activeGuide) {
      sessionStats.guideStarts++;
      activeGuide = true;
      event = 'start';
    }
    if (plan.kind === 'ready' && activeGuide) {
      sessionStats.completions++;
      activeGuide = false;
      event = 'ready';
    }
    if (event) recordTrend(event);
    syncStats();
  }

  function classify(snapshot = {}) {
    const totalNodes = validCount(snapshot.totalNodes);
    const loadedNodes = validCount(snapshot.loadedNodes);
    const visibleNodes = validCount(snapshot.visibleNodes);
    const subsCount = validCount(snapshot.subsCount);
    const hasFilters = snapshot.hasFilters === true;
    const summaryLoaded = typeof snapshot.summaryLoaded === 'boolean' ? snapshot.summaryLoaded : totalNodes !== null;
    const nodesLoaded = typeof snapshot.nodesLoaded === 'boolean' ? snapshot.nodesLoaded : loadedNodes !== null;
    const subsLoaded = typeof snapshot.subsLoaded === 'boolean' ? snapshot.subsLoaded : subsCount !== null;

    const sourcesLoaded = subsLoaded;
    if (!summaryLoaded || !nodesLoaded || !sourcesLoaded) {
      return {
        kind: 'unloaded',
        title: '正在等待数据加载',
        summary: '当前尚未完成库存、节点列表或订阅源读取，暂不判定为空库存；请等待加载或手动刷新。',
        showSteps: false,
        allowSample: false,
        steps: [],
      };
    }

    const knownTotal = totalNodes ?? loadedNodes;
    if (knownTotal !== 0 && hasFilters && (visibleNodes === 0 || (knownTotal !== null && knownTotal > 0 && loadedNodes === 0))) {
      return {
        kind: 'empty_query',
        title: '当前筛选或查询没有匹配节点',
        summary: '节点库并非为空，只是当前搜索词或筛选条件没有命中节点。清除筛选即可返回完整列表。',
        showSteps: false,
        allowSample: false,
        steps: [],
      };
    }

    const emptyNodes = knownTotal === 0;
    const emptySubs = subsLoaded && subsCount === 0;
    if (!emptyNodes && !emptySubs) {
      return { kind: 'ready', title: '', summary: '', showSteps: false, allowSample: false, steps: [] };
    }

    if (emptyNodes && emptySubs) {
      return {
        kind: 'empty_inventory_and_sources',
        title: '首次使用引导：尚未导入节点与订阅源',
        summary: '当前库存为空。请按步骤导入节点、验证可用性，再导出客户端配置；单独粘贴或上传正文不会自动建立订阅源记录。',
        showSteps: true,
        allowSample: true,
        steps: [
          '1. 前往「导入」粘贴配置正文或选择本地文件；单独正文导入不保证生成订阅源记录。',
          '2. 导入后在「节点管理」查看质量评分并执行测活，确认可用节点。',
          '3. 在「订阅」生成订阅密钥并导出 Clash、sing-box 或 Base64 配置。',
        ],
      };
    }

    if (emptyNodes) {
      return {
        kind: 'empty_inventory',
        title: '当前没有可用节点',
        summary: '已有订阅源记录但节点库存为空。可前往导入正文或补充节点；单独正文导入不会覆盖或自动创建来源记录。',
        showSteps: true,
        allowSample: true,
        steps: [
          '1. 前往「导入」粘贴最新订阅正文或上传本地配置文件。',
          '2. 回到「节点管理」查看节点解析结果与质量评分。',
        ],
      };
    }

    return {
      kind: 'empty_sources',
      title: '尚无已保存订阅源',
      summary: '当前已有节点多来自手动正文或文件导入；单独正文导入不保证建立订阅源记录，但仍可直接管理节点并导出订阅。',
      showSteps: true,
      allowSample: false,
      steps: [
        '1. 如需从本地正文更新节点，可前往「导入 → 粘贴配置」继续导入。',
        '2. 现有节点可直接在「节点管理」筛选测活，并在「订阅」导出使用。',
      ],
    };
  }

  function navigate(page, capturedGeneration, capturedEpoch) {
    if (!authorized() || capturedEpoch !== epoch() || capturedGeneration !== generation || root?.hidden) return;
    if (typeof dependencies.goto === 'function') {
      sessionStats.navigationClicks++;
      recordTrend('nav');
      syncStats();
      dependencies.goto(page);
    }
  }

  function recommendation(kind) {
    if (kind === 'unloaded') return { action: 'refresh', label: '重新读取面板数据', note: '下一步：等待读取完成；若长时间未完成，可手动重新读取。不据此判断库存为空或服务故障。' };
    if (kind === 'empty_query') return { action: 'resetFilters', label: '清除筛选并查看节点', note: '下一步：先清除筛选，保留节点数据，无需重复导入。' };
    if (kind === 'empty_sources') return { action: 'wizard', label: '选择导出或更新方式', note: '下一步：已有节点可直接导出；无需为使用节点额外创建来源。' };
    return { action: 'wizard', label: '选择节点导入方式', note: '下一步：先选择正文或文件导入方式，检查预览后再确认导入。' };
  }

  function renderSamplePanel() {
    if (!samplePanel || !sampleToggle) return;
    samplePanel.replaceChildren();
    sampleToggle.setAttribute('aria-expanded', String(sampleOpen));
    samplePanel.hidden = !sampleOpen;
    if (!sampleOpen) return;

    const notice = el('p', 'onboarding-sample-note', '仅本地只读示例预览：不会写入数据库、不会调用示例加载接口，也不会插入真实节点列表。');
    const list = el('ul', 'onboarding-sample-list');
    for (const item of SAMPLE_PREVIEW) {
      const row = el('li', 'onboarding-sample-item');
      row.append(
        el('span', 'onboarding-sample-name', item.name),
        el('span', 'onboarding-sample-meta', item.type.toUpperCase() + ' · ' + item.endpoint + ' · ' + item.country + ' · ' + item.latency)
      );
      list.appendChild(row);
    }
    samplePanel.append(notice, list);
  }

  function update() {
    if (!root) return null;
    if (!authorized()) {
      clear();
      return null;
    }
    const currentEpoch = epoch();
    const capturedGeneration = ++generation;
    if (ownerEpoch !== currentEpoch) {
      sampleOpen = false;
      ownerEpoch = currentEpoch;
      activeGuide = false;
      resetStats();
    }
    const plan = classify(readState());
    recordTransition(plan);
    root.dataset.kind = plan.kind;
    if (plan.kind === 'ready') {
      root.hidden = false;
      titleNode.textContent = '面板已就绪';
      summaryNode.textContent = '库存与订阅源均已读取；本卡片保留本次会话的首次使用引导完成统计。';
      stepsList.hidden = true;
      actionsRow.hidden = true;
      sampleOpen = false;
      sampleToggle.hidden = true;
      renderSamplePanel();
      return plan;
    }

    root.hidden = false;
    actionsRow.hidden = false;
    titleNode.textContent = plan.title;
    summaryNode.textContent = plan.summary;
    const next = recommendation(plan.kind);
    summaryNode.textContent += ' ' + next.note;
    stepsList.replaceChildren(...plan.steps.map(step => el('li', 'onboarding-step', step)));
    stepsList.hidden = !plan.showSteps || !plan.steps.length;

    actionsRow.replaceChildren();
    const buttons = [
      ['import', '前往导入节点', 'btn btn-primary btn-sm'],
      ['nodes', '打开节点管理', 'btn btn-ghost btn-sm'],
      ['sub', '查看订阅导出', 'btn btn-ghost btn-sm'],
    ];
    for (const [page, label, className] of buttons) {
      const btn = el('button', className, label);
      btn.type = 'button';
      btn.addEventListener('click', () => navigate(page, capturedGeneration, currentEpoch));
      actionsRow.appendChild(btn);
    }
    sampleToggle.hidden = !plan.allowSample;
    if (!plan.allowSample) sampleOpen = false;
    actionsRow.appendChild(sampleToggle);
    if (typeof dependencies.onAction === 'function') {
      const recommended = el('button', 'btn btn-primary btn-sm onboarding-recommended', next.label);
      recommended.type = 'button';
      recommended.setAttribute('aria-label', '建议下一步：' + next.label);
      recommended.addEventListener('click', () => {
        if (authorized() && currentEpoch === epoch() && capturedGeneration === generation && !root.hidden) {
          sessionStats.recommendations[next.action] = (sessionStats.recommendations[next.action] || 0) + 1;
          recordTrend(`action_${next.action}`);
          syncStats();
          dependencies.onAction(next.action);
        }
      });
      actionsRow.appendChild(recommended);
    }
    renderSamplePanel();
    return plan;
  }

  function clear() {
    generation++;
    ownerEpoch = authorized() ? epoch() : null;
    sampleOpen = false;
    if (!root) return;
    root.hidden = true;
    root.dataset.kind = 'cleared';
    if (titleNode) titleNode.textContent = '';
    if (summaryNode) summaryNode.textContent = '';
    if (stepsList) stepsList.replaceChildren();
    if (actionsRow) actionsRow.replaceChildren();
    if (sampleToggle) sampleToggle.setAttribute('aria-expanded', 'false');
    if (samplePanel) {
      samplePanel.hidden = true;
      samplePanel.replaceChildren();
    }
    activeGuide = false;
    resetStats();
    syncStats();
  }

  function mount(parent, before = null) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    if (root?.parentNode) root.parentNode.removeChild(root);
    root = el('section', 'panel-onboarding');
    root.setAttribute('aria-labelledby', 'panelOnboardingTitle');
    root.hidden = true;

    titleNode = el('h2', 'card-title');
    titleNode.id = 'panelOnboardingTitle';
    summaryNode = el('p', 'onboarding-summary');
    summaryNode.setAttribute('role', 'status');
    summaryNode.setAttribute('aria-live', 'polite');
    stepsList = el('ol', 'onboarding-steps');
    actionsRow = el('div', 'onboarding-actions');

    sampleToggle = el('button', 'btn btn-ghost btn-sm', '预览示例数据');
    sampleToggle.type = 'button';
    sampleToggle.setAttribute('aria-expanded', 'false');
    sampleToggle.setAttribute('aria-controls', 'panelOnboardingSample');
    sampleToggle.addEventListener('click', () => {
      if (!authorized() || ownerEpoch !== epoch() || root.hidden) {
        clear();
        return;
      }
      sampleOpen = !sampleOpen;
      renderSamplePanel();
    });

    samplePanel = el('div', 'onboarding-sample');
    samplePanel.id = 'panelOnboardingSample';
    samplePanel.hidden = true;

    statsDisclosure = el('details', 'onboarding-stats');
    statsDisclosure.append(el('summary', '', '首次使用引导统计'));
    statsDisclosure.addEventListener('toggle', () => {
      if (!statsDisclosure.open || statsPanel || statsLoading) return;
      const loader = window.SubHubPanelDeferredAssets?.loadAsset;
      if (typeof loader !== 'function') return;
      statsLoadStatus.textContent = '正在加载本次会话统计。';
      statsLoading = loader.call(window.SubHubPanelDeferredAssets, 'onboardingStats')
        .then(loaded => {
          if (!loaded) {
            statsLoadStatus.textContent = '统计面板加载失败；关闭后重新展开可重试。';
            return;
          }
          if (!authorized() || !statsDisclosure.open) return;
          const mountStats = window.SubHubPanelOnboardingStats?.mount;
          if (typeof mountStats !== 'function') {
            statsLoadStatus.textContent = '统计面板不可用；关闭后重新展开可重试。';
            return;
          }
          statsPanel = mountStats(statsDisclosure, {
            getStats: () => sessionStats,
            authorized,
            clearStats: () => { resetStats(); activeGuide = false; syncStats(); },
          });
          statsLoadStatus.textContent = statsPanel ? '' : '统计面板不可用；关闭后重新展开可重试。';
          syncStats();
        })
        .catch(() => { statsLoadStatus.textContent = '统计面板加载失败；关闭后重新展开可重试。'; })
        .finally(() => { statsLoading = null; });
    });
    statsLoadStatus = el('p', 'onboarding-stats-load-status');
    statsLoadStatus.setAttribute('role', 'status');
    statsLoadStatus.setAttribute('aria-live', 'polite');
    statsDisclosure.appendChild(statsLoadStatus);

    root.append(titleNode, summaryNode, stepsList, actionsRow, samplePanel, statsDisclosure);
    if (before && before.parentNode === parent && typeof parent.insertBefore === 'function') parent.insertBefore(root, before);
    else parent.appendChild(root);
    update();
    return root;
  }

  window.SubHubPanelOnboarding = Object.freeze({
    bind(value) { dependencies = value && typeof value === 'object' ? value : {}; },
    mount,
    update,
    clear,
    classify,
    recommendation,
    SAMPLE_PREVIEW,
    getSessionStats() { return { ...sessionStats, recommendations: { ...sessionStats.recommendations },
      trend: sessionStats.trend.map(point => [...point]) }; },
  });
})();
