import { createSync, isExcluded, syncInitial } from './sync.js';

async function savedDirectory(workspace, mode, action) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('lapis-doit_local_files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('directories');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('directories', mode);
      const request = action(tx.objectStore('directories'), workspace);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function chooseFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.multiple = true;
    input.hidden = true;
    const finish = () => { resolve([...input.files]); input.remove(); };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
}

export async function activate(api) {
  const workspace = api.config.workspace.id;
  const saved = await savedDirectory(workspace, 'readonly', (store, key) => store.get(key)).catch(() => null);
  let directory = saved?.directory || saved;
  let syncing = !!saved?.syncing, controller, timer, status;
  const announce = () => api.notify('local-files:directory', directory?.path || directory?.name || '未选择');
  const stop = () => { controller?.abort(); clearTimeout(timer); };
  api.cleanup(stop);
  const canSync = !!window.showDirectoryPicker && api.store.mode === 'opfs' && !!crypto.subtle;
  const start = () => {
    stop();
    if (!syncing || !canSync || !directory) return;
    controller = new AbortController();
    const { signal } = controller;
    const sync = createSync(api, directory, signal);
    const tick = async () => {
      try {
        const message = await sync();
        if (message && !signal.aborted && status) status.textContent = message;
      } catch (error) {
        if (!signal.aborted && status) status.textContent = `同步暂停：${error.message}`;
        if (error.name === 'NotAllowedError') return;
      }
      if (!signal.aborted) timer = setTimeout(tick, 2500);
    };
    void tick();
  };
  const remember = async (dir, sync) => {
    stop();
    directory = dir;
    syncing = sync;
    announce();
    await savedDirectory(workspace, 'readwrite', (store, key) => dir ? store.put({ directory, syncing }, key) : store.delete(key));
    if (!api.signal.aborted) start();
  };
  const pick = async (mode) => {
    if (!window.showDirectoryPicker) return null;
    if (directory) {
      const permission = await directory.queryPermission({ mode });
      if (permission === 'granted' || (permission === 'prompt' && await directory.requestPermission({ mode }) === 'granted')) return directory;
    }
    await remember(await window.showDirectoryPicker({ mode }), false);
    return directory;
  };
  const report = (message) => { api.notify('note', message); return message; };
  const importFiles = async () => {
    const runtime = api.runtime();
    if (!runtime) throw new Error('没有启用执行环境');
    const dir = await pick('read');
    let count = 0;
    const write = async (file, path) => {
      api.signal.throwIfAborted();
      if (isExcluded(path) || file.size > 2 * 1024 * 1024) return;
      await runtime.writeFile(path, await file.text());
      count++;
    };
    const walk = async (handle, prefix = '') => {
      for await (const [name, entry] of handle.entries()) {
        const path = `${prefix}${name}`;
        if (isExcluded(path)) continue;
        if (entry.kind === 'directory') await walk(entry, `${path}/`);
        else await write(await entry.getFile(), path);
      }
    };
    if (dir) await walk(dir);
    else {
      const files = await chooseFiles();
      const folder = files[0]?.webkitRelativePath?.split('/')[0];
      if (folder) api.notify('local-files:directory', folder);
      for (const file of files) await write(file, file.webkitRelativePath.replace(/^[^/]+\//, '') || file.name);
    }
    return `已导入 ${count} 个文本文件`;
  };
  const exportFiles = async () => {
    const dir = await pick('readwrite');
    await api.runtime()?.sync();
    const entries = await api.store.exportAllEntries();
    if (!dir) {
      const url = URL.createObjectURL(new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `lapis-doit-${api.config.workspace.id}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return `已下载 ${entries.length} 个文件的 JSON 包`;
    }
    for (const { path, content } of entries) {
      api.signal.throwIfAborted();
      const parts = api.store.normalize(path).split('/');
      const name = parts.pop();
      let parent = dir;
      for (const part of parts) parent = await parent.getDirectoryHandle(part, { create: true });
      const file = await parent.getFileHandle(name, { create: true });
      const stream = await file.createWritable();
      await stream.write(content);
      await stream.close();
    }
    return `已导出 ${entries.length} 个文件`;
  };
  const change = async (operation) => {
    try { return await operation(); }
    catch (error) { if (error.name === 'AbortError') return '已取消'; throw error; }
  };
  api.registerCommand('/import', '导入本机目录', () => change(importFiles));
  api.registerCommand('/export', '导出工作区', () => change(exportFiles));
  await api.addTemplate({ slot: 'settings', html: `<fieldset data-local-files><legend>本机目录</legend>
    <div class="row-actions">
      ${canSync ? '<button class="btn-secondary" type="button" data-sync>选择同步目录</button>' : ''}
      <button class="btn-secondary" type="button" data-import>导入目录</button>
      <button class="btn-secondary" type="button" data-export>导出工作区</button>
      <button class="btn-secondary" type="button" data-forget>忘记目录</button>
    </div>
    ${canSync ? '<small>双向同步新增和修改的文件（≤ 2 MiB），不自动删除。首次连接保留同名冲突和工作区独有文件。</small>' : ''}
    <p role="status" data-folder-status></p></fieldset>` });
  api.on('mounted', () => { announce(); start(); });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-local-files]');
    status = panel?.querySelector('[data-folder-status]');
    if (status && directory) status.textContent = `本机目录：${directory.name}`;
    panel?.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      for (const item of panel.querySelectorAll('button')) item.disabled = true;
      try {
        if (button.hasAttribute('data-sync')) {
          const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
          const choice = await api.service('base-ui/v1')?.dialog({
            title: '初始化目录同步',
            message: `如何处理「${dir.name}」和当前工作区中的文件？\n\n只同步新增和修改的文件，不会删除另一侧的文件。`,
            actions: [
              { label: '同步到本机目录', value: 'to-local', primary: true },
              { label: '同步到工作区', value: 'to-workspace', primary: true },
              { label: '不同步', value: 'none' },
            ],
          });
          await remember(dir, false);
          if (choice === 'none' || choice === null) status.textContent = `已选择 ${dir.name}，尚未启动同步`;
          else {
            const result = await api.agent.task(() => syncInitial(api, dir, choice, api.signal));
            syncing = true;
            await savedDirectory(workspace, 'readwrite', (store, key) => store.put({ directory, syncing }, key));
            start();
            status.textContent = `${result}。正在监测后续修改`;
          }
        } else if (button.hasAttribute('data-forget')) {
          await remember(null, false);
          status.textContent = '已忘记目录';
        }
        else status.textContent = report(await api.agent.task(() => change(button.hasAttribute('data-import') ? importFiles : exportFiles)));
      } catch (error) { if (error.name !== 'AbortError') status.textContent = error.message; }
      finally { for (const item of panel.querySelectorAll('button')) item.disabled = false; }
    }, { signal: api.signal });
  });
}
