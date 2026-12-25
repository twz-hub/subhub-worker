'use strict';

(() => {
  const FORMATS = Object.freeze([
    { id: 'clash', label: 'Clash / Mihomo (YAML)' },
    { id: 'singbox', label: 'sing-box (JSON)' },
    { id: 'base64', label: '通用 Base64 链接' },
  ]);

  const GUIDES = Object.freeze([
    {
      id: 'clash',
      label: 'Clash / Mihomo',
      steps: [
        '复制上方「Clash / Mihomo (YAML)」订阅链接，或用手机客户端扫描本地二维码。',
        '在 Clash Verge Rev / Mihomo Party / FlClash 的「配置 → 新建/导入」中粘贴该链接。',
        '更新订阅并切换到对应配置；若无法连通，先在面板「节点管理」确认存活节点。',
      ],
    },
    {
      id: 'singbox',
      label: 'sing-box',
      steps: [
        '切换格式为「sing-box (JSON)」，复制完整订阅链接（含 ?target=singbox）。',
        '在 sing-box 客户端选择从远程 URL 创建 Profile，粘贴链接并保存。',
        '注意部分早期节点参数若无法在 sing-box 表达会被自动跳过，可在面板「订阅预览」核对。',
      ],
    },
    {
      id: 'shadowrocket',
      label: 'Shadowrocket',
      steps: [
        '建议选择「通用 Base64 链接」（?target=base64），复制链接或点击右上角扫码导入。',
        '在 Shadowrocket 首页点击「+ → 类型 Subscribe」，粘贴 URL 后保存并下拉刷新。',
        '扫码或粘贴仅在本机完成，二维码由浏览器本地直接绘制，不会上传链接到外部服务。',
      ],
    },
    {
      id: 'v2rayn',
      label: 'v2rayN / Nekoray',
      steps: [
        '选择「通用 Base64 链接」（?target=base64）并复制链接。',
        '在 v2rayN「订阅分组 → 添加」粘贴地址，保存后执行「更新全部订阅（不通过代理/或按需代理）」。',
        '如需分享给个人其他设备，请避免截图或将带密钥链接粘贴到公共聊天工具。',
      ],
    },
  ]);

  const QR_VERSIONS = [
    null,
    { size: 21, data: 19, ec: 7, blocks: 1, align: [] },
    { size: 25, data: 34, ec: 10, blocks: 1, align: [6, 18] },
    { size: 29, data: 55, ec: 15, blocks: 1, align: [6, 22] },
    { size: 33, data: 80, ec: 20, blocks: 1, align: [6, 26] },
    { size: 37, data: 108, ec: 26, blocks: 1, align: [6, 30] },
    { size: 41, data: 136, ec: 18, blocks: 2, align: [6, 34] },
    { size: 45, data: 156, ec: 20, blocks: 2, align: [6, 22, 38] },
    { size: 49, data: 194, ec: 24, blocks: 2, align: [6, 24, 42] },
    { size: 53, data: 232, ec: 30, blocks: 2, align: [6, 26, 46] },
    { size: 57, data: 274, ec: 18, blocks: 4, align: [6, 28, 50] },
  ];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  {
    let value = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = value;
      GF_LOG[value] = i;
      value <<= 1;
      if (value & 0x100) value ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  }

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const work = new Uint8Array(data.length + ecCount);
    work.set(data);
    for (let i = 0; i < data.length; i++) {
      const factor = work[i];
      if (factor === 0) continue;
      for (let j = 0; j < gen.length; j++) work[i + j] ^= gfMul(gen[j], factor);
    }
    return work.slice(data.length);
  }

  function encodeQrMatrix(text) {
    if (typeof text !== 'string' || !text.length || text.length > 271) return null;
    const bytes = new TextEncoder().encode(text);
    let version = 0;
    for (let v = 1; v < QR_VERSIONS.length; v++) {
      const lenBits = v <= 9 ? 8 : 16;
      const capBytes = Math.floor((QR_VERSIONS[v].data * 8 - 4 - lenBits) / 8);
      if (bytes.length <= capBytes) { version = v; break; }
    }
    if (!version) return null;

    const spec = QR_VERSIONS[version];
    const bits = [];
    const pushBits = (val, count) => {
      for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);
    const totalDataBits = spec.data * 8;
    const term = Math.min(4, totalDataBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const pad = [0xec, 0x11];
    let padIdx = 0;
    while (bits.length < totalDataBits) {
      pushBits(pad[padIdx++ % 2], 8);
    }

    const codewords = new Uint8Array(spec.data);
    for (let i = 0; i < spec.data; i++) {
      let val = 0;
      for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b];
      codewords[i] = val;
    }

    const blocks = [];
    const ecBlocks = [];
    const baseSize = Math.floor(spec.data / spec.blocks);
    const extra = spec.data % spec.blocks;
    let offset = 0;
    for (let b = 0; b < spec.blocks; b++) {
      const len = baseSize + (b >= spec.blocks - extra ? 1 : 0);
      const slice = codewords.slice(offset, offset + len);
      offset += len;
      blocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ec));
    }

    const interleaved = [];
    const maxDataLen = baseSize + (extra ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) if (i < blk.length) interleaved.push(blk[i]);
    }
    for (let i = 0; i < spec.ec; i++) {
      for (const ec of ecBlocks) interleaved.push(ec[i]);
    }

    const n = spec.size;
    const matrix = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
    const reserved = Array.from({ length: n }, () => new Uint8Array(n));

    const setModule = (r, c, val, lock = true) => {
      if (r < 0 || r >= n || c < 0 || c >= n) return;
      matrix[r][c] = val;
      if (lock) reserved[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          const on = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setModule(r, c, on ? 1 : 0);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    for (let i = 8; i < n - 8; i++) {
      setModule(6, i, i % 2 === 0 ? 1 : 0);
      setModule(i, 6, i % 2 === 0 ? 1 : 0);
    }
    setModule(n - 8, 8, 1);

    for (const r of spec.align) {
      for (const c of spec.align) {
        if ((r === 6 && (c === 6 || c === n - 7)) || (r === n - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setModule(r + dr, c + dc, on ? 1 : 0);
          }
        }
      }
    }

    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        reserved[8][i] = 1;
        reserved[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      reserved[8][n - 1 - i] = 1;
      reserved[n - 1 - i][8] = 1;
    }
    if (version >= 7) {
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          reserved[n - 11 + j][i] = 1;
          reserved[i][n - 11 + j] = 1;
        }
      }
      let vInfo = version << 12;
      let rem = vInfo;
      for (let i = 17; i >= 12; i--) if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
      vInfo |= rem;
      for (let i = 0; i < 18; i++) {
        const bit = (vInfo >> i) & 1;
        setModule(Math.floor(i / 3), n - 11 + (i % 3), bit, false);
        setModule(n - 11 + (i % 3), Math.floor(i / 3), bit, false);
      }
    }

    let bitIdx = 0;
    const totalBits = interleaved.length * 8;
    let dir = -1;
    for (let right = n - 1; right > 0; right -= 2) {
      if (right === 6) right--;
      for (let step = 0; step < n; step++) {
        const r = dir === -1 ? n - 1 - step : step;
        for (const c of [right, right - 1]) {
          if (reserved[r][c]) continue;
          const bit = bitIdx < totalBits ? (interleaved[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1 : 0;
          bitIdx++;
          matrix[r][c] = bit;
        }
      }
      dir = -dir;
    }

    let fmt = 0b01000 << 10;
    let rem = fmt;
    for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    fmt = (fmt | rem) ^ 0x5412;

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!reserved[r][c] && (r + c) % 2 === 0) matrix[r][c] ^= 1;
      }
    }
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> i) & 1;
      matrix[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = bit;
      matrix[8][i < 8 ? n - i - 1 : i < 9 ? 15 - i : 15 - i - 1] = bit;
    }
    return matrix;
  }

  function buildQrSvg(text) {
    const matrix = encodeQrMatrix(text);
    if (!matrix) return null;
    const n = matrix.length;
    const quiet = 4;
    const total = n + quiet * 2;
    let path = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c] === 1) path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="订阅链接本地二维码" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
  }

  function buildUrls(origin, token) {
    if (typeof origin !== 'string' || typeof token !== 'string') return null;
    let cleanOrigin;
    try {
      const parsed = new URL(origin);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
      cleanOrigin = parsed.origin;
    } catch { return null; }
    const cleanToken = token.trim();
    if (!cleanToken || /[\s\u0000-\u001f\u007f]/.test(cleanToken)) return null;
    const base = cleanOrigin + '/sub/' + encodeURIComponent(cleanToken);
    return {
      clash: base + '?target=clash',
      singbox: base + '?target=singbox',
      base64: base + '?target=base64',
    };
  }

  let dependencies = {};
  let root = null;
  let tokenSelect = null;
  let formatButtons = new Map();
  let urlBox = null;
  let copyBtn = null;
  let qrToggle = null;
  let qrContainer = null;
  let statusNode = null;
  let guideTabs = [];
  let guidePanel = null;
  let currentTokens = [];
  let selectedTokenId = '';
  let selectedFormat = 'clash';
  let selectedGuide = 'clash';
  let qrVisible = false;
  let ownerEpoch = null;
  let revision = 0;

  const authorized = () => typeof dependencies.authorized === 'function' ? dependencies.authorized() : false;
  const epoch = () => typeof dependencies.epoch === 'function' ? dependencies.epoch() : null;
  const currentOrigin = () => typeof dependencies.getOrigin === 'function'
    ? dependencies.getOrigin()
    : (typeof location !== 'undefined' ? location.origin : '');

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function activeToken() {
    if (!currentTokens.length) return null;
    return currentTokens.find(item => item.id === selectedTokenId) || currentTokens[0];
  }

  function currentUrls() {
    const item = activeToken();
    if (!item || typeof item.token !== 'string') return null;
    return buildUrls(currentOrigin(), item.token);
  }

  function renderGuide() {
    if (!guidePanel) return;
    const guide = GUIDES.find(item => item.id === selectedGuide) || GUIDES[0];
    guidePanel.setAttribute('aria-labelledby', 'subGuideTab-' + guide.id);
    for (const tab of guideTabs) {
      const active = tab.dataset.guide === guide.id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle('is-active', active);
    }
    guidePanel.replaceChildren();
    const list = el('ol', 'sub-links-guide-steps');
    for (const step of guide.steps) list.appendChild(el('li', '', step));
    guidePanel.appendChild(list);
  }

  function render() {
    if (!root) return;
    if (!authorized() || ownerEpoch !== epoch()) {
      clear();
      return;
    }
    const urls = currentUrls();
    const hasUrls = !!urls;
    root.hidden = false;

    if (tokenSelect) {
      tokenSelect.replaceChildren();
      if (!currentTokens.length) {
        const opt = el('option', '', '暂无可用密钥');
        opt.value = '';
        tokenSelect.appendChild(opt);
        tokenSelect.disabled = true;
      } else {
        for (const item of currentTokens) {
          const opt = el('option', '', (item.remark || '未命名密钥') + ' (' + String(item.token || '').slice(0, 8) + '…)');
          opt.value = item.id;
          tokenSelect.appendChild(opt);
        }
        tokenSelect.value = activeToken()?.id || '';
        tokenSelect.disabled = currentTokens.length < 2;
      }
    }

    for (const [id, button] of formatButtons) {
      const active = id === selectedFormat;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('is-active', active);
      button.disabled = !hasUrls;
    }

    const targetUrl = hasUrls ? urls[selectedFormat] : '';
    if (urlBox) {
      urlBox.textContent = hasUrls ? targetUrl : '请先在上方生成一个订阅密钥，即可查看多格式链接与本地二维码。';
      urlBox.tabIndex = hasUrls ? 0 : -1;
    }
    if (copyBtn) copyBtn.disabled = !hasUrls;
    if (qrToggle) {
      qrToggle.disabled = !hasUrls;
      qrToggle.setAttribute('aria-expanded', String(hasUrls && qrVisible));
    }

    if (qrContainer) {
      qrContainer.replaceChildren();
      qrContainer.hidden = !hasUrls || !qrVisible;
      if (hasUrls && qrVisible) {
        const svg = buildQrSvg(targetUrl);
        if (svg) {
          qrContainer.innerHTML = svg;
          const hint = el('p', 'sub-links-qr-note', '二维码在本地浏览器直接生成，未经过任何第三方接口。链接含访问凭证，切勿公开截图。');
          qrContainer.appendChild(hint);
        } else {
          qrContainer.appendChild(el('p', 'sub-links-qr-note', '当前链接较长，超出本地二维码容量，请直接点击「复制当前链接」。'));
        }
      }
    }
    renderGuide();
  }

  function update(tokens, options = {}) {
    revision++;
    if (!authorized()) { clear(); return; }
    const nextEpoch = epoch();
    if (ownerEpoch !== nextEpoch) {
      qrVisible = false;
      ownerEpoch = nextEpoch;
    }
    currentTokens = Array.isArray(tokens)
      ? tokens.slice(0, 100).filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.token === 'string')
      : [];
    if (options.selectedId && currentTokens.some(item => item.id === options.selectedId)) selectedTokenId = options.selectedId;
    if (!currentTokens.some(item => item.id === selectedTokenId)) selectedTokenId = currentTokens[0]?.id || '';
    if (statusNode) statusNode.textContent = '';
    render();
  }

  function clear() {
    revision++;
    ownerEpoch = authorized() ? epoch() : null;
    currentTokens = [];
    selectedTokenId = '';
    qrVisible = false;
    if (!root) return;
    root.hidden = true;
    if (tokenSelect) tokenSelect.replaceChildren();
    if (urlBox) urlBox.textContent = '';
    if (qrContainer) {
      qrContainer.replaceChildren();
      qrContainer.hidden = true;
    }
    if (statusNode) statusNode.textContent = '';
    if (qrToggle) qrToggle.setAttribute('aria-expanded', 'false');
  }

  async function copySelected() {
    const captureEpoch = epoch();
    const captureRevision = revision;
    const urls = currentUrls();
    if (!authorized() || ownerEpoch !== captureEpoch || !urls) { clear(); return; }
    const text = urls[selectedFormat];
    try {
      if (typeof dependencies.copyText === 'function') {
        const result = await dependencies.copyText(text);
        if (result === false) throw new Error('clipboard_unavailable');
      }
      else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error('clipboard_unavailable');
      if (!authorized() || ownerEpoch !== epoch() || captureEpoch !== epoch() || captureRevision !== revision) return;
      if (statusNode) statusNode.textContent = '已复制当前格式订阅链接。链接包含访问凭证，请勿公开分享。';
    } catch {
      if (!authorized() || ownerEpoch !== epoch() || captureEpoch !== epoch() || captureRevision !== revision) return;
      if (statusNode) statusNode.textContent = '复制失败，请从上方文本框手动选中链接复制。';
    }
  }

  function mount(parent) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    if (root?.parentNode) root.parentNode.removeChild(root);
    root = el('section', 'sub-links-ux');
    root.setAttribute('aria-labelledby', 'subLinksUxTitle');
    root.hidden = true;

    const head = el('div', 'sub-links-ux-head');
    const title = el('h3', 'card-title', '多格式链接、本地二维码与客户端引导');
    title.id = 'subLinksUxTitle';
    const warn = el('span', 'sub-links-ux-warn', '链接含访问凭证，切勿公开传播');
    head.append(title, warn);

    const pickerRow = el('div', 'sub-links-ux-controls');
    const tokenLabel = el('label', 'sub-links-ux-field');
    tokenLabel.appendChild(el('span', '', '选择订阅密钥'));
    tokenSelect = el('select', 'input');
    tokenSelect.setAttribute('aria-label', '选择要生成链接的订阅密钥');
    tokenSelect.addEventListener('change', () => {
      revision++;
      selectedTokenId = tokenSelect.value;
      render();
    });
    tokenLabel.appendChild(tokenSelect);
    pickerRow.appendChild(tokenLabel);

    const formatStrip = el('div', 'sub-links-ux-formats');
    formatStrip.setAttribute('role', 'group');
    formatStrip.setAttribute('aria-label', '订阅链接格式');
    formatButtons = new Map();
    for (const fmt of FORMATS) {
      const btn = el('button', 'btn btn-ghost btn-sm', fmt.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(fmt.id === selectedFormat));
      btn.addEventListener('click', () => {
        revision++;
        selectedFormat = fmt.id;
        if (statusNode) statusNode.textContent = '';
        render();
      });
      formatButtons.set(fmt.id, btn);
      formatStrip.appendChild(btn);
    }

    urlBox = el('div', 'sub-links-ux-url mono');
    urlBox.tabIndex = -1;
    urlBox.setAttribute('aria-label', '当前选中的订阅链接');

    const actions = el('div', 'sub-links-ux-actions');
    copyBtn = el('button', 'btn btn-primary btn-sm', '复制当前链接');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', copySelected);
    qrToggle = el('button', 'btn btn-ghost btn-sm', '本地二维码');
    qrToggle.type = 'button';
    qrToggle.setAttribute('aria-expanded', 'false');
    qrToggle.setAttribute('aria-controls', 'subLinksQrPanel');
    qrToggle.addEventListener('click', () => {
      if (!authorized() || ownerEpoch !== epoch()) { clear(); return; }
      qrVisible = !qrVisible;
      render();
    });
    actions.append(copyBtn, qrToggle);

    statusNode = el('p', 'sub-links-ux-status');
    statusNode.setAttribute('role', 'status');
    statusNode.setAttribute('aria-live', 'polite');

    qrContainer = el('div', 'sub-links-qr-panel');
    qrContainer.id = 'subLinksQrPanel';
    qrContainer.hidden = true;

    const guideSection = el('div', 'sub-links-guide');
    const guideTitle = el('h4', '', '客户端导入引导');
    const tabList = el('div', 'sub-links-guide-tabs');
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', '客户端导入步骤');
    guideTabs = GUIDES.map((guide, index) => {
      const tab = el('button', 'btn btn-ghost btn-sm', guide.label);
      tab.type = 'button';
      tab.dataset.guide = guide.id;
      tab.id = 'subGuideTab-' + guide.id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'subGuidePanel');
      tab.addEventListener('click', () => {
        selectedGuide = guide.id;
        renderGuide();
      });
      tab.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const nextIdx = (index + (event.key === 'ArrowRight' ? 1 : -1) + GUIDES.length) % GUIDES.length;
        selectedGuide = GUIDES[nextIdx].id;
        renderGuide();
        guideTabs[nextIdx].focus();
      });
      tabList.appendChild(tab);
      return tab;
    });
    guidePanel = el('div', 'sub-links-guide-panel');
    guidePanel.id = 'subGuidePanel';
    guidePanel.setAttribute('role', 'tabpanel');
    guideSection.append(guideTitle, tabList, guidePanel);

    root.append(head, pickerRow, formatStrip, urlBox, actions, statusNode, qrContainer, guideSection);
    parent.appendChild(root);
    if (authorized()) render(); else clear();
    return root;
  }

  window.SubHubSubLinksUX = Object.freeze({
    bind(value) { dependencies = value && typeof value === 'object' ? value : {}; },
    mount,
    update,
    clear,
    buildQrSvg,
    buildUrls,
  });
})();
