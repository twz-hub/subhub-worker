'use strict';

(() => {
  const sourceList = document.getElementById('subSourceList');
  const section = sourceList?.closest('.source-section');
  if (!section) return;

  const panel = document.createElement('section');
  panel.className = 'subscription-export-tools';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'sourceExportTitle');
  const heading = document.createElement('div');
  heading.className = 'card-head';
  const title = document.createElement('h3');
  title.className = 'card-title';
  title.id = 'sourceExportTitle';
  title.textContent = '按来源导出';
  heading.append(title);

  const form = document.createElement('div');
  form.className = 'source-export-row';
  const sourceLabel = document.createElement('label');
  sourceLabel.className = 'source-export-field';
  sourceLabel.textContent = '订阅来源';
  const source = document.createElement('select');
  source.className = 'input select';
  source.setAttribute('aria-label', '选择订阅来源');
  sourceLabel.append(source);

  const targetLabel = document.createElement('label');
  targetLabel.className = 'source-export-field';
  targetLabel.textContent = '导出格式';
  const target = document.createElement('select');
  target.className = 'input select';
  target.setAttribute('aria-label', '选择导出格式');
  for (const [value, label] of [['clash', 'Clash / Mihomo'], ['singbox', 'sing-box'], ['base64', 'Base64']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    target.append(option);
  }
  targetLabel.append(target);

  const download = document.createElement('button');
  download.className = 'btn btn-primary';
  download.type = 'button';
  download.textContent = '下载来源配置';
  const refresh = document.createElement('button');
  refresh.className = 'icon-btn';
  refresh.type = 'button';
  refresh.title = '刷新订阅来源';
  refresh.setAttribute('aria-label', refresh.title);
  refresh.textContent = '刷新';
  form.append(sourceLabel, targetLabel, download, refresh);

  const status = document.createElement('p');
  status.className = 'hint source-export-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.append(heading, form, status);
  section.before(panel);

  let deps;
  let session = null;
  let active = null;
  let sources = [];
  const selected = () => sources.find(item => item.id === source.value);

  function currentSession() {
    const value = deps?.getSession();
    return value?.admin && typeof value.id === 'string' && value.id
      ? { epoch: value.epoch, id: value.id } : null;
  }

  function sameSession(left, right) {
    return !!left && !!right && left.epoch === right.epoch && left.id === right.id;
  }

  function ownsRequest(owner) {
    return active === owner && sameSession(owner.session, currentSession());
  }

  function controls() {
    const allowed = sameSession(session, currentSession());
    refresh.disabled = source.disabled = target.disabled = !allowed || !!active;
    download.disabled = !allowed || !!active || !selected() || selected().node_count < 1;
  }

  function clear() {
    if (active) {
      clearTimeout(active.timeout);
      active.controller.abort();
    }
    active = null;
    session = null;
    sources = [];
    source.replaceChildren();
    source.value = '';
    target.value = 'clash';
    status.textContent = '';
    panel.hidden = true;
    controls();
  }

  function synchronize() {
    const next = currentSession();
    if (!sameSession(session, next)) {
      clear();
      session = next;
    }
    controls();
    return !!session;
  }

  function begin() {
    if (!synchronize() || active) return null;
    const owner = { session, controller: new AbortController(), timeout: null };
    owner.timeout = setTimeout(() => owner.controller.abort(), 30000);
    active = owner;
    panel.hidden = false;
    controls();
    return owner;
  }

  function finish(owner) {
    clearTimeout(owner.timeout);
    // A late response cannot release controls owned by a subsequent session.
    if (active !== owner) return;
    if (!ownsRequest(owner)) { clear(); return; }
    active = null;
    controls();
  }

  function denied(response, data) {
    if (response.status !== 401 && response.status !== 403) return false;
    clear();
    if (response.status === 401) deps?.signedOut(!!data?.setup_required);
    return true;
  }

  function updateSelection() {
    if (!synchronize()) return;
    const current = selected();
    controls();
    if (current) status.textContent = current.node_count + ' 个已关联节点；未关联来源的节点不会包含在导出中。';
    else if (!sources.length) status.textContent = '没有可导出的订阅来源。';
    else status.textContent = '选择来源后查看关联节点数。';
  }

  async function loadSources() {
    const owner = begin();
    if (!owner) return;
    status.textContent = '正在读取订阅来源…';
    try {
      const response = await fetch('/api/subs/tools', { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      const data = await response.json().catch(() => null);
      if (!ownsRequest(owner) || denied(response, data)) return;
      if (!response.ok || data?.ok !== true || !Array.isArray(data.sources)) {
        throw new Error(data?.error || '订阅来源加载失败');
      }
      const previous = source.value;
      sources = data.sources.slice(0, 100).filter(item => typeof item?.id === 'string' &&
        typeof item?.name === 'string' && Number.isSafeInteger(item?.node_count) && item.node_count >= 0);
      const options = sources.map(item => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.name + ' · ' + item.node_count + ' 节点';
        return option;
      });
      if (!options.length) {
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '暂无订阅来源';
        options.push(empty);
      }
      source.replaceChildren(...options);
      if (sources.some(item => item.id === previous)) source.value = previous;
      panel.hidden = false;
      updateSelection();
    } catch (error) {
      if (!ownsRequest(owner)) return;
      status.textContent = error instanceof Error ? error.message : '订阅来源加载失败';
    } finally {
      finish(owner);
    }
  }

  refresh.addEventListener('click', loadSources);
  source.addEventListener('change', updateSelection);
  download.addEventListener('click', async () => {
    if (!synchronize()) return;
    const current = selected();
    if (!current || current.node_count < 1 || !['clash', 'singbox', 'base64'].includes(target.value)) return;
    const owner = begin();
    if (!owner) return;
    const format = target.value;
    status.textContent = '正在生成来源配置…';
    try {
      const query = new URLSearchParams({ id: current.id, target: format });
      const response = await fetch('/api/subs/export?' + query, { signal: owner.controller.signal });
      if (!ownsRequest(owner)) return;
      if (!response.ok) {
        let message = '来源配置导出失败';
        let data;
        try { data = await response.json(); } catch { /* Keep the safe fallback. */ }
        if (!ownsRequest(owner) || denied(response, data)) return;
        message = data?.error || message;
        throw new Error(message);
      }
      const blob = await response.blob();
      if (!ownsRequest(owner)) return;
      const extension = format === 'clash' ? 'yaml' : format === 'singbox' ? 'json' : 'txt';
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'subhub-source.' + extension;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = current.name + ' · ' + current.node_count + ' 个关联节点已导出。';
    } catch (error) {
      if (ownsRequest(owner)) status.textContent = error instanceof Error ? error.message : '来源配置导出失败';
    } finally {
      finish(owner);
    }
  });

  const page = document.getElementById('page-import');
  if (page) new MutationObserver(() => {
    if (!page.hidden) loadSources();
  }).observe(page, { attributes: true, attributeFilter: ['hidden'] });

  window.SubHubSubscriptionTools = Object.freeze({
    bind(options) { deps = options; clear(); },
    clear,
    refresh: loadSources,
    sync() {
      if (synchronize() && page && !page.hidden) void loadSources();
    },
  });
  clear();
})();
