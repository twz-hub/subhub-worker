'use strict';

(() => {
  const tags = new Set(['article', 'button', 'div', 'h3', 'p', 'section', 'span', 'strong']);
  const tones = new Set(['info', 'success', 'warning', 'error', 'neutral']);
  const limit = 12;
  const asText = value => value == null ? '' : String(value);

  function element(tag, value) {
    if (!tags.has(tag)) throw new TypeError('Unsupported panel component element');
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = asText(value);
    return node;
  }

  function status(message, kind = 'info') {
    const tone = tones.has(kind) ? kind : 'info';
    const node = element('p', message);
    node.className = 'panel-ui-status panel-ui-status--' + tone;
    node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    node.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
    node.setAttribute('aria-atomic', 'true');
    return node;
  }

  function emptyState(options = {}) {
    const title = asText(options.title).trim();
    const node = element('section');
    node.className = 'panel-ui-empty';
    if (title) {
      node.setAttribute('role', 'region');
      const heading = element('h3', title);
      node.setAttribute('aria-label', title);
      node.appendChild(heading);
    }
    const description = asText(options.description).trim();
    if (description) node.appendChild(element('p', description));
    if (typeof options.onAction === 'function' && asText(options.actionLabel).trim()) {
      const action = element('button', options.actionLabel);
      action.type = 'button';
      action.className = 'btn btn-ghost panel-ui-empty-action';
      action.addEventListener('click', options.onAction);
      node.appendChild(action);
    }
    return node;
  }

  function metric(item = {}) {
    const tone = tones.has(item.tone) ? item.tone : 'neutral';
    const node = element('article');
    node.className = 'panel-ui-metric panel-ui-metric--' + tone;
    const title = element('span', item.label);
    title.className = 'panel-ui-metric-label';
    const value = element('strong', item.value == null ? '—' : item.value);
    value.className = 'panel-ui-metric-value';
    node.append(title, value);
    const note = asText(item.note).trim();
    if (note) {
      const detail = element('span', note);
      detail.className = 'panel-ui-metric-note';
      node.appendChild(detail);
    }
    return node;
  }

  function metrics(items, label) {
    const node = element('div');
    node.className = 'panel-ui-metrics';
    const groupLabel = asText(label).trim();
    if (groupLabel) { node.setAttribute('role', 'group'); node.setAttribute('aria-label', groupLabel); }
    const values = Array.isArray(items) ? items.slice(0, limit) : [];
    for (const item of values) {
      if (item && typeof item === 'object' && !Array.isArray(item)) node.appendChild(metric(item));
    }
    return node;
  }

  globalThis.SubHubPanelComponents = Object.freeze({ element, status, emptyState, metric, metrics });
})();
