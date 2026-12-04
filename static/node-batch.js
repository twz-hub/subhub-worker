/* Bulk mutations use the exact selection shown in the confirmation dialog. */
'use strict';

(() => {
  const controls = ['btnGroupSelected', 'btnEnableSelected', 'btnDisableSelected'];
  let busy = false;
  const selectedIds = () => state.nodes.filter(node => state.selected.has(node.id)).map(node => node.id);
  function update() {
    const count = selectedIds().length;
    for (const id of controls) {
      const button = document.getElementById(id);
      if (button) button.disabled = busy || !isAdmin() || !count;
    }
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
      if (action === 'group') {
        const group = await promptModal('批量设置分组',
          '将修改选中的 ' + ids.length + ' 个节点。留空可清除自定义分组，恢复按订阅来源或导入批次分组。', '分组名称（最多 40 个字符）', '');
        if (group === null || !current()) return;
        if (group.trim().length > 40) { toast('分组名称不能超过 40 个字符', 'warn'); return; }
        path = '/api/nodes/batch-group';
        payload = { ids, group: group.trim() };
        message = group.trim() ? '已更新分组：' : '已清除自定义分组：';
      } else {
        const disabled = action === 'disable';
        const yes = await confirmModal(disabled ? '批量禁用节点' : '批量启用节点',
          '将' + (disabled ? '禁用' : '启用') + '选中的 ' + ids.length + ' 个节点。' +
            (disabled ? '禁用后将从订阅中排除，仍会保留节点数据。' : '启用后恢复进入订阅，并清零连续失效次数。'),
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

  for (const [id, action] of [['btnGroupSelected', 'group'], ['btnEnableSelected', 'enable'], ['btnDisableSelected', 'disable']]) {
    const button = document.getElementById(id);
    if (button) button.addEventListener('click', () => run(action));
  }
  window.SubHubNodeBatch = Object.freeze({ update });
  update();
})();
