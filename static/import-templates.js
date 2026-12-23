'use strict';

(() => {
  const formats = new Map([
    ['auto', '自动识别'], ['links', '分享链接列表'], ['clash', 'Clash YAML'],
    ['base64', 'Base64 链接'], ['clash-base64', 'Base64 · Clash YAML'], ['singbox', 'sing-box JSON'],
  ]);
  const builtins = Array.from(formats, ([format, name]) => ({ name, format, group: '', minimum: 0 }));
  const limit = 20;
  const fileLimit = 64 * 1024;
  const versionLimit = 10;
  const shareLimit = 1024;
  const shareHour = 3600000;
  const expiryLead = 24 * shareHour;
  const durations = new Map([['1', '1 小时'], ['24', '1 天'], ['168', '7 天'], ['720', '30 天']]);
  let generatedShare = null, deadlineTimer = null, registryLabels = [];
  let clipboardOperation = null, clipboardOperationSequence = 0;
  let batchShares = [], batchIssuedAt = null, batchGroupPlan = null;
  const batchGroups = new Map();
  const groupCards = new Map();
  const trendLimit = 12;
  const trendMetrics = new Map([
    ['soon', '24 小时内到期'], ['expired', '已过期'], ['renewable', '可续期'], ['skipped', '跳过'], ['total', '总数'],
  ]);
  let batchGroupSequence = 0, batchFilter = 'all', dissolvingGroup = null;
  let previewedShare = null, copySequence = 0;
  let controls, storageKey = null, saved = [];
  let pending = null, readSequence = 0, storedText;
  let historyKey, historyText, versions = [], rollback = null;
  let registryKey, registryText, registryInvalid = false, importedShares = [];
  let trendExportState = null, trendPlan = null;
  let trendPreferencePrefix = '', trendPreferenceConflict = false;
  const trendPreferences = new Map();
  const trendConflictLimit = 10;
  const trendConflicts = [];
  const trendSnapshotLimit = 8;
  const trendSnapshots = [];
  let trendSnapshotSequence = 0;
  let trendCompareBaseId = '', trendCompareTargetId = '';
  let trendConflictWindow = 'hours', trendConflictBucket = null;
  const emptyConflictSummary = '暂无可导出的冲突趋势汇总。';
  const trendConflictResults = new Map([
    ['pending', '待处理'], ['kept', '已保留本页'], ['loaded', '已加载本机'], ['other', '其他结束结果'],
  ]);
  const trendExportSchema = 'subhub.template-group-trend.v1';
  const trendFormats = new Map([['csv', 'CSV'], ['json', 'JSON']]);
  const trendIntervals = new Map([['5', '每 5 分钟'], ['60', '每小时'], ['1440', '每 24 小时']]);
  const trendReminders = new Map([
    ['off', '关闭提醒'], ['0', '仅就绪时'], ['1', '提前 1 分钟'], ['5', '提前 5 分钟'], ['15', '提前 15 分钟'], ['60', '提前 1 小时'],
  ]);

  function restoreClipboardFocus(trigger, target, shouldRestore) {
    if (!shouldRestore) return;
    const active = document.activeElement;
    if (active && active !== trigger && active !== document.body && active !== document.documentElement && active.isConnected !== false) return;
    target.focus();
    target.select?.();
  }

  function validText(value, length) {
    return typeof value === 'string' && value.length <= length &&
      !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|:\/\/|(?:token|key|password|secret)\s*[:=]|\bbearer\s+/i.test(value);
  }

  function validMinimum(value) {
    return Number.isInteger(value) && value >= 0 && value <= 5000;
  }

  function sameSettings(first, second) {
    return first.format === second.format && first.group === second.group && first.minimum === second.minimum;
  }

  function validTemplate(row) {
    return row && formats.has(row.format) && validText(row.name, 32) && row.name.trim() &&
      validText(row.group, 40) && validMinimum(row.minimum);
  }

  function restore() {
    if (!storageKey) return [];
    try {
      const raw = localStorage.getItem(storageKey);
      const rows = JSON.parse(raw ?? '[]');
      if (Array.isArray(rows)) {
        const restored = rows.slice(0, limit).filter(validTemplate)
          .map(({ name, format, group, minimum }) => ({ name, format, group, minimum }));
        if (new Set(restored.map(row => row.name)).size === rows.length) storedText = raw;
        return restored;
      }
    } catch {
      controls.Status.textContent = '无法读取本地模板，仍可选择内置格式。';
    }
    return [];
  }

  function restoreVersions() {
    historyText = undefined;
    if (!storageKey) return [];
    try {
      historyText = localStorage.getItem(historyKey);
      const rows = JSON.parse(historyText ?? '[]');
      if (Array.isArray(rows) && rows.length <= limit * versionLimit) {
        const valid = rows.filter(row => validTemplate(row) && Object.keys(row).length === 5 &&
          Number.isSafeInteger(row.time) && row.time > 0 && row.time <= 8640000000000000);
        return saved.flatMap(item => valid.filter(row => row.name === item.name).slice(0, versionLimit));
      }
    } catch {
      controls.Status.textContent ||= '无法读取模板版本记录，仍可复用当前模板。';
    }
    return [];
  }

  function nextVersions(next) {
    return next.flatMap(row => {
      const previous = saved.find(item => item.name === row.name);
      if (!previous) return [];
      const entries = versions.filter(item => item.name === row.name);
      if (!sameSettings(previous, row)) entries.unshift({ ...previous, time: Date.now() });
      return entries.slice(0, versionLimit);
    });
  }

  function writeOptional(key, text) {
    if (text === null) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
  }

  function persist(next, shared = null) {
    if (!storageKey) return false;
    const shares = shared ? nextShares(shared) : null;
    if (shared && !shares) return false;
    const registry = shares && JSON.stringify(shares);
    let wroteVersions = false, wroteRegistry = false;
    try {
      if (storedText !== localStorage.getItem(storageKey) || historyText !== localStorage.getItem(historyKey)) {
        controls.Status.textContent = '本机模板已变更或无法完整读取，模板库未修改。请刷新核对后重试。';
        return false;
      }
      const text = JSON.stringify(next);
      const history = nextVersions(next);
      const serialized = history.length ? JSON.stringify(history) : null;
      if (serialized !== historyText) {
        writeOptional(historyKey, serialized);
        wroteVersions = true;
      }
      if (shares) {
        writeOptional(registryKey, registry);
        wroteRegistry = true;
      }
      localStorage.setItem(storageKey, text);
      storedText = text;
      historyText = serialized;
      versions = history;
      saved = next;
      if (shares) {
        importedShares = shares;
        registryText = registry;
      }
    } catch {
      let incomplete = false;
      if (wroteRegistry) {
        try { writeOptional(registryKey, registryText); } catch { incomplete = true; }
      }
      if (wroteVersions) {
        try { writeOptional(historyKey, historyText); } catch { incomplete = true; }
      }
      controls.Status.textContent = incomplete ? '模板库未修改，关联记录写入异常。请刷新核对后重试。' : '本机存储不可用，模板库未修改。';
      return false;
    }
    closeTransfer();
    renderRegistry();
    return true;
  }

  function snapshot() {
    if (!controls || controls.root.hidden) return null;
    const selected = selectedTemplate();
    const format = controls.Format.value;
    const group = controls.Group.value.trim();
    const minimum = Number(controls.Minimum.value);
    if (!formats.has(format) || !validText(group, 40) || !validMinimum(minimum)) return null;
    const edited = controls.Picker.value === 'draft' || selected.format !== format || selected.group !== group || selected.minimum !== minimum;
    return { name: edited ? '自定义' : selected.name, format, group, minimum };
  }

  function selectedTemplate() {
    const index = Number(controls.Picker.value);
    return builtins[index] || saved[index - builtins.length] || builtins[0];
  }

  function hasDraft(row) {
    return Boolean(controls.Name.value) || controls.Format.value !== row.format ||
      controls.Group.value !== row.group || controls.Minimum.value !== String(row.minimum);
  }

  function selectedVersion() {
    const selected = selectedTemplate();
    if (!saved.includes(selected)) return null;
    return versions.filter(row => row.name === selected.name)[Number(controls.VersionPicker.value)];
  }

  function disarmRollback() {
    rollback = null;
    controls.VersionApply.hidden = controls.VersionCancel.hidden = true;
    controls.VersionRollback.hidden = !selectedVersion();
  }

  function compareVersion() {
    disarmRollback();
    const current = selectedTemplate();
    const target = selectedVersion();
    const diff = controls.VersionDiff;
    diff.replaceChildren();
    diff.hidden = !target;
    if (!target) return;
    const fields = [
      ['格式', formats.get(current.format), formats.get(target.format)],
      ['分组', current.group, target.group],
      ['至少新增', current.minimum, target.minimum],
    ];
    for (const [label, before, after] of fields) {
      const item = document.createElement('li');
      const from = before === '' ? '（空，自动分组）' : before;
      const to = after === '' ? '（空，自动分组）' : after;
      item.textContent = `${label}　${from}` + (before === after ? '（相同）' : ` → ${to}`);
      if (before !== after) item.className = 'template-version-change';
      diff.appendChild(item);
    }
    controls.VersionRollback.disabled = sameSettings(current, target);
  }

  function showVersions() {
    const selected = selectedTemplate();
    const local = saved.includes(selected);
    resetShareOutput();
    controls.ShareDuration.value = '0';
    controls.ShareNote.value = '';
    controls.ShareExport.disabled = !local || clipboardOperation !== null;
    controls.ShareNote.disabled = controls.ShareDuration.disabled = !local;
    const entries = local ? versions.filter(row => row.name === selected.name) : [];
    controls.Versions.hidden = !local;
    controls.VersionTitle.textContent = local ? `「${selected.name}」版本历史 · ${entries.length}/${versionLimit}` : '';
    controls.VersionPicker.replaceChildren(...entries.map((row, index) =>
      new Option(`前 ${index + 1} 版 · ${new Date(row.time).toLocaleString()} 存档`, String(index))));
    controls.VersionPicker.value = entries.length ? '0' : '';
    controls.VersionPicker.hidden = !entries.length;
    controls.VersionPicker.disabled = entries.length < 2;
    controls.VersionHint.textContent = entries.length ? '当前保存值 → 选中版本。回滚前会存档当前值。' : '修改参数后可保存新版本。';
    compareVersion();
  }

  function updateVersion(target, message) {
    const selected = selectedTemplate();
    if (!saved.includes(selected)) return;
    const { format, group, minimum } = target;
    const next = saved.map(row => row === selected ? { name: row.name, format, group, minimum } : row);
    if (!persist(next)) return;
    apply();
    controls.Status.textContent = message;
    (controls.VersionPicker.disabled ? controls.VersionRollback : controls.VersionPicker).focus();
  }

  function saveVersion() {
    const row = snapshot();
    if (!row) return indicate();
    if (controls.Name.value) {
      controls.Status.textContent = '另存请使用「另存模板」。更新所选模板前请清空新名称。';
      controls.Name.focus();
      return;
    }
    if (sameSettings(row, selectedTemplate())) {
      controls.Status.textContent = '参数未改变，未创建新版本。';
      return;
    }
    updateVersion(row, '已保存新版本，上一个版本可在本机回滚。');
  }

  function requestRollback() {
    const target = selectedVersion();
    const selected = selectedTemplate();
    if (!target || sameSettings(target, selected)) return;
    if (hasDraft(selected)) {
      disarmRollback();
      controls.Status.textContent = '存在未保存的草稿，请先保存或重新选择模板后再回滚。';
      return;
    }
    rollback = target;
    controls.VersionRollback.hidden = true;
    controls.VersionApply.hidden = controls.VersionCancel.hidden = false;
    controls.Status.textContent = `回滚「${selected.name}」将替换当前保存值，请核对差异。`;
    controls.VersionCancel.focus();
  }

  function confirmRollback() {
    if (!rollback || rollback !== selectedVersion()) return disarmRollback();
    if (hasDraft(selectedTemplate())) return requestRollback();
    updateVersion(rollback, '已回滚至所选版本，回滚前的值已存入版本历史。');
  }

  function buildVersions() {
    const section = document.createElement('section');
    controls.Versions = section;
    section.className = 'template-versions';
    section.setAttribute('aria-labelledby', 'templateVersionTitle');
    function add(tag, name, label, handler) {
      const node = document.createElement(tag);
      node.id = 'template' + name;
      if (label) node.textContent = label;
      if (handler) {
        node.type = 'button';
        node.className = 'btn btn-ghost';
        node.addEventListener('click', handler);
      }
      controls[name] = node;
      section.appendChild(node);
      return node;
    }
    add('strong', 'VersionTitle');
    add('button', 'VersionSave', '保存为新版本', saveVersion);
    add('p', 'VersionPolicy', `每个模板在本机保留最近 ${versionLimit} 个旧版本，同名替换也会存档。删除模板同时移除历史，导出不含历史。`);
    const picker = add('select', 'VersionPicker');
    picker.className = 'input select';
    picker.setAttribute('aria-label', '选择历史版本以比较差异');
    picker.addEventListener('change', compareVersion);
    add('p', 'VersionHint');
    const diff = add('ul', 'VersionDiff');
    diff.setAttribute('aria-live', 'polite');
    diff.setAttribute('aria-label', '当前模板与历史版本差异');
    add('button', 'VersionRollback', '回滚到所选版本', requestRollback);
    add('button', 'VersionCancel', '取消回滚', () => {
      disarmRollback();
      controls.Status.textContent = '已取消回滚，保存值未改变。';
      controls.VersionRollback.focus();
    });
    add('button', 'VersionApply', '确认回滚', confirmRollback).className = 'btn btn-primary';
    controls.root.appendChild(section);
  }

  function indicate() {
    disarmRollback();
    const current = snapshot();
    controls.Active.textContent = current ? current.name + (current.group ? ' · ' + current.group : '') : '参数无效，将使用默认导入';
    controls.Status.textContent = current ? '预览时将核对格式与新增数量，仍可调整分组。' : '请检查分组和新增预期（0–5000 的整数）。';
  }

  function apply() {
    if (controls.Picker.children.length > builtins.length + saved.length) refreshChoices(controls.Picker.value);
    const row = selectedTemplate();
    controls.Format.value = row.format;
    controls.Minimum.value = String(row.minimum);
    controls.Group.value = row.group;
    controls.Delete.disabled = !saved.includes(row);
    controls.Name.value = '';
    indicate();
    showVersions();
  }

  function refreshChoices(index) {
    controls.Picker.replaceChildren(...[...builtins, ...saved].map((row, position) =>
      new Option((position < builtins.length ? '内置 · ' : '本机 · ') + row.name, String(position))));
    if (index === 'draft') {
      const draft = new Option('自定义 · 已保留草稿', 'draft');
      draft.disabled = true;
      controls.Picker.appendChild(draft);
      controls.Delete.disabled = true;
    }
    controls.Picker.value = String(index);
    if (controls.Export) controls.Export.disabled = !saved.length;
    if (controls.ImportFile) controls.ImportFile.disabled = !storageKey;
  }

  function list(index = 0) {
    refreshChoices(index);
    apply();
  }

  function save() {
    const name = controls.Name.value.trim();
    const row = snapshot();
    if (!row) return indicate();
    if (!name || !validText(name, 32) || saved.some(item => item.name === name)) {
      controls.Status.textContent = '请用不同的短名称，不要填写链接。';
      controls.Name.focus();
      return;
    }
    if (saved.length >= limit) {
      controls.Status.textContent = '已保存 20 个模板，请先删除不再使用的模板。';
      return;
    }
    if (!persist([...saved, { ...row, name }])) return;
    list(builtins.length + saved.length - 1);
    controls.Status.textContent = '模板已保存到本机，重新选择即可复用。';
  }

  function remove() {
    const selected = selectedTemplate();
    if (!saved.includes(selected) || !persist(saved.filter(item => item !== selected))) return;
    list();
    controls.Picker.focus();
    controls.Status.textContent = '已删除所选模板，恢复自动识别。';
  }

  function exportTemplates() {
    if (!storageKey || !saved.length) return;
    try {
      const json = JSON.stringify({ version: 1, templates: saved }, null, 2);
      const link = document.createElement('a');
      link.download = 'subhub-templates.json';
      link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      link.click();
      controls.Status.textContent = `已请求下载 ${saved.length} 个本机模板，仅含名称、格式、分组与新增预期。`;
    } catch {
      controls.Status.textContent = '浏览器无法下载模板文件，请检查下载权限。';
    }
  }

  function resetShareOutput() {
    copySequence++;
    generatedShare = null;
    resetBatchOutput();
    controls.ShareOutput.value = '';
    controls.ShareDeadline.textContent = '';
    controls.ShareGenerated.hidden = true;
    controls.Renewal.hidden = true;
    controls.RenewPreview.textContent = '';
    refreshDeadlines();
  }

  function reviseShare() {
    if (!controls.ShareGenerated.hidden) controls.Status.textContent = '分享选项已变更，请重新复制分享码。';
    resetShareOutput();
  }

  function closeTransfer(keepInput = false) {
    readSequence++;
    pending = null;
    previewedShare = null;
    resetShareOutput();
    if (!keepInput) controls.ShareInput.value = '';
    controls.ShareRead.disabled = !storageKey || !controls.ShareInput.value.trim();
    controls.SharePreview.hidden = true;
    controls.SharePreview.textContent = '';
    if (!controls.ImportFile) return;
    controls.ImportFile.value = '';
    controls.ImportPreview.replaceChildren();
    controls.ImportPreview.hidden = controls.ImportCancel.hidden = controls.ImportApply.hidden = true;
    controls.ImportApply.disabled = true;
    controls.ImportApply.textContent = '确认合并';
  }

  function validateFile(data) {
    if (data?.version !== 1 || !Array.isArray(data.templates) || Object.keys(data).length !== 2) {
      return '需要版本 1 的模板 JSON，仅允许 version 和 templates 字段。';
    }
    if (!data.templates.length || data.templates.length > limit) return `每个文件需要 1–${limit} 个模板。`;
    const errors = [];
    const names = new Set();
    data.templates.forEach((row, index) => {
      const prefix = `第 ${index + 1} 项`;
      if (!row || typeof row !== 'object' || Object.keys(row).length !== 4 ||
          !validText(row.name, 32) || !row.name || row.name !== row.name.trim() ||
          !validText(row.group, 40) || row.group !== row.group.trim()) {
        errors.push(prefix + '字段异常，请检查名称、分组及敏感内容');
      } else if (!formats.has(row.format) || !validMinimum(row.minimum)) {
        errors.push(prefix + '格式或新增预期无效');
      } else if (names.has(row.name)) {
        errors.push(prefix + '与文件中其他模板同名');
      } else names.add(row.name);
    });
    return errors.join('。');
  }

  function validShareInfo(expiresAt, note) {
    return Number.isSafeInteger(expiresAt) && expiresAt >= 0 && expiresAt <= 8640000000000000 &&
      validText(note, 80) && note.trim() === note && !/[\ud800-\udfff<>\u2028\u2029]/u.test(note);
  }

  function shareExpired({ expiresAt }) {
    return expiresAt > 0 && expiresAt <= Date.now();
  }

  function shareDeadline(expiresAt) {
    return expiresAt ? `有效至 ${new Date(expiresAt).toLocaleString()}（本机时间）` : '不限期';
  }

  function shareDetails({ expiresAt, note }) {
    return shareDeadline(expiresAt) + (note ? ` · 备注「${note}」` : '');
  }

  function previewBlock(share) {
    return shareExpired(share) ? '分享码已过期，模板库未修改。请向发送者索取新的分享码。' : shareBlocked(shareFingerprint(share.template));
  }

  function refreshDeadlines() {
    if (deadlineTimer !== null) window.clearTimeout(deadlineTimer);
    deadlineTimer = null;
    const now = Date.now();
    let next = Infinity;
    function reminder(expiresAt) {
      if (!expiresAt) return '';
      if (expiresAt <= now) return ' · 已过期';
      const threshold = expiresAt - expiryLead;
      const soon = now >= threshold;
      next = Math.min(next, soon ? expiresAt : threshold);
      return soon ? ' · 24 小时内到期' : '';
    }
    if (generatedShare) {
      const warning = reminder(generatedShare.expiresAt);
      controls.ShareDeadline.textContent = shareDeadline(generatedShare.expiresAt) + warning;
      controls.ShareDeadline.className = warning ? 'template-warning' : '';
      renderRenewal();
    }
    renderBatchRenewal(now, controls.BatchRenewal.open ? reminder : null);
    if (trendPlan && !trendPlan.file) {
      const remindAt = trendReminderAt();
      next = Math.min(next, remindAt > now ? remindAt : trendPlan.dueAt);
    }
    if (previewedShare) {
      const { template, expiresAt } = previewedShare;
      const warning = reminder(expiresAt);
      const reason = previewBlock(previewedShare);
      const message = `只读预览 · 「${template.name}」 · ${describe(template)} · ${shareDetails(previewedShare)}` +
        (shareExpired(previewedShare) ? '' : warning) + '。' + (reason || '请确认来源后再合并。');
      if (controls.SharePreview.textContent !== message) controls.SharePreview.textContent = message;
      controls.SharePreview.className = warning ? 'template-warning' : '';
      if (pending && reason) {
        controls.ImportApply.disabled = true;
        controls.Status.textContent = reason;
      }
    }
    let soon = 0, expired = 0;
    for (const { entry, label, content, matches } of registryLabels) {
      const warning = reminder(entry.expiresAt);
      label.textContent = content + warning;
      label.className = entry.disabled || !matches || warning ? 'template-warning' : '';
      if (!warning || entry.disabled) continue;
      if (entry.expiresAt <= now) expired++;
      else soon++;
    }
    const title = '已导入分享码 · ' + (registryInvalid ? '记录异常' : `${importedShares.length}/${limit}`) +
      (soon ? ` · 24 小时内到期 ${soon}` : '') + (expired ? ` · 已过期 ${expired}` : '');
    if (controls.RegistryTitle.textContent !== title) controls.RegistryTitle.textContent = title;
    if (Number.isFinite(next)) deadlineTimer = window.setTimeout(refreshDeadlines, Math.min(next - now, 2147483647));
  }

  function encodeShare(template, expiresAt, note) {
    if (!validShareInfo(expiresAt, note) || validateFile({ version: 1, templates: [template] }) ||
        [template.name, template.group].some(value => /[\ud800-\udfff]/u.test(value))) return '';
    const extended = expiresAt || note;
    const payload = extended ? { template, expiresAt, note } : template;
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const code = (extended ? 'SHT2.' : 'SHT1.') + encoded;
    return code.length <= shareLimit ? code : '';
  }

  function decodeShare(code) {
    if (code.length > shareLimit || !/^SHT[12]\.[\w-]+$/.test(code)) return null;
    try {
      const raw = atob(code.slice(5).replace(/-/g, '+').replace(/_/g, '/'));
      const bytes = Uint8Array.from(raw, character => character.charCodeAt(0));
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const { template, expiresAt, note } = code.startsWith('SHT2.') ? payload : { template: payload, expiresAt: 0, note: '' };
      return encodeShare(template, expiresAt, note) === code ? { code, template, expiresAt, note } : null;
    } catch { return null; }
  }

  function shareFingerprint({ name, format, group, minimum }) {
    const text = JSON.stringify([name, format, group, minimum]);
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(text)) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
    }
    return hash.toString(16).padStart(16, '0');
  }

  function restoreRegistry() {
    importedShares = [];
    registryInvalid = false;
    registryText = undefined;
    controls.Registry.open = false;
    if (!registryKey) return;
    try {
      registryText = localStorage.getItem(registryKey);
      if (registryText === null) return;
      if (registryText.length > 16384) throw Error();
      const entries = JSON.parse(registryText);
      const seen = new Set();
      if (!Array.isArray(entries) || entries.length > limit) throw Error();
      for (const entry of entries) {
        const extended = entry && ('expiresAt' in entry || 'note' in entry);
        if (!entry || Object.keys(entry).length !== (extended ? 6 : 4) ||
            (extended && !validShareInfo(entry.expiresAt, entry.note)) || !validText(entry.name, 32) || !entry.name ||
            entry.name !== entry.name.trim() || typeof entry.id !== 'string' || !/^[a-f0-9]{16}$/.test(entry.id) ||
            seen.has(entry.id) || typeof entry.disabled !== 'boolean' || !Number.isSafeInteger(entry.time) ||
            entry.time <= 0 || entry.time > 8640000000000000) throw Error();
        seen.add(entry.id);
      }
      importedShares = entries;
    } catch {
      registryInvalid = true;
    }
  }

  function registryCurrent() {
    try {
      if (registryKey && registryText === localStorage.getItem(registryKey)) return true;
    } catch {}
    controls.Status.textContent = '分享码记录已变更或无法读取，未写入本机。请刷新后核对。';
    return false;
  }

  function shareBlocked(id) {
    if (registryInvalid) return '分享码记录异常，请先检查「已导入分享码」。';
    if (importedShares.some(entry => entry.id === id && entry.disabled)) return '此分享码已在本机停用，请先在列表恢复。';
    if (importedShares.length === limit && importedShares.every(entry => entry.disabled)) return '停用记录已满，请先恢复或移除一条。';
    return '';
  }

  function nextShares({ template, expiresAt, note }) {
    if (!registryCurrent()) return null;
    const id = shareFingerprint(template);
    const reason = shareBlocked(id);
    if (reason) {
      controls.Status.textContent = reason;
      return null;
    }
    const entries = importedShares.filter(entry => entry.id !== id);
    if (entries.length === limit) {
      const oldest = [...entries].reverse().find(entry => !entry.disabled);
      entries.splice(entries.indexOf(oldest), 1);
    }
    const entry = { id, name: template.name, time: Date.now(), disabled: false };
    if (expiresAt || note) Object.assign(entry, { expiresAt, note });
    return [entry, ...entries];
  }

  function updateRegistry(entries, message, index) {
    if (!registryCurrent()) return;
    const text = entries.length ? JSON.stringify(entries) : null;
    try {
      writeOptional(registryKey, text);
    } catch {
      controls.Status.textContent = '无法保存分享码记录，请检查本机存储权限。';
      return;
    }
    registryText = text;
    registryInvalid = false;
    importedShares = entries;
    if (previewedShare) closeTransfer(true);
    renderRegistry();
    controls.Status.textContent = message + ' 已保存的模板不变。';
    const rows = controls.RegistryList.children;
    (rows[Math.min(index, rows.length - 1)]?.children[1] || controls.RegistryTitle).focus();
  }

  function renderRegistry() {
    const current = batchShares.filter(entry => saved.includes(entry.template));
    if (current.length !== batchShares.length) setBatchShares(current);
    resetBatchOutput();
    const list = controls.RegistryList;
    list.replaceChildren();
    registryLabels = [];
    controls.Registry.hidden = !registryKey;
    controls.RegistryReset.hidden = !registryInvalid || registryText === undefined;
    controls.RegistryHelp.textContent = registryInvalid
      ? '无法读取记录。请检查本机存储。重置会清空本账号的分享码记录和停用标记。'
      : '只记录成功合并的分享码名称、指纹、备注和有效期，不保存原码。到期前 24 小时按本机时间提醒，过期不删除已导入模板。续期请向发送者索取新码并重新预览。同内容停用仅限本机当前账号，无法远程撤销。移除记录会同时解除停用。列表满时替换最早的未停用记录。';
    const active = importedShares;
    importedShares.forEach((entry, index) => {
      const current = saved.find(row => row.name === entry.name);
      const matches = current && shareFingerprint(current) === entry.id;
      const state = !current ? '关联失效 · 模板已删除' : matches ? '与本机模板一致' : '关联失效 · 模板已变更';
      const row = document.createElement('li');
      const label = document.createElement('span');
      const identity = `「${entry.name}」#${entry.id.slice(0, 8)}`;
      const content = `${identity} · ${new Date(entry.time).toLocaleString()} · ${entry.disabled ? '本机已停用 · ' : ''}${state} · ` +
        shareDetails({ expiresAt: entry.expiresAt || 0, note: entry.note || '' });
      registryLabels.push({ entry, label, content, matches });
      row.appendChild(label);
      function action(title, handler) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-ghost';
        button.textContent = title;
        button.setAttribute('aria-label', `${title} ${identity}`);
        button.addEventListener('click', () => {
          if (active === importedShares) handler();
        });
        row.appendChild(button);
      }
      action(entry.disabled ? '恢复接收' : '本机停用', () => {
        const entries = active.map(item => item === entry ? { ...entry, disabled: !entry.disabled } : item);
        updateRegistry(entries, entry.disabled ? '已恢复接收，请重新预览分享码。' : '已在本机停用此码。', index);
      });
      action('移除记录', () => updateRegistry(active.filter(item => item !== entry), '已移除记录及其停用标记。', index));
      list.appendChild(row);
    });
    refreshDeadlines();
  }

  function buildRegistry() {
    controls.Registry = document.createElement('details');
    controls.Registry.className = 'template-share-registry';
    for (const [tag, key] of [['summary', 'RegistryTitle'], ['p', 'RegistryHelp'], ['ul', 'RegistryList'], ['button', 'RegistryReset']]) {
      const node = document.createElement(tag);
      node.id = 'template' + key;
      controls[key] = node;
      controls.Registry.appendChild(node);
    }
    controls.RegistryList.setAttribute('aria-labelledby', 'templateRegistryTitle');
    controls.RegistryTitle.setAttribute('aria-live', 'polite');
    controls.RegistryReset.type = 'button';
    controls.RegistryReset.className = 'btn btn-danger-ghost';
    controls.RegistryReset.textContent = '重置损坏的记录并解除全部停用';
    controls.RegistryReset.addEventListener('click', () => {
      if (registryInvalid && registryText !== undefined) updateRegistry([], '已重置分享码记录。', 0);
    });
    controls.root.appendChild(controls.Registry);
  }

  function renewalDuration(section, name, text, onChange) {
    const label = document.createElement('label');
    label.textContent = text;
    const duration = document.createElement('select');
    duration.id = 'template' + name;
    duration.className = 'input select';
    duration.replaceChildren(...Array.from(durations, ([hours, text]) => new Option(text, hours)));
    duration.addEventListener('change', onChange);
    controls[name] = duration;
    label.appendChild(duration);
    section.appendChild(label);
  }

  function buildRenewal() {
    const section = document.createElement('div');
    section.className = 'template-renewal';
    section.id = 'templateRenewal';
    controls.Renewal = section;
    renewalDuration(section, 'RenewDuration', '续期时长', renderRenewal);
    const preview = document.createElement('p');
    preview.id = 'templateRenewPreview';
    preview.setAttribute('aria-live', 'polite');
    controls.RenewPreview = preview;
    section.appendChild(preview);
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'templateRenewCopy';
    button.className = 'btn btn-ghost';
    button.setAttribute('aria-describedby', 'templateRenewPreview');
    button.addEventListener('click', renewShare);
    controls.RenewCopy = button;
    section.appendChild(button);
    controls.ShareGenerated.after(section);
  }

  function renewalDeadline(expiresAt, duration, now) {
    return durations.has(duration) ? Math.max(now, expiresAt) + Number(duration) * shareHour : 0;
  }

  function renderRenewal() {
    if (!generatedShare?.expiresAt) return 0;
    const now = Date.now();
    const expired = generatedShare.expiresAt <= now;
    const duration = controls.RenewDuration.value;
    const deadline = renewalDeadline(generatedShare.expiresAt, duration, now);
    controls.Renewal.hidden = false;
    controls.RenewCopy.textContent = expired ? '重新生成并复制' : '续期并复制新码';
    controls.RenewCopy.disabled = !deadline || clipboardOperation !== null;
    controls.RenewPreview.textContent = controls.RenewCopy.disabled ? '请选择续期时长。' :
      (expired ? '原码已过期，从复制时起算' : '从原截止时间延长') +
      `，新码预计${shareDeadline(deadline)}。保留备注，原码不变，请将新码发给接收方。`;
    return deadline;
  }

  function templatesCurrent() {
    try {
      if (storedText !== undefined && localStorage.getItem(storageKey) === storedText) return true;
    } catch {}
    controls.Status.textContent = '本机模板已变更或无法读取，未续期。请刷新后重试。';
    return false;
  }

  function renewShare() {
    if (clipboardOperation !== null) return;
    const deadline = renderRenewal();
    if (!deadline || !storageKey || generatedShare.template !== selectedTemplate()) return;
    const { template, note } = generatedShare;
    if (!templatesCurrent() || !registryCurrent()) return;
    const id = shareFingerprint(template);
    if (renewalBlocked(id)) {
      controls.Status.textContent = '分享码记录异常或本机已停用，请检查「已导入分享码」。';
      return;
    }
    return publishShare(template, deadline, note, true);
  }

  function renewalBlocked(id) {
    return registryInvalid || importedShares.some(entry => entry.disabled && entry.id === id);
  }

  function visibleBatch() {
    return batchFilter === 'all' ? batchShares : batchShares.filter(entry => entry.folder === batchFilter);
  }

  function cancelDissolve() {
    if (dissolvingGroup !== null) controls.BatchGroupStatus.textContent = '';
    dissolvingGroup = null;
    controls.BatchDissolve.textContent = '解散当前组';
    controls.BatchKeepGroup.hidden = true;
  }

  function listBatchGroups(target = controls.BatchTarget.value) {
    cancelDissolve();
    const choices = () => [['', '未分组'], ...batchGroups].map(([key, name]) => {
      const count = batchShares.filter(entry => entry.folder === key).length;
      return new Option(`${name}（${count}）`, key);
    });
    controls.BatchFilter.replaceChildren(new Option(`全部分组（${batchShares.length}）`, 'all'), ...choices());
    controls.BatchFilter.value = batchFilter;
    controls.BatchTarget.replaceChildren(...choices());
    controls.BatchTarget.value = batchGroups.has(target) ? target : '';
    controls.BatchRename.disabled = controls.BatchDissolve.disabled = !batchGroups.has(batchFilter);
    controls.BatchClear.disabled = batchFilter !== 'all';
    const rows = visibleBatch();
    controls.BatchList.replaceChildren(...rows.map(entry => entry.row));
    controls.BatchEmpty.hidden = rows.length > 0;
  }

  function changeBatchGroup(folder, message) {
    batchFilter = folder;
    for (const { box } of batchShares) box.checked = false;
    controls.BatchGroupName.value = '';
    listBatchGroups();
    controls.BatchGroupStatus.textContent = message;
    reviseBatch();
  }

  function saveBatchGroup(rename) {
    if (!batchShares.length || (rename && !batchGroups.has(batchFilter))) return;
    const input = controls.BatchGroupName;
    const name = input.value.normalize('NFKC').trim().replace(/ +/g, ' ');
    const reserved = ['全部分组', '未分组', ...[...batchGroups]
      .filter(([key]) => !rename || key !== batchFilter)
      .map(([, value]) => value)];
    cancelDissolve();
    let error = '';
    if (!name || !validText(name, 32) || /[\ud800-\udfff]/u.test(name)) {
      error = '请输入 1–32 字的组名，请勿填写链接、密钥或控制字符。';
    } else if (reserved.some(value => value.toLowerCase() === name.toLowerCase())) {
      error = '该组名已存在，请换一个名称。';
    } else if (!rename && batchGroups.size >= limit) {
      error = `本页最多 ${limit} 个自定义分组，请先解散不用的组。`;
    }
    if (error) {
      controls.BatchGroupStatus.textContent = error;
      input.focus();
      return;
    }
    const folder = rename ? batchFilter : String(++batchGroupSequence);
    batchGroups.set(folder, name);
    input.value = '';
    listBatchGroups(rename ? controls.BatchTarget.value : folder);
    reviseBatch();
    controls.BatchGroupStatus.textContent = rename ? `当前组已更名为「${name}」。` : `已新建「${name}」，可将勾选的分享码移入此组。`;
    (rename ? controls.BatchFilter : controls.BatchTarget).focus();
  }

  function dissolveBatchGroup() {
    if (!batchGroups.has(batchFilter)) return;
    const name = batchGroups.get(batchFilter);
    const entries = visibleBatch();
    if (dissolvingGroup !== batchFilter) {
      if (batchGroupPlan) reviseBatch();
      dissolvingGroup = batchFilter;
      controls.BatchDissolve.textContent = '确认解散当前组';
      controls.BatchKeepGroup.hidden = false;
      controls.BatchGroupStatus.textContent = `解散「${name}」后，全部 ${entries.length} 个码将移到未分组，不会改变原码有效期。`;
      return;
    }
    for (const entry of entries) entry.folder = '';
    batchGroups.delete(batchFilter);
    changeBatchGroup('', `已解散「${name}」，${entries.length} 个码已移到未分组。`);
    controls.BatchFilter.focus();
  }

  function movableShares() {
    const target = controls.BatchTarget.value;
    if (target && !batchGroups.has(target)) return [];
    return visibleBatch().filter(entry => entry.box.checked && !renewalBlocked(entry.id) && entry.folder !== target);
  }

  function moveBatchShares() {
    const entries = movableShares();
    if (!entries.length) return;
    const target = controls.BatchTarget.value;
    for (const entry of entries) entry.folder = target;
    changeBatchGroup(target, `已移动 ${entries.length} 个分享码，当前显示「${batchGroups.get(target) || '未分组'}」。`);
    controls.BatchFilter.focus();
  }

  function buildGroupStats(add) {
    const details = add('details', 'BatchStats');
    details.className = 'template-batch-stats';
    add('summary', 'BatchStatsTitle', '分组统计', null, details);
    add('p', 'BatchStatsHelp', '统计本页限时原码。可续期包括临期和已过期，跳过停用或记录异常的码。切换组会取消勾选并清除续期结果。', null, details);
    const cards = add('div', 'BatchStatsCards', '', null, details);
    cards.setAttribute('role', 'group');
    cards.setAttribute('aria-label', '按分享码分组查看续期情况');
    cards.setAttribute('aria-describedby', 'templateBatchStatsHelp');
    const trend = add('section', 'BatchTrend', '', null, details);
    trend.className = 'template-batch-trend';
    trend.setAttribute('aria-labelledby', 'templateBatchTrendTitle');
    add('strong', 'BatchTrendTitle', '当前分组趋势', null, trend);
    const label = add('label', 'BatchTrendLabel', '趋势指标', null, trend);
    const metric = add('select', 'BatchTrendMetric', '', null, label);
    metric.className = 'input select';
    metric.setAttribute('aria-describedby', 'templateBatchTrendHelp');
    for (const [key, name] of trendMetrics) metric.appendChild(new Option(name, key));
    metric.value = 'soon';
    metric.addEventListener('change', () => {
      if (!trendMetrics.has(metric.value)) metric.value = 'soon';
      refreshDeadlines();
    });
    add('p', 'BatchTrendHelp', `按上方所选组展示最近 ${trendLimit} 次统计变化，按先后顺序排列，不是等间隔采样。仅本页记录。`, null, trend);
    add('p', 'BatchTrendSummary', '', null, trend).setAttribute('role', 'status');
    const chart = add('div', 'BatchTrendBars', '', null, trend);
    chart.setAttribute('role', 'img');
    const history = add('details', 'BatchTrendHistory', '', null, trend);
    add('summary', 'BatchTrendHistoryTitle', '查看各次统计（本机时间）', null, history);
    add('ol', 'BatchTrendList', '', null, history);
    const actions = add('div', 'BatchTrendExportActions', '', null, trend);
    actions.className = 'template-batch-trend-actions';
    add('button', 'BatchTrendExportCsv', '导出趋势 CSV', () => exportGroupTrend('csv'), actions);
    add('button', 'BatchTrendExportJson', '导出趋势 JSON', () => exportGroupTrend('json'), actions);
    add('p', 'BatchTrendExportStatus', '', null, trend).setAttribute('role', 'status');
    buildTrendPlan(add, trend);
  }

  function buildTrendPlan(add, trend) {
    const panel = add('section', 'BatchTrendPlan', '', null, trend);
    panel.className = 'template-batch-trend-plan';
    panel.setAttribute('aria-labelledby', 'templateBatchTrendPlanTitle');
    add('strong', 'BatchTrendPlanTitle', '趋势导出计划', null, panel);
    add('p', 'BatchTrendPlanHelp', '仅本页生效，按当前组和指标生成快照，手动下载后重新计时。切换或重命名分组、更改指标、清空列表、刷新或切换账号会取消计划并丢弃快照。', null, panel);
    const options = add('div', 'BatchTrendPlanOptions', '', null, panel);
    function choice(name, title, choices) {
      const label = add('label', name + 'Label', title, null, options);
      const select = add('select', name, '', null, label);
      select.className = 'input select';
      select.autocomplete = 'off';
      for (const [value, text] of choices) select.appendChild(new Option(text, value));
    }
    choice('BatchTrendPlanFormat', '快照格式', trendFormats);
    choice('BatchTrendPlanInterval', '生成周期', trendIntervals);
    choice('BatchTrendPlanReminder', '页内提醒', trendReminders);
    add('p', 'BatchTrendPlanReminderHelp', '提前时间须短于生成周期。选择提前提醒时，快照就绪后还会再提醒一次。可随时关闭提醒，计划照常运行。', null, panel);
    controls.BatchTrendPlanReminder.setAttribute('aria-describedby', 'templateBatchTrendPlanReminderHelp');
    controls.BatchTrendPlanInterval.addEventListener('change', () => loadTrendPreferences());
    controls.BatchTrendPlanReminder.addEventListener('change', changeTrendReminder);
    buildTrendPreferences(add, panel);
    const actions = add('div', 'BatchTrendPlanActions', '', null, panel);
    actions.className = 'template-batch-trend-actions';
    add('button', 'BatchTrendPlanStart', '启用计划', startTrendPlan, actions)
      .setAttribute('aria-describedby', 'templateBatchTrendPlanHelp');
    add('button', 'BatchTrendPlanDownload', '下载快照', downloadTrendSnapshot, actions)
      .setAttribute('aria-describedby', 'templateBatchTrendPlanStatus');
    add('button', 'BatchTrendPlanCancel', '取消计划', () => {
      trendPlan = null;
      controls.BatchTrendPlanStatus.textContent = '已取消趋势导出计划。';
      refreshDeadlines();
      controls.BatchTrendPlanStart.focus();
    }, actions);
    add('p', 'BatchTrendPlanStatus', '', null, panel).setAttribute('role', 'status');
    const notice = document.createElement('div');
    controls.BatchTrendPlanNotice = notice;
    notice.id = 'templateBatchTrendPlanNotice';
    notice.className = 'template-trend-notice';
    notice.hidden = true;
    const message = add('p', 'BatchTrendPlanMessage', '', null, notice);
    message.setAttribute('role', 'status');
    message.setAttribute('aria-atomic', 'true');
    const shortcuts = add('div', 'BatchTrendPlanShortcuts', '', null, notice);
    shortcuts.className = 'template-batch-trend-actions';
    add('button', 'BatchTrendPlanJump', '前往导出计划', () => {
      if (!trendPlan || notice.hidden) return;
      controls.root.open = controls.BatchRenewal.open = controls.BatchStats.open = true;
      (trendPlan.file ? controls.BatchTrendPlanDownload : controls.BatchTrendPlanReminder).focus();
    }, shortcuts).setAttribute('aria-controls', 'templateBatchTrendPlan');
    add('button', 'BatchTrendPlanDismiss', '收起本次提醒', () => {
      if (!trendPlan || notice.hidden) return;
      trendPlan.dismissed = trendPlan.file ? 'ready' : 'soon';
      refreshDeadlines();
      const target = !controls.root.open ? controls.Active.parentElement : !controls.BatchRenewal.open ? controls.BatchTitle :
        !controls.BatchStats.open ? controls.BatchStatsTitle : controls.BatchTrendPlanReminder;
      target?.focus();
    }, shortcuts).setAttribute('aria-describedby', 'templateBatchTrendPlanMessage');
    controls.root.after(notice);
  }

  function validTrendReminder(value, interval) {
    return trendIntervals.has(interval) && trendReminders.has(value) && (value === 'off' || Number(value) < Number(interval));
  }

  function buildTrendPreferences(add, panel) {
    const group = add('div', 'BatchTrendPreferences', '', null, panel);
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', 'templateBatchTrendPreferenceTitle');
    add('strong', 'BatchTrendPreferenceTitle', '提醒偏好', null, group);
    add('p', 'BatchTrendPreferenceHelp', '更改提醒立即在本页生效。切换周期或重开页面会载入本机当前账号的已保存偏好。其他标签页的更改不会替换本页未保存的选择或运行中的提醒。计划和快照仅保留在本页。', null, group);
    add('div', 'BatchTrendPreferencePreview', '', null, group);
    const sync = add('p', 'BatchTrendPreferenceSync', '', null, group);
    const actions = add('div', 'BatchTrendPreferenceActions', '', null, group);
    actions.className = 'template-batch-trend-actions';
    const description = 'templateBatchTrendPreferenceHelp templateBatchTrendPreferencePreview';
    add('button', 'BatchTrendPreferenceLoad', '加载本机最新偏好', () => resolveTrendPreference(false), actions)
      .setAttribute('aria-describedby', 'templateBatchTrendPreferenceSync');
    add('button', 'BatchTrendPreferenceKeep', '保留本页选择', () => resolveTrendPreference(true), actions)
      .setAttribute('aria-describedby', 'templateBatchTrendPreferenceSync');
    add('button', 'BatchTrendPreferenceSave', '保存本周期偏好', () => saveTrendPreference(false), actions)
      .setAttribute('aria-describedby', description);
    add('button', 'BatchTrendPreferenceReset', '恢复本周期默认', () => saveTrendPreference(true), actions)
      .setAttribute('aria-describedby', description);
    const status = add('p', 'BatchTrendPreferenceStatus', '', null, group);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    sync.setAttribute('aria-live', 'polite');
    const history = add('details', 'BatchTrendPreferenceHistory', '', null, group);
    add('summary', 'BatchTrendPreferenceHistoryTitle', '', null, history);
    add('p', 'BatchTrendPreferenceHistoryHelp', `仅本页保留当前账号最近 ${trendConflictLimit} 条冲突，按本机时间从新到旧排列。趋势合并所有周期，不受分享码分组筛选影响。明细导出始终包含本页全部最近 ${trendConflictLimit} 条记录，清空也针对全部记录。明细仅含 UTC 时间、周期、本页与本机提醒及处理结果。刷新、清空本页全部码或切换账号后清除。清空记录不影响当前选择和计划。`, null, history);
    buildTrendConflictChart(add, history);
    const list = add('ol', 'BatchTrendPreferenceHistoryList', '', null, history);
    list.setAttribute('aria-labelledby', 'templateBatchTrendPreferenceHistoryTitle');
    list.setAttribute('aria-describedby', 'templateBatchTrendPreferenceHistoryHelp templateBatchTrendPreferenceHistoryTrendSummary');
    const historyActions = add('div', 'BatchTrendPreferenceHistoryActions', '', null, history);
    historyActions.className = 'template-batch-trend-actions';
    add('button', 'BatchTrendPreferenceHistoryExportJson', '导出冲突记录 JSON', () => exportTrendConflicts('json'), historyActions)
      .setAttribute('aria-describedby', 'templateBatchTrendPreferenceHistoryHelp');
    add('button', 'BatchTrendPreferenceHistoryExportCsv', '导出冲突记录 CSV', () => exportTrendConflicts('csv'), historyActions)
      .setAttribute('aria-describedby', 'templateBatchTrendPreferenceHistoryHelp');
    add('button', 'BatchTrendPreferenceHistoryClear', '清空冲突记录', () => {
      trendConflicts.length = 0;
      trendSnapshots.length = 0;
      trendConflictWindow = 'hours';
      renderTrendConflicts();
      listTrendSnapshots('已清空冲突记录及对应快照。');
      controls.BatchTrendPreferenceHistoryTitle.focus();
    }, historyActions).setAttribute('aria-controls', 'templateBatchTrendPreferenceHistoryList');
    add('p', 'BatchTrendPreferenceHistoryExportStatus', '', null, history).setAttribute('role', 'status');
  }

  function buildTrendConflictChart(add, history) {
    const trend = add('div', 'BatchTrendPreferenceHistoryTrend', '', null, history);
    trend.className = 'template-conflict-trend';
    trend.setAttribute('role', 'group');
    trend.setAttribute('aria-labelledby', 'templateBatchTrendPreferenceHistoryTrendTitle');
    add('strong', 'BatchTrendPreferenceHistoryTrendTitle', '冲突趋势', null, trend);
    add('p', 'BatchTrendPreferenceHistoryTrendHelp', '小时窗口从最新冲突的本机整点向前分桶；日窗口按本地日历日向前分桶，夏令时日可能有 23 或 25 小时。柱图按时间从早到晚排列，空柱表示该时段没有保留记录。其他结束结果包括覆盖、恢复默认、偏好再次变化等。点击或按回车、空格筛选列表，再次选择取消筛选。', null, trend);
    const windowActions = add('div', 'BatchTrendPreferenceHistoryTrendWindows', '', null, trend);
    windowActions.className = 'template-batch-trend-actions';
    windowActions.setAttribute('role', 'group');
    windowActions.setAttribute('aria-label', '冲突趋势时间窗口');
    add('button', 'BatchTrendPreferenceHistoryTrendHours', '最近 6 小时', () => setTrendConflictWindow('hours'), windowActions)
      .setAttribute('aria-pressed', 'true');
    add('button', 'BatchTrendPreferenceHistoryTrendDays', '最近 7 天', () => setTrendConflictWindow('days'), windowActions)
      .setAttribute('aria-pressed', 'false');
    const chart = add('div', 'BatchTrendPreferenceHistoryTrendChart', '', null, trend);
    chart.setAttribute('role', 'group');
    chart.setAttribute('aria-label', '冲突记录时段柱图，选择柱子筛选下面的冲突列表');
    chart.setAttribute('aria-describedby', 'templateBatchTrendPreferenceHistoryTrendHelp templateBatchTrendPreferenceHistoryTrendSummary');
    const legend = add('div', 'BatchTrendPreferenceHistoryTrendLegend', '', null, trend);
    legend.className = 'template-conflict-legend';
    for (const result of trendConflictResults.keys()) {
      const item = document.createElement('span');
      item.className = 'template-conflict-result-' + result;
      legend.appendChild(item);
    }
    const summary = add('p', 'BatchTrendPreferenceHistoryTrendSummary', '', null, trend);
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-atomic', 'true');
    add('button', 'BatchTrendPreferenceHistoryTrendAll', '显示全部记录', () => {
      trendConflictBucket = null;
      renderTrendConflictList();
      controls.BatchTrendPreferenceHistoryList.focus();
    }, trend).setAttribute('aria-controls', 'templateBatchTrendPreferenceHistoryList');
    add('p', 'BatchTrendPreferenceHistoryTrendExportHelp', '趋势汇总包含当前窗口的全部时段（含空时段）、各类处理结果计数、总数和窗口外条数。起止时间使用 UTC，包含开始时间，不含结束时间。筛选只标记选中时段，文件不含冲突明细。', null, trend);
    const actions = add('div', 'BatchTrendPreferenceHistoryTrendExportActions', '', null, trend);
    actions.className = 'template-batch-trend-actions';
    const description = 'templateBatchTrendPreferenceHistoryTrendExportHelp templateBatchTrendPreferenceHistoryTrendSummary';
    add('button', 'BatchTrendPreferenceHistoryTrendExportJson', '导出趋势汇总 JSON', () => exportTrendConflictSummary('json'), actions)
      .setAttribute('aria-describedby', description);
    add('button', 'BatchTrendPreferenceHistoryTrendExportCsv', '导出趋势汇总 CSV', () => exportTrendConflictSummary('csv'), actions)
      .setAttribute('aria-describedby', description);
    const status = add('p', 'BatchTrendPreferenceHistoryTrendExportStatus', '', null, trend);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    buildTrendSnapshots(add, trend);
  }

  function buildTrendSnapshots(add, trend) {
    const panel = add('details', 'BatchTrendSnapshots', '', null, trend);
    add('summary', 'BatchTrendSnapshotsTitle', '冲突趋势快照', null, panel);
    add('p', 'BatchTrendSnapshotsHelp', `本页保留最近 ${trendSnapshotLimit} 份手动快照。保存整个窗口的统计和选中标记，不含冲突明细。清空记录、清空本页全部码、刷新或切换账号时清除。`, null, panel);
    const capture = add('button', 'BatchTrendSnapshotCapture', '保存当前趋势快照', captureTrendSnapshot, panel);
    capture.setAttribute('aria-describedby', 'templateBatchTrendSnapshotsHelp templateBatchTrendPreferenceHistoryTrendSummary');
    const label = add('label', 'BatchTrendSnapshotLabel', '查看快照（UTC）', null, panel);
    const picker = add('select', 'BatchTrendSnapshotPicker', '', null, label);
    picker.className = 'input select';
    picker.autocomplete = 'off';
    picker.setAttribute('aria-controls', 'templateBatchTrendSnapshotSummary templateBatchTrendSnapshotRows');
    picker.addEventListener('change', () => renderTrendSnapshot());
    add('p', 'BatchTrendSnapshotSummary', '', null, panel).setAttribute('aria-live', 'polite');
    const rows = add('ol', 'BatchTrendSnapshotRows', '', null, panel);
    rows.setAttribute('aria-label', '快照各时段的处理结果，时间为 UTC');
    const compare = add('section', 'BatchTrendSnapshotCompare', '', null, panel);
    compare.className = 'template-conflict-snapshot-compare';
    add('h3', 'BatchTrendSnapshotCompareTitle', '快照对比', null, compare);
    add('p', 'BatchTrendSnapshotCompareHelp', '只对照同粒度且 UTC 起止边界完全一致的重合时段；缺少的时段明确列出，不按零计算。窗口外总量仅在全部时段完整对齐时比较。', null, compare);
    const selectors = add('div', 'BatchTrendSnapshotCompareSelectors', '', null, compare);
    selectors.className = 'template-batch-trend-actions';
    for (const [name, labelText] of [['Base', '基准快照'], ['Target', '目标快照']]) {
      const label = add('label', `BatchTrendSnapshotCompare${name}Label`, labelText, null, selectors);
      const select = add('select', `BatchTrendSnapshotCompare${name}`, '', null, label);
      select.className = 'input select';
      select.addEventListener('change', () => {
        if (name === 'Base') trendCompareBaseId = select.value;
        else trendCompareTargetId = select.value;
        renderTrendSnapshotComparison();
      });
    }
    add('button', 'BatchTrendSnapshotCompareSwap', '交换基准与目标', () => {
      [trendCompareBaseId, trendCompareTargetId] = [trendCompareTargetId, trendCompareBaseId];
      listTrendSnapshots();
    }, selectors);
    add('p', 'BatchTrendSnapshotCompareSummary', '', null, compare).setAttribute('aria-live', 'polite');
    const compareRows = add('ol', 'BatchTrendSnapshotCompareRows', '', null, compare);
    compareRows.setAttribute('aria-label', '快照对比结果，时间为 UTC');
    const actions = add('div', 'BatchTrendSnapshotActions', '', null, panel);
    actions.className = 'template-batch-trend-actions';
    add('button', 'BatchTrendSnapshotExport', '下载所选快照 JSON', exportTrendSnapshot, actions);
    add('button', 'BatchTrendSnapshotRemove', '移除所选快照', () => {
      const snapshot = selectedTrendSnapshot();
      if (!snapshot) return;
      trendSnapshots.splice(trendSnapshots.indexOf(snapshot), 1);
      if (trendCompareBaseId === snapshot.id) trendCompareBaseId = '';
      if (trendCompareTargetId === snapshot.id) trendCompareTargetId = '';
      listTrendSnapshots('已移除所选快照，原冲突记录不变。');
      (picker.disabled ? capture : picker).focus();
    }, actions);
    add('p', 'BatchTrendSnapshotStatus', '', null, panel).setAttribute('role', 'status');
  }

  function currentTrendSummary() {
    const { buckets, totals, outsideCount } = trendConflictBuckets();
    const rows = buckets.map(({ start, end, rows, pending, kept, loaded, other }) => ({
      startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), selected: start === trendConflictBucket,
      total: rows.length, pending, kept, loaded, other,
    }));
    return { window: trendConflictWindow, totals, outsideCount, rows };
  }

  function captureTrendSnapshot() {
    if (!storageKey || !trendPreferencePrefix || !batchShares.length || !trendConflicts.length) return;
    const snapshot = { id: String(++trendSnapshotSequence), capturedAt: new Date().toISOString(), data: currentTrendSummary() };
    trendSnapshots.unshift(snapshot);
    const evicted = trendSnapshots.splice(trendSnapshotLimit).length;
    listTrendSnapshots(evicted ? '已保存快照，最早的一份已移出。' : '已保存快照。');
  }

  function listTrendSnapshots(message = '') {
    const picker = controls.BatchTrendSnapshotPicker;
    controls.BatchTrendSnapshotsTitle.textContent = `冲突趋势快照 · ${trendSnapshots.length}/${trendSnapshotLimit}`;
    picker.replaceChildren(...trendSnapshots.map(({ id, capturedAt, data }, index) => {
      const windowLabel = data.window === 'hours' ? '6 小时' : '7 天';
      return new Option(`${index + 1} · ${capturedAt.slice(0, 19).replace('T', ' ')} · ${windowLabel} · ${data.totals.total} 条`, id);
    }));
    picker.value = trendSnapshots[0]?.id || '';
    picker.disabled = trendSnapshots.length < 2;
    const validIds = new Set(trendSnapshots.map(snapshot => snapshot.id));
    if (!validIds.has(trendCompareBaseId)) trendCompareBaseId = '';
    if (!validIds.has(trendCompareTargetId)) trendCompareTargetId = '';
    if (trendSnapshots.length > 1) {
      trendCompareBaseId ||= trendSnapshots.at(-1).id;
      trendCompareTargetId ||= trendSnapshots[0].id;
      if (trendCompareBaseId === trendCompareTargetId) {
        trendCompareBaseId = trendSnapshots.at(-1).id;
        trendCompareTargetId = trendSnapshots[0].id;
      }
    }
    for (const [name, selected] of [['Base', trendCompareBaseId], ['Target', trendCompareTargetId]]) {
      const select = controls[`BatchTrendSnapshotCompare${name}`];
      if (!select) continue;
      const options = trendSnapshots.map(({ id, capturedAt, data }, index) =>
        new Option(`${index + 1} · ${capturedAt.slice(0, 19).replace('T', ' ')} · ${data.window === 'hours' ? '6 小时' : '7 天'}`, id));
      select.replaceChildren(...options);
      select.value = selected;
      select.disabled = trendSnapshots.length < 2;
    }
    renderTrendSnapshot(message);
    renderTrendSnapshotComparison();
  }

  function renderTrendSnapshotComparison() {
    const baseSelect = controls.BatchTrendSnapshotCompareBase;
    const targetSelect = controls.BatchTrendSnapshotCompareTarget;
    const summary = controls.BatchTrendSnapshotCompareSummary;
    const rows = controls.BatchTrendSnapshotCompareRows;
    const swap = controls.BatchTrendSnapshotCompareSwap;
    if (!baseSelect || !targetSelect) return;
    const base = trendSnapshots.find(snapshot => snapshot.id === baseSelect.value);
    const target = trendSnapshots.find(snapshot => snapshot.id === targetSelect.value);
    swap.disabled = !base || !target || base.id === target.id;
    rows.replaceChildren();
    if (!base || !target || base.id === target.id) {
      summary.textContent = trendSnapshots.length < 2 ? '至少保存两份快照后可对比。' : '请选择两份不同的有效快照。';
      return;
    }
    if (base.data.window !== target.data.window) {
      summary.textContent = `粒度不同（${base.data.window === 'hours' ? '小时' : '日'}与${target.data.window === 'hours' ? '小时' : '日'}），无法计算差值。`;
      return;
    }
    const baseByWindow = new Map(base.data.rows.map(row => [`${row.startAt}/${row.endAt}`, row]));
    const targetByWindow = new Map(target.data.rows.map(row => [`${row.startAt}/${row.endAt}`, row]));
    const keys = [...new Set([...baseByWindow.keys(), ...targetByWindow.keys()])].sort();
    const overlap = keys.filter(key => baseByWindow.has(key) && targetByWindow.has(key));
    const missingBase = keys.filter(key => !baseByWindow.has(key));
    const missingTarget = keys.filter(key => !targetByWindow.has(key));
    const fields = ['total', ...trendConflictResults.keys()];
    const totalChange = Object.fromEntries(fields.map(field => [field,
      overlap.reduce((sum, key) => sum + targetByWindow.get(key)[field] - baseByWindow.get(key)[field], 0)]));
    const signed = value => `${value > 0 ? '+' : ''}${value}`;
    const resultLabel = field => field === 'total' ? '冲突合计' : trendConflictResults.get(field);
    const formatTotals = totals => fields.map(field => `${resultLabel(field)} ${totals[field]}`).join(' · ');
    const windowText = key => {
      const [start, end] = key.split('/');
      return `${start.slice(0, 16).replace('T', ' ')}–${end.slice(11, 16)} UTC`;
    };
    summary.textContent = `${base.capturedAt} → ${target.capturedAt} · 重合 ${overlap.length}/${keys.length} 个时段` +
      (overlap.length ? ` · 目标减基准：${fields.map(field => `${resultLabel(field)} ${signed(totalChange[field])}`).join(' · ')}` : ' · 没有可对齐的重合时段');
    if (!missingBase.length && !missingTarget.length && base.data.rows.length === target.data.rows.length) {
      summary.textContent += ` · 窗口外 ${signed(target.data.outsideCount - base.data.outsideCount)}`;
    }
    for (const key of keys) {
      const saved = baseByWindow.get(key);
      const latest = targetByWindow.get(key);
      const item = document.createElement('li');
      item.textContent = !saved ? `${windowText(key)} · 基准缺失，目标：${formatTotals(latest)}`
        : !latest ? `${windowText(key)} · 目标缺失，基准：${formatTotals(saved)}`
          : `${windowText(key)} · ${fields.map(field => `${resultLabel(field)} ${signed(latest[field] - saved[field])}（${saved[field]} → ${latest[field]}）`).join(' · ')}`;
      rows.appendChild(item);
    }
  }

  function selectedTrendSnapshot() {
    if (!storageKey || !batchShares.length || !trendConflicts.length) return null;
    return trendSnapshots.find(snapshot => snapshot.id === controls.BatchTrendSnapshotPicker.value);
  }

  function renderTrendSnapshot(message = '', live) {
    const snapshot = selectedTrendSnapshot();
    const summary = controls.BatchTrendSnapshotSummary;
    const rows = controls.BatchTrendSnapshotRows;
    controls.BatchTrendSnapshotExport.disabled = controls.BatchTrendSnapshotRemove.disabled = !snapshot;
    controls.BatchTrendSnapshotCapture.disabled = !storageKey || !trendPreferencePrefix || !batchShares.length || !trendConflicts.length;
    controls.BatchTrendSnapshotStatus.textContent = message;
    rows.hidden = !snapshot;
    if (!snapshot) {
      summary.textContent = trendSnapshots.length ? '请选择有效快照。' : '本页尚无冲突趋势快照。';
      rows.replaceChildren();
      return;
    }
    const { data, capturedAt } = snapshot;
    const current = live || trendConflictBuckets();
    const aligned = data.window === trendConflictWindow && data.rows.every((row, index) => {
      const bucket = current.buckets[index];
      return bucket.start === Date.parse(row.startAt) && bucket.end === Date.parse(row.endAt);
    });
    const results = (saved, latest) => [...trendConflictResults].map(([key, label]) =>
      `${label} ${saved[key]}${latest ? ` → ${latest[key]}` : ''}`).join(' · ');
    const compare = aligned ? '快照 → 当前' : '当前时间窗口或时段边界不同，仅显示快照';
    summary.textContent = `${capturedAt} · 窗口内 ${data.totals.total} 条，窗口外 ${data.outsideCount} 条。${compare}：${results(data.totals, aligned && current.totals)}。`;
    rows.replaceChildren(...data.rows.map((row, index) => {
      const item = document.createElement('li');
      const time = row.startAt.slice(0, 16).replace('T', ' ');
      item.textContent = `${row.selected ? '保存时选中 · ' : ''}${time} UTC · ${results(row, aligned && current.buckets[index])}`;
      return item;
    }));
  }

  function exportTrendSnapshot() {
    const snapshot = selectedTrendSnapshot();
    if (!snapshot) return;
    const { data, capturedAt } = snapshot;
    const status = controls.BatchTrendSnapshotStatus;
    try {
      const content = JSON.stringify({ schema: 'subhub.reminder-conflict-snapshot.v1', version: 1, capturedAt, summary: data }, null, 2);
      downloadTrendFile({ key: `reminder-conflict-snapshot-${data.window}`, format: 'json', content });
      status.textContent = '已请求下载所选快照，文件只含保存时的汇总和时间。';
    } catch {
      status.textContent = '下载失败，快照已保留，请检查浏览器下载权限后重试。';
    }
  }

  function storedTrendReminder(interval) {
    const value = trendPreferences.get(interval);
    return validTrendReminder(value, interval) ? value : '0';
  }

  function readTrendPreference(interval) {
    try { return localStorage.getItem(trendPreferencePrefix + interval); }
    catch { return undefined; }
  }

  function trendPreferenceLabel(value, interval) {
    return value === null ? '默认（仅就绪时）' : value === undefined ? '无法读取' :
      validTrendReminder(value, interval) ? `已保存（${trendReminders.get(value)}）` : '偏好已损坏';
  }

  function setTrendConflictWindow(value) {
    if (!['hours', 'days'].includes(value)) return;
    trendConflictWindow = value;
    trendConflictBucket = null;
    renderTrendConflictList();
  }

  function trendConflictBuckets() {
    const latest = trendConflicts.reduce((value, row) => Math.max(value, row.at), 0) || Date.now();
    const latestDate = new Date(latest);
    const isHours = trendConflictWindow === 'hours';
    const count = isHours ? 6 : 7;
    const buckets = [];
    const totals = { total: 0, pending: 0, kept: 0, loaded: 0, other: 0 };
    if (isHours) latestDate.setTime(latest - (latest - latestDate.getTimezoneOffset() * 60000) % shareHour);
    for (let index = count - 1; index >= 0; index--) {
      const start = new Date(latestDate);
      if (isHours) start.setTime(start.getTime() - index * shareHour);
      else {
        start.setDate(start.getDate() - index);
        start.setHours(0, 0, 0, 0);
      }
      const end = isHours ? start.getTime() + shareHour : new Date(start).setHours(24, 0, 0, 0);
      buckets.push({ start: start.getTime(), end, rows: [], pending: 0, kept: 0, loaded: 0, other: 0 });
    }
    for (const row of trendConflicts) {
      const bucket = buckets.find(candidate => row.at >= candidate.start && row.at < candidate.end);
      if (!bucket) continue;
      bucket.rows.push(row);
      const result = row.result === '待处理' ? 'pending' : row.result.startsWith('已保留本页选择') ? 'kept' :
        row.result === '已加载本机偏好' ? 'loaded' : 'other';
      bucket[result]++;
      totals[result]++;
      totals.total++;
    }
    return { buckets, totals, outsideCount: trendConflicts.length - totals.total };
  }

  function trendConflictBucketLabel(bucket) {
    const start = new Date(bucket.start);
    if (trendConflictWindow === 'days') return start.toLocaleDateString();
    const offset = -start.getTimezoneOffset();
    const sign = offset < 0 ? '-' : '+';
    const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
    const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
    return `${start.toLocaleDateString()} ${start.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} UTC${sign}${hours}:${minutes}`;
  }

  function renderTrendConflictChart() {
    const chart = controls.BatchTrendPreferenceHistoryTrendChart;
    const activeBucket = document.activeElement?.conflictBucket;
    const live = trendConflictBuckets();
    const { buckets, totals, outsideCount } = live;
    renderTrendSnapshot('', live);
    if (trendConflictBucket !== null && !buckets.some(bucket => bucket.start === trendConflictBucket)) trendConflictBucket = null;
    controls.BatchTrendPreferenceHistoryTrendHours.setAttribute('aria-pressed', String(trendConflictWindow === 'hours'));
    controls.BatchTrendPreferenceHistoryTrendDays.setAttribute('aria-pressed', String(trendConflictWindow === 'days'));
    const hasConflicts = trendConflicts.length > 0;
    controls.BatchTrendPreferenceHistoryTrendHours.disabled = controls.BatchTrendPreferenceHistoryTrendDays.disabled = !hasConflicts;
    const legend = controls.BatchTrendPreferenceHistoryTrendLegend;
    legend.hidden = !hasConflicts;
    if (!hasConflicts) {
      chart.replaceChildren();
      for (const item of legend.children) item.textContent = '';
      trendConflictBucket = null;
      controls.BatchTrendPreferenceHistoryTrendSummary.textContent = '暂无冲突记录，暂不显示时段图；明细导出始终包含全部 0 条最近记录。';
      controls.BatchTrendPreferenceHistoryTrendAll.disabled = true;
      controls.BatchTrendPreferenceHistoryTrendExportJson.disabled = controls.BatchTrendPreferenceHistoryTrendExportCsv.disabled = true;
      controls.BatchTrendPreferenceHistoryTrendExportStatus.textContent = emptyConflictSummary;
      if (activeBucket !== undefined) controls.BatchTrendPreferenceHistoryTitle.focus();
      return [];
    }
    const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || '本机时区';
    const maxCount = Math.max(1, ...buckets.map(bucket => bucket.rows.length));
    const columns = buckets.map(bucket => {
      const label = trendConflictBucketLabel(bucket);
      const resultCounts = [...trendConflictResults].map(([result, name]) => `${name} ${bucket[result]} 条`).join(' · ');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'template-conflict-bucket';
      button.conflictBucket = bucket.start;
      button.setAttribute('aria-pressed', String(trendConflictBucket === bucket.start));
      button.setAttribute('aria-label', `${label} · ${resultCounts} · 共 ${bucket.rows.length} 条`);
      button.setAttribute('aria-controls', 'templateBatchTrendPreferenceHistoryList');
      button.title = `${label} · ${resultCounts}`;
      button.addEventListener('click', () => {
        if (!Array.from(chart.children).includes(button)) return;
        trendConflictBucket = trendConflictBucket === bucket.start ? null : bucket.start;
        renderTrendConflictList();
      });
      const count = document.createElement('span');
      count.className = 'template-conflict-bucket-count';
      count.textContent = String(bucket.rows.length);
      const bar = document.createElement('span');
      bar.className = 'template-conflict-bucket-bar';
      bar.setAttribute('aria-hidden', 'true');
      for (const result of trendConflictResults.keys()) {
        const fill = document.createElement('i');
        fill.className = 'template-conflict-result-' + result;
        fill.setAttribute('style', `height:${bucket[result] ? Math.max(3, Math.round(64 * bucket[result] / maxCount)) : 0}px`);
        bar.appendChild(fill);
      }
      const period = document.createElement('span');
      period.className = 'template-conflict-bucket-label';
      period.textContent = trendConflictWindow === 'days' ? new Date(bucket.start).toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' }) : label;
      button.appendChild(count);
      button.appendChild(bar);
      button.appendChild(period);
      return button;
    });
    chart.replaceChildren(...columns);
    if (activeBucket !== undefined) {
      (columns.find(button => button.conflictBucket === activeBucket) || controls.BatchTrendPreferenceHistoryTrendHours).focus();
    }
    const selected = buckets.find(bucket => bucket.start === trendConflictBucket);
    const matching = selected ? selected.rows : trendConflicts;
    const windowLabel = trendConflictWindow === 'hours' ? '最近 6 小时' : '最近 7 个本地自然日';
    const selectionLabel = selected ? `${trendConflictBucketLabel(selected)} · 显示 ${matching.length} 条` : `显示全部 ${trendConflicts.length} 条`;
    [...trendConflictResults].forEach(([result, label], index) => {
      legend.children[index].textContent = `${label} ${totals[result]}`;
    });
    controls.BatchTrendPreferenceHistoryTrendSummary.textContent = `${windowLabel} · 截至最新冲突所在时段 · ${timezone}（本机时区） · 合并所有周期 · 图内 ${totals.total} 条，窗口外 ${outsideCount} 条 · ${selectionLabel} · 明细导出始终包含全部 ${trendConflicts.length} 条最近记录。`;
    controls.BatchTrendPreferenceHistoryTrendAll.disabled = trendConflictBucket === null;
    controls.BatchTrendPreferenceHistoryTrendExportJson.disabled = !trendConflicts.length;
    controls.BatchTrendPreferenceHistoryTrendExportCsv.disabled = !trendConflicts.length;
    controls.BatchTrendPreferenceHistoryTrendExportStatus.textContent = trendConflicts.length ? '' : emptyConflictSummary;
    return matching;
  }

  function renderTrendConflicts() {
    if (!trendConflicts.length) trendConflictBucket = null;
    controls.BatchTrendPreferenceHistoryTitle.textContent = `同步冲突记录 · ${trendConflicts.length} 条`;
    controls.BatchTrendPreferenceHistoryClear.disabled = !trendConflicts.length;
    controls.BatchTrendPreferenceHistoryExportJson.disabled = !trendConflicts.length;
    controls.BatchTrendPreferenceHistoryExportCsv.disabled = !trendConflicts.length;
    controls.BatchTrendPreferenceHistoryExportStatus.textContent = trendConflicts.length ? '' : '暂无可导出的冲突记录。';
    renderTrendConflictList();
  }

  function renderTrendConflictList() {
    const visible = renderTrendConflictChart();
    controls.BatchTrendPreferenceHistoryList.tabIndex = visible.length ? 0 : -1;
    controls.BatchTrendPreferenceHistoryList.replaceChildren(...visible.map(({ at, interval, choice, savedValue, result }) => {
      const row = document.createElement('li');
      row.textContent = `${new Date(at).toLocaleString()} · ${trendIntervals.get(interval)} · 本页「${trendReminders.get(choice)}」，本机${trendPreferenceLabel(savedValue, interval)} · ${result}`;
      return row;
    }));
  }

  function exportTrendConflictSummary(format) {
    const status = controls.BatchTrendPreferenceHistoryTrendExportStatus;
    if (!storageKey || !trendPreferencePrefix || !batchShares.length || !trendConflicts.length || !trendFormats.has(format)) {
      status.textContent = emptyConflictSummary;
      return;
    }
    try {
      const schema = 'subhub.template-group-trend-reminder-conflict-summary.v1';
      const { window, totals, outsideCount, rows } = currentTrendSummary();
      let content;
      if (format === 'csv') {
        const header = 'schema,version,window,window_total,window_pending,window_kept,window_loaded,window_other,outside_count,start_at,end_at,selected,total,pending,kept,loaded,other';
        const lines = rows.map(row => [schema, 1, window, totals.total, totals.pending, totals.kept,
          totals.loaded, totals.other, outsideCount, row.startAt, row.endAt, row.selected, row.total, row.pending,
          row.kept, row.loaded, row.other].map(csvCell).join(','));
        content = `\ufeff${header}\r\n${lines.join('\r\n')}\r\n`;
      } else {
        content = JSON.stringify({ schema, version: 1, window, totals, outsideCount, rows }, null, 2);
      }
      downloadTrendFile({ key: `reminder-conflict-summary-${window}`, format, content });
      status.textContent = `已导出 ${rows.length} 个时段的冲突趋势汇总（${trendFormats.get(format)}），窗口内 ${totals.total} 条，窗口外 ${outsideCount} 条。`;
    } catch {
      status.textContent = '冲突趋势汇总导出失败，请检查浏览器下载权限后重试。';
    }
  }

  function exportTrendConflicts(format) {
    const status = controls.BatchTrendPreferenceHistoryExportStatus;
    if (!trendPreferencePrefix || !batchShares.length || !trendConflicts.length || !trendFormats.has(format)) {
      status.textContent = '暂无可导出的冲突记录。';
      return;
    }
    try {
      const schema = 'subhub.template-group-trend-reminder-conflicts.v1';
      const rows = trendConflicts.map(({ at, interval, choice, savedValue, result }) => ({
        observedAt: new Date(at).toISOString(),
        intervalMinutes: Number(interval),
        pageReminder: trendReminders.get(choice),
        localReminder: trendPreferenceLabel(savedValue, interval),
        result,
      }));
      let content;
      if (format === 'csv') {
        const header = 'schema,version,observed_at,interval_minutes,page_reminder,local_reminder,result';
        const lines = rows.map(row => [schema, 1, row.observedAt, row.intervalMinutes, row.pageReminder,
          row.localReminder, row.result].map(csvCell).join(','));
        content = `\ufeff${header}\r\n${lines.join('\r\n')}\r\n`;
      } else {
        content = JSON.stringify({ schema, version: 1, count: rows.length, rows }, null, 2);
      }
      downloadTrendFile({ key: 'reminder-conflicts', format, content });
      status.textContent = `已导出 ${rows.length} 条冲突记录（${trendFormats.get(format)}）。`;
    } catch {
      status.textContent = '冲突记录导出失败，请检查浏览器下载权限后重试。';
    }
  }

  function finishTrendConflict(result) {
    if (trendPreferenceConflict && trendConflicts.length) trendConflicts[0].result = result;
    trendPreferenceConflict = false;
  }

  function reviewTrendConflict(interval) {
    const choice = controls.BatchTrendPlanReminder.value;
    const savedValue = trendPreferences.get(interval);
    if (!validTrendReminder(choice, interval) || (savedValue !== null && !validTrendReminder(savedValue, interval))) {
      return finishTrendConflict('偏好不可用');
    }
    if (choice === storedTrendReminder(interval)) return finishTrendConflict('本机偏好已与本页一致');
    finishTrendConflict('本机偏好再次变化');
    trendPreferenceConflict = true;
    trendConflicts.unshift({ at: Date.now(), interval, choice, savedValue, result: '待处理' });
    if (trendConflicts.length > trendConflictLimit) trendConflicts.pop();
    if (trendConflicts.length === 1) controls.BatchTrendPreferenceHistory.open = true;
  }

  function renderTrendPreferencePreview() {
    const current = controls.BatchTrendPlanInterval.value;
    const preview = controls.BatchTrendPreferencePreview;
    const rows = [];
    for (const [interval, value] of trendPreferences) {
      const row = document.createElement('span');
      row.textContent = `${trendIntervals.get(interval)} · ${trendPreferenceLabel(value, interval)}`;
      row.setAttribute('aria-current', String(current === interval));
      rows.push(row);
    }
    preview.replaceChildren(...rows);
  }

  function renderTrendPreferences(message = '') {
    renderTrendPreferencePreview();
    const current = controls.BatchTrendPlanInterval.value;
    const savedValue = trendPreferences.get(current);
    const choice = controls.BatchTrendPlanReminder.value;
    const available = savedValue === null || validTrendReminder(savedValue, current);
    const matches = available && choice === storedTrendReminder(current);
    if (matches || !available) finishTrendConflict(matches ? '已手动选为本机偏好' : '本机偏好不可用');
    renderTrendConflicts();
    const sync = controls.BatchTrendPreferenceSync;
    const state = !available ? '无法同步' : matches ? '已同步' : trendPreferenceConflict ? '同步冲突' : '尚未保存';
    sync.setAttribute('data-conflict', String(trendPreferenceConflict));
    sync.textContent = trendPreferences.has(current) ? `${trendIntervals.get(current)} · ${state} · 本页「${trendReminders.get(choice)}」` +
      (matches ? '' : `，本机${trendPreferenceLabel(savedValue, current)}`) +
      (trendPreferenceConflict ? '。加载会替换本页提醒，保留不会写入本机。' : '') : '';
    const keep = controls.BatchTrendPreferenceKeep;
    if (!trendPreferenceConflict && document.activeElement === keep) controls.BatchTrendPlanReminder.focus();
    keep.hidden = !trendPreferenceConflict;
    controls.BatchTrendPreferenceSave.textContent = trendPreferenceConflict ? '用本页选择覆盖本机偏好' : '保存本周期偏好';
    controls.BatchTrendPreferenceReset.textContent = trendPreferenceConflict ? '清除本机偏好并恢复默认' : '恢复本周期默认';
    if (trendPreferences.has(current) && savedValue === undefined) message += '无法读取本周期偏好，请检查本机存储。本页仍可调整提醒。';
    else if (savedValue != null && !validTrendReminder(savedValue, current)) message += '本周期偏好已损坏，请恢复本周期默认后再保存。';
    controls.BatchTrendPreferenceStatus.textContent = message;
  }

  function loadTrendPreferences() {
    finishTrendConflict('已切换周期');
    trendPreferences.clear();
    if (trendPreferencePrefix) {
      for (const interval of trendIntervals.keys()) trendPreferences.set(interval, readTrendPreference(interval));
    }
    if (trendPlan) controls.BatchTrendPlanInterval.value = trendPlan.interval;
    const interval = controls.BatchTrendPlanInterval.value;
    const select = controls.BatchTrendPlanReminder;
    for (const option of select.children) option.disabled = !validTrendReminder(option.value, interval);
    select.value = trendPlan?.reminder ?? storedTrendReminder(interval);
    renderTrendPreferences();
  }

  function syncTrendPreferences(key) {
    const current = controls.BatchTrendPlanInterval.value;
    const select = controls.BatchTrendPlanReminder;
    const previous = trendPreferences.get(current);
    const keep = batchShares.length && (trendPlan || select.value !== storedTrendReminder(current) ||
      (previous !== null && !validTrendReminder(previous, current)));
    for (const interval of trendIntervals.keys()) {
      if (key === null || key === trendPreferencePrefix + interval) trendPreferences.set(interval, readTrendPreference(interval));
    }
    const latest = trendPreferences.get(current);
    if (latest === previous) return renderTrendPreferencePreview();
    if (latest !== null && !validTrendReminder(latest, current)) return renderTrendPreferences('本页选择不变。');
    if (!keep) select.value = storedTrendReminder(current);
    reviewTrendConflict(current);
    renderTrendPreferences(trendPreferenceConflict ? '其他标签页已更改提醒偏好，本页选择不变。' : '已同步其他标签页的提醒偏好。');
  }

  function checkTrendPreference(interval, latest) {
    if (latest === trendPreferences.get(interval)) return true;
    trendPreferences.set(interval, latest);
    reviewTrendConflict(interval);
    renderTrendPreferences('本机提醒偏好已变化，未修改。请核对预览后重试。');
    return false;
  }

  function resolveTrendPreference(keep) {
    const interval = controls.BatchTrendPlanInterval.value;
    if (!trendPreferencePrefix || !batchShares.length || !trendIntervals.has(interval) ||
        (trendPlan && interval !== trendPlan.interval) || (keep && !trendPreferenceConflict)) return;
    const latest = readTrendPreference(interval);
    if (!checkTrendPreference(interval, latest)) return;
    if (latest !== null && !validTrendReminder(latest, interval)) return renderTrendPreferences('本页选择不变。');
    finishTrendConflict(keep ? `已保留本页选择（${trendReminders.get(controls.BatchTrendPlanReminder.value)}）` : '已加载本机偏好');
    if (keep) return renderTrendPreferences('已保留本页选择，尚未保存。本机偏好未修改。');
    controls.BatchTrendPlanReminder.value = storedTrendReminder(interval);
    changeTrendReminder();
    controls.BatchTrendPreferenceStatus.textContent = `已加载${trendIntervals.get(interval)}的本机最新偏好。`;
  }

  function changeTrendReminder() {
    const select = controls.BatchTrendPlanReminder;
    const interval = controls.BatchTrendPlanInterval.value;
    if (!validTrendReminder(select.value, interval) || (trendPlan && interval !== trendPlan.interval)) {
      select.value = trendPlan?.reminder ?? storedTrendReminder(interval);
      controls.BatchTrendPreferenceStatus.textContent = '提醒无效，请选择短于生成周期的提前时间。';
      return;
    }
    if (trendPlan && trendPlan.reminder !== select.value) {
      trendPlan.reminder = select.value;
      refreshDeadlines();
    }
    renderTrendPreferences(select.value === storedTrendReminder(interval) ? '' : '当前选择仅在本页生效，尚未保存。');
  }

  function saveTrendPreference(reset) {
    if (!trendPreferencePrefix || !batchShares.length) return;
    const interval = controls.BatchTrendPlanInterval.value;
    const value = reset ? null : controls.BatchTrendPlanReminder.value;
    const status = controls.BatchTrendPreferenceStatus;
    if (!trendIntervals.has(interval) || (trendPlan && interval !== trendPlan.interval) || (!reset && !validTrendReminder(value, interval))) {
      status.textContent = '偏好未修改，请核对生成周期和提醒时间。';
      return;
    }
    const key = trendPreferencePrefix + interval;
    try {
      const previous = localStorage.getItem(key);
      if (!checkTrendPreference(interval, previous)) return;
      if (!reset && previous !== null && !validTrendReminder(previous, interval)) return renderTrendPreferences('');
      writeOptional(key, value);
    } catch {
      status.textContent = '无法修改本机提醒偏好，已保留本页选择。请检查存储权限和剩余空间。';
      return;
    }
    trendPreferences.set(interval, value);
    finishTrendConflict(reset ? '已恢复默认' : `已覆盖本机偏好（${trendReminders.get(value)}）`);
    if (reset) controls.BatchTrendPlanReminder.value = '0';
    changeTrendReminder();
    status.textContent = `${trendIntervals.get(interval)}已${reset ? '恢复默认' : '保存提醒偏好'}（${trendReminders.get(value ?? '0')}）。`;
  }

  function trendReminderAt() {
    return trendPlan.dueAt - (Number(trendPlan.reminder) || 0) * 60000;
  }

  function renderTrendReminder(now) {
    let text = '';
    if (trendPlan && trendPlan.reminder !== 'off') {
      const { name, key, format, dueAt, file, dismissed } = trendPlan;
      const scope = `「${name}」· ${trendMetrics.get(key)} · ${trendFormats.get(format)}`;
      if (file && dismissed !== 'ready') text = `${scope} 趋势快照已就绪，含 ${file.count} 次记录，请手动下载。`;
      else if (!file && dismissed !== 'soon' && now >= trendReminderAt()) {
        text = `${scope} 趋势快照即将生成，计划时间为 ${new Date(dueAt).toLocaleString()}（本机时间）。`;
      }
    }
    const message = controls.BatchTrendPlanMessage;
    if (message.textContent === text) return;
    controls.BatchTrendPlanNotice.hidden = !text;
    const planVisible = controls.root.open && controls.BatchRenewal.open && controls.BatchStats.open;
    message.setAttribute('aria-live', planVisible && trendPlan?.file ? 'off' : 'polite');
    message.textContent = text;
  }

  function trendPlanHint() {
    if (trendPlan?.file) return ' · 趋势快照待下载';
    return controls.BatchTrendPlanNotice.hidden ? '' : ' · 趋势快照即将生成';
  }

  function recordGroupChange(card, stats, now) {
    const { total, skipped, soon, expired } = stats;
    const sample = { time: now, total, renewable: total - skipped, skipped, soon, expired };
    const latest = card.samples.at(-1);
    if (latest && [...trendMetrics.keys()].every(key => latest[key] === sample[key])) return;
    card.samples.push(sample);
    if (card.samples.length > trendLimit) card.samples.shift();
  }

  function renderGroupTrend(name, samples) {
    const key = controls.BatchTrendMetric.value;
    const label = trendMetrics.get(key);
    const values = samples.map(sample => sample[key]);
    const latest = values.at(-1);
    const delta = latest - values.at(-2);
    const change = values.length < 2 ? '首次记录，暂无对比' : delta === 0 ? '较上次持平' : `较上次 ${delta > 0 ? '+' : ''}${delta}`;
    const peak = Math.max(...values);
    controls.BatchTrendTitle.textContent = `分组趋势 · ${name}`;
    const summary = `${label} ${latest} 个 · ${change} · 峰值 ${peak} 个 · ${samples.length} 次记录`;
    if (controls.BatchTrendSummary.textContent !== summary) controls.BatchTrendSummary.textContent = summary;
    controls.BatchTrendBars.setAttribute('aria-label', `${name} · ${label}（从早到晚）：${values.join('、')}`);
    const bars = [], entries = [];
    for (const [index, sample] of samples.entries()) {
      const time = new Date(sample.time).toLocaleTimeString();
      const bar = document.createElement('span');
      bar.setAttribute('aria-hidden', 'true');
      bar.title = `第 ${index + 1} 次 · ${time} · ${label} ${values[index]}`;
      bar.textContent = String(values[index]);
      const fill = document.createElement('i');
      fill.setAttribute('style', `height:${peak ? Math.round(64 * values[index] / peak) : 0}px`);
      bar.appendChild(fill);
      bars.push(bar);
      const row = document.createElement('li');
      row.textContent = `${new Date(sample.time).toLocaleString()} · 总数 ${sample.total} · 可续期 ${sample.renewable} · 跳过 ${sample.skipped} · 临期 ${sample.soon} · 已过期 ${sample.expired}`;
      entries.push(row);
    }
    controls.BatchTrendBars.replaceChildren(...bars);
    controls.BatchTrendList.replaceChildren(...entries);
    trendExportState = {
      account: storageKey, folder: batchFilter, name, key, samples,
      signature: trendSignature(samples),
    };
    controls.BatchTrendExportCsv.disabled = !samples.length;
    controls.BatchTrendExportJson.disabled = !samples.length;
    if (!samples.length) controls.BatchTrendExportStatus.textContent = '暂无可导出的趋势记录。';
    else if (/暂无可导出/.test(controls.BatchTrendExportStatus.textContent)) controls.BatchTrendExportStatus.textContent = '';
  }

  function trendSignature(samples) {
    return samples.map(sample => [sample.time, sample.total, sample.renewable, sample.skipped,
      sample.soon, sample.expired].join(':')).join('|');
  }

  function trendExportRows(state) {
    const label = trendMetrics.get(state.key);
    return state.samples.map((sample, index) => ({
      sample: index + 1,
      observedAt: new Date(sample.time).toISOString(),
      value: sample[state.key],
      metric: state.key,
      metricLabel: label,
    }));
  }

  function csvCell(value) {
    let text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim();
    if (/^[=+\-@＝＋－＠]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function trendCsv(state, rows) {
    const header = ['schema', 'version', 'group', 'metric', 'metric_label', 'sample', 'observed_at', 'value'];
    const lines = rows.map(row => [trendExportSchema, 1, state.name, row.metric, row.metricLabel,
      row.sample, row.observedAt, row.value].map(csvCell).join(','));
    return `\ufeff${header.join(',')}\r\n${lines.join('\r\n')}\r\n`;
  }

  function trendJson(state, rows) {
    return JSON.stringify({ schema: trendExportSchema, version: 1, group: state.name,
      metric: state.key, metricLabel: trendMetrics.get(state.key), sampleCount: rows.length,
      rows }, null, 2);
  }

  function trendFile(state, format) {
    const rows = trendExportRows(state);
    const content = format === 'csv' ? trendCsv(state, rows) : trendJson(state, rows);
    return { key: state.key, format, content, count: rows.length };
  }

  function downloadTrendFile({ key, format, content }) {
    const link = document.createElement('a');
    if (typeof HTMLAnchorElement !== 'undefined' && !('download' in link)) throw new Error('下载不可用');
    const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json';
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    try {
      link.href = url;
      link.download = `subhub-template-group-trend-${key}.${format}`;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function currentTrendState() {
    const state = trendExportState;
    const card = groupCards.get(batchFilter);
    const currentKey = controls.BatchTrendMetric.value;
    const currentSignature = card ? trendSignature(card.samples) : '';
    if (!state || !storageKey || state.account !== storageKey || state.folder !== batchFilter ||
        controls.BatchFilter.value !== batchFilter || !trendMetrics.has(currentKey) || state.key !== currentKey ||
        state.samples !== card?.samples || state.signature !== currentSignature) return null;
    return state;
  }

  function exportGroupTrend(format) {
    const state = currentTrendState();
    if (!state) {
      controls.BatchTrendExportStatus.textContent = '趋势已变化或账号已切换，请重新查看后导出。';
      refreshDeadlines();
      return;
    }
    if (!trendFormats.has(format) || !state.samples.length) {
      controls.BatchTrendExportStatus.textContent = '暂无可导出的趋势记录。';
      return;
    }
    try {
      const file = trendFile(state, format);
      downloadTrendFile(file);
      controls.BatchTrendExportStatus.textContent = `已导出 ${file.count} 次「${trendMetrics.get(state.key)}」趋势记录；文件不含分享码或模板内容。`;
    } catch {
      controls.BatchTrendExportStatus.textContent = '趋势导出失败，请检查浏览器下载权限后重试。';
    }
  }

  function startTrendPlan() {
    if (trendPlan) return;
    const state = currentTrendState();
    const format = controls.BatchTrendPlanFormat.value;
    const interval = controls.BatchTrendPlanInterval.value;
    const reminder = controls.BatchTrendPlanReminder.value;
    if (!state?.samples.some(sample => sample.total)) {
      controls.BatchTrendPlanStatus.textContent = '当前组暂无可用趋势记录，请核对分组和指标。';
      return;
    }
    if (!trendFormats.has(format) || !trendIntervals.has(interval)) {
      controls.BatchTrendPlanStatus.textContent = '请选择快照格式和生成周期。';
      return;
    }
    if (!validTrendReminder(reminder, interval)) {
      controls.BatchTrendPlanStatus.textContent = '请选择有效的页内提醒，提前时间须短于生成周期。';
      return;
    }
    const { account, folder, name, key } = state;
    trendPlan = { account, folder, name, key, format, interval, reminder };
    scheduleTrendSnapshot('已启用计划。');
  }

  function scheduleTrendSnapshot(message) {
    trendPlan.file = null;
    trendPlan.dismissed = null;
    trendPlan.dueAt = Date.now() + Number(trendPlan.interval) * 60000;
    const { name, key, format, interval, dueAt } = trendPlan;
    controls.BatchTrendPlanStatus.textContent = `${message}「${name}」· ${trendMetrics.get(key)} · ${trendFormats.get(format)} · ${trendIntervals.get(interval)}，下次生成于 ${new Date(dueAt).toLocaleString()}（本机时间）。`;
    refreshDeadlines();
    controls.BatchTrendPlanCancel.focus();
  }

  function trendPlanCurrent(state) {
    return state && state.account === trendPlan.account && state.folder === trendPlan.folder &&
      state.name === trendPlan.name && state.key === trendPlan.key && state.samples.length > 0;
  }

  function refreshTrendPlan(now) {
    const state = currentTrendState();
    const status = controls.BatchTrendPlanStatus;
    if (trendPlan && !trendPlanCurrent(state)) {
      trendPlan = null;
      status.textContent = '分组或指标已变化，已取消计划并清除快照。';
    }
    if (trendPlan && !trendPlan.file && now >= trendPlan.dueAt) {
      try {
        trendPlan.file = trendFile(state, trendPlan.format);
        status.textContent = `「${state.name}」· ${trendMetrics.get(state.key)} · ${trendFormats.get(trendPlan.format)} 快照已就绪，含 ${trendPlan.file.count} 次记录。生成于 ${new Date(now).toLocaleString()}（本机时间），等待下载。`;
      } catch {
        trendPlan = null;
        status.textContent = '快照生成失败，计划已停止，请重新启用。';
      }
    }
    const empty = !state?.samples.some(sample => sample.total);
    const hint = '当前组暂无分享码记录，暂时无法启用计划。';
    if (empty && !trendPlan) status.textContent = hint;
    else if (status.textContent === hint) status.textContent = '';
    controls.BatchTrendPlanFormat.disabled = controls.BatchTrendPlanInterval.disabled = !!trendPlan;
    controls.BatchTrendPlanStart.disabled = empty || !!trendPlan;
    controls.BatchTrendPlanCancel.disabled = !trendPlan;
    controls.BatchTrendPlanDownload.disabled = !trendPlan?.file;
    renderTrendReminder(now);
  }

  function downloadTrendSnapshot() {
    if (!trendPlan?.file || controls.BatchTrendPlanDownload.disabled) return;
    if (!trendPlanCurrent(currentTrendState())) {
      trendPlan = null;
      controls.BatchTrendPlanStatus.textContent = '趋势已变化，已取消计划并清除快照。';
      refreshDeadlines();
      return;
    }
    controls.BatchTrendPlanDownload.disabled = true;
    try {
      downloadTrendFile(trendPlan.file);
    } catch {
      controls.BatchTrendPlanDownload.disabled = false;
      controls.BatchTrendPlanStatus.textContent = '快照下载失败，已保留快照。请确认浏览器支持下载并允许保存文件后重试。';
      return;
    }
    scheduleTrendSnapshot('已请求下载快照。');
  }

  function createGroupCard(folder) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-ghost template-batch-card';
    button.setAttribute('aria-controls', 'templateBatchFilter templateBatchList');
    const title = document.createElement('strong');
    const counts = document.createElement('span');
    const deadlines = document.createElement('span');
    const nearest = document.createElement('span');
    button.appendChild(title);
    button.appendChild(counts);
    button.appendChild(deadlines);
    button.appendChild(nearest);
    button.addEventListener('click', () => {
      if (groupCards.get(folder)?.button !== button || batchFilter === folder) return;
      const name = folder === 'all' ? '全部分组' : batchGroups.get(folder) || '未分组';
      changeBatchGroup(folder, `已切换至「${name}」，已取消勾选并清除续期结果。`);
    });
    controls.BatchStatsCards.appendChild(button);
    const card = { button, title, counts, deadlines, nearest, samples: [] };
    groupCards.set(folder, card);
    return card;
  }

  function renderGroupStats(now, reminder) {
    if (!batchShares.length) return;
    const folders = new Map([['all', '全部分组'], ['', '未分组'], ...batchGroups]);
    const totals = new Map();
    for (const folder of folders.keys()) {
      totals.set(folder, { total: 0, skipped: 0, expired: 0, soon: 0, next: Infinity });
    }
    for (const { folder, id, expiresAt } of batchShares) {
      const blocked = renewalBlocked(id);
      if (reminder && !blocked) reminder(expiresAt);
      for (const stats of [totals.get('all'), totals.get(folder)]) {
        stats.total++;
        if (blocked) stats.skipped++;
        else if (expiresAt <= now) stats.expired++;
        else {
          if (expiresAt - now <= expiryLead) stats.soon++;
          stats.next = Math.min(stats.next, expiresAt);
        }
      }
    }
    for (const folder of groupCards.keys()) {
      if (folders.has(folder)) continue;
      groupCards.delete(folder);
      controls.BatchStatsCards.replaceChildren(...Array.from(groupCards.values(), card => card.button));
    }
    for (const [folder, name] of folders) {
      const { total, skipped, soon, expired, next } = totals.get(folder);
      const card = groupCards.get(folder) || createGroupCard(folder);
      recordGroupChange(card, totals.get(folder), now);
      if (folder === batchFilter) renderGroupTrend(name, card.samples);
      card.button.setAttribute('aria-pressed', String(batchFilter === folder));
      card.title.textContent = `${name} · ${total} 个`;
      card.counts.textContent = `可续期 ${total - skipped} · 跳过 ${skipped}`;
      card.deadlines.textContent = `24 小时内到期 ${soon} · 已过期 ${expired}`;
      card.deadlines.className = soon || expired ? 'template-warning' : '';
      card.nearest.textContent = Number.isFinite(next) ? `最近到期 ${new Date(next).toLocaleString()}` :
        total ? '暂无待到期的可续期码' : '空组';
    }
    refreshTrendPlan(now);
    const all = totals.get('all');
    const title = `分组统计 · 可续期 ${all.total - all.skipped} · 24 小时内到期 ${all.soon} · 已过期 ${all.expired}` + trendPlanHint();
    if (controls.BatchStatsTitle.textContent !== title) controls.BatchStatsTitle.textContent = title;
  }

  function buildBatchGroups(add) {
    const panel = add('div', 'BatchGroups');
    panel.className = 'template-batch-groups';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', '分享码分组管理');
    const field = (name, title, tag = 'select') => {
      const label = document.createElement('label');
      label.textContent = title;
      panel.appendChild(label);
      const input = add(tag, name, '', null, label);
      input.className = tag === 'select' ? 'input select' : 'input';
      input.autocomplete = 'off';
      return input;
    };
    const filter = field('BatchFilter', '按组筛选');
    filter.setAttribute('aria-controls', 'templateBatchList');
    filter.addEventListener('change', () => {
      if (!batchShares.length || (!['all', ''].includes(filter.value) && !batchGroups.has(filter.value))) {
        filter.value = batchFilter;
        return;
      }
      changeBatchGroup(filter.value, '已切换分组并取消勾选。');
    });
    field('BatchTarget', '移动目标').addEventListener('change', () => {
      cancelDissolve();
      controls.BatchMove.disabled = !movableShares().length;
    });
    add('button', 'BatchMove', '移动所选', moveBatchShares, panel);
    const name = field('BatchGroupName', '新组名或当前组的新名称', 'input');
    name.type = 'text';
    name.maxLength = 32;
    name.addEventListener('input', cancelDissolve);
    add('button', 'BatchCreate', '新建分组', () => saveBatchGroup(false), panel);
    add('button', 'BatchRename', '重命名当前组', () => saveBatchGroup(true), panel);
    add('button', 'BatchDissolve', '解散当前组', dissolveBatchGroup, panel).setAttribute('aria-describedby', 'templateBatchGroupStatus');
    add('button', 'BatchKeepGroup', '取消解散', () => {
      cancelDissolve();
      controls.BatchDissolve.focus();
    }, panel);
    add('p', 'BatchGroupStatus', '', null, panel).setAttribute('role', 'status');
    add('p', 'BatchEmpty', '当前组还没有分享码。切回全部分组，勾选后移入此组。');
  }

  function renewableGroupMembers() {
    if (!storageKey || batchFilter === 'all' || controls.BatchFilter.value !== batchFilter ||
        (batchFilter && !batchGroups.has(batchFilter)) || !durations.has(controls.BatchDuration.value)) return [];
    return visibleBatch().filter(entry => saved.includes(entry.template) && !renewalBlocked(entry.id));
  }

  function previewGroupRenewal() {
    const entries = renewableGroupMembers();
    if (!entries.length || batchGroupPlan) return;
    cancelDissolve();
    resetBatchOutput();
    batchGroupPlan = {
      folder: batchFilter, name: batchGroups.get(batchFilter) || '未分组',
      entries, duration: controls.BatchDuration.value, time: Date.now(),
    };
    refreshDeadlines();
    if (batchGroupPlan) controls.BatchGroupSummary.focus();
  }

  function groupPlanCurrent(plan, now) {
    if (plan.folder !== batchFilter || plan.duration !== controls.BatchDuration.value) return false;
    const members = renewableGroupMembers();
    return members.length === plan.entries.length && members.every((entry, index) =>
      entry === plan.entries[index] && (entry.expiresAt <= plan.time) === (entry.expiresAt <= now));
  }

  function confirmGroupRenewal() {
    if (!batchGroupPlan || batchIssuedAt !== null) return;
    const now = Date.now();
    if (!groupPlanCurrent(batchGroupPlan, now)) return refreshDeadlines();
    return issueBatch(batchGroupPlan.entries, now, batchGroupPlan);
  }

  function buildGroupPreview(add) {
    const panel = add('div', 'BatchGroupPreview');
    panel.className = 'template-group-renewal';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', '整组续期');
    const summary = add('p', 'BatchGroupSummary', '', null, panel);
    summary.tabIndex = -1;
    summary.setAttribute('aria-live', 'polite');
    add('button', 'BatchGroupConfirm', '确认整组续期并复制', confirmGroupRenewal, panel)
      .setAttribute('aria-describedby', 'templateBatchGroupSummary');
    add('button', 'BatchGroupCancel', '', () => {
      reviseBatch();
      controls.BatchGroupStart.focus();
    }, panel);
  }

  function buildBatchRenewal() {
    const section = document.createElement('details');
    section.id = 'templateBatchRenewal';
    section.className = 'template-share-registry template-batch-renewal';
    controls.BatchRenewal = section;
    function add(tag, name, text = '', handler, parent = section) {
      const node = document.createElement(tag);
      node.id = 'template' + name;
      node.textContent = text;
      if (handler) {
        node.type = 'button';
        node.className = 'btn btn-ghost';
        node.addEventListener('click', handler);
      }
      controls[name] = node;
      parent.appendChild(node);
      return node;
    }
    add('summary', 'BatchTitle');
    add('p', 'BatchHelp', `仅列出本页生成的最近 ${limit} 个限时码，不含收到的分享码。筛选单个组后可直接预览整组续期，无需勾选。新码默认未分组。分组仅在本页管理，不写入分享码。刷新或切换账号后清空。`);
    buildGroupStats(add);
    buildBatchGroups(add);
    renewalDuration(section, 'BatchDuration', '统一续期时长', reviseBatch);
    add('button', 'BatchGroupStart', '', previewGroupRenewal).setAttribute('aria-controls', 'templateBatchList templateBatchGroupPreview');
    add('button', 'BatchAll', '', () => {
      const rows = visibleBatch();
      const select = rows.some(entry => !entry.box.disabled && !entry.box.checked);
      for (const { box } of rows) box.checked = select && !box.disabled;
      reviseBatch();
    });
    add('button', 'BatchClear', '清空本页全部码和分组', () => {
      if (batchFilter !== 'all') return;
      setBatchShares([]);
      refreshDeadlines();
      controls.Status.textContent = '本页批量续期列表已清空，已发出的分享码不受影响。';
      controls.Picker.focus();
    });
    add('ul', 'BatchList').setAttribute('aria-labelledby', 'templateBatchTitle');
    buildGroupPreview(add);
    add('p', 'BatchPreview').setAttribute('aria-live', 'polite');
    add('button', 'BatchCopy', '批量续期并复制新码', copyBatch).setAttribute('aria-describedby', 'templateBatchPreview');
    add('p', 'BatchResult').setAttribute('role', 'status');
    const output = add('textarea', 'BatchOutput');
    output.className = 'textarea';
    output.readOnly = true;
    output.autocomplete = 'off';
    output.spellcheck = false;
    output.wrap = 'off';
    output.setAttribute('aria-label', '批量续期新码，按列表顺序每行一个');
    section.addEventListener('toggle', refreshDeadlines);
    controls.Renewal.after(section);
    window.addEventListener?.('storage', event => {
      if (trendPreferencePrefix && (event.key === null || [...trendIntervals.keys()].some(interval => event.key === trendPreferencePrefix + interval))) {
        syncTrendPreferences(event.key);
      }
      if (!batchShares.length || ![storageKey, registryKey, null].includes(event.key)) return;
      if (!templatesCurrent() || !registryCurrent()) {
        setBatchShares([]);
        refreshDeadlines();
      }
    });
  }

  function resetBatchOutput() {
    if (batchIssuedAt !== null) copySequence++;
    batchIssuedAt = null;
    batchGroupPlan = null;
    controls.BatchResult.textContent = '';
    controls.BatchOutput.value = '';
    controls.BatchOutput.hidden = true;
  }

  function reviseBatch() {
    resetBatchOutput();
    refreshDeadlines();
  }

  function setBatchShares(entries) {
    resetBatchOutput();
    batchShares = entries;
    controls.BatchRenewal.hidden = !entries.length;
    controls.BatchTrendPreferenceLoad.disabled = controls.BatchTrendPreferenceSave.disabled = controls.BatchTrendPreferenceReset.disabled = !entries.length;
    controls.BatchGroupStatus.textContent = '';
    if (!entries.length) {
      batchGroups.clear();
      groupCards.clear();
      controls.BatchStatsCards.replaceChildren();
      controls.BatchStatsTitle.textContent = '分组统计';
      controls.BatchStats.open = false;
      controls.BatchTrendTitle.textContent = '当前分组趋势';
      controls.BatchTrendMetric.value = 'soon';
      controls.BatchTrendHistory.open = false;
      controls.BatchTrendSummary.textContent = '';
      controls.BatchTrendBars.replaceChildren();
      controls.BatchTrendBars.setAttribute('aria-label', '暂无统计');
      controls.BatchTrendList.replaceChildren();
      controls.BatchTrendExportCsv.disabled = true;
      controls.BatchTrendExportJson.disabled = true;
      controls.BatchTrendExportStatus.textContent = '';
      trendExportState = null;
      trendPlan = null;
      controls.BatchTrendPlanFormat.value = 'csv';
      controls.BatchTrendPlanInterval.value = '60';
      trendConflicts.length = 0;
      trendSnapshots.length = 0;
      trendConflictWindow = 'hours';
      trendConflictBucket = null;
      controls.BatchTrendPreferenceHistory.open = false;
      if (controls.BatchTrendSnapshotPicker) listTrendSnapshots();
      loadTrendPreferences();
      renderTrendReminder();
      controls.BatchTrendPlanFormat.disabled = controls.BatchTrendPlanInterval.disabled = false;
      controls.BatchTrendPlanStart.disabled = controls.BatchTrendPlanCancel.disabled = controls.BatchTrendPlanDownload.disabled = true;
      controls.BatchTrendPlanStatus.textContent = '';
      batchFilter = 'all';
      controls.BatchGroupName.value = '';
      controls.BatchRenewal.open = false;
      controls.BatchDuration.value = '24';
    }
    listBatchGroups();
  }

  function rememberTimedShare(share) {
    if (!share.expiresAt) return;
    const duplicate = batchShares.find(entry => entry.template === share.template &&
      entry.expiresAt === share.expiresAt && entry.note === share.note);
    const others = batchShares.filter(entry => entry !== duplicate);
    const row = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.autocomplete = 'off';
    const text = document.createElement('span');
    const entry = { ...share, id: shareFingerprint(share.template), folder: duplicate?.folder || '', row, box, text };
    box.addEventListener('change', () => {
      if (visibleBatch().includes(entry)) reviseBatch();
      else box.checked = false;
    });
    label.appendChild(box);
    label.appendChild(text);
    row.appendChild(label);
    setBatchShares([...others.slice(1 - limit), entry]);
  }

  function renderBatchRenewal(now, reminder) {
    renderGroupStats(now, reminder);
    const stale = batchGroupPlan && batchIssuedAt === null && !groupPlanCurrent(batchGroupPlan, now);
    const returnFocus = stale && [controls.BatchGroupSummary, controls.BatchGroupConfirm, controls.BatchGroupCancel].includes(document.activeElement);
    if (stale) {
      resetBatchOutput();
      controls.BatchResult.textContent = '分组、时长或到期状态已变化，请重新预览整组续期。本次未复制。';
    }
    const duration = controls.BatchDuration.value;
    const rows = visibleBatch();
    let available = 0, checked = 0, selected = 0, expired = 0;
    for (const entry of rows) {
      const { template, id, expiresAt, note, box, text, folder } = entry;
      box.disabled = renewalBlocked(id);
      if (box.disabled) box.checked = false;
      else available++;
      if (box.checked) checked++;
      const warning = box.disabled ? (registryInvalid ? ' · 记录异常' : ' · 本机已停用') :
        reminder ? reminder(expiresAt) : expiresAt <= now ? ' · 已过期' : '';
      let content = `${batchGroups.get(folder) || '未分组'} · 「${template.name}」 · 原码${shareDetails({ expiresAt, note })}${warning}`;
      if (batchGroupPlan ? batchGroupPlan.entries.includes(entry) : box.checked) {
        selected++;
        if (expiresAt <= (batchGroupPlan && batchIssuedAt !== null ? batchIssuedAt : now)) expired++;
        const deadline = renewalDeadline(expiresAt, duration, batchIssuedAt ?? now);
        if (deadline) content += ` → 第 ${selected} 行 · 新码${batchIssuedAt === null ? '预计' : ''}${shareDeadline(deadline)}` +
          (batchIssuedAt !== null && reminder ? reminder(deadline) : '');
      }
      if (text.textContent !== content) text.textContent = content;
      text.className = warning ? 'template-warning' : '';
    }
    controls.BatchTitle.textContent = `批量续期 · 本页限时码 ${batchShares.length}/${limit}` + trendPlanHint();
    controls.BatchAll.textContent = available && checked === available ? '取消全选' : '全选可续期';
    controls.BatchAll.disabled = !available;
    controls.BatchMove.disabled = !movableShares().length;
    controls.BatchGroupStart.hidden = batchFilter === 'all' || !!batchGroupPlan;
    controls.BatchGroupStart.disabled = !renewableGroupMembers().length;
    controls.BatchGroupStart.textContent = `预览整组续期（${available}）`;
    controls.BatchGroupPreview.hidden = !batchGroupPlan;
    controls.BatchGroupConfirm.hidden = batchIssuedAt !== null;
    controls.BatchGroupCancel.textContent = batchIssuedAt === null ? '取消整组预览' : '关闭结果并返回勾选';
    const summary = batchGroupPlan ?
      `「${batchGroupPlan.name}」整组${batchIssuedAt === null ? '预览' : '结果'} · 续期 ${selected}/${rows.length}，跳过 ${rows.length - selected} 个不可续期码。` +
      `延长 ${durations.get(duration)}，其中 ${expired} 个已过期码从复制时起算，其余从原截止时间延长。` +
      '按上方行号生成，与勾选无关。保留备注，原码不变。' : '';
    if (controls.BatchGroupSummary.textContent !== summary) controls.BatchGroupSummary.textContent = summary;
    if (returnFocus) (controls.BatchGroupStart.disabled ? controls.BatchDuration : controls.BatchGroupStart).focus();
    controls.BatchCopy.hidden = controls.BatchPreview.hidden = !!batchGroupPlan;
    controls.BatchCopy.disabled = clipboardOperation !== null || !!batchGroupPlan || !checked || !durations.has(duration);
    controls.BatchGroupConfirm.disabled = clipboardOperation !== null || !batchGroupPlan || batchIssuedAt !== null;
    const preview = !durations.has(duration) ? '请选择有效的续期时长。' :
      `已选 ${checked}/${available} · 已过期 ${expired}。从原截止时间延长 ${durations.get(duration)}，已过期的从复制时起算。保留备注，原码不变。`;
    if (controls.BatchPreview.textContent !== preview) controls.BatchPreview.textContent = preview;
  }

  function copyBatch() {
    if (clipboardOperation !== null || batchGroupPlan) return;
    return issueBatch(visibleBatch().filter(entry => entry.box.checked), Date.now());
  }

  function beginClipboardOperation() {
    if (clipboardOperation !== null) return null;
    const operation = ++clipboardOperationSequence;
    clipboardOperation = operation;
    controls.ShareExport.disabled = true;
    controls.RenewCopy.disabled = true;
    controls.BatchCopy.disabled = true;
    controls.BatchGroupConfirm.disabled = true;
    return operation;
  }

  function finishClipboardOperation(operation) {
    if (clipboardOperation !== operation) return;
    clipboardOperation = null;
    if (controls.ShareExport) controls.ShareExport.disabled = !storageKey || !saved.includes(selectedTemplate());
    refreshDeadlines();
  }

  async function issueBatch(selected, now, plan = null) {
    if (clipboardOperation !== null) return;
    const duration = controls.BatchDuration.value;
    if (!storageKey || !selected.length || !durations.has(duration)) return reviseBatch();
    resetBatchOutput();
    if (!templatesCurrent() || !registryCurrent()) {
      refreshDeadlines();
      controls.BatchResult.textContent = controls.Status.textContent;
      if (plan) controls.BatchGroupStart.focus();
      return;
    }
    const codes = selected.map(({ template, id, expiresAt, note }) =>
      saved.includes(template) && !renewalBlocked(id) && encodeShare(template, renewalDeadline(expiresAt, duration, now), note));
    if (codes.some(code => !code)) {
      refreshDeadlines();
      controls.BatchResult.textContent = '所选分享码已失效、停用或无法生成，请重新核对。本次未复制。';
      if (plan) controls.BatchGroupStart.focus();
      return;
    }
    const trigger = plan ? controls.BatchGroupConfirm : controls.BatchCopy;
    const restoreTrigger = plan ? controls.BatchGroupCancel : trigger;
    const triggerHadFocus = document.activeElement === trigger || document.activeElement === restoreTrigger;
    const operation = beginClipboardOperation();
    if (operation === null) return;
    const request = ++copySequence;
    const restoreFocus = !document.activeElement || document.activeElement === trigger || document.activeElement === restoreTrigger ||
      document.activeElement === document.body || document.activeElement === document.documentElement;
    const output = controls.BatchOutput;
    const scope = plan ? `「${plan.name}」整组续期 · ` : '';
    batchGroupPlan = plan;
    batchIssuedAt = now;
    output.value = codes.join('\n');
    output.rows = Math.min(6, codes.length);
    output.hidden = false;
    refreshDeadlines();
    if (plan) controls.BatchGroupCancel.focus();
    let copied = false;
    try {
      await navigator.clipboard.writeText(output.value);
      copied = true;
      if (request === copySequence) controls.BatchResult.textContent = `${scope}已复制 ${codes.length} 个续期新码，按列表顺序每行一个。请分别发送给接收方。`;
    } catch {
      if (request !== copySequence) return;
      controls.BatchResult.textContent = `${scope}无法自动复制，请手动复制 ${codes.length} 个续期新码，每行一个。`;
      restoreClipboardFocus(restoreTrigger, output, restoreFocus);
    } finally {
      finishClipboardOperation(operation);
      restoreClipboardFocus(restoreTrigger, restoreTrigger, copied && request === copySequence && triggerHadFocus &&
        !controls.root.hidden && controls.root.open && !controls.BatchRenewal.hidden && controls.BatchRenewal.open &&
        !restoreTrigger.disabled && !restoreTrigger.hidden);
    }
  }

  function copyShare() {
    if (clipboardOperation !== null) return;
    const row = selectedTemplate();
    if (!storageKey || !saved.includes(row)) return;
    resetShareOutput();
    const duration = controls.ShareDuration.value;
    if (duration !== '0' && !durations.has(duration)) {
      controls.Status.textContent = '无法生成分享码，请选择有效期。';
      return;
    }
    const expiresAt = duration === '0' ? 0 : Date.now() + Number(duration) * shareHour;
    controls.RenewDuration.value = duration;
    return publishShare(row, expiresAt, controls.ShareNote.value.trim(), false);
  }

  async function publishShare(row, expiresAt, note, renewed) {
    if (clipboardOperation !== null) return;
    const code = encodeShare(row, expiresAt, note);
    if (!code) {
      controls.Status.textContent = '无法生成分享码，请检查模板、有效期与备注。备注最多 80 字，不得含链接、密钥或特殊控制字符。';
      return;
    }
    const trigger = renewed ? controls.RenewCopy : controls.ShareExport;
    const triggerHadFocus = document.activeElement === trigger;
    const operation = beginClipboardOperation();
    if (operation === null) return;
    generatedShare = { template: row, expiresAt, note };
    rememberTimedShare(generatedShare);
    const request = ++copySequence;
    const restoreFocus = !document.activeElement || document.activeElement === trigger ||
      document.activeElement === document.body || document.activeElement === document.documentElement;
    controls.ShareOutput.value = code;
    controls.ShareGenerated.hidden = false;
    refreshDeadlines();
    let copied = false;
    try {
      await navigator.clipboard.writeText(code);
      copied = true;
      if (request === copySequence) controls.Status.textContent = `已复制「${row.name}」的${renewed ? '续期新码' : '分享码'} · ${controls.ShareDeadline.textContent}。` +
        (renewed ? '请将新码发给接收方，原码不变。' : '不含草稿和历史版本。');
    } catch {
      if (request !== copySequence) return;
      controls.Status.textContent = '无法自动复制，请手动复制已生成的分享码。';
      restoreClipboardFocus(trigger, controls.ShareOutput, restoreFocus);
    } finally {
      finishClipboardOperation(operation);
      restoreClipboardFocus(trigger, trigger, copied && request === copySequence && triggerHadFocus &&
        !controls.root.hidden && controls.root.open && !controls.ShareGenerated.hidden && !trigger.disabled && !trigger.hidden);
    }
  }

  function previewShare() {
    disarmRollback();
    closeTransfer(true);
    if (!storageKey) return;
    const code = controls.ShareInput.value.trim();
    const share = decodeShare(code);
    if (!share) {
      controls.Status.textContent = '分享码无效或含不支持的内容。请粘贴完整的 SHT1 或 SHT2 分享码，最多 1024 个字符。';
      controls.ShareInput.focus();
      return;
    }
    previewedShare = share;
    const row = share.template;
    const reason = previewBlock(share);
    controls.SharePreview.hidden = controls.ImportCancel.hidden = false;
    if (reason) {
      controls.Status.textContent = reason;
      if (!shareExpired(share)) controls.Registry.open = true;
    } else renderTransfer([row], '分享码');
    refreshDeadlines();
    controls.SharePreview.focus();
  }

  function mergePlan() {
    if (pending[0]?.renew) {
      controls.ImportApply.textContent = '确认更新分享码记录';
      controls.ImportApply.disabled = Boolean(previewBlock(previewedShare));
      controls.Status.textContent = '只更新本机分享码记录的期限、备注和接收时间，原码及已保存模板不变。';
      return saved;
    }
    const next = saved.slice();
    let replaced = 0;
    for (const { row, index, choice } of pending) {
      if (index < 0 && choice?.value === 'add') next.push(row);
      else if (index >= 0 && choice?.value === 'replace') {
        next[index] = row;
        replaced++;
      }
    }
    const added = next.length - saved.length;
    const remaining = pending.length - added - replaced;
    controls.ImportApply.disabled = next.length > limit || added + replaced === 0;
    controls.Status.textContent = `新增 ${added} · 替换 ${replaced} · 跳过 ${remaining} · 合并后 ${next.length}/${limit}。` +
      (next.length > limit ? '超过上限，请跳过部分新增模板。' : '确认前不会修改本机模板。');
    if (previewedShare && shareExpired(previewedShare)) {
      controls.ImportApply.disabled = true;
      controls.Status.textContent = '分享码已过期，模板库未修改。请索取新码并重新预览。';
    }
    return next;
  }

  function describe(row) {
    return `${formats.get(row.format)} · ${row.group || '自动分组'} · 至少新增 ${row.minimum}`;
  }

  function renderTransfer(rows, source = '文件') {
    const list = document.createElement('ul');
    list.className = 'template-transfer-list';
    pending = rows.map(row => {
      const index = saved.findIndex(item => item.name === row.name);
      const local = saved[index];
      const same = local && sameSettings(local, row);
      const item = document.createElement('li');
      item.className = 'template-transfer-row';
      const summary = document.createElement('span');
      item.appendChild(summary);
      list.appendChild(item);
      if (same && previewedShare?.expiresAt) {
        const id = shareFingerprint(row);
        const renew = importedShares.find(entry => entry.id === id && !entry.disabled && entry.expiresAt && entry.expiresAt < previewedShare.expiresAt);
        if (renew) {
          summary.textContent = `${row.name} · 收到续期码，模板内容相同。原记录：${shareDetails(renew)} → 新记录：${shareDetails(previewedShare)}`;
          return { row, index, renew };
        }
      }
      summary.textContent = `${row.name} · ` + (same ? '内容相同，自动跳过' : local
        ? `同名冲突：本机 ${describe(local)} → ${source} ${describe(row)}` : `新增：${describe(row)}`);
      if (same) return { row, index };
      const choice = document.createElement('select');
      choice.className = 'input select template-transfer-choice';
      choice.setAttribute('aria-label', `模板「${row.name}」合并方式`);
      choice.replaceChildren(...(local
        ? [new Option('保留本机', 'keep'), new Option(`用${source}替换`, 'replace')]
        : [new Option('新增', 'add'), new Option('跳过', 'skip')]));
      choice.value = local ? 'keep' : 'add';
      choice.addEventListener('change', () => {
        if (pending?.some(item => item.choice === choice)) mergePlan();
      });
      item.appendChild(choice);
      return { row, index, choice };
    });
    controls.ImportPreview.replaceChildren(list);
    controls.ImportPreview.hidden = controls.ImportApply.hidden = false;
    mergePlan();
  }

  async function importTemplates() {
    const file = controls.ImportFile.files?.[0];
    disarmRollback();
    closeTransfer();
    if (!file || !storageKey) return;
    if (!file.size || file.size > fileLimit) {
      controls.Status.textContent = '请选择非空的模板 JSON 文件，最大 64 KiB。';
      return;
    }
    controls.ImportCancel.hidden = false;
    controls.Status.textContent = '正在检查模板文件…';
    const request = readSequence;
    let data;
    try {
      const text = await file.text();
      if (request !== readSequence) return;
      const bytes = typeof Blob === 'function' ? new Blob([text]).size : text.length;
      if (!bytes || bytes > fileLimit) {
        closeTransfer();
        controls.Status.textContent = '请选择非空的模板 JSON 文件，最大 64 KiB。';
        return;
      }
      data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      if (request !== readSequence) return;
      closeTransfer();
      controls.Status.textContent = '无法读取模板 JSON，请检查文件格式。';
      return;
    }
    const error = validateFile(data);
    if (error) {
      closeTransfer();
      controls.Status.textContent = `${error} 模板库未修改。`;
      return;
    }
    renderTransfer(data.templates);
  }

  function confirmMerge() {
    if (!pending || !storageKey) return;
    if (previewedShare && previewedShare.code !== controls.ShareInput.value.trim()) {
      closeTransfer(true);
      controls.Status.textContent = '分享码已更改，请重新预览。';
      controls.ShareInput.focus();
      return;
    }
    if (previewedShare && shareExpired(previewedShare)) {
      controls.ImportApply.disabled = true;
      controls.Status.textContent = '分享码已过期，模板库未修改。请索取新码并重新预览。';
      controls.SharePreview.focus();
      return;
    }
    const next = mergePlan();
    if (controls.ImportApply.disabled) return;
    if (pending[0]?.renew) {
      if (!templatesCurrent()) return;
      const entries = nextShares(previewedShare);
      if (!entries) return;
      controls.Registry.open = true;
      updateRegistry(entries, '已更新本机分享码记录，原码有效期不变。', 0);
      return;
    }
    const index = controls.Picker.value;
    const selected = selectedTemplate();
    const edited = hasDraft(selected);
    if (!persist(next, previewedShare)) return;
    const replaced = selectedTemplate() !== selected;
    const keepDraft = index === 'draft' || (replaced && edited);
    refreshChoices(keepDraft ? 'draft' : index);
    if (replaced && !keepDraft) apply();
    else {
      indicate();
      showVersions();
    }
    controls.Status.textContent = `模板已合并，本机共 ${saved.length} 个。` +
      (keepDraft ? '已保留草稿，请从列表重新选择模板以应用替换值。' : replaced ? '已应用当前模板的新值。' : '请从列表选择模板复用。');
    controls.Picker.focus();
  }

  function mount(user) {
    const key = user ? 'subhub.import-templates.v1.' + encodeURIComponent(user) : '';
    if (key === storageKey) return;
    if (!controls) {
      controls = { root: document.getElementById('importTemplates') };
      for (const name of ['Active', 'Format', 'Group', 'Minimum', 'Picker', 'Name', 'Save', 'Delete', 'Status',
        'ShareExport', 'ShareDuration', 'ShareNote', 'ShareGenerated', 'ShareOutput', 'ShareDeadline', 'ShareInput', 'ShareRead', 'SharePreview',
        'Export', 'ImportFile', 'ImportPreview', 'ImportApply', 'ImportCancel']) {
        controls[name] = document.getElementById('template' + name);
      }
      controls.Format.replaceChildren(...Array.from(formats, ([format, label]) => new Option(label, format)));
      buildVersions();
      buildRegistry();
      buildRenewal();
      buildBatchRenewal();
      controls.Name.addEventListener('input', disarmRollback);
      controls.Picker.addEventListener('change', apply);
      controls.Save.addEventListener('click', save);
      controls.Delete.addEventListener('click', remove);
      controls.Export?.addEventListener('click', exportTemplates);
      controls.ShareExport.addEventListener('click', copyShare);
      controls.ShareDuration.addEventListener('change', reviseShare);
      controls.ShareNote.addEventListener('input', reviseShare);
      controls.ShareRead.addEventListener('click', previewShare);
      controls.ShareInput.addEventListener('input', () => {
        closeTransfer(true);
        controls.Status.textContent = controls.ShareRead.disabled ? '' : '请预览分享码，确认前不会修改本机模板。';
      });
      controls.ImportFile?.addEventListener('change', importTemplates);
      controls.ImportApply?.addEventListener('click', confirmMerge);
      controls.ImportCancel?.addEventListener('click', () => {
        const origin = previewedShare ? controls.ShareInput : controls.ImportFile;
        closeTransfer();
        controls.Status.textContent = '已取消合并，模板库未修改。';
        origin.focus();
      });
      for (const field of [controls.Group, controls.Minimum, controls.Format]) field.addEventListener('input', indicate);
    }
    trendPreferencePrefix = user ? 'subhub.import-template-trend-reminder.v1.' + encodeURIComponent(user) + '.' : '';
    setBatchShares([]);
    closeTransfer();
    storedText = undefined;
    storageKey = key;
    historyKey = user ? 'subhub.import-template-history.v1.' + encodeURIComponent(user) : '';
    registryKey = user ? 'subhub.import-template-shares.v1.' + encodeURIComponent(user) : '';
    controls.root.hidden = false;
    controls.Save.disabled = controls.ShareInput.disabled = !storageKey;
    controls.Status.textContent = '';
    saved = restore();
    versions = restoreVersions();
    restoreRegistry();
    renderRegistry();
    const error = controls.Status.textContent;
    list();
    if (error) controls.Status.textContent = error;
  }

  function clear() {
    clipboardOperationSequence++;
    clipboardOperation = null;
    storageKey = null;
    trendPreferencePrefix = '';
    storedText = undefined;
    saved = [];
    historyKey = historyText = undefined;
    versions = [];
    if (!controls) return;
    setBatchShares([]);
    registryKey = '';
    restoreRegistry();
    renderRegistry();
    closeTransfer();
    controls.root.open = false;
    controls.root.hidden = true;
    controls.Picker.replaceChildren();
    showVersions();
    controls.Name.value = controls.Group.value = controls.Status.textContent = controls.Active.textContent = '';
    controls.Minimum.value = '0';
    controls.Format.value = 'auto';
  }

  function preview(template, data, summary) {
    const mismatch = template.format !== 'auto' && template.format !== data.kind;
    const added = Number.isSafeInteger(data.new_count) && data.new_count >= 0 ? data.new_count : null;
    const shortfall = template.minimum > 0 && (added === null || added < template.minimum);
    const box = document.createElement('section');
    box.className = 'template-diff';
    const title = document.createElement('strong');
    title.textContent = '模板核对 · ' + template.name;
    box.appendChild(title);
    function line(label, expected, actual, warning) {
      const row = document.createElement('div');
      row.textContent = `${label}　${expected} → ${actual}`;
      if (warning) {
        row.className = 'template-warning';
        row.textContent += ' · ' + warning;
      }
      box.appendChild(row);
    }
    line('格式', formats.get(template.format), formats.get(data.kind) || '未识别', mismatch && '格式不符');
    line('新增', '至少 ' + template.minimum, added ?? '未知', shortfall && (added === null ? '无法核对' : '少 ' + (template.minimum - added) + ' 个'));
    const group = mismatch ? '' : template.group;
    if (template.group) line('建议分组', template.group, group || '留空', mismatch && '请手动选择分组');
    summary.appendChild(box);
    return group;
  }

  globalThis.SubHubImportTemplates = Object.freeze({ mount, clear, snapshot, preview });
})();
