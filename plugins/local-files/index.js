const isExcluded = (path) => path.split('/').some((part) => part === '.git' || part === 'node_modules');

async function savedDirectory(workspace, mode, action) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('portacode_local_files', 1);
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
  let directory = await savedDirectory(workspace, 'readonly', (store, key) => store.get(key)).catch(() => null);
  const pick = async (mode) => {
    if (!window.showDirectoryPicker) return null;
    if (directory) {
      const permission = await directory.queryPermission({ mode });
      if (permission === 'granted' || (permission === 'prompt' && await directory.requestPermission({ mode }) === 'granted')) return directory;
    }
    directory = await window.showDirectoryPicker({ mode });
    await savedDirectory(workspace, 'readwrite', (store, key) => store.put(directory, key)).catch(() => {});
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
    else for (const file of await chooseFiles()) await write(file, file.webkitRelativePath.replace(/^[^/]+\//, '') || file.name);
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
      link.download = `portacode-${api.config.workspace.id}.json`;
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
  await api.addTemplate({ slot: 'settings', html: `<fieldset data-local-files><legend>本机目录</legend><button type="button" data-import>导入目录</button> <button type="button" data-export>导出工作区</button> <button type="button" data-forget>忘记目录</button><p role="status" data-folder-status></p></fieldset>` });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-local-files]');
    panel?.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      const status = panel.querySelector('[data-folder-status]');
      for (const item of panel.querySelectorAll('button')) item.disabled = true;
      try {
        if (button.hasAttribute('data-forget')) {
          directory = null;
          await savedDirectory(workspace, 'readwrite', (store, key) => store.delete(key)).catch(() => {});
          status.textContent = '已忘记目录';
        }
        else status.textContent = report(await api.agent.task(() => change(button.hasAttribute('data-import') ? importFiles : exportFiles)));
      } catch (error) { status.textContent = error.message; }
      finally { for (const item of panel.querySelectorAll('button')) item.disabled = false; }
    }, { signal: api.signal });
  });
}
