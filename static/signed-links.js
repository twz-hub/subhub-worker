'use strict';

(() => {
  const formats = ['clash', 'singbox', 'base64', 'links'];
  const tokenPattern = /^(?:uk-[a-f0-9]{48}|sk-[\w-]{16,128})$/;
  let dependencies = {}, root = null, picker = null, target = null, ttl = null, generate = null, feedback = null, list = null;
  let owner = null, revision = 0, pending = false, records = [], timer = null;
  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const text = (chinese, en) => english() ? en : chinese;
  const create = (tag, value, className) => {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  };
  const tokens = () => {
    const values = dependencies.getTokens?.();
    return Array.isArray(values) ? values.slice(0, 100).filter(item => item && typeof item.id === 'string' && typeof item.token === 'string' && tokenPattern.test(item.token)) : [];
  };
  const same = (capturedOwner, capturedRevision) => authorized() && owner === capturedOwner && epoch() === capturedOwner && revision === capturedRevision;
  function restoreFocus(target, transferFocus, capturedOwner, capturedRevision) {
    const active = document.activeElement;
    if (!transferFocus || !same(capturedOwner, capturedRevision) ||
      active && active !== document.body && active !== document.documentElement && active.isConnected !== false ||
      !target || target.disabled || target.isConnected === false || target.closest?.('[hidden], [inert], [aria-hidden="true"]') ||
      target.getClientRects?.().length === 0 || document.hidden || document.visibilityState === 'hidden') return;
    target.focus?.({ preventScroll: true });
  }

  function clear() {
    revision++; records = []; owner = null; pending = false;
    if (timer !== null) window.clearTimeout?.(timer);
    timer = null;
    if (root) root.hidden = true;
    if (picker) picker.replaceChildren();
    if (list) list.replaceChildren();
    if (feedback) feedback.textContent = '';
    if (generate) { generate.disabled = false; generate.setAttribute('aria-busy', 'false'); }
  }

  function normalize(response, token, selectedTarget, now = Date.now()) {
    if (!response || typeof response.urlPath !== 'string' || response.urlPath.length > 2048 ||
      !/^[a-f0-9]{32}$/.test(response.nonce) || response.target !== selectedTarget ||
      !Number.isSafeInteger(response.expiresAt) || response.expiresAt <= now || response.expiresAt > now + 86400000) return null;
    let url;
    try { url = new URL(response.urlPath, 'https://signed.invalid'); } catch { return null; }
    if (!response.urlPath.startsWith('/sub/') || url.origin !== 'https://signed.invalid' || url.hash ||
      url.pathname !== '/sub/' + token || url.searchParams.get('sv') !== '1' ||
      url.searchParams.get('target') !== selectedTarget || url.searchParams.get('nonce') !== response.nonce ||
      !/^[a-f0-9]{64}$/.test(url.searchParams.get('sig') || '') ||
      Number(url.searchParams.get('exp')) * 1000 !== response.expiresAt) return null;
    let valid = true;
    url.searchParams.forEach((_value, key) => { if (!['target', 'sv', 'exp', 'nonce', 'sig'].includes(key) || url.searchParams.getAll(key).length !== 1) valid = false; });
    return valid ? { nonce: response.nonce, expiresAt: response.expiresAt, target: selectedTarget, urlPath: response.urlPath, revoked: false } : null;
  }

  function renderRecords() {
    if (!list) return;
    if (timer !== null) window.clearTimeout?.(timer);
    timer = null;
    list.replaceChildren();
    let deadline = Infinity;
    for (const [index, record] of records.entries()) {
      const card = create('article', undefined, 'signed-link-card');
      const expired = record.expiresAt <= Date.now();
      const state = record.revoked ? text('已撤销此签名', 'Signature revoked') : expired ? text('已过期（本机时间）', 'Expired (device clock)') : text('有效期内（仍需服务端授权）', 'Within expiry (server authorization still required)');
      card.appendChild(create('h4', text('本页签名链接 ', 'Link from this page ') + (index + 1) + ' · ' + record.target));
      card.appendChild(create('p', state + ' · ' + text('到期：', 'Expires: ') + new Date(record.expiresAt).toISOString()));
      if (!record.revoked && !expired) {
        deadline = Math.min(deadline, record.expiresAt);
        const preview = create('details');
        preview.appendChild(create('summary', text('显示包含凭证的链接', 'Show link containing credentials')));
        const url = new URL(record.urlPath, location.origin).href;
        const linkPreview = create('pre', url);
        linkPreview.tabIndex = 0;
        linkPreview.setAttribute('aria-label', text('包含凭证的签名链接；复制失败时可手动选择', 'Signed link containing credentials; select it manually if copying fails'));
        preview.appendChild(linkPreview);
        const copy = create('button', text('复制签名链接', 'Copy signed link'), 'btn btn-ghost'); copy.type = 'button';
        copy.addEventListener('click', async () => {
          const capturedOwner = owner, capturedRevision = revision;
          if (!same(capturedOwner, capturedRevision) || record.revoked || record.expiresAt <= Date.now()) return;
          const current = () => same(capturedOwner, capturedRevision) && records.includes(record) && !record.revoked && record.expiresAt > Date.now();
          const transferFocus = document.activeElement === copy;
          let failed = false;
          copy.disabled = true;
          try {
            if (typeof dependencies.copyText !== 'function' || await dependencies.copyText(url) === false) throw new Error('copy_failed');
            if (current()) feedback.textContent = text('已复制。链接包含原始密钥，请勿公开传播。', 'Copied. This link contains the original key; keep it private.');
          } catch {
            failed = true;
            if (current()) {
              feedback.textContent = text('复制失败，请展开链接手动复制。', 'Copy failed. Expand the link and copy it manually.');
            }
          } finally {
            if (current()) {
              copy.disabled = false;
              const active = document.activeElement, destination = failed ? linkPreview : copy;
              if (transferFocus && (active === document.body || active === document.documentElement || active?.isConnected === false) &&
                destination.isConnected !== false && !destination.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
                destination.getClientRects?.().length !== 0 && !document.hidden && document.visibilityState !== 'hidden') {
                destination.focus?.({ preventScroll: true });
              }
            }
          }
        });
        preview.appendChild(copy); card.appendChild(preview);
      }
      const revoke = create('button', text('撤销此签名', 'Revoke this signature'), 'btn btn-danger-ghost'); revoke.type = 'button';
      revoke.disabled = record.revoked || pending;
      revoke.addEventListener('click', () => revokeRecord(record, revoke)); card.appendChild(revoke); list.appendChild(card);
    }
    if (!records.length) list.appendChild(create('p', text('本页尚未生成签名链接。刷新页面后无法在此找回先前签名；原密钥可从现有密钥管理撤销。', 'No links generated on this page. Previous signatures cannot be listed after reloading; revoke the original key in key management if needed.')));
    if (Number.isFinite(deadline) && typeof window.setTimeout === 'function') timer = window.setTimeout(() => { timer = null; if (authorized() && owner === epoch()) renderRecords(); else clear(); }, Math.max(1, deadline - Date.now()));
  }

  async function revokeRecord(record, trigger) {
    const capturedOwner = owner, capturedRevision = revision;
    if (!same(capturedOwner, capturedRevision) || record.revoked || pending) return;
    const transferFocus = document.activeElement === trigger;
    pending = true; generate.disabled = true; renderRecords();
    try {
      const result = await dependencies.post('/api/subscriptions/signed-link/revoke', { nonce: record.nonce });
      if (!same(capturedOwner, capturedRevision)) return;
      if (result?.revoked !== true) throw new Error('invalid_contract');
      record.revoked = true; record.urlPath = '';
      feedback.textContent = text('此签名已撤销。原始订阅密钥仍可使用；要停止全部访问，请撤销原密钥。', 'This signature was revoked. The original subscription key still works; revoke that key to stop all access.');
    } catch {
      if (same(capturedOwner, capturedRevision)) feedback.textContent = text('撤销未确认。请联网后手动重试；不要将网络错误当作撤销成功。', 'Revocation is unconfirmed. Retry manually when connected; a network error does not confirm revocation.');
    } finally {
      if (same(capturedOwner, capturedRevision)) {
        pending = false; generate.disabled = !tokens().length || records.length >= 20; renderRecords();
        const index = records.indexOf(record);
        const card = index >= 0 ? list.children?.[index] : null;
        const action = card?.children?.[card.children.length - 1];
        restoreFocus(action && !action.disabled ? action : generate.disabled ? feedback : generate, transferFocus, capturedOwner, capturedRevision);
      }
    }
  }

  async function issue() {
    const capturedOwner = owner, capturedRevision = revision;
    if (!same(capturedOwner, capturedRevision) || pending || records.length >= 20) return;
    const transferFocus = document.activeElement === generate;
    const selected = tokens().find(item => item.id === picker.value);
    const seconds = Number(ttl.value), selectedTarget = target.value;
    if (!selected || !formats.includes(selectedTarget) || !Number.isInteger(seconds) || seconds < 60 || seconds > 86400) {
      feedback.textContent = text('请选择有效密钥、格式及 60–86400 秒有效期。', 'Choose a valid key, format, and expiry of 60–86400 seconds.'); return;
    }
    pending = true; generate.disabled = true; generate.setAttribute('aria-busy', 'true'); renderRecords();
    try {
      const result = await dependencies.post('/api/subscriptions/signed-link', { token: selected.token, target: selectedTarget, ttlSeconds: seconds });
      if (!same(capturedOwner, capturedRevision)) return;
      const record = normalize(result, selected.token, selectedTarget);
      if (!record) throw new Error('invalid_contract');
      records.push(record);
      feedback.textContent = text('已生成，仅保存在本页会话内。撤销签名不撤销原始密钥。', 'Generated for this page session only. Revoking its signature does not revoke the original key.');
    } catch {
      if (same(capturedOwner, capturedRevision)) feedback.textContent = text('生成未确认：接口可能尚未就绪或响应不完整。请核对后手动重试；请求可能已在服务端生效。', 'Issuance is unconfirmed: the endpoint may be unavailable or returned incomplete data. Check before retrying; the server may have processed the request.');
    } finally {
      if (same(capturedOwner, capturedRevision)) {
        pending = false; generate.disabled = !tokens().length || records.length >= 20; generate.setAttribute('aria-busy', 'false'); renderRecords();
        restoreFocus(generate.disabled ? feedback : generate, transferFocus, capturedOwner, capturedRevision);
      }
    }
  }

  function update() {
    if (!root) return;
    if (!authorized()) { clear(); return; }
    if (owner !== epoch()) { clear(); owner = epoch(); }
    root.hidden = false;
    const selected = picker.value;
    picker.replaceChildren();
    for (const [index, token] of tokens().entries()) { const option = create('option', (typeof token.remark === 'string' && token.remark ? token.remark.slice(0, 80) : text('密钥 ', 'Key ') + (index + 1))); option.value = token.id; picker.appendChild(option); }
    if (tokens().some(item => item.id === selected)) picker.value = selected;
    else picker.value = tokens()[0]?.id || '';
    picker.disabled = tokens().length < 2;
    generate.disabled = pending || !tokens().length || records.length >= 20;
    renderRecords();
  }

  function mount(parent) {
    if (!parent) return null;
    clear(); root?.remove(); root = create('section', undefined, 'signed-links');
    const title = create('h3', text('限时签名链接', 'Expiring signed links'));
    const warning = create('p', text('签名只是可过期包装：删除签名参数仍能得到原始密钥链接。撤销签名不会撤销原密钥。此处只管理本页生成的最多 20 条记录，不是全部有效签名清单。', 'A signature is an expiring wrapper: removing its signature parameters recovers the original key URL. Revocation does not revoke the original key. This page tracks at most 20 locally issued records, not all active signatures.'));
    const controls = create('div', undefined, 'signed-link-controls');
    const field = (caption, control) => { const label = create('label'); label.append(create('span', caption), control); controls.appendChild(label); };
    picker = create('select'); picker.className = 'input'; field(text('订阅密钥', 'Subscription key'), picker);
    target = create('select'); target.className = 'input'; for (const format of formats) { const option = create('option', format); option.value = format; target.appendChild(option); } target.value = 'clash'; field(text('固定导出格式', 'Fixed export format'), target);
    ttl = create('input'); ttl.className = 'input'; ttl.type = 'number'; ttl.min = '60'; ttl.max = '86400'; ttl.step = '1'; ttl.value = '3600'; field(text('有效期（秒）', 'Expiry (seconds)'), ttl);
    generate = create('button', text('生成签名链接', 'Generate signed link'), 'btn btn-primary'); generate.type = 'button'; generate.addEventListener('click', issue); controls.appendChild(generate);
    feedback = create('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    feedback.tabIndex = -1;
    list = create('div', undefined, 'signed-link-list'); root.append(title, warning, controls, feedback, list); parent.appendChild(root); update(); return root;
  }

  window.SubHubSignedLinks = Object.freeze({ bind(value) { clear(); dependencies = value || {}; }, mount, update, sync: update, clear, normalize });
})();
