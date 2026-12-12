/* Bulk mutations use the exact selection shown in the confirmation dialog. */
'use strict';

(() => {
  const controls = ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected', 'btnExportSelected'];
  const csvFields = ['name', 'type', 'server', 'port', 'country', 'status', 'latency_ms', 'fail_streak', 'node_group'];
  let busy = false;
  const selectedIds = () => [...new Set(state.nodes.filter(node => state.selected.has(node.id)).map(node => node.id))].slice(0, 5000);
  const nodesFor = ids => {
    const wanted = new Set(ids);
    return state.nodes.filter(node => wanted.has(node.id));
  };
  function preview(ids, limit = 5) {
    const nodes = nodesFor(ids);
    const names = nodes.slice(0, limit).map(node => String(node.name || '未命名节点').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() || '未命名节点');
    const remainder = Math.max(0, nodes.length - names.length);
    const missing = Math.max(0, new Set(ids).size - nodes.length);
    return '操作范围：' + nodes.length + ' 个节点' + (names.length ? '（' + names.join('、') + (remainder ? ' 等另 ' + remainder + ' 个' : '') + '）' : '。') +
      (missing ? ' 另有 ' + missing + ' 个所选 ID 不在当前加载列表中，未计入预览。' : '');
  }

  function csvCell(value) {
    let text = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
    if (/^[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]*[=+\-@]/u.test(text)) text = '\'' + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function toCsv(ids = selectedIds()) {
    const rows = nodesFor(ids);
    return '\ufeff' + [csvFields, ...rows.map(node => csvFields.map(field => csvCell(field === 'node_group' ? node.node_group ?? node.group : node[field])))].map(row => row.join(',')).join('\r\n') + '\r\n';
  }

  function groupState(ids) {
    const groups = new Set(nodesFor(ids).map(node => String(node.node_group ?? node.group ?? '').trim()));
    return { value: groups.size === 1 ? [...groups][0] : '', mixed: groups.size > 1, count: groups.size };
  }

  function exportPreview(ids) {
    return preview(ids) + ' CSV 列：名称、协议、服务器、端口、地区、测活状态、TCP 延迟（毫秒）、连续失败数、自定义分组。仅导出当前选中节点，不含内部 ID、来源、连接密钥或 Clash 延迟。';
  }

  function downloadCsv(csv, count) {
    if (typeof Blob !== 'function' || !window.URL?.createObjectURL || !document.createElement) {
      toast('当前浏览器不支持文件下载；可使用订阅导出获取配置。', 'warn');
      return false;
    }
    const url = window.URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'subhub-nodes-' + new Date().toISOString().slice(0, 10) + '.csv';
    link.click();
    setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    toast('已导出 ' + count + ' 个节点清单（不含连接密钥；不是订阅配置）', 'ok', 5000);
    return true;
  }
  function update() {
    const count = selectedIds().length;
    for (const id of controls) {
      const button = document.getElementById(id);
      if (button) button.disabled = busy || !isAdmin() || !count;
    }
    const toolbar = document.getElementById('nodeBatch');
    if (toolbar) {
      toolbar.dataset.busy = String(busy);
      toolbar.setAttribute('aria-busy', String(busy));
    }
    for (const id of controls) {
      const button = document.getElementById(id);
      if (button) button.setAttribute('aria-busy', String(busy));
    }
  }

  function confirmAction(action, ids = selectedIds()) {
    const config = action === 'delete'
      ? { title: '删除所选节点', confirm: '永久删除', body: '删除后无法撤销。建议先创建备份；相关订阅源和密钥不会删除。' }
      : action === 'test'
        ? { title: '批量测活预览', confirm: '加入测活队列', body: '将为这些节点创建测活任务并消耗测活额度；任务可能分批执行。' }
        : action === 'export'
          ? { title: '导出所选节点清单', confirm: '导出 CSV 清单', body: '只在本地生成 CSV 清单，不请求服务器；不包含内部 ID、来源或连接密钥。' }
          : null;
    if (!config || !isAdmin() || !ids.length) return Promise.resolve(false);
    if (action === 'export') return confirmModal(config.title, exportPreview(ids), config.confirm);
    return confirmModal(config.title, preview(ids) + ' ' + config.body, config.confirm);
  }

  async function run(action) {
    if (busy || !isAdmin()) return;
    const ids = selectedIds();
    if (!ids.length) return;
    const epoch = authEpoch;
    const current = () => epoch === authEpoch && isAdmin();
    busy = true;
    update();
    try {
      let path, payload, message;
      if (action === 'export') {
        const csv = toCsv(ids);
        const count = nodesFor(ids).length;
        const yes = await confirmAction('export', ids);
        if (!yes || !current()) return;
        downloadCsv(csv, count);
        return;
      }
      if (action === 'group') {
        const group = groupState(ids);
        const body = preview(ids) + (group.mixed
          ? ' 当前选中节点分布在 ' + group.count + ' 个自定义分组中；提交后会统一覆盖，可留空清除自定义分组。'
          : ' 留空可清除自定义分组，恢复按订阅来源或导入批次分组。');
        const input = await promptModal('批量设置分组', body, '分组名称（最多 40 个字符）', group.value);
        if (input === null || !current()) return;
        if (input.trim().length > 40) { toast('分组名称不能超过 40 个字符', 'warn'); return; }
        path = '/api/nodes/batch-group';
        payload = { ids, group: input.trim() };
        message = input.trim() ? '已更新分组：' : '已清除自定义分组：';
      } else {
        const disabled = action === 'disable';
        const yes = await confirmModal(disabled ? '批量禁用节点' : '批量启用节点',
          preview(ids) + ' 将' + (disabled ? '禁用' : '启用') + '这些节点。' +
            (disabled ? '禁用后将从订阅中排除，仍会保留节点数据；可通过批量启用恢复。' : '启用后恢复进入订阅，并清零连续失效次数；可再次批量禁用。'),
          disabled ? '禁用' : '启用');
        if (!yes || !current()) return;
        path = '/api/nodes/batch-disable';
        payload = { ids, disabled };
        message = disabled ? '已禁用 ' : '已启用 ';
      }
      const result = await post(path, payload);
      if (!current()) return;
      const updated = Number.isSafeInteger(result?.updated) && result.updated >= 0 && result.updated <= ids.length ? result.updated : null;
      if (updated === null) throw new Error('操作结果格式无效，请刷新节点确认状态');
      toast(updated === ids.length ? message + updated + ' 个节点' : '仅更新 ' + updated + ' / ' + ids.length + ' 个节点；部分节点可能已删除或不再可用，请刷新核对', updated === ids.length ? 'ok' : 'warn');
      await Promise.allSettled([loadNodes(true), loadCountries(), refreshSummary(), refreshPreview()]);
    } catch (error) {
      if (current()) toast(error.message, 'err');
    } finally {
      busy = false;
      update();
    }
  }

  for (const [id, action] of [['btnGroupSelected', 'group'], ['btnEnableSelected', 'enable'], ['btnDisableSelected', 'disable'], ['btnExportSelected', 'export']]) {
    const button = document.getElementById(id);
    if (button) button.addEventListener('click', () => run(action));
  }
  window.SubHubNodeBatch = Object.freeze({ update, selectedIds, preview, confirmAction, toCsv, downloadCsv, groupState, exportPreview, csvFields: [...csvFields] });
  update();
})();
