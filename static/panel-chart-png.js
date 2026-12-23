'use strict';

(() => {
  const MAX_CHARTS = 12, MAX_EDGE = 4096, MAX_PIXELS = 16777216, MAX_SVG = 1000000;
  let dependencies = {}, root = null, body = null, select = null, button = null, status = null, generation = 0, observer = null, busy = false;
  const runtime = () => globalThis;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const text = (zh, en) => globalThis.SubHubI18n?.getLang?.() === 'en' ? en : zh;
  const create = (tag, value) => { const element = document.createElement(tag); if (value !== undefined) element.textContent = String(value); return element; };

  function dimensions(value) {
    if (typeof value !== 'string' || value.length > MAX_SVG) return null;
    const match = /<svg\b[^>]*\bviewBox\s*=\s*["']\s*([^"']+)\s*["']/i.exec(value);
    if (!match) return null;
    const numbers = match[1].trim().split(/[\s,]+/).map(Number);
    if (numbers.length !== 4 || !numbers.every(Number.isFinite) || numbers[2] <= 0 || numbers[3] <= 0 || numbers[2] > MAX_EDGE || numbers[3] > MAX_EDGE) return null;
    const ratio = Math.min(1, Math.sqrt(MAX_PIXELS / (numbers[2] * numbers[3])));
    const width = Math.max(1, Math.floor(numbers[2] * ratio)), height = Math.max(1, Math.floor(numbers[3] * ratio));
    return { x: numbers[0], y: numbers[1], width, height };
  }

  function serialize(svg) {
    if (typeof svg === 'string') return svg;
    if (!svg || typeof svg !== 'object') return null;
    const Serializer = runtime().XMLSerializer;
    if (typeof Serializer === 'function') {
      try { return new Serializer().serializeToString(svg); } catch {}
    }
    return typeof svg.outerHTML === 'string' ? svg.outerHTML : null;
  }

  function sanitize(svg) {
    const source = serialize(svg);
    if (typeof source !== 'string' || source.length > MAX_SVG || !/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(source)) return null;
    const lower = source.toLocaleLowerCase();
    const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc']);
    const attributes = new Set(['xmlns', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity', 'transform', 'font-size', 'font-family', 'font-weight', 'text-anchor', 'dominant-baseline', 'preserveaspectratio', 'class', 'role', 'aria-label', 'aria-hidden', 'focusable']);
    if (/<!|<\?(?!xml\b)/i.test(source)) return null;
    for (const match of source.matchAll(/<\/?\s*([^\s/>]+)([^>]*)>/g)) {
      if (match[1] === '?xml') continue;
      if (!tags.has(match[1].toLowerCase())) return null;
      const remaining = match[2].replace(/\s+([\w:-]+)\s*=\s*(["'])(.*?)\2/g, (_, name, quote, value) => {
        if (!attributes.has(name.toLowerCase()) || /[\\&<>]/.test(value)) return '!invalid!';
        return '';
      }).replace(/\/$/, '').trim();
      if (remaining) return null;
    }
    if (/<\s*(?:script|style|foreignobject|iframe|object|embed|image|use|a|animate|set)\b|\bon[a-z]+\s*=|(?:javascript|data|blob|https?):|\b(?:href|xlink:href)\s*=|url\s*\(|@import/i.test(lower.replace(/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/g, ''))) return null;
    const size = dimensions(source);
    if (!size) return null;
    const stripped = source.replace(/^\s*<\?xml[^>]*>\s*/i, '');
    const open = stripped.match(/^<svg\b[^>]*>/i);
    if (!open) return null;
    const attrs = open[0].replace(/\s+xmlns(?::\w+)?\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\s+(?:width|height)\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\s+viewBox\s*=\s*["'][^"']*["']/i, '');
    const safe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [size.x, size.y, size.width, size.height].join(' ') + '"' + attrs.slice(4, -1) + '>' + stripped.slice(open[0].length);
    return { text: safe, width: size.width, height: size.height };
  }

  function safeFilename(value) {
    const clean = String(value || 'chart').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 64) || 'chart';
    return clean.toLocaleLowerCase().endsWith('.png') ? clean : clean + '.png';
  }

  function download(svg, filename = 'chart') {
    if (!authorized()) return Promise.resolve(false);
    const owner = epoch(), version = generation;
    const current = () => authorized() && owner === epoch() && version === generation;
    const clean = sanitize(svg);
    if (!clean) return Promise.resolve(false);
    const BlobCtor = runtime().Blob, URLApi = runtime().URL, ImageCtor = runtime().Image;
    if (typeof BlobCtor !== 'function' || !URLApi || typeof URLApi.createObjectURL !== 'function' || typeof URLApi.revokeObjectURL !== 'function' || typeof ImageCtor !== 'function') return Promise.resolve(false);
    let sourceUrl;
    try { sourceUrl = URLApi.createObjectURL(new BlobCtor([clean.text], { type: 'image/svg+xml' })); } catch { return Promise.resolve(false); }
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (settled) return; settled = true; try { URLApi.revokeObjectURL(sourceUrl); } catch {} resolve(value); };
      let image;
      try { image = new ImageCtor(); } catch { finish(false); return; }
      image.onload = () => {
        if (!current()) return finish(false);
        let canvas, context;
        try {
          canvas = document.createElement('canvas'); canvas.width = clean.width; canvas.height = clean.height;
          context = canvas.getContext?.('2d'); if (!context || typeof canvas.toBlob !== 'function') return finish(false);
          context.fillStyle = '#fff'; context.fillRect(0, 0, clean.width, clean.height); context.drawImage(image, 0, 0, clean.width, clean.height);
          canvas.toBlob(blob => {
            if (!blob || !current()) return finish(false);
            let outputUrl;
            try { outputUrl = URLApi.createObjectURL(blob); } catch { return finish(false); }
            try {
              const anchor = document.createElement('a'); anchor.href = outputUrl; anchor.download = safeFilename(filename);
              if (typeof anchor.click !== 'function') throw new Error('download_unavailable');
              anchor.click();
              try { URLApi.revokeObjectURL(outputUrl); } catch {}
              finish(true);
            } catch { try { URLApi.revokeObjectURL(outputUrl); } catch {} finish(false); }
          }, 'image/png');
        } catch { finish(false); }
      };
      image.onerror = () => finish(false);
      try { image.src = sourceUrl; } catch { finish(false); }
    });
  }

  function pageCharts() {
    const items = [];
    for (const [selector, label, filename] of [
      ['#healthAnalyticsMount svg', '健康分析', 'health-analytics'],
      ['#healthTrendsMount svg', '健康趋势', 'health-trends'],
    ]) {
      const svg = document.querySelector(selector);
      if (!svg?.cloneNode) continue;
      const copy = svg.cloneNode(true);
      const originals = [svg, ...svg.querySelectorAll('*')];
      const copies = [copy, ...copy.querySelectorAll('*')];
      for (let index = 0; index < originals.length; index++) {
        const style = getComputedStyle(originals[index]);
        for (const property of ['fill', 'stroke', 'stroke-width', 'font-size', 'font-family']) {
          const value = style.getPropertyValue(property);
          if (value && !/url\s*\(/i.test(value)) copies[index].setAttribute(property, value);
        }
      }
      items.push({ svg: copy.outerHTML, label, filename });
    }
    return items;
  }

  function charts() {
    const value = (dependencies.getCharts || pageCharts)();
    return (Array.isArray(value) ? value : []).slice(0, MAX_CHARTS).map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const clean = sanitize(item.svg); if (!clean) return null;
      return { svg: item.svg, label: typeof item.label === 'string' && item.label.length <= 80 ? item.label : text('图表 ' + (index + 1), 'Chart ' + (index + 1)), filename: typeof item.filename === 'string' ? item.filename : 'chart-' + (index + 1), dimensions: clean };
    }).filter(Boolean);
  }

  function observeCharts() {
    if (observer || typeof runtime().MutationObserver !== 'function') return;
    const mounted = root, owner = epoch();
    const monitor = new (runtime().MutationObserver)(() => {
      if (observer !== monitor || mounted !== root) return;
      if (!authorized() || owner !== epoch()) { clear(); return; }
      update();
    });
    observer = monitor;
    for (const selector of ['#healthAnalyticsMount', '#healthTrendsMount']) {
      const parent = document.querySelector?.(selector);
      if (parent) monitor.observe(parent, { childList: true, subtree: true, attributes: true, characterData: true });
    }
  }
  function clear() { generation++; busy = false; observer?.disconnect(); observer = null; if (root) root.hidden = true; if (select) select.replaceChildren(); if (status) status.textContent = ''; if (button) button.disabled = true; }
  function update() {
    if (!root || !body) return [];
    if (!authorized()) { clear(); return []; }
    observeCharts();
    const selectHadFocus = document.activeElement === select;
    const selected = Number(select.value);
    const items = charts(); select.replaceChildren();
    items.forEach((item, index) => { const option = create('option', item.label); option.value = String(index); select.appendChild(option); });
    select.value = String(items[selected] ? selected : 0);
    select.disabled = items.length < 2;
    select.parentNode.hidden = button.hidden = !items.length;
    button.disabled = busy || !items.length; root.hidden = false;
    if (!busy) status.textContent = items.length ? text('仅导出图表本身为 PNG，不包含周边说明；选择后手动导出。', 'Exports chart graphics only as PNG; surrounding notes are not included. Choose a chart and export manually.') : text('当前没有可导出的图表。', 'No exportable charts are available.');
    const active = document.activeElement;
    if (selectHadFocus && root.isConnected !== false && !root.closest?.('[hidden], [inert]') &&
        (!active || active === document.body || active === document.documentElement || active.isConnected === false)) {
      (button.hidden || button.disabled ? root.children[0] : button)?.focus?.({ preventScroll: true });
    }
    return items;
  }
  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section'); root.className = 'panel-chart-png'; root.setAttribute('aria-labelledby', 'panelChartPngTitle');
    const heading = create('h2', text('图表导出', 'Chart export')); heading.id = 'panelChartPngTitle'; heading.tabIndex = -1;
    const label = create('label', text('选择图表 ', 'Chart ')); select = create('select'); select.className = 'input'; label.appendChild(select);
    button = create('button', text('导出 PNG', 'Export PNG')); button.type = 'button'; button.className = 'btn btn-ghost';
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); body = create('div'); body.append(label, button, status); root.append(heading, body); parent.appendChild(root);
    const mounted = root;
    button.addEventListener('click', async () => {
      if (!authorized() || mounted !== root || root.hidden || button.disabled || busy) return;
      const items = charts(), index = Number(select.value), item = items[index];
      if (!item) return;
      const owner = epoch(), run = ++generation;
      const transferFocus = document.activeElement === button;
      busy = button.disabled = true;
      status.textContent = text('正在生成 PNG…', 'Generating PNG…');
      let result = false;
      try { result = await (typeof dependencies.download === 'function' ? dependencies.download(item.svg, safeFilename(item.filename)) : download(item.svg, item.filename)); } catch {}
      if (run !== generation || owner !== epoch() || !authorized()) return;
      const restoreFocus = transferFocus && document.hidden !== true && document.visibilityState !== 'hidden' && !root.hidden &&
        root.isConnected !== false && !root.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
        (typeof root.getClientRects !== 'function' || root.getClientRects().length > 0);
      busy = false;
      if (update().length) status.textContent = result ? text('PNG 已下载。', 'PNG downloaded.') : text('无法导出 PNG；浏览器可能不支持画布下载，请重试或截图保存。', 'PNG export failed; the browser may not support canvas download. Retry or save a screenshot.');
      const active = document.activeElement;
      if (restoreFocus && (!active || active === document.body || active === document.documentElement || active.isConnected === false)) {
        const target = button.hidden || button.disabled ? root.children[0] : button;
        if (target && !target.hidden && !target.disabled && target.isConnected !== false && !target.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
            (typeof target.getClientRects !== 'function' || target.getClientRects().length > 0)) target.focus?.({ preventScroll: true });
      }
    });
    update(); return root;
  }
  globalThis.SubHubPanelChartPng = Object.freeze({ bind(value) { dependencies = value || {}; clear(); }, mount, update, clear, download, sanitize, dimensions, safeFilename });
})();
