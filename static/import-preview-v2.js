'use strict';

(() => {
  const MAX_ITEMS = 60;
  const MAX_TEXT = 256;
  const owners = new WeakMap();
  let diffSequence = 0;
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const text = (value, fallback = '') => typeof value === 'string' && value.length <= MAX_TEXT ? value : fallback;
  const displayName = value => text(value, '未命名节点')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ').trim() || '未命名节点';
  const language = value => value === 'en' ? 'en' : 'zh';
  const words = (zh, en, lang) => language(lang) === 'en' ? en : zh;
  const normalizeSearch = value => value.normalize('NFC').toLocaleLowerCase();
  const address = item => {
    if (!item.server) return item.port === null ? '—' : ':' + item.port;
    const host = item.server.includes(':') && !item.server.startsWith('[') ? '[' + item.server + ']' : item.server;
    return item.port === null ? host : host + ':' + item.port;
  };

  // A resumable import cursor is deliberately local-only: it never stores input
  // and only advances after the caller confirms a chunk was accepted.
  function createResumeSession(value, options = {}) {
    if (typeof value !== 'string') return null;
    const lines = value.split(/\r?\n/);
    const size = Math.max(1, Math.min(100, Number.isSafeInteger(options.chunkSize) ? options.chunkSize : 25));
    let cursor = 0;
    let committed = 0;
    const snapshot = () => ({ cursor, committed, total: lines.length, chunkSize: size, progress: lines.length ? Math.round(committed * 100 / lines.length) : 100, done: cursor >= lines.length });
    const next = () => {
      const start = cursor;
      const end = Math.min(lines.length, start + size);
      return { start, end, total: lines.length, lines: lines.slice(start, end), done: start >= lines.length };
    };
    return Object.freeze({
      next,
      commit() { const chunk = next(); cursor = chunk.end; committed = Math.max(committed, cursor); return snapshot(); },
      retry() { return next(); },
      reset() { cursor = 0; committed = 0; return snapshot(); },
      snapshot,
    });
  }

  function renderResume(parent, session, options = {}) {
    if (!parent || !session || typeof parent.appendChild !== 'function') return null;
    const doc = parent.ownerDocument || document;
    const section = doc.createElement('section'); section.className = 'import-preview-resume';
    section.setAttribute('aria-label', options.language === 'en' ? 'Resumable import progress' : '导入断点续传进度');
    const status = doc.createElement('p'); status.className = 'import-preview-resume-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const meter = doc.createElement('progress'); meter.className = 'import-preview-resume-meter'; meter.max = 100;
    const next = doc.createElement('button'); next.type = 'button'; next.className = 'btn btn-primary import-preview-resume-next';
    const retry = doc.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-ghost import-preview-resume-retry';
    const reset = doc.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-ghost import-preview-resume-reset';
    const label = options.language === 'en' ? { next: 'Continue import', retry: 'Retry this batch', reset: 'Reset checkpoint' } : { next: '继续导入', retry: '重试本批', reset: '重置断点' };
    next.textContent = label.next; retry.textContent = label.retry; reset.textContent = label.reset;
    const update = (message = '') => { const view = session.snapshot(); meter.value = view.progress; status.textContent = message || (options.language === 'en' ? `${view.progress}% · ${view.committed}/${view.total} lines committed` : `${view.progress}% · 已确认 ${view.committed}/${view.total} 行`); next.disabled = view.done; retry.disabled = view.done; };
    next.onclick = async () => { const chunk = session.next(); if (chunk.done) return; next.disabled = retry.disabled = true; try { const accepted = await options.onChunk?.(chunk); if (accepted !== false) { session.commit(); update(); } else update(options.language === 'en' ? 'Batch not accepted; retry it.' : '本批未确认，可重试。'); } catch { update(options.language === 'en' ? 'Batch failed; retry it.' : '本批失败，可重试。'); } finally { next.disabled = session.snapshot().done; retry.disabled = session.snapshot().done; } };
    retry.onclick = () => { const chunk = session.retry(); if (!chunk.done) options.onRetry?.(chunk); update(options.language === 'en' ? 'Retrying current batch.' : '正在重试当前批次。'); };
    reset.onclick = () => { session.reset(); update(options.language === 'en' ? 'Checkpoint reset.' : '断点已重置。'); };
    section.append(status, meter, next, retry, reset); parent.appendChild(section); update();
    return { section, update, destroy: () => section.remove?.() };
  }

  function normalize(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const count = number(input.count);
    const added = number(input.new_count);
    const duplicates = number(input.dup_count);
    const errors = Array.isArray(input.errors) ? input.errors.slice(0, 50).map(value => text(value, '内容格式无法识别')) : [];
    const rawItems = Array.isArray(input.items) ? input.items.slice(0, MAX_ITEMS) : [];
    const items = rawItems.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      return { name: displayName(item.name), type: text(item.type, '未知协议'), server: text(item.server),
        port: number(item.port), country: text(item.country), duplicate: item.dup === true };
    }).filter(Boolean);
    const known = [count, added, duplicates].every(value => value !== null);
    return { kind: text(input.kind, '未知格式'), count, added, duplicates, errors, items,
      truncated: (Array.isArray(input.items) && input.items.length > MAX_ITEMS) || (count !== null && count > items.length),
      countsKnown: known && added + duplicates === count };
  }

  function conflictTargets(input, data, payload) {
    if (payload?.mode !== 'text' || payload.source_url || typeof payload.value !== 'string' || data.kind !== 'links' ||
      !data.countsKnown || data.count > 5000 || !Array.isArray(input.errors) ||
      data.items.length !== Math.min(data.count, MAX_ITEMS) || input.items.length !== data.items.length ||
      !input.items.every(item => typeof item.dup === 'boolean')) return null;
    const duplicates = data.items.filter(item => item.duplicate).length;
    if (!duplicates || duplicates > data.duplicates || data.items.length - duplicates > data.added) return null;
    const lines = payload.value.split(/\r?\n/);
    const invalidLines = new Set();
    for (const error of input.errors) {
      const match = /^第\s*(\d+)\s*行链接无法解析(?:：.*)?$/.exec(error);
      const line = match ? Number(match[1]) - 1 : -1;
      if (line < 0 || line >= lines.length || invalidLines.has(line)) return null;
      invalidLines.add(line);
    }
    const sourceLines = [];
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      if (!line || line.startsWith('#')) continue;
      if (invalidLines.has(index)) continue;
      if (!/^[a-z0-9]+:\/\/\S+$/i.test(line)) return null;
      sourceLines.push(index);
    }
    if (sourceLines.length !== data.count) return null;
    const first = new Map(), targets = new Map();
    data.items.forEach((item, index) => {
      const link = lines[sourceLines[index]]?.trim();
      if (!link) return;
      if (!/^(?:ss|vless|trojan|hysteria2?|hy2|tuic|anytls):\/\//i.test(link)) return;
      const [connection, name] = link.split('#', 2);
      if (!item.duplicate) first.set(connection, index);
      else if (name && first.has(connection)) targets.set(index, first.get(connection));
    });
    return { targets, sourceLines };
  }

  function conflictControls(parent, data, mapping, confirm, lang, current, resetFilters) {
    const doc = parent.ownerDocument || document;
    const label = (zh, en) => words(zh, en, lang);
    const section = doc.createElement('div'); section.className = 'import-preview-conflicts';
    const note = doc.createElement('p'); note.className = 'import-preview-v2-note';
    section.appendChild(note); parent.appendChild(section);
    const duplicates = data.items.flatMap((item, index) => item.duplicate ? [index] : []);
    const rows = new Map(), visible = new Map();
    const choices = new Map();
    let busy = false;
    const statistics = doc.createElement('section');
    statistics.className = 'import-preview-conflict-statistics';
    statistics.setAttribute('role', 'region');
    statistics.setAttribute('aria-label', words('导入冲突统计', 'Import conflict statistics', lang));
    const statisticsTitle = doc.createElement('strong');
    statisticsTitle.textContent = words('当前预览冲突统计', 'Current preview conflict statistics', lang);
    const statisticsRows = doc.createElement('div');
    statisticsRows.setAttribute('role', 'list');
    statisticsRows.setAttribute('aria-label', words('冲突数量摘要', 'Conflict count summary', lang));
    const statisticsStatus = doc.createElement('p');
    statisticsStatus.setAttribute('role', 'status');
    statisticsStatus.setAttribute('aria-live', 'polite');
    const reportActions = doc.createElement('div');
    reportActions.setAttribute('role', 'group');
    reportActions.setAttribute('aria-label', words('下载脱敏冲突统计', 'Download redacted conflict statistics', lang));
    const reportJson = doc.createElement('button');
    reportJson.type = 'button'; reportJson.className = 'btn btn-ghost import-preview-conflict-report-json';
    reportJson.textContent = words('下载统计 JSON', 'Download statistics JSON', lang);
    const reportCsv = doc.createElement('button');
    reportCsv.type = 'button'; reportCsv.className = 'btn btn-ghost import-preview-conflict-report-csv';
    reportCsv.textContent = words('下载统计 CSV', 'Download statistics CSV', lang);
    const downloadLink = doc.createElement('a');
    downloadLink.hidden = true;
    downloadLink.setAttribute('aria-hidden', 'true');
    downloadLink.tabIndex = -1;
    reportActions.append(reportJson, reportCsv);
    statistics.append(statisticsTitle, statisticsRows, reportActions, statisticsStatus, downloadLink);
    let navigationPosition = -1;
    const navigation = doc.createElement('div'); navigation.className = 'import-preview-conflict-nav';
    navigation.setAttribute('role', 'group');
    navigation.setAttribute('aria-label', label('重复项导航', 'Duplicate item navigation'));
    const previous = doc.createElement('button'); previous.type = 'button'; previous.className = 'btn btn-ghost';
    previous.textContent = label('上一条重复项', 'Previous duplicate');
    previous.setAttribute('aria-label', label('定位上一条重复项', 'Go to previous duplicate'));
    const next = doc.createElement('button'); next.type = 'button'; next.className = 'btn btn-ghost';
    next.textContent = label('下一条重复项', 'Next duplicate');
    next.setAttribute('aria-label', label('定位下一条重复项', 'Go to next duplicate'));
    const navigationStatus = doc.createElement('span');
    navigationStatus.setAttribute('role', 'status');
    navigationStatus.setAttribute('aria-live', 'polite');
    function statisticsData() {
      const skipped = mapping ? [...choices.values()].filter(value => value === 'skip').length : null;
      const renamed = mapping ? [...choices.values()].filter(value => value === 'overwrite').length : null;
      const hidden = mapping ? [...choices.keys()].filter(index => !visible.has(index)).length : null;
      const keep = mapping ? duplicates.length - skipped - renamed : null;
      const difference = data.duplicates !== null && data.duplicates >= duplicates.length
        ? data.duplicates - duplicates.length : null;
      return {
        schema: 'subhub.import-conflict-summary.v1',
        version: 1,
        editable: Boolean(mapping),
        api_reported_duplicate_total: data.duplicates,
        preview_listed_duplicate_total: duplicates.length,
        duplicate_count_difference: difference,
        decisions: { kept: keep, skipped, renamed_in_batch: renamed, hidden_edited: hidden },
      };
    }
    function updateStatistics() {
      const stats = statisticsData();
      const values = [
        [words('接口报告重复总数', 'API-reported duplicates', lang), stats.api_reported_duplicate_total],
        [words('当前预览列出的重复', 'Duplicates listed in preview', lang), stats.preview_listed_duplicate_total],
        [words('保留原行', 'Kept original lines', lang), stats.decisions.kept],
        [words('跳过', 'Skipped', lang), stats.decisions.skipped],
        [words('本批名称覆盖', 'Renamed within this batch', lang), stats.decisions.renamed_in_batch],
        [words('筛选隐藏的已编辑项', 'Edited items hidden by filters', lang), stats.decisions.hidden_edited],
        [words('接口总数减预览列出数', 'API total minus listed preview items', lang), stats.duplicate_count_difference],
      ];
      statisticsRows.replaceChildren(...values.map(([name, value]) => {
        const row = doc.createElement('div');
        row.setAttribute('role', 'listitem');
        row.textContent = `${name} · ${value === null ? words('未知/不适用', 'Unknown/not available', lang) : value}`;
        return row;
      }));
      reportJson.disabled = reportCsv.disabled = busy || !current();
    }
    function csvValue(value) {
      return `"${String(value === null ? 'unknown' : value).replace(/"/g, '""')}"`;
    }
    function downloadReport(format, button) {
      if (!current() || busy || parent.inert || button.disabled) return;
      try {
        const URLApi = globalThis.URL;
        if (typeof globalThis.Blob !== 'function' || typeof URLApi?.createObjectURL !== 'function') throw new Error('unsupported');
        const data = statisticsData();
        const fields = ['schema', 'version', 'editable', 'api_reported_duplicate_total', 'preview_listed_duplicate_total', 'duplicate_count_difference', 'kept', 'skipped', 'renamed_in_batch', 'hidden_edited'];
        const content = format === 'csv'
          ? `\ufeff${fields.join(',')}\r\n${[
            data.schema, data.version, data.editable, data.api_reported_duplicate_total, data.preview_listed_duplicate_total,
            data.duplicate_count_difference, data.decisions.kept, data.decisions.skipped,
            data.decisions.renamed_in_batch, data.decisions.hidden_edited,
          ].map(csvValue).join(',')}\r\n`
          : JSON.stringify(data, null, 2);
        const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
        const url = URLApi.createObjectURL(new globalThis.Blob([content], { type: mime }));
        downloadLink.setAttribute('href', url);
        downloadLink.setAttribute('download', `subhub-import-conflicts.${format}`);
        downloadLink.click();
        statisticsStatus.textContent = words(`已发起脱敏 ${format.toUpperCase()} 下载；报告仅含计数，不含名称、地址或原始行。`, `Redacted ${format.toUpperCase()} download started; the report contains counts only, not names, addresses, or source lines.`, lang);
        globalThis.setTimeout?.(() => URLApi.revokeObjectURL?.(url), 0);
      } catch {
        statisticsStatus.textContent = words('统计下载失败或当前浏览器不支持文件下载；可继续复核预览，稍后重试。', 'Statistics download failed or is unsupported in this browser; you can continue reviewing and retry later.', lang);
      }
    }
    reportJson.addEventListener('click', () => downloadReport('json', reportJson));
    reportCsv.addEventListener('click', () => downloadReport('csv', reportCsv));
    statisticsStatus.textContent = words('摘要仅覆盖当前最多 60 项预览；接口总数与预览列出数分别显示。下载文件仅含汇总计数。', 'Counts apply only to the current preview of up to 60 items; API totals and listed items are shown separately. Downloads contain summary counts only.', lang);
    const updateNavigation = () => {
      const total = duplicates.length;
      navigation.hidden = !total;
      previous.disabled = busy || !total || navigationPosition === 0;
      next.disabled = busy || !total || navigationPosition === total - 1;
      if (!total) navigationStatus.textContent = label('当前预览没有重复项。', 'There are no duplicates in this preview.');
      else if (navigationPosition < 0) navigationStatus.textContent = label(`当前预览 ${total} 条重复项；可逐项定位复核。`, `${total} duplicates in this preview; navigate to review each item.`);
      else {
        const index = duplicates[navigationPosition];
        navigationStatus.textContent = rows.has(index)
          ? label(`第 ${navigationPosition + 1}/${total} 条重复项，已定位。`, `Duplicate ${navigationPosition + 1} of ${total}, focused.`)
          : label(`第 ${navigationPosition + 1}/${total} 条重复项当前被筛选隐藏；使用导航定位。`, `Duplicate ${navigationPosition + 1} of ${total} is filtered out; use navigation to locate it.`);
      }
      updateStatistics();
    };
    const focusConflictAt = position => {
      if (!current() || busy || parent.inert || !duplicates.length) return;
      if (position < 0 || position >= duplicates.length) return;
      navigationPosition = position;
      const index = duplicates[position];
      if (!rows.has(index)) resetFilters();
      const target = visible.get(index) || rows.get(index);
      target?.focus?.();
      rows.get(index)?.scrollIntoView?.({ block: 'nearest' });
      updateNavigation();
    };
    const focusConflict = direction => {
      const position = navigationPosition < 0
        ? direction > 0 ? 0 : duplicates.length - 1
        : navigationPosition + direction;
      focusConflictAt(position);
    };
    previous.addEventListener('click', () => focusConflict(-1));
    next.addEventListener('click', () => focusConflict(1));
    navigation.append(previous, next, navigationStatus);
    const appendNavigationRow = (row, item, index) => {
      if (!item.duplicate) return;
      rows.set(index, row);
      if (!mapping) {
        row.tabIndex = -1;
        row.setAttribute('aria-label', label(`第 ${index + 1} 条重复预览项`, `Duplicate preview item ${index + 1}`));
      }
    };
    updateNavigation();
    if (!mapping) {
      note.textContent = label('现有接口保留已有节点，无法覆盖。仅可处理预览中标为重复的本地链接，要求每行一个链接、解析无误且行数与预览计数一致。', 'Existing nodes cannot be overwritten. Editable duplicates must appear in the preview of local links with one link per line, no errors and matching counts.');
      section.appendChild(navigation);
      section.appendChild(statistics);
      return {
        clear() { rows.clear(); updateNavigation(); },
        setBusy(value) { if (!current()) return; busy = value === true; updateNavigation(); },
        showScope() { updateNavigation(); },
        append(row, item) { appendNavigationRow(row, item, data.items.indexOf(item)); updateNavigation(); },
      };
    }
    const { targets, sourceLines } = mapping;
    note.textContent = label('保留会提交原行，由服务端去重。跳过会从本次提交中移除该行。无法覆盖库存节点。', 'Keep submits the line for server deduplication. Skip excludes it. Existing nodes cannot be overwritten.');
    if (data.errors.length) note.textContent += label(' 已定位的解析错误行会原样保留；无法识别行号时仅显示错误，禁用冲突编辑。', ' Parse-error lines with recognized line numbers are preserved unchanged; errors without reliable line numbers disable conflict editing.');
    if (targets.size) note.textContent += label(' 仅连接部分完全相同的链接可覆盖本批首条新增项的名称。多行覆盖同一项时取行号最大者。', ' Only matching links can replace the name of the first new entry in this batch. The last matching line selected for replacement wins.');
    const status = doc.createElement('p'); status.setAttribute('role', 'status');
    const restore = doc.createElement('button'); restore.type = 'button'; restore.className = 'btn btn-ghost';
    restore.textContent = label('恢复所有重复项为保留原行', 'Reset all duplicates to Keep line');
    const review = doc.createElement('button'); review.type = 'button'; review.className = 'btn btn-ghost';
    review.textContent = label('清除筛选并查看隐藏的改动', 'Clear filters and review hidden changes');
    const hiddenChanges = () => [...choices.keys()].filter(index => !visible.has(index));
    review.addEventListener('click', () => {
      if (!current() || busy || parent.inert) return;
      const hidden = hiddenChanges();
      if (!hidden.length) return;
      focusConflictAt(duplicates.indexOf(Math.min(...hidden)));
    });
    const replacements = new Map();
    const update = () => {
      const remaining = data.count - choices.size;
      const skipped = [...choices.values()].filter(value => value === 'skip').length;
      const merged = choices.size - skipped;
      const details = [label(`跳过 ${skipped} 行，合并 ${merged} 行，将提交 ${remaining} 行。`, `${skipped} skipped, ${merged} merged, ${remaining} lines to submit.`)];
      if (!remaining) details.push(label('所有预览行都已跳过，不能提交空导入。请使用“恢复所有重复项为保留原行”，或将至少一行改为“保留原行”。', 'Every preview line is skipped, so an empty import cannot be submitted. Use “Reset all duplicates to Keep line” or change at least one line to “Keep line”.'));
      const hidden = hiddenChanges().length;
      if (hidden) details.push(label(`其中 ${hidden} 条改动已被筛选隐藏，确认时仍会生效。`, `Changes to ${hidden} filtered-out lines will still apply on confirmation.`));
      review.hidden = !hidden;
      review.disabled = busy || !hidden;
      replacements.clear();
      const competing = new Set();
      targets.forEach((first, index) => {
        if (choices.get(index) !== 'overwrite') return;
        if (replacements.has(first)) competing.add(first);
        replacements.set(first, index);
      });
      competing.forEach(first => {
        const source = replacements.get(first);
        details.push(label(`第 ${sourceLines[first] + 1} 行采用第 ${sourceLines[source] + 1} 行的名称。`, `Line ${sourceLines[first] + 1} uses the name from line ${sourceLines[source] + 1}.`));
      });
      status.textContent = details.join(' ');
      restore.disabled = busy || !choices.size;
      if (confirm) confirm.disabled = busy || !remaining;
      updateStatistics();
    };
    const choice = (title, replacement) => {
      const select = doc.createElement('select'); select.setAttribute('aria-label', title);
      for (const [value, caption] of [['keep', label('保留原行', 'Keep line')], ['skip', label('跳过此行', 'Skip line')], ['overwrite', replacement || label('覆盖（不支持）', 'Overwrite (unsupported)')]]) {
        const option = doc.createElement('option'); option.value = value; option.textContent = caption;
        option.disabled = value === 'overwrite' && !replacement; select.appendChild(option);
      }
      select.value = 'keep';
      return select;
    };
    const choose = (index, select, value) => {
      if (value === 'keep') choices.delete(index);
      else if (value === 'skip' || (value === 'overwrite' && targets.has(index))) choices.set(index, value);
      select.value = choices.get(index) || 'keep';
    };
    const batch = choice(label('批量处理重复项', 'Bulk action for duplicates'), targets.size && label('覆盖可合并项的名称', 'Replace eligible names'));
    const apply = doc.createElement('button'); apply.type = 'button'; apply.className = 'btn btn-ghost';
    const showScope = () => {
      const overwrite = batch.value === 'overwrite';
      const total = [...visible.keys()].filter(index => !overwrite || targets.has(index)).length;
      batch.disabled = busy || !visible.size;
      apply.disabled = busy || !total;
      apply.textContent = label(`应用到当前显示的 ${total} 个重复项`, `Apply to ${total} visible duplicates`);
    };
    batch.addEventListener('change', showScope);
    apply.addEventListener('click', () => {
      if (!current() || busy || parent.inert) return;
      visible.forEach((select, index) => choose(index, select, batch.value));
      update();
    });
    restore.addEventListener('click', () => {
      if (!current() || busy || parent.inert || !choices.size) return;
      choices.clear();
      visible.forEach(select => { select.value = 'keep'; });
      batch.value = 'keep';
      showScope(); update();
      (batch.disabled ? confirm : batch)?.focus();
    });
    section.append(batch, apply, status, restore, review, navigation, statistics);
    return {
      clear() { visible.clear(); rows.clear(); updateNavigation(); },
      setBusy(value) {
        if (!current()) return;
        busy = value === true;
        visible.forEach(select => { select.disabled = busy; });
        showScope(); update(); updateNavigation();
      },
      showScope() { showScope(); update(); updateNavigation(); },
      append(row, item) {
        const index = data.items.indexOf(item);
        appendNavigationRow(row, item, index);
        const firstIndex = targets.get(index);
        const first = targets.has(index) ? firstIndex + 1 : null;
        if (first !== null) {
          const diff = doc.createElement('div'); diff.className = 'import-preview-v2-diff';
          diff.id = 'import-preview-v2-diff-' + ++diffSequence;
          const oldName = doc.createElement('span'); oldName.className = 'import-preview-v2-diff-old';
          oldName.textContent = label(`本批第 ${sourceLines[firstIndex] + 1} 行新增名称：`, `New name on line ${sourceLines[firstIndex] + 1}: `) + data.items[firstIndex].name;
          const newName = doc.createElement('span'); newName.className = 'import-preview-v2-diff-new';
          newName.textContent = label(`第 ${sourceLines[index] + 1} 行重复项拟用名称：`, `Duplicate name on line ${sourceLines[index] + 1}: `) + item.name;
          diff.append(oldName, newName);
          row.appendChild(diff);
        }
        const select = choice(label(`处理第 ${sourceLines[index] + 1} 行 · `, `Action for line ${sourceLines[index] + 1} · `) + item.name,
          targets.has(index) && label(`用此名称覆盖本批第 ${sourceLines[firstIndex] + 1} 行`, `Replace the name on line ${sourceLines[firstIndex] + 1}`));
        if (first !== null) select.setAttribute('aria-describedby', row.children.find(child => child.className === 'import-preview-v2-diff').id);
        select.value = choices.get(index) || 'keep';
        select.disabled = busy;
        visible.set(index, select);
        select.addEventListener('change', () => {
          if (!current() || busy || parent.inert || visible.get(index) !== select) return;
          choose(index, select, select.value);
          update();
        });
        row.appendChild(select);
        updateNavigation();
      },
      resolve(value) {
        if (!current() || choices.size === data.count) return '';
        if (!choices.size) return value;
        const lines = value.split(/\r?\n/);
        const endings = value.match(/\r?\n/g) || [];
        const output = [];
        lines.forEach((line, index) => {
          const itemIndex = sourceLines.indexOf(index);
          if (itemIndex >= 0 && choices.has(itemIndex)) return;
          const replacementIndex = itemIndex >= 0 ? replacements.get(itemIndex) : undefined;
          output.push(replacementIndex === undefined ? line : lines[sourceLines[replacementIndex]], endings[index]);
        });
        output.pop();
        return output.join('');
      },
    };
  }

  function render(parent, input, options = {}, payload) {
    if (!parent || typeof parent.appendChild !== 'function') return null;
    const data = normalize(input);
    if (!data) return null;
    const doc = parent.ownerDocument || document;
    const lang = language(options.language || globalThis.SubHubI18n?.getLang?.());
    const owner = {};
    owners.set(parent, owner);
    const current = () => owners.get(parent) === owner;
    parent.replaceChildren();
    parent.classList?.add('import-preview-v2');
    parent.setAttribute?.('aria-label', words('导入节点预览（二期）', 'Import node preview', lang));
    const heading = doc.createElement('div'); heading.className = 'import-preview-v2-head';
    const title = doc.createElement('strong'); title.textContent = words('节点预览', 'Node preview', lang) + ' · ' + data.kind;
    const hint = doc.createElement('span'); hint.className = 'muted';
    hint.textContent = data.truncated ? words('仅展示前 ' + data.items.length + ' 项 · 解析 ' + (data.count === null ? '数量未知' : data.count + ' 项'), 'Showing ' + data.items.length + ' of ' + (data.count === null ? 'an unknown total' : data.count), lang) : words('预览列表', 'Preview list', lang);
    heading.append(title, hint); parent.appendChild(heading);
    const metricItems = [
      { label: words('解析成功', 'Parsed', lang), value: data.count },
      { label: words('新增', 'New', lang), value: data.added, tone: 'success' },
      { label: words('重复', 'Duplicate', lang), value: data.duplicates, tone: 'neutral' },
      { label: words('已列跳过原因', 'Skip reasons listed', lang), value: data.errors.length, note: words('最多展示 50 项；不是跳过总数', 'Up to 50 shown; not a total', lang) },
    ];
    const sharedMetrics = globalThis.SubHubPanelComponents?.metrics?.(metricItems, words('导入解析计数', 'Import parse counts', lang));
    if (sharedMetrics) parent.appendChild(sharedMetrics);
    else {
      const metrics = doc.createElement('div'); metrics.className = 'import-preview-v2-metrics';
      metricItems.forEach(item => { const node = doc.createElement('div'); node.className = 'import-preview-v2-metric'; const n = doc.createElement('strong'); n.textContent = item.value === null ? '—' : String(item.value); const l = doc.createElement('span'); l.textContent = item.label; node.append(n, l); if (item.note) { const note = doc.createElement('span'); note.textContent = item.note; node.appendChild(note); } metrics.appendChild(node); });
      parent.appendChild(metrics);
    }
    const note = doc.createElement('p'); note.className = 'import-preview-v2-note';
    note.textContent = data.countsKnown ? words('新增和重复仅依据当前接口返回的指纹计数；此预览不提供更名或删除差异。', 'New and duplicate counts use the fingerprint counts returned by the current API; rename or removal diffs are not provided.', lang) : words('计数缺失或新增与重复之和不一致，按未知显示；此预览不提供更名或删除差异。', 'Missing counts or a mismatch between parsed, new, and duplicate totals are shown as unknown; rename or removal diffs are not provided.', lang);
    parent.appendChild(note);
    if (data.items.length) {
      const protocolCounts = new Map();
      data.items.forEach(item => protocolCounts.set(item.type, (protocolCounts.get(item.type) || 0) + 1));
      const breakdown = doc.createElement('details'); breakdown.className = 'import-preview-v2-protocols';
      const breakdownTitle = doc.createElement('summary');
      breakdownTitle.textContent = words('协议构成（仅当前最多 60 项预览）', 'Protocol mix (current preview, up to 60 items)', lang);
      const breakdownList = doc.createElement('ul');
      const orderedProtocols = [...protocolCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const summarizedProtocols = orderedProtocols.slice(0, 7);
      if (orderedProtocols.length > 7) summarizedProtocols.push([words('其他协议', 'Other protocols', lang), orderedProtocols.slice(7).reduce((total, entry) => total + entry[1], 0)]);
      summarizedProtocols.forEach(([protocol, total]) => {
        const row = doc.createElement('li'); row.textContent = protocol + ': ' + total; breakdownList.appendChild(row);
      });
      breakdown.append(breakdownTitle, breakdownList); parent.appendChild(breakdown);
    }
    const controls = doc.createElement('div'); controls.className = 'import-preview-v2-controls'; controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', words('预览筛选', 'Preview filters', lang));
    let showAddresses = false;
    const addressToggle = doc.createElement('button'); addressToggle.type = 'button'; addressToggle.className = 'btn btn-ghost import-preview-v2-address-toggle';
    const updateAddressToggle = () => {
      addressToggle.textContent = showAddresses ? words('隐藏服务器地址', 'Hide server addresses', lang) : words('显示服务器地址', 'Show server addresses', lang);
      addressToggle.setAttribute('aria-pressed', String(showAddresses));
    };
    addressToggle.addEventListener('click', () => { if (!current()) return; showAddresses = !showAddresses; updateAddressToggle(); draw(); });
    const list = doc.createElement('div'); list.className = 'import-preview-v2-list';
    list.setAttribute('aria-label', words('预览节点列表', 'Preview node list', lang));
    const searchLabel = doc.createElement('label'); searchLabel.textContent = words('查找预览节点 ', 'Find preview nodes ', lang);
    const search = doc.createElement('input'); search.type = 'search'; search.maxLength = 80; search.value = ''; search.autocomplete = 'off';
    search.placeholder = words('用空格组合多个关键词', 'Separate keywords with spaces', lang);
    search.setAttribute('aria-label', words('按名称、协议或地区查找预览节点', 'Find preview nodes by name, protocol, or region', lang)); searchLabel.appendChild(search);
    const count = doc.createElement('p'); count.className = 'import-preview-v2-result-count'; count.setAttribute('role', 'status');
    const previewCounts = { all: data.items.length, new: data.items.filter(item => !item.duplicate).length, duplicate: data.items.filter(item => item.duplicate).length };
    const filters = [ ['all', words('全部', 'All', lang)], ['new', words('新增', 'New', lang)], ['duplicate', words('重复', 'Duplicate', lang)] ]; let active = 'all';
    const buttons = new Map();
    let query = '', composing = false;
    const draw = () => {
      if (!current()) return;
      list.replaceChildren();
      const terms = query.split(/\s+/).filter(Boolean).map(normalizeSearch);
      const shown = data.items.filter(item => {
        if (active !== 'all' && active !== (item.duplicate ? 'duplicate' : 'new')) return false;
        const fields = normalizeSearch(item.name + ' ' + item.type + ' ' + item.country);
        return terms.every(term => fields.includes(term));
      });
      conflicts?.clear();
      count.textContent = words('显示 ' + shown.length + ' / ' + data.items.length + ' 个预览节点；筛选不改变导入范围。', 'Showing ' + shown.length + ' / ' + data.items.length + ' preview nodes; filters do not change the import scope.', lang);
      list.setAttribute('role', shown.length ? 'list' : 'group');
      if (!shown.length) {
        const empty = doc.createElement('p'); empty.className = 'empty-mini';
        empty.textContent = words('当前筛选没有可展示的节点。', 'No nodes match this filter.', lang);
        list.appendChild(empty);
      }
      shown.forEach(item => {
        const row = doc.createElement('div'); row.className = 'import-preview-v2-row ' + (item.duplicate ? 'is-duplicate' : 'is-new');
        row.setAttribute('role', 'listitem');
        const name = doc.createElement('span'); name.className = 'pv-name'; name.textContent = item.name;
        const endpoint = doc.createElement('span'); endpoint.className = 'mono'; endpoint.textContent = showAddresses ? address(item) : words('地址已隐藏', 'Address hidden', lang);
        const type = doc.createElement('span'); type.className = 'type-badge'; type.textContent = item.type;
        const tag = doc.createElement('span'); tag.className = 'pv-tag'; tag.textContent = item.duplicate ? words('重复', 'Duplicate', lang) : words('新增', 'New', lang);
        row.append(name, type, endpoint, tag);
        if (item.duplicate) conflicts?.append(row, item);
        list.appendChild(row);
      });
      conflicts?.showScope();
    };
    filters.forEach(([value, label]) => { const button = doc.createElement('button'); button.type = 'button'; button.className = 'btn btn-ghost'; button.textContent = label + ' (' + previewCounts[value] + ')'; button.setAttribute('aria-pressed', String(value === active)); button.addEventListener('click', () => { if (!current()) return; active = value; buttons.forEach((node, key) => node.setAttribute('aria-pressed', String(key === active))); draw(); }); buttons.set(value, button); controls.appendChild(button); });
    const updateSearch = () => {
      const next = normalizeSearch(search.value.slice(0, search.maxLength).trim());
      if (next === query) return;
      query = next;
      draw();
    };
    search.addEventListener('compositionstart', () => { composing = true; });
    search.addEventListener('compositionend', () => { composing = false; updateSearch(); });
    search.addEventListener('input', event => { if (!composing && !event?.isComposing) updateSearch(); });
    search.addEventListener('keydown', event => {
      if (!current() || event.key !== 'Escape' || composing || event.isComposing || event.keyCode === 229 || !search.value) return;
      event.preventDefault(); event.stopPropagation();
      search.value = ''; updateSearch();
    });
    controls.appendChild(searchLabel);
    updateAddressToggle(); controls.appendChild(addressToggle);
    const reset = doc.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-ghost import-preview-v2-reset';
    reset.textContent = words('重置预览筛选并隐藏地址', 'Reset preview filters and hide addresses', lang);
    const resetFilters = () => {
      search.value = ''; query = ''; active = 'all'; showAddresses = false;
      buttons.forEach((button, key) => button.setAttribute('aria-pressed', String(key === active)));
      updateAddressToggle(); draw();
    };
    reset.addEventListener('click', () => {
      if (!current()) return;
      resetFilters(); search.focus?.();
    });
    controls.appendChild(reset);
    parent.append(controls, count);
    const resume = options.resumeSession || (options.resumable ? createResumeSession(payload?.value || '', options) : null);
    if (resume) renderResume(parent, resume, options);
    const conflicts = data.duplicates || previewCounts.duplicate
      ? conflictControls(parent, data, conflictTargets(input, data, payload), options.confirm, lang, current, resetFilters) : null;
    parent.appendChild(list); draw();
    if (data.errors.length) { const errors = doc.createElement('details'); const summary = doc.createElement('summary'); summary.textContent = words('跳过原因（最多 50 项）', 'Skip reasons (up to 50)', lang); const errorList = doc.createElement('ul'); data.errors.forEach(value => { const item = doc.createElement('li'); item.textContent = value; errorList.appendChild(item); }); errors.append(summary, errorList); parent.appendChild(errors); }
    return { data, list, resume, resolve: conflicts?.resolve, setBusy: conflicts?.setBusy,
      setFilter(value) { if (current() && buttons.has(value)) buttons.get(value).click(); },
      destroy() { if (current()) { owners.delete(parent); parent.replaceChildren(); } } };
  }

  globalThis.SubHubImportPreviewV2 = Object.freeze({ normalize, render, createResumeSession, renderResume, MAX_ITEMS });
})();
