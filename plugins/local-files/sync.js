const limit = 2 * 1024 * 1024;
export const isExcluded = (path) => path.split('/').some((part) => part === '.git' || part === 'node_modules');

async function snapshot(root, previous, check, prefix = '', result = new Map()) {
  for await (const [name, entry] of root.entries()) {
    check();
    const path = prefix + name;
    if (isExcluded(path)) continue;
    if (entry.kind === 'directory') {
      await snapshot(entry, previous, check, `${path}/`, result);
      continue;
    }
    const file = await entry.getFile();
    const stamp = `${file.lastModified}:${file.size}`;
    const old = previous.get(path);
    if (old?.stamp === stamp) result.set(path, old);
    else if (file.size > limit) result.set(path, { stamp });
    else {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      result.set(path, { stamp, hash: new Uint8Array(digest).join('.') });
    }
  }
  return result;
}

async function handle(root, path, create = false) {
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) root = await root.getDirectoryHandle(part, { create });
  return root.getFileHandle(name, { create });
}

async function checkedFile(root, path, expected) {
  let file;
  try { file = await (await handle(root, path)).getFile(); }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
  if ((file && `${file.lastModified}:${file.size}`) !== expected?.stamp) throw new Error(`文件已变化，将重试：${path}`);
  return file;
}

// Only copy a one-sided change since the last common version. Never mirror deletions.
export function createSync(api, directory, signal) {
  const virtual = api.store.root;
  const check = () => { signal.throwIfAborted(); api.signal.throwIfAborted(); };
  const common = new Map();
  const unlinked = new Set();
  let local = new Map(), remote = new Map(), initial = true;
  return async () => {
    if (api.agent.busy) return;
    local = await snapshot(directory, local, check);
    remote = await snapshot(virtual, remote, check);
    if (initial) {
      for (const path of remote.keys()) if (!local.has(path)) unlinked.add(path);
      initial = false;
    }
    for (const path of common.keys()) if (!local.has(path) && !remote.has(path)) common.delete(path);
    const conflicts = [];
    let skipped = 0;
    for (const path of new Set([...local.keys(), ...remote.keys()])) {
      check();
      const disk = local.get(path), workspace = remote.get(path);
      if ((disk && !disk.hash) || (workspace && !workspace.hash)) { skipped++; continue; }
      // Do not publish unrelated files already in the virtual workspace on first link.
      if (unlinked.has(path) && !disk) continue;
      unlinked.delete(path);
      if (disk?.hash === workspace?.hash) { common.set(path, disk.hash); continue; }
      const base = common.get(path);
      if (base && (!disk || !workspace)) { conflicts.push(path); continue; }
      const pull = workspace?.hash === base;
      if (!pull && disk?.hash !== base) { conflicts.push(path); continue; }
      const [source, target, from, to] = pull ? [directory, virtual, disk, workspace] : [virtual, directory, workspace, disk];
      const file = await checkedFile(source, path, from);
      const bytes = await file.arrayBuffer();
      await checkedFile(target, path, to);
      check();
      if (api.agent.busy) return;
      if (pull) {
        await api.agent.task(() => api.store.writeBytes(path, bytes));
        api.notify('local-files:updated', path);
      } else {
        const output = await handle(directory, path, true);
        const writer = await output.createWritable();
        try { check(); await writer.write(bytes); check(); await writer.close(); }
        catch (error) { await writer.abort().catch(() => {}); throw error; }
      }
      common.set(path, from.hash);
    }
    return `双向同步中 · ${directory.name}${skipped ? ` · 跳过 ${skipped} 个大文件` : ''}` +
      (conflicts.length ? ` · ${conflicts.length} 个冲突或单侧删除，已保留：${conflicts.slice(0, 3).join('、')}` : '');
  };
}

export async function syncInitial(api, directory, direction, signal) {
  const check = () => { signal.throwIfAborted(); api.signal.throwIfAborted(); };
  const localFiles = new Map();
  const walk = async (root, prefix = '') => {
    for await (const [name, entry] of root.entries()) {
      check();
      const path = prefix + name;
      if (isExcluded(path)) continue;
      if (entry.kind === 'directory') await walk(entry, `${path}/`);
      else {
        const file = await entry.getFile();
        if (file.size <= limit) localFiles.set(path, file);
      }
    }
  };
  const workspaceFiles = await api.store.listAllFiles();
  const entries = await api.store.exportAllEntries();
  const workspace = new Map(entries.map(({ path, content }) => [path, new TextEncoder().encode(content)]));
  let synced = 0, skipped = 0;
  if (direction === 'to-local') {
    for (const path of workspaceFiles) {
      check();
      if (isExcluded(path)) continue;
      if (!workspace.has(path)) { skipped++; continue; }
      const target = await handle(directory, path, true);
      const writer = await target.createWritable();
      try { await writer.write(workspace.get(path)); check(); await writer.close(); }
      catch (error) { await writer.abort().catch(() => {}); throw error; }
      synced++;
    }
  } else {
    await walk(directory);
    for (const [path, file] of localFiles) {
      check();
      const bytes = await file.arrayBuffer();
      const latest = await checkedFile(directory, path, { stamp: `${file.lastModified}:${file.size}` });
      if (!latest) continue;
      await api.store.writeBytes(path, bytes);
      api.notify('local-files:updated', path);
      synced++;
    }
    skipped = (await countSkipped(directory, check)) - localFiles.size;
  }
  return `已同步 ${synced} 个文件到${direction === 'to-local' ? '本机目录' : '工作区'}${skipped > 0 ? `，跳过 ${skipped} 个无法读取或超过 2 MiB 的文件` : ''}`;
}

async function countSkipped(root, check, prefix = '') {
  let count = 0;
  for await (const [name, entry] of root.entries()) {
    check();
    const path = prefix + name;
    if (isExcluded(path)) continue;
    if (entry.kind === 'directory') count += await countSkipped(entry, check, `${path}/`);
    else if ((await entry.getFile()).size > limit) count++;
  }
  return count;
}
