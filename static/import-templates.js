'use strict';

(() => {
  const formats = new Map([
    ['auto', '自动识别'], ['links', '分享链接列表'], ['clash', 'Clash YAML'],
    ['base64', 'Base64 链接'], ['clash-base64', 'Base64 · Clash YAML'], ['singbox', 'sing-box JSON'],
  ]);
  const builtins = Array.from(formats, ([format, name]) => ({ name, format, group: '', minimum: 0 }));
  const limit = 20;
  const fileLimit = 64 * 1024;
  let controls, storageKey = null, saved = [];
  let pending = null, readSequence = 0, storedText;

  function validText(value, length) {
    return typeof value === 'string' && value.length <= length &&
      !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|:\/\/|(?:token|key|password|secret)\s*[:=]|\bbearer\s+/i.test(value);
  }

  function validMinimum(value) {
    return Number.isInteger(value) && value >= 0 && value <= 5000;
  }

  function restore() {
    if (!storageKey) return [];
    try {
      const raw = localStorage.getItem(storageKey);
      const rows = JSON.parse(raw ?? '[]');
      if (Array.isArray(rows)) {
        const restored = rows.slice(0, limit).filter(row =>
          row && formats.has(row.format) && validText(row.name, 32) && row.name.trim() &&
          validText(row.group, 40) && validMinimum(row.minimum)
        ).map(({ name, format, group, minimum }) => ({ name, format, group, minimum }));
        if (restored.length === rows.length) storedText = raw;
        return restored;
      }
    } catch {
      controls.Status.textContent = '无法读取本地模板，仍可选择内置格式。';
    }
    return [];
  }

  function persist(next) {
    if (!storageKey) return false;
    try {
      if (storedText !== localStorage.getItem(storageKey)) {
        controls.Status.textContent = '本机模板已变更或无法完整读取，模板库未修改。请刷新核对后重试。';
        return false;
      }
      const text = JSON.stringify(next);
      localStorage.setItem(storageKey, text);
      storedText = text;
      saved = next;
      closeTransfer();
      return true;
    } catch {
      controls.Status.textContent = '本机存储不可用，模板库未修改。';
      return false;
    }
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

  function indicate() {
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

  function closeTransfer() {
    readSequence++;
    pending = null;
    if (!controls.ImportFile) return;
    controls.ImportFile.value = '';
    controls.ImportPreview.replaceChildren();
    controls.ImportPreview.hidden = controls.ImportCancel.hidden = controls.ImportApply.hidden = true;
    controls.ImportApply.disabled = true;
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

  function mergePlan() {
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
    return next;
  }

  function renderTransfer(rows) {
    const describe = row => `${formats.get(row.format)} · ${row.group || '自动分组'} · 至少新增 ${row.minimum}`;
    const list = document.createElement('ul');
    list.className = 'template-transfer-list';
    pending = rows.map(row => {
      const index = saved.findIndex(item => item.name === row.name);
      const local = saved[index];
      const same = local && local.format === row.format && local.group === row.group && local.minimum === row.minimum;
      const item = document.createElement('li');
      item.className = 'template-transfer-row';
      const summary = document.createElement('span');
      summary.textContent = `${row.name} · ` + (same ? '内容相同，自动跳过' : local
        ? `同名冲突：本机 ${describe(local)} → 文件 ${describe(row)}` : `新增：${describe(row)}`);
      item.appendChild(summary);
      list.appendChild(item);
      if (same) return { row, index };
      const choice = document.createElement('select');
      choice.className = 'input select template-transfer-choice';
      choice.setAttribute('aria-label', `模板「${row.name}」合并方式`);
      choice.replaceChildren(...(local
        ? [new Option('保留本机', 'keep'), new Option('用文件替换', 'replace')]
        : [new Option('新增', 'add'), new Option('跳过', 'skip')]));
      choice.value = local ? 'keep' : 'add';
      choice.addEventListener('change', mergePlan);
      item.appendChild(choice);
      return { row, index, choice };
    });
    controls.ImportPreview.replaceChildren(list);
    controls.ImportPreview.hidden = controls.ImportApply.hidden = false;
    mergePlan();
  }

  async function importTemplates() {
    const file = controls.ImportFile.files?.[0];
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
    const next = mergePlan();
    if (controls.ImportApply.disabled) return;
    const index = controls.Picker.value;
    const selected = selectedTemplate();
    const edited = controls.Name.value || controls.Format.value !== selected.format ||
      controls.Group.value !== selected.group || controls.Minimum.value !== String(selected.minimum);
    if (!persist(next)) return;
    const replaced = selectedTemplate() !== selected;
    const keepDraft = index === 'draft' || (replaced && edited);
    refreshChoices(keepDraft ? 'draft' : index);
    if (replaced && !keepDraft) apply();
    else indicate();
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
        'Export', 'ImportFile', 'ImportPreview', 'ImportApply', 'ImportCancel']) {
        controls[name] = document.getElementById('template' + name);
      }
      controls.Format.replaceChildren(...Array.from(formats, ([format, label]) => new Option(label, format)));
      controls.Picker.addEventListener('change', apply);
      controls.Save.addEventListener('click', save);
      controls.Delete.addEventListener('click', remove);
      controls.Export?.addEventListener('click', exportTemplates);
      controls.ImportFile?.addEventListener('change', importTemplates);
      controls.ImportApply?.addEventListener('click', confirmMerge);
      controls.ImportCancel?.addEventListener('click', () => {
        closeTransfer();
        controls.Status.textContent = '已取消合并，模板库未修改。';
        controls.ImportFile.focus();
      });
      for (const field of [controls.Group, controls.Minimum, controls.Format]) field.addEventListener('input', indicate);
    }
    closeTransfer();
    storedText = undefined;
    storageKey = key;
    controls.root.hidden = false;
    controls.Save.disabled = !storageKey;
    controls.Status.textContent = '';
    saved = restore();
    const error = controls.Status.textContent;
    list();
    if (error) controls.Status.textContent = error;
  }

  function clear() {
    storageKey = null;
    storedText = undefined;
    saved = [];
    if (!controls) return;
    closeTransfer();
    controls.root.open = false;
    controls.root.hidden = true;
    controls.Picker.replaceChildren();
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
