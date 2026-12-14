'use strict';

(() => {
  const sampleLimit = 200000;
  const choices = Object.freeze({
    paste: { title: '导入节点正文', titleEn: 'Import node content', description: '粘贴订阅正文或节点分享链接，再预览确认。不会自动抓取订阅 URL。', descriptionEn: 'Paste subscription content or node links, then review in the existing import flow. Subscription URLs are never fetched automatically.', page: 'import', action: 'paste', button: '打开粘贴导入', buttonEn: 'Open paste import' },
    file: { title: '从本地文件导入', titleEn: 'Import from file', description: '选择已有配置文件；文件读取与解析仍由现有导入页面完成。', descriptionEn: 'Choose a configuration file; the existing import page handles file reading and parsing.', page: 'import', action: 'file', button: '打开文件导入', buttonEn: 'Open file import' },
    export: { title: '导出客户端配置', titleEn: 'Export client config', description: '前往订阅页选择客户端格式并使用现有导出流程。', descriptionEn: 'Choose a client format and use the existing export flow on the subscriptions page.', page: 'sub', action: 'export', button: '打开订阅导出', buttonEn: 'Open subscription export' },
    preferences: { title: '迁移本地偏好', titleEn: 'Migrate local preferences', description: '导入主题、密度、语言与减少动态效果偏好。版本 2 兼容原版本 1；不包含账号、节点、凭证或云端设置。', descriptionEn: 'Import theme, density, language, and reduced-motion preferences. Version 2 accepts version 1; no accounts, nodes, credentials, or cloud settings.', page: 'settings', action: 'preferences', button: '打开偏好迁移', buttonEn: 'Open preference migration' },
    backup: { title: '备份与恢复', titleEn: 'Backup and restore', description: '前往现有备份说明与管理入口；本向导不会创建、下载或恢复备份。', descriptionEn: 'Open existing backup guidance and management. This guide does not create, download, or restore backups.', page: 'settings', action: 'backup', button: '打开备份管理', buttonEn: 'Open backup management' },
  });
  let dependencies = {}, root = null, choicesNode = null, status = null, details = null, title = null, note = null;
  let sampleInput = null, sampleMessage = '';
  let selected = '', step = 0, ownerEpoch = null, revision = 0, renderedLanguage = null;
  const graphemeSegmenter = typeof Intl?.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

  const authorized = () => dependencies.authorized?.() === true;
  const epoch = () => dependencies.epoch?.();
  const english = () => globalThis.SubHubI18n?.getLang?.() === 'en';
  const words = (zh, en) => english() ? en : zh;
  const create = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function clearSampleState() {
    if (sampleInput) sampleInput.value = '';
    sampleInput = null;
    sampleMessage = '';
  }

  function clear() {
    revision++;
    selected = '';
    step = 0;
    ownerEpoch = null;
    clearSampleState();
    choicesNode?.replaceChildren();
    details?.replaceChildren();
    if (status) status.textContent = '';
    if (root) root.hidden = !authorized();
  }

  function current(captured = ownerEpoch) {
    return authorized() && captured !== null && captured === epoch() && captured === ownerEpoch;
  }

  function choose(key) {
    if (!current() || step !== 0 || !Object.hasOwn(choices, key)) return false;
    selected = key;
    revision++;
    renderChoices();
    return true;
  }

  function renderChoices() {
    const capturedEpoch = ownerEpoch, capturedRevision = revision;
    choicesNode.replaceChildren();
    choicesNode.setAttribute('aria-current', 'step');
    choicesNode.setAttribute('aria-label', words('选择数据任务', 'Choose a data task'));
    details.setAttribute('aria-current', 'false');
    if (selected) status.textContent = words('已选择「' + choices[selected].title + '」。请继续查看下一步。', 'Selected ' + choices[selected].titleEn + '. Continue to the next step.');
    for (const [key, item] of Object.entries(choices)) {
      const button = create('button', undefined, 'btn btn-ghost data-wizard-choice');
      button.type = 'button';
      button.textContent = words(item.title, item.titleEn);
      button.setAttribute('data-wizard-choice', key);
      button.setAttribute('aria-pressed', String(selected === key));
      button.addEventListener('click', () => {
        if (!current(capturedEpoch) || capturedRevision !== revision) return;
        choose(key);
        choicesNode.querySelector?.('[aria-pressed="true"]')?.focus?.();
      });
      choicesNode.appendChild(button);
    }
    details.replaceChildren();
    const next = create('button', words('下一步', 'Next'), 'btn btn-primary');
    next.type = 'button'; next.disabled = !selected;
    next.addEventListener('click', () => {
      if (current(capturedEpoch) && capturedRevision === revision) showConfirmation();
    });
    choicesNode.appendChild(next);
  }

  function showConfirmation() {
    if (!current() || step !== 0 || !Object.hasOwn(choices, selected)) return false;
    renderConfirmation();
    return true;
  }

  function renderConfirmation(sampleState) {
    revision++;
    step = 1;
    const item = choices[selected], capturedEpoch = ownerEpoch, capturedRevision = revision;
    details.replaceChildren();
    for (const control of choicesNode.children) control.disabled = true;
    choicesNode.setAttribute('aria-current', 'false');
    details.setAttribute('aria-current', 'step');
    const title = create('h3', words(item.title, item.titleEn));
    const description = create('p', words(item.description, item.descriptionEn));
    if (selected === 'paste') {
      const label = create('label', words('可选：在此本地识别格式（内容只留在此页面内）', 'Optional: identify the format locally (text stays in this page)'));
      label.htmlFor = 'dataWizardSample';
      sampleInput = create('textarea'); sampleInput.id = 'dataWizardSample';
      sampleInput.value = sampleState?.value || ''; sampleInput.rows = 4; sampleInput.maxLength = sampleLimit;
      if (sampleState) sampleInput.setSelectionRange?.(sampleState.start, sampleState.end, sampleState.direction);
      sampleInput.setAttribute('autocomplete', 'off');
      sampleInput.setAttribute('spellcheck', 'false');
      sampleInput.setAttribute('aria-label', words('粘贴样例内容，仅本地识别', 'Paste sample text for local recognition only'));
      sampleInput.setAttribute('aria-describedby', 'dataWizardSampleCount');
      const recognize = create('button', words('识别格式', 'Identify format'), 'btn btn-ghost');
      recognize.type = 'button';
      const clearSample = create('button', words('清除样例', 'Clear sample'), 'btn btn-ghost');
      clearSample.type = 'button'; clearSample.disabled = true;
      const sampleActions = create('div', undefined, 'data-wizard-sample-actions');
      const recognition = create('p'); recognition.setAttribute('role', 'status'); recognition.setAttribute('aria-live', 'polite');
      const sampleCount = create('p'); sampleCount.id = 'dataWizardSampleCount'; sampleCount.className = 'data-wizard-sample-count';
      const updateCount = () => {
        const length = characterCount(sampleInput.value);
        const remaining = Math.max(0, sampleLimit - sampleInput.value.length);
        sampleCount.textContent = words(
          `${length} 个 Unicode 字符。共 ${sampleLimit} 个 UTF-16 单元，剩余 ${remaining} 个。样例仅在此页内存。`,
          `${length} Unicode characters. ${remaining} of ${sampleLimit} UTF-16 code units remaining. Sample stays in this page memory.`
        );
        clearSample.disabled = !sampleInput.value.length;
      };
      const showMessage = kind => {
        sampleMessage = kind;
        if (kind === 'identified') recognition.textContent = identify(sampleInput.value);
        else if (kind === 'changed') recognition.textContent = words('内容已变化；旧识别结论已清除，请重新识别。', 'Text changed; the previous result was cleared. Identify it again.');
        else if (kind === 'cleared') recognition.textContent = words('样例已清除。', 'Sample cleared.');
        else if (kind === 'pasteTooLong') recognition.textContent = words(`粘贴后将超过 ${sampleLimit} 个 UTF-16 单元上限，未粘贴任何内容。请拆分后分别检查。`, `Pasting would exceed the limit of ${sampleLimit} UTF-16 code units. Nothing was pasted. Split the text into smaller samples.`);
        else recognition.textContent = '';
      };
      updateCount();
      showMessage(sampleState?.message || '');
      sampleInput.addEventListener('paste', event => {
        if (!current(capturedEpoch) || capturedRevision !== revision) return;
        const pasted = event.clipboardData?.getData?.('text/plain');
        if (typeof pasted !== 'string') return;
        const selectionLength = Math.max(0, (sampleInput.selectionEnd || 0) - (sampleInput.selectionStart || 0));
        if (sampleInput.value.length - selectionLength + pasted.length <= sampleInput.maxLength) return;
        event.preventDefault();
        showMessage('pasteTooLong');
      });
      sampleInput.addEventListener('input', () => {
        if (!current(capturedEpoch) || capturedRevision !== revision) return;
        if (sampleMessage === 'identified') showMessage('changed');
        else if (sampleMessage === 'cleared' || sampleMessage === 'pasteTooLong') showMessage('');
        updateCount();
      });
      recognize.addEventListener('click', () => {
        if (!current(capturedEpoch) || capturedRevision !== revision || !sampleInput) return;
        showMessage('identified');
      });
      clearSample.addEventListener('click', () => {
        if (!current(capturedEpoch) || capturedRevision !== revision || !sampleInput) return;
        sampleInput.value = ''; showMessage('cleared'); updateCount(); sampleInput.focus?.();
      });
      sampleActions.append(recognize, clearSample);
      description.append(label, sampleInput, sampleCount, sampleActions, recognition);
    }
    if (selected === 'export') {
      const formats = create('section', undefined, 'data-wizard-export-guide');
      const formatTitle = create('h4', words('客户端格式速览', 'Client format guide'));
      const formatNote = create('p', words('选择格式需在订阅页完成；此向导不会向导出页传入选择或发起下载。', 'Choose the format on the subscriptions page; this guide does not pass a selection or start a download.'));
      const formatList = create('ul');
      const entries = [
        ['Clash / Mihomo YAML', words('完整配置；适合兼容 Clash/Mihomo 的客户端，可能包含分组。', 'Full config for Clash/Mihomo-compatible clients; may include groups.')],
        ['sing-box JSON', words('完整配置；仅包含可转换的节点与规则结构。', 'Full config with supported nodes and rule structure.')],
        [words('Base64 节点列表', 'Base64 node list'), words('分享链接列表；不包含客户端分组。', 'Share-link list; client groups are not included.')],
      ];
      for (const [name, descriptionText] of entries) {
        const entry = create('li'); entry.append(create('strong', name), create('span', ' · ' + descriptionText)); formatList.appendChild(entry);
      }
      const csvNote = create('p', words('需要导出所选节点清单时，请使用节点批量导出入口：CSV 可能包含名称、服务器和端口等资产信息；它不是客户端配置。', 'For selected-node inventory, use the node batch export. CSV may contain names, servers and ports; it is not a client configuration.'), 'data-wizard-export-scope');
      const sensitiveNote = create('p', words('客户端配置可能包含可直接连接的敏感信息；下载后请妥善保管，分享前先检查内容。', 'Client configs may contain sensitive connection details. Store downloads carefully and review contents before sharing.'), 'data-wizard-export-safety');
      formats.append(formatTitle, formatNote, formatList, csvNote, sensitiveNote);
      description.appendChild(formats);
    }
    if (selected === 'file') {
      const fileGuide = create('section', undefined, 'data-wizard-file-guide');
      const fileTitle = create('h4', words('文件导入检查', 'File import checklist'));
      const fileList = create('ul');
      for (const item of [
        words('选择 UTF-8 文本文件；单文件上限为 8 MiB，超出时请拆分后分别预览。', 'Choose a UTF-8 text file. The per-file limit is 8 MiB; split larger files and preview them separately.'),
        words('支持 Clash YAML、Base64 与节点分享链接列表；格式是否有效以现有解析预览为准。', 'Clash YAML, Base64, and node share-link lists are supported; the existing parser preview determines validity.'),
        words('此向导不会读取本地文件；进入现有导入页后，先检查预览与跳过原因，再确认写入。', 'This guide does not read local files. In the existing import page, review the preview and skip reasons before confirming changes.'),
      ]) fileList.appendChild(create('li', item));
      fileGuide.append(fileTitle, fileList);
      description.appendChild(fileGuide);
    }
    const back = create('button', words('返回选择', 'Back to choices'), 'btn btn-ghost');
    back.type = 'button';
    back.addEventListener('click', () => {
      if (!current(capturedEpoch) || capturedRevision !== revision) return;
      clearSampleState();
      step = 0; revision++; renderChoices(); status.textContent = words('返回选择；尚未离开向导。', 'Back to choices; you are still in the wizard.');
      choicesNode.querySelector?.('[aria-pressed="true"]')?.focus?.();
    });
    const confirm = create('button', words(item.button, item.buttonEn), 'btn btn-primary');
    confirm.type = 'button';
    confirm.addEventListener('click', () => {
      if (!current(capturedEpoch) || capturedRevision !== revision || step !== 1) return;
      let result;
      try {
        result = typeof dependencies.onTarget === 'function'
          ? dependencies.onTarget(item.action) : dependencies.goto?.(item.page);
      } catch {
        if (current(capturedEpoch)) status.textContent = words('无法打开该入口；请检查权限后重试。', 'Cannot open this feature. Check permissions and retry.');
        return;
      }
      if (result === false || !current(capturedEpoch)) {
        status.textContent = words('无法打开该入口；请检查权限后重试。', 'Cannot open this feature. Check permissions and retry.');
        return;
      }
      status.textContent = words('已打开现有「' + item.title + '」页面；实际导入、导出或备份需在该页单独确认。', 'Opened the existing ' + item.titleEn + ' page. Confirm any import, export, or backup there.');
      clearSampleState();
      step = 0; selected = ''; revision++; renderChoices();
    });
    details.append(title, description, back, confirm);
    status.textContent = selected === 'paste'
      ? words('第 2 步，共 2 步。可选格式识别仅在本地执行；继续只会打开现有导入页，不会上传或抓取。', 'Step 2 of 2. Optional format recognition runs locally; continuing only opens the existing import page. Nothing is uploaded or fetched.')
      : words('第 2 步，共 2 步。确认后只会跳转到现有功能，不会在此读取或传输数据。', 'Step 2 of 2. Continue only opens the existing feature; this wizard does not read or transmit data.');
    if (!sampleState) confirm.focus?.();
  }

  function identify(value) {
    const report = inspect(value);
    const { text, kind } = report;
    if (report.tooLong) return words(`内容超过 ${sampleLimit} 个 UTF-16 单元上限。请使用文件导入。`, `Text exceeds the limit of ${sampleLimit} UTF-16 code units. Use file import instead.`);
    if (!text) return words('未输入内容；没有识别任何数据。', 'No text entered; nothing was identified.');
    if (kind === 'mixed') {
      const labels = { share: words('节点分享链接', 'node share links'), url: words('URL', 'URLs'), text: words('其他文本', 'other text') };
      const kinds = report.kinds.map(value => labels[value] || value);
      return words('检测到混合内容（' + kinds.join('、') + '）；不会自动拆分或上传，URL 不会被抓取，请在现有导入预览中确认。', 'Mixed content detected (' + kinds.join(', ') + '); it will not be split or uploaded, and URLs will not be fetched. Review it in the existing import preview.');
    }
    const labels = {
      url: ['检测到 URL：它不是订阅正文，不会被抓取。请在现有页面按需处理。', 'URL detected. It is not subscription content and will not be fetched. Handle it in the existing page if needed.'],
      share: ['检测到节点分享链接类型；未解析链接内容。请继续到现有导入预览。', 'Node share-link format detected; its content was not parsed. Continue to the existing import preview.'],
      json: ['看起来是 JSON 文本；未解析或校验节点。请继续到现有导入预览。', 'Looks like JSON text; nodes were not parsed or validated. Continue to the existing import preview.'],
      yaml: ['看起来是 YAML 配置；未解析或校验节点。请继续到现有导入预览。', 'Looks like YAML config; nodes were not parsed or validated. Continue to the existing import preview.'],
      'base64?': ['可能是 Base64 文本；未解码或验证内容。请继续到现有导入预览确认。', 'This may be Base64 text; it was not decoded or validated. Confirm it in the existing import preview.'],
      unknown: ['格式无法识别；内容未上传、保存或显示。可继续在现有导入页处理。', 'Format not recognized; text was not uploaded, saved, or displayed. Continue in the existing import page if appropriate.'],
    };
    const label = labels[kind] || labels.unknown;
    const size = words('本地检查：' + report.lines + ' 行，' + report.chars + ' 个字符。', 'Local check: ' + report.lines + ' lines, ' + report.chars + ' characters.');
    return words(label[0] + ' ' + size, label[1] + ' ' + size);
  }

  function inspect(value) {
    const text = String(value || '').trim();
    const tooLong = text.length > sampleLimit;
    const chars = characterCount(text);
    if (tooLong || !text) return Object.freeze({ text, kind: tooLong ? 'unknown' : 'empty', kinds: [], lines: text ? 1 : 0, chars, tooLong });
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const lineKinds = lines.map(line => {
      if (/^(?:vmess|vless|trojan|ss|ssr|tuic|hysteria2?|socks5?):\/\//i.test(line)) return 'share';
      if (/^(?:https?:\/\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(line)) return 'url';
      return 'text';
    });
    const kinds = new Set();
    const first = lines[0] || text;
    if (lineKinds.every(kind => kind === 'share')) kinds.add('share');
    else if (lineKinds.every(kind => kind === 'url')) kinds.add('url');
    else if (/^[{[]/.test(first)) {
      try { JSON.parse(text); kinds.add('json'); } catch { }
    } else if (/^(?:proxies|proxy-groups|proxy-providers|rules|outbounds|inbounds|listeners|route|dns|tun|experimental|mixed-port|socks-port|port|allow-lan|mode|log-level):(?:[ \t]*.*)?\s*$/m.test(text)) kinds.add('yaml');
    // A long, alphabet-only token may be Base64, but is never decoded here.
    else if (lines.length === 1 && text.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(text)) kinds.add('base64?');
    if (!kinds.size) {
      for (const kind of lineKinds) kinds.add(kind);
    }
    const values = [...kinds];
    const kind = values.length > 1 ? 'mixed' : values[0] || 'unknown';
    return Object.freeze({ text, kind, kinds: values, lines: lines.length, chars, tooLong: false });
  }

  function characterCount(value) {
    if (graphemeSegmenter) {
      let count = 0;
      for (const _ of graphemeSegmenter.segment(value)) count++;
      return count;
    }
    let count = 0;
    for (const character of value) count++;
    return count;
  }

  function renderHeader() {
    title.textContent = words('数据导入与导出向导', 'Data import and export guide');
    note.textContent = words('选择任务，可选识别样例格式。样例不上传或保存；节点解析和差异预览仍由现有导入页完成。', 'Choose a task and optionally identify a sample format locally. Samples are not uploaded or saved. Node parsing and change previews remain in the existing import page.');
    renderedLanguage = english();
  }

  function mount(parent) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    clear(); root?.remove();
    ownerEpoch = epoch();
    root = create('section', undefined, 'panel-data-wizard');
    root.setAttribute('aria-labelledby', 'panelDataWizardTitle');
    title = create('h2'); title.id = 'panelDataWizardTitle';
    note = create('p');
    status = create('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
    choicesNode = create('div', undefined, 'panel-data-wizard-choices');
    choicesNode.setAttribute('role', 'group');
    details = create('div', undefined, 'panel-data-wizard-confirmation');
    root.append(title, note, status, choicesNode, details); parent.appendChild(root);
    root.hidden = !authorized();
    renderHeader();
    renderChoices();
    return root;
  }

  function update() {
    if (!authorized()) { clear(); return false; }
    if (ownerEpoch !== epoch()) {
      clear(); ownerEpoch = epoch();
      if (root) { renderHeader(); renderChoices(); }
    } else if (root && renderedLanguage !== english()) {
      const controls = () => Array.from(root.querySelectorAll('button, textarea'));
      const focusedIndex = controls().indexOf(document.activeElement);
      const sampleState = sampleInput ? {
        value: sampleInput.value, message: sampleMessage,
        start: sampleInput.selectionStart, end: sampleInput.selectionEnd, direction: sampleInput.selectionDirection,
      } : {};
      revision++;
      clearSampleState();
      status.textContent = '';
      renderHeader();
      renderChoices();
      if (step === 1) renderConfirmation(sampleState);
      if (focusedIndex >= 0) controls()[focusedIndex]?.focus?.({ preventScroll: true });
    }
    if (root) root.hidden = false;
    return true;
  }

  window.SubHubPanelDataWizard = Object.freeze({
    bind(value) { clear(); dependencies = value || {}; ownerEpoch = epoch(); renderedLanguage = null; },
    mount, update, clear, choose, showConfirmation,
    getState: () => ({ selected, step, revision, hasSample: !!sampleInput?.value }), identify, inspect,
    choices: Object.freeze(Object.keys(choices)),
  });
})();
