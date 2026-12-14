'use strict';

(() => {
  const formats = new Map([
    ['auto', '自动识别'], ['links', '分享链接列表'], ['clash', 'Clash YAML'],
    ['base64', 'Base64 链接'], ['clash-base64', 'Base64 · Clash YAML'], ['singbox', 'sing-box JSON'],
  ]);
  const builtins = Array.from(formats, ([format, name]) => ({ name, format, group: '', minimum: 0 }));
  const limit = 20;
  let controls, storageKey = null, saved = [];

  function validText(value, length) {
    return typeof value === 'string' && value.length <= length && !/[\u0000-\u001f\u007f]|:\/\/|[?&](token|key)=/i.test(value);
  }

  function validMinimum(value) {
    return Number.isInteger(value) && value >= 0 && value <= 5000;
  }

  function restore() {
    if (!storageKey) return [];
    try {
      const rows = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (Array.isArray(rows)) return rows.slice(0, limit).filter(row =>
        row && formats.has(row.format) && validText(row.name, 32) && row.name.trim() &&
        validText(row.group, 40) && validMinimum(row.minimum)
      ).map(({ name, format, group, minimum }) => ({ name, format, group, minimum }));
    } catch {
      controls.Status.textContent = '无法读取本地模板，仍可选择内置格式。';
    }
    return [];
  }

  function persist(next) {
    if (!storageKey) return false;
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      saved = next;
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
    const edited = selected.format !== format || selected.group !== group || selected.minimum !== minimum;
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
    const row = selectedTemplate();
    controls.Format.value = row.format;
    controls.Minimum.value = String(row.minimum);
    controls.Group.value = row.group;
    controls.Delete.disabled = !saved.includes(row);
    controls.Name.value = '';
    indicate();
  }

  function list(index = 0) {
    controls.Picker.replaceChildren(...[...builtins, ...saved].map((row, position) =>
      new Option((position < builtins.length ? '内置 · ' : '本机 · ') + row.name, String(position))));
    controls.Picker.value = String(index);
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

  function mount(user) {
    const key = user ? 'subhub.import-templates.v1.' + encodeURIComponent(user) : '';
    if (key === storageKey) return;
    if (!controls) {
      controls = { root: document.getElementById('importTemplates') };
      for (const name of ['Active', 'Format', 'Group', 'Minimum', 'Picker', 'Name', 'Save', 'Delete', 'Status']) {
        controls[name] = document.getElementById('template' + name);
      }
      controls.Format.replaceChildren(...Array.from(formats, ([format, label]) => new Option(label, format)));
      controls.Picker.addEventListener('change', apply);
      controls.Save.addEventListener('click', save);
      controls.Delete.addEventListener('click', remove);
      for (const field of [controls.Group, controls.Minimum, controls.Format]) field.addEventListener('input', indicate);
    }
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
    saved = [];
    if (!controls) return;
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
