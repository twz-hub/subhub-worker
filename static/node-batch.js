/* Bulk mutations use the exact selection shown in the confirmation dialog. */
'use strict';

(() => {
  const controls = ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected', 'btnExportSelected'];
  let busy = false;
  const selectedIds = () => state.nodes.filter(node => state.selected.has(node.id)).map(node => node.id);
  function preview(ids, limit = 5) {
    const wanted = new Set(ids);
    const nodes = state.nodes.filter(node => wanted.has(node.id));
    const names = nodes.slice(0, limit).map(node => String(node.name || '未命名节点').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() || '未命名节点');
    const remainder = Math.max(0, ids.length - names.length);
    return '操作范围：' + ids.length + ' 个节点' + (names.length ? '（' + names.join('、') + (remainder ? ' 等另 ' + remainder + ' 个' : '') + '）' : '。');
  }

  function csvCell(value) {
    let text = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
    if (/^[=+\-@]/.test(text)) text = '\'' + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function toCsv(ids = selectedIds()) {
    const wanted = new Set(ids);
    const rows = state.nodes.filter(node => wanted.has(node.id));
    const fields = ['name', 'type', 'server', 'port', 'country', 'status'];
    return '\ufeff' + [fields, ...rows.map(node => fields.map(field => csvCell(node[field])))].map(row => row.join(',')).join('\r\n') + '\r\n';
  }

  function downloadCsv(ids) {
    const csv = toCsv(ids);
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
    toast('已导出 ' + ids.length + ' 个节点清单（不含连接密钥；不是订阅配置）', 'ok', 5000);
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
  }

  function confirmAction(action, ids = selectedIds()) {
    const config = action === 'delete'
      ? { title: '删除所选节点', confirm: '永久删除', body: '删除后无法撤销。建议先创建备份；相关订阅源和密钥不会删除。' }
      : action === 'test'
        ? { title: '批量测活预览', confirm: '加入测活队列', body: '将为这些节点创建测活任务并消耗测活额度；任务可能分批执行。' }
        : action === 'export'
          ? { title: '导出所选节点清单', confirm: '导出 CSV 清单', body: '只导出名称、协议、地址、端口、地区和状态等清单字段，不含连接密钥，也不会请求服务器。' }
          : null;
    if (!config || !isAdmin() || !ids.length) return Promise.resolve(false);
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
        const yes = await confirmAction('export', ids);
        if (!yes || !current()) return;
        downloadCsv(ids);
        return;
      }
      if (action === 'group') {
        const group = await promptModal('批量设置分组',
          preview(ids) + ' 留空可清除自定义分组，恢复按订阅来源或导入批次分组。', '分组名称（最多 40 个字符）', '');
        if (group === null || !current()) return;
        if (group.trim().length > 40) { toast('分组名称不能超过 40 个字符', 'warn'); return; }
        path = '/api/nodes/batch-group';
        payload = { ids, group: group.trim() };
        message = group.trim() ? '已更新分组：' : '已清除自定义分组：';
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
      toast(message + result.updated + ' 个节点');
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
  window.SubHubNodeBatch = Object.freeze({ update, selectedIds, preview, confirmAction, toCsv });
  update();
})();
