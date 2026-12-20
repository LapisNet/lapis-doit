/*
 * Third-party runtime module (loaded from CDN, not modified):
 * - JSZip 3.10.1 — dual-licensed under MIT OR GPL-3.0-or-later; used here under MIT.
 *   Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { registerBuiltInHandlers, safeMarkup } from './handlers.js';

const JSZIP = 'https://esm.sh/jszip@3.10.1?bundle';
const FILE_LIMIT = 5000;
const ZIP_BYTE_LIMIT = 64 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_EDIT_BYTES = 1024 * 1024;
const FILE_ICON = `<svg class="environment-files-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">
  <path d="M4 2h8l4 4v12H4zM12 2v5h4M7 10h6M7 13h5"/>
</svg>`;
const FOLDER_ICON = `<svg class="environment-files-icon" viewBox="0 0 20 20" aria-hidden="true">
  <path fill="#d99525" d="M1 5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2z"/>
  <path fill="#ffc452" d="M1 7h18v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2z"/>
</svg>`;
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const basename = (path) => path.split('/').at(-1);
const parent = (path) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const extension = (name) => name.split('.').slice(1).join('.').toLowerCase();
const MIME_TYPES = {
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json',
  js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html',
  csv: 'text/csv', pdf: 'application/pdf', zip: 'application/zip', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
};

export async function activate(api) {
  let openDirectory;
  const handlers = new Map();
      const registerHandler = (ext, handler) => {
    const key = String(ext).replace(/^\./, '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9+-]*(?:\.[a-z0-9][a-z0-9+-]*)*$/.test(key) || !handler || typeof handler.preview !== 'function') {
      throw new Error('文件处理器需要有效扩展名和 preview(file) 方法');
    }
    if (handler.edit !== undefined && (typeof handler.edit !== 'function' || typeof handler.save !== 'function')) {
      throw new Error('可编辑的文件处理器必须同时提供 edit(file) 和 save(container, file)');
    }
    if (handlers.has(key)) throw new Error(`文件扩展名已注册：.${key}`);
    handlers.set(key, handler);
    return () => { if (handlers.get(key) === handler) handlers.delete(key); };
  };
  api.registerService('environment-files/v1', {
    registerHandler,
    open(path = '') { openDirectory?.(path); },
    extensions: () => [...handlers.keys()],
  });
  const disposers = registerBuiltInHandlers(registerHandler);
  for (const dispose of disposers) api.cleanup(dispose);
  await api.addStyle('./styles.css');
  await api.addTemplate({ slot: 'header', html: `<button type="button" class="icon-btn environment-files-toggle" data-files-toggle aria-pressed="false">
    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
      <path d="M2 15V5a2 2 0 0 1 2-2h4l2 2h5a2 2 0 0 1 2 2v1M2 16l2-8h15l-2 8z"/>
    </svg><span>文件</span></button>` });
  await api.addTemplate({ path: './view.html', selector: '#transcript', position: 'after' });
  await api.addTemplate({ path: './operation.html' });
  api.afterMount(async (root) => {
      const $ = (selector, scope = root) => scope.querySelector(selector);
      const toggle = $('[data-files-toggle]');
      const chat = $('#transcript');
      const composer = $('.composer-dock');
      const view = $('[data-files-view]');
      const pathInput = $('[data-files-path]');
      const list = $('[data-files-list]');
      const hiddenToggle = $('[data-files-show-hidden]');
      const status = $('[data-files-status]');
      const preview = $('[data-files-preview]');
      const previewBody = $('[data-preview-body]');
      const operation = $('[data-files-operation]');
      const operationForm = $('[data-files-operation-form]');
      const operationValue = $('[data-operation-value]');
      const runtime = api.runtime();
      if (!toggle || !chat || !composer || !view || !operation) return;
      const filesApi = runtime && ['listFiles', 'readFile', 'writeFile', 'readBytes', 'writeBytes', 'fileSize', 'deleteFile', 'listDirectory', 'createDirectory', 'deleteDirectory'].every((key) => typeof runtime[key] === 'function')
        ? runtime : null;
      let current = '', busy = false, operating = false, previewRequest = 0, refreshQueue = Promise.resolve(), selected = null, zipModule, submittingPath = false;
      const on = (element, name, callback) => element?.addEventListener(name, callback, { signal: api.signal });
      const task = (callback) => Promise.resolve().then(callback).catch((error) => say(error.message, true));
      // Browsing never acquires the agent lock. Serialize only workspace mutations.
      const mutate = (run) => api.agent.task(run);
      const say = (message, error = false) => { status.textContent = message; status.dataset.error = String(error); };
      const renderBreadcrumbs = () => {
        const nav = $('[data-files-breadcrumbs]');
        const selection = getSelection();
        const restoreCaret = nav.classList.contains('is-editing') && selection?.anchorNode && pathInput.contains(selection.anchorNode);
        const caretOffset = restoreCaret ? selection.anchorOffset : 0;
        for (const child of [...nav.children]) if (child !== pathInput) child.remove();
        const editing = nav.classList.contains('is-editing');
        const addCrumb = (name, path, last = false) => {
          const button = document.createElement('button'); button.type = 'button'; button.textContent = name; button.disabled = last;
          button.onclick = () => void task(() => navigate(path)); nav.insertBefore(button, pathInput);
        };
        if (!editing) {
          addCrumb('workspace', '', !current);
          const parts = current.split('/').filter(Boolean);
          parts.forEach((part, index) => addCrumb(part, parts.slice(0, index + 1).join('/'), index === parts.length - 1));
          const spacer = document.createElement('span');
          spacer.className = 'environment-files-path-spacer'; spacer.setAttribute('aria-label', '输入路径');
          nav.insertBefore(spacer, pathInput);
        }
        if (!editing) pathInput.textContent = absolute(current);
        pathInput.contentEditable = String(editing);
        pathInput.setAttribute('aria-readonly', String(!editing));
        if (editing && restoreCaret && pathInput.firstChild) {
          const range = document.createRange();
          range.setStart(pathInput.firstChild, Math.min(caretOffset, pathInput.firstChild.textContent.length));
          range.collapse(true);
          selection.removeAllRanges(); selection.addRange(range);
        }
      };
      const beginPathEdit = () => {
        const nav = $('[data-files-breadcrumbs]');
        nav.classList.add('is-editing');
        renderBreadcrumbs();
        pathInput.focus();
        const selection = getSelection();
        const range = document.createRange();
        range.selectNodeContents(pathInput);
        selection.removeAllRanges();
        selection.addRange(range);
      };
      const cleanPath = (path) => {
        if (typeof path !== 'string' || /[\\\0]/.test(path)) throw new Error('无效路径');
        const value = path.trim();
        if (value.startsWith('/') && value !== '/workspace' && !value.startsWith('/workspace/')) throw new Error('路径必须位于 /workspace 内');
        const normalized = value.replace(/^\/?workspace(?:\/|$)/, '').replace(/^\/+|\/+$/g, '');
        const parts = normalized ? normalized.split('/') : [];
        if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('路径只能位于工作区内，且不能包含 . 或 ..');
        return parts.join('/');
      };
      const absolute = (relative) => `/workspace/${relative}`;
      const performRefresh = async () => {
        if (!filesApi) { say('当前运行时没有完整的工作区文件接口', true); return; }
        if (operating) return false;
        busy = true;
        say('正在读取目录…');
        try {
          const allEntries = await filesApi.listDirectory(absolute(current));
          const showHidden = hiddenToggle.ariaPressed === 'true';
          const contents = showHidden ? allEntries : allEntries.filter(({ name }) => !name.startsWith('.'));
          if (contents.length > FILE_LIMIT) throw new Error(`当前目录超过 ${FILE_LIMIT} 项，请缩小范围`);
          const directories = contents.filter((entry) => entry.type === 'directory');
          const directFiles = contents.filter((entry) => entry.type === 'file').map((entry) => entry.path);
          const entries = [
            ...(showHidden ? [
              { type: 'special', path: current, name: '.' },
              { type: 'special', path: parent(current), name: '..' },
            ] : []),
            ...directories.sort((a, b) => a.name.localeCompare(b.name)).map((entry) => ({ type: 'directory', path: current ? `${current}/${entry.name}` : entry.name, name: entry.name })),
            ...directFiles.sort((a, b) => a.localeCompare(b)).map((path) => ({ type: 'file', path, name: basename(path), mime: MIME_TYPES[extension(path)] || 'application/octet-stream' })),
          ];
          list.replaceChildren(...entries.map(makeRow));
          pathInput.textContent = absolute(current);
          renderBreadcrumbs();
          const hiddenCount = allEntries.length - contents.length;
          say(`${directories.length} 个文件夹，${directFiles.length} 个文件${hiddenCount ? `（已隐藏 ${hiddenCount} 项）` : ''}`);
          return true;
        } catch (error) { say(error.message, true); return false; }
        finally { busy = false; }
      };
      const refresh = () => {
        const result = refreshQueue.then(performRefresh);
        refreshQueue = result.catch(() => {});
        return result;
      };
      let syncRefresh;
      api.on('local-files:updated', () => {
        clearTimeout(syncRefresh);
        syncRefresh = setTimeout(() => {
          if (!view.hidden && !operating && !list.querySelector('input, details[open]') && !pathInput.matches(':focus')) void refresh();
        }, 350);
      });
      api.cleanup(() => clearTimeout(syncRefresh));
      const makeRow = (entry) => {
        const row = document.createElement('div'); row.className = 'environment-files-entry'; row.setAttribute('role', 'listitem');
        const main = document.createElement('button'); main.type = 'button'; main.className = 'environment-files-entry-main';
        main.innerHTML = `${entry.type === 'file' ? FILE_ICON : FOLDER_ICON}<span>${escape(entry.name)}</span>`;
        main.onclick = () => {
          if (busy) return;
          if (entry.type === 'file') void task(async () => {
            if (parent(entry.path) !== current) await navigate(parent(entry.path));
            await openFile(entry.path);
          });
          else if (entry.type === 'special' && entry.name === '.') return;
          else void task(() => navigate(entry.path));
        };
        row.append(main);
        const mime = document.createElement('span');
        mime.className = 'environment-files-mime';
        mime.textContent = entry.type === 'file' ? entry.mime : '';
        mime.setAttribute('aria-hidden', 'true');
        row.append(mime);
        {
          const menu = document.createElement('details'); menu.className = 'environment-files-menu';
          const summary = document.createElement('summary'); summary.textContent = '⋯'; summary.setAttribute('aria-label', `${entry.name} 操作`); menu.append(summary);
          const actions = entry.type === 'special' ? ['compress'] : entry.type === 'directory' ? ['compress', 'rename', 'move', 'copy', 'delete'] : ['preview', 'compress', 'rename', 'move', 'copy', 'save', 'download', 'delete'];
          const items = document.createElement('div'); items.className = 'environment-files-menu-items';
          for (const action of actions) {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = ({ compress: '压缩', rename: '重命名', move: '移动', copy: '复制', save: '保存', download: '下载', delete: '删除', preview: '打开' })[action];
            button.onclick = () => {
              menu.open = false;
              let saveHandle;
              if (action === 'save' && window.showSaveFilePicker) {
                try { saveHandle = window.showSaveFilePicker({ suggestedName: entry.name }); }
                catch (error) { say(error.message, true); return; }
              }
              if (action === 'rename') { beginRename(row, main, entry); return; }
              void task(() => handleAction(action, entry, saveHandle));
            };
            items.append(button);
          }
          menu.append(items);
          row.append(menu);
        }
        return row;
      };
      const beginRename = (row, main, entry) => {
        const input = document.createElement('input'); input.className = 'environment-files-rename'; input.value = entry.name;
        input.setAttribute('aria-label', `重命名 ${entry.name}`);
        main.replaceChildren(input); input.focus(); input.select();
        let finished = false;
        const finish = async (save) => {
          if (!input.isConnected || finished) return;
          finished = true;
          if (!save) { await refresh(); return; }
          const output = input.value.trim();
          if (!output || output.includes('/') || output === '.' || output === '..') { say('新名称无效', true); await refresh(); return; }
          const target = `${parent(entry.path) ? `${parent(entry.path)}/` : ''}${output}`;
          try {
            if (entry.type === 'directory' && await existingEntry(target)) throw new Error('目标目录已存在');
            if (!await confirmOverwrite(target, entry.type)) { await refresh(); return; }
            await transfer(entry, target, true);
            say(`已重命名 ${entry.name}`); await refresh();
          } catch (error) { await refresh(); say(error.message, true); }
        };
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); void finish(true); }
          if (event.key === 'Escape') { event.preventDefault(); void finish(false); }
        });
        input.addEventListener('blur', () => void finish(true), { once: true });
      };
      const navigate = async (path) => {
          const previous = current;
        try {
          current = cleanPath(path);
          const changed = path !== previous;
          if (changed) { previewRequest++; selected = null; preview.hidden = true; }
          if (!await refresh()) { current = previous; pathInput.textContent = absolute(previous); renderBreadcrumbs(); return; }
        }
        catch (error) { current = previous; say(error.message, true); }
      };
      const fileHandle = (path) => ({
        path: absolute(path), name: basename(path), extension: extension(path),
        readText: () => filesApi.readFile(absolute(path)), writeText: (value) => filesApi.writeFile(absolute(path), value),
        readBytes: () => filesApi.readBytes(absolute(path)), writeBytes: (value) => filesApi.writeBytes(absolute(path), value),
        size: () => filesApi.fileSize(absolute(path)),
      });
      const download = async (path) => {
        if (await filesApi.fileSize(absolute(path)) > 32 * 1024 * 1024) throw new Error('文件超过 32 MiB，浏览器无法一次性下载');
        const bytes = await filesApi.readBytes(absolute(path));
        const blob = new Blob([bytes], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a'); link.href = url; link.download = basename(path); link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      const openFile = async (path) => {
        const request = ++previewRequest;
        selected = path;
        const handler = handlers.get(extension(path));
        if (!handler) { preview.hidden = true; try { await download(path); say(`已下载 ${basename(path)}`); } catch (error) { say(error.message, true); } return; }
        say(`正在预览 ${basename(path)}…`);
        preview.hidden = false;
        $('[data-preview-name]').textContent = absolute(path);
        $('[data-preview-mode]').textContent = '';
        $('[data-preview-edit]').hidden = false;
        $('[data-preview-edit]').textContent = typeof handler.edit === 'function' ? '编辑' : '编辑（不支持）';
        $('[data-preview-save]').hidden = true;
        try {
          const size = await fileHandle(path).size();
          if (size > MAX_PREVIEW_BYTES) throw new Error(`文件超过 ${MAX_PREVIEW_BYTES / 1024 / 1024} MiB，暂不支持预览`);
          const markup = await handler.preview(fileHandle(path));
          if (request !== previewRequest || selected !== path) return;
          previewBody.replaceChildren(safeMarkup(markup));
          say(`已打开 ${basename(path)}`);
        } catch (error) {
          if (request !== previewRequest || selected !== path) return;
          previewBody.textContent = `预览失败：${error.message}`; say(error.message, true);
        }
      };
      const ask = ({ title, label, source, value = '', placeholder = '' }) => new Promise((resolve) => {
        $('[data-operation-title]').textContent = title;
        $('[data-operation-label]').textContent = label;
        $('[data-operation-source]').textContent = source;
        $('[data-operation-error]').textContent = '';
        operationValue.value = value;
        operationValue.placeholder = placeholder;
        operation.showModal(); operationValue.focus();
        const finish = (result) => { operationForm.removeEventListener('submit', submit); operation.removeEventListener('close', closed); operation.close(); resolve(result); };
        const submit = (event) => { event.preventDefault(); finish(operationValue.value); };
        const closed = () => { operationForm.removeEventListener('submit', submit); operation.removeEventListener('close', closed); resolve(null); };
        operationForm.addEventListener('submit', submit);
        operation.addEventListener('close', closed, { once: true });
        $('[data-operation-cancel]').onclick = () => finish(null);
      });
      api.signal.addEventListener('abort', () => { if (operation.open) operation.close(); }, { once: true });
      const validateTarget = (path, oldPath, directory = false) => {
        const target = cleanPath(path);
        if (!target || target === oldPath) throw new Error('目标路径无效');
        if (directory && oldPath && target.startsWith(`${oldPath}/`)) throw new Error('不能将目录移动或复制到自身内部');
        return target;
      };
      const tree = async (directory) => {
        const prefix = directory ? `${directory}/` : '';
        const files = await filesApi.listFiles(absolute(directory));
        return [...new Set(files.map((path) => cleanPath(path.replace(/^\/?workspace\/?/, '')))
          .filter((path) => path.startsWith(prefix) && path !== directory))].sort();
      };
      const directoriesTree = async (directory) => {
        const result = [];
        const walk = async (path) => {
          for (const entry of await filesApi.listDirectory(absolute(path))) {
            if (entry.type !== 'directory') continue;
            result.push(entry.path);
            await walk(entry.path);
          }
        };
        await walk(directory);
        return result;
      };
      const existingEntry = async (path) => {
        try { return (await filesApi.listDirectory(absolute(parent(path)))).find((item) => item.name === basename(path)); }
        catch (error) { if (error.name === 'NotFoundError') return undefined; throw error; }
      };
      const confirmOverwrite = async (path, expectedType) => {
        const existing = await existingEntry(path);
        if (!existing) return true;
        if (existing.type !== expectedType) throw new Error(`目标类型冲突：${absolute(path)} 是${existing.type === 'directory' ? '目录' : '文件'}`);
        return confirm(`${absolute(path)} 已存在，确认覆盖？`);
      };
      const copyEntry = async (source, target, isDirectory, overwriteConfirmed = false) => {
        const items = isDirectory ? await tree(source) : [source];
        if (items.length > FILE_LIMIT) throw new Error(`最多支持 ${FILE_LIMIT} 个文件的批量操作`);
        const dirs = isDirectory ? await directoriesTree(source) : [];
        const collisions = [];
        for (const path of items) {
          const destination = `${target}${path.slice(source.length)}`;
          const existing = await existingEntry(destination);
          if (existing?.type === 'directory') throw new Error(`目标类型冲突：${absolute(destination)} 是目录`);
          if (existing) collisions.push(destination);
        }
        for (const directory of dirs) {
          const destination = `${target}${directory.slice(source.length)}`;
          if ((await existingEntry(destination))?.type === 'file') throw new Error(`目标类型冲突：${absolute(destination)} 是文件`);
        }
        if (collisions.length && !overwriteConfirmed && !confirm(`以下 ${collisions.length} 个目标文件已存在，确认覆盖？\n${collisions.slice(0, 8).map(absolute).join('\n')}${collisions.length > 8 ? '\n…' : ''}`)) throw new Error('操作已取消');
        await filesApi.createDirectory(absolute(parent(target)));
        if (isDirectory) {
          await filesApi.createDirectory(absolute(target));
          for (const directory of dirs.sort((a, b) => a.length - b.length)) await filesApi.createDirectory(absolute(`${target}${directory.slice(source.length)}`));
        }
        for (const path of items) {
          const destination = `${target}${path.slice(source.length)}`;
          await filesApi.writeBytes(absolute(destination), await filesApi.readBytes(absolute(path)));
        }
        return items.length;
      };
      const removeEntry = async (path, isDirectory) => {
        if (isDirectory) { await filesApi.deleteDirectory(absolute(path)); return; }
        for (const item of isDirectory ? (await tree(path)).sort((a, b) => b.length - a.length) : [path]) {
          await filesApi.deleteFile(absolute(item));
        }
      };
      const transfer = (entry, target, move) => mutate(async () => {
        const directory = entry.type === 'directory';
        await copyEntry(entry.path, target, directory, true);
        if (move) await removeEntry(entry.path, directory);
      });
      const zipFiles = async (directory, name, isDirectory = true, outputDirectory = parent(directory)) => {
        if (!filesApi) throw new Error('当前运行时没有工作区文件接口');
        say('正在加载 JSZip…');
        zipModule ||= import(JSZIP).catch((error) => { zipModule = null; throw error; });
        const module = await zipModule;
        const Zip = module.default || module;
        const zip = new Zip();
        const destination = `${outputDirectory ? `${outputDirectory}/` : ''}${name}`;
        const items = isDirectory ? await tree(directory) : [directory];
        const included = isDirectory ? items.filter((path) => path !== destination) : items;
        if (included.length > FILE_LIMIT) throw new Error(`目录超过 ${FILE_LIMIT} 个文件，无法压缩`);
        const dirs = isDirectory ? await directoriesTree(directory) : [];
        if (dirs.length > FILE_LIMIT) throw new Error(`目录包含超过 ${FILE_LIMIT} 个子目录，无法压缩`);
        if (isDirectory) for (const path of dirs) zip.folder(path.slice(directory.length).replace(/^\//, ''));
        let totalBytes = 0;
        for (const path of included) {
          totalBytes += await filesApi.fileSize(absolute(path));
          if (totalBytes > ZIP_BYTE_LIMIT) throw new Error(`压缩内容超过 ${ZIP_BYTE_LIMIT / 1024 / 1024} MiB 限制`);
        }
        for (const path of included) zip.file(isDirectory ? path.slice(directory.length).replace(/^\//, '') : basename(path), await filesApi.readBytes(absolute(path)));
        const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        if (!await confirmOverwrite(destination, 'file')) { say('已取消压缩'); return; }
        await mutate(async () => {
          await filesApi.createDirectory(absolute(outputDirectory));
          await filesApi.writeBytes(absolute(destination), bytes);
        });
        say(`已创建 ${name}，包含 ${included.length} 个文件`);
      };
      const handleAction = async (action, entry, saveHandlePromise) => {
        if (busy || operating) return;
        operating = true;
        try {
          const { path, name } = entry;
          if (action === 'preview') { await openFile(path); return; }
          if (action === 'download') { await download(path); say(`已下载 ${name}`); return; }
          if (action === 'compress') {
            const archivePath = entry.type === 'special' && entry.name === '..' ? parent(current) : path;
            const archiveName = entry.type === 'special' ? `${basename(archivePath) || 'workspace'}.zip` : `${name}.zip`;
            const output = await ask({ title: '压缩目录', label: 'ZIP 文件名', source: absolute(archivePath || '.'), value: archiveName });
            if (output === null) return;
            if (output.includes('/') || !output.trim() || output === '.' || output === '..') throw new Error('ZIP 文件名须是当前目录中的文件名');
            await zipFiles(archivePath, output, entry.type !== 'file', current);
            return;
          }
          if (action === 'rename') {
            const output = await ask({ title: '重命名', label: '新名称', source: absolute(path), value: name });
            if (output === null) return;
            if (!output.trim() || output.includes('/') || output === '.' || output === '..') throw new Error('新名称无效');
            const target = validateTarget(`${parent(path) ? `${parent(path)}/` : ''}${output}`, path, entry.type === 'directory');
            const existing = await existingEntry(target);
            if (entry.type === 'directory' && existing) throw new Error('目标目录已存在');
            if (!await confirmOverwrite(target, entry.type)) { say('已取消重命名'); return; }
            await transfer(entry, target, true);
          } else if (action === 'move' || action === 'copy') {
            const suggested = action === 'copy' ? `${current ? `${current}/` : ''}${name}.copy` : '';
            const output = await ask({ title: action === 'move' ? '移动' : '复制', label: '目标路径', source: absolute(path), value: suggested ? absolute(suggested) : '', placeholder: '/workspace/目录/名称' });
            if (output === null) return;
            const target = validateTarget(output, path, entry.type === 'directory');
            if (target === path) throw new Error('目标路径与原路径相同');
            if (entry.type === 'directory' && target.startsWith(`${path}/`)) throw new Error('不能将目录移动或复制到自身内部');
            if (entry.type === 'directory' && await existingEntry(target)) throw new Error('目标目录已存在；请选择其他路径');
            if (!await confirmOverwrite(target, entry.type)) { say('已取消操作'); return; }
            await transfer(entry, target, action === 'move');
          } else if (action === 'delete') {
            if (!confirm(`确认删除 ${absolute(path)}${entry.type === 'directory' ? ' 及其中所有文件' : ''}？此操作不可撤销。`)) return;
            await mutate(() => removeEntry(path, entry.type === 'directory'));
          } else if (action === 'save') {
            const size = await filesApi.fileSize(absolute(path));
            if (size > 32 * 1024 * 1024) throw new Error('文件超过 32 MiB，浏览器无法一次性保存');
            let handle = null;
            try { handle = saveHandlePromise ? await saveHandlePromise : null; }
            catch (error) { if (error.name === 'AbortError') { say('已取消保存'); return; } throw error; }
            const bytes = await filesApi.readBytes(absolute(path));
            if (window.showSaveFilePicker) {
              const writable = await handle.createWritable(); await writable.write(bytes); await writable.close();
            } else await download(path);
            say(`已保存 ${name}`); return;
          }
          if (selected === path || selected?.startsWith(`${path}/`)) { preview.hidden = true; selected = null; }
          say(`${action === 'delete' ? '已删除' : action === 'copy' ? '已复制' : action === 'move' ? '已移动' : '已重命名'} ${name}`);
        } catch (error) { say(error.message, true); }
        finally { operating = false; if (status.dataset.error !== 'true') await refresh(); }
      };
      const showOperation = async () => {
        const output = await ask({ title: '压缩目录', label: 'ZIP 文件名', source: absolute(current || '.'), value: `${basename(current) || 'workspace'}.zip` });
        if (output === null) return;
        if (output.includes('/') || !output.trim() || output === '.' || output === '..') { say('ZIP 文件名须是当前目录中的文件名', true); return; }
        try { await zipFiles(current, output, true, parent(current)); await refresh(); } catch (error) { say(error.message, true); }
      };
      const navigateInput = async (value) => {
        const path = cleanPath(value);
        if (!path) { await navigate(''); return; }
        const dir = parent(path);
        const entries = await filesApi.listDirectory(absolute(dir));
        const entry = entries.find((item) => item.name === basename(path));
        if (!entry) throw new Error(`路径不存在：${absolute(path)}`);
        if (entry.type === 'file') { await navigate(parent(path)); await openFile(path); }
        else await navigate(path);
      };
      const updateToggle = () => {
        toggle.querySelector('span').textContent = view.hidden ? '文件' : chat.querySelector('.tool-approval') ? '返回聊天 · 待确认' : '返回聊天';
      };
      api.on('tool:approval', updateToggle);
      api.on('base-ui:panel', (name) => {
        if (name !== 'files' && !view.hidden) void toggleView(false);
      });
      const toggleView = async (show) => {
        if (show) api.notify('base-ui:panel', 'files');
        view.hidden = !show; chat.classList.toggle('environment-files-hidden', show); composer.classList.toggle('environment-files-hidden', show);
        toggle.setAttribute('aria-pressed', String(show));
        updateToggle();
        if (!show) chat.querySelector('.tool-approval')?.scrollIntoView({ block: 'nearest' });
        if (show) await refresh();
      };
      openDirectory = async (path = '') => { await toggleView(true); if (path) await navigate(path); };
      toggle.hidden = !filesApi;
      $('[data-files-runtime]').textContent = `${runtime?.label || '无执行环境'} · /workspace`;
      on(toggle, 'click', () => void toggleView(view.hidden));
      on(hiddenToggle, 'click', () => {
        const show = hiddenToggle.ariaPressed !== 'true';
        hiddenToggle.ariaPressed = String(show);
        hiddenToggle.textContent = show ? '关闭隐藏项' : '显示隐藏项';
        hiddenToggle.title = `${show ? '隐藏' : '显示'}以点开头的文件和文件夹`;
        void task(refresh);
      });
      on($('[data-files-refresh]'), 'click', () => void task(refresh));
      on($('[data-files-compress-current]'), 'click', () => void task(showOperation));
      on($('[data-files-new-folder]'), 'click', () => void task(async () => {
        const name = await ask({ title: '新建文件夹', label: '文件夹名称', source: absolute(current), value: '' });
        if (name === null) return;
        try {
          if (name.includes('/') || !name.trim() || name === '.' || name === '..') throw new Error('文件夹名称无效');
          const path = current ? `${current}/${name}` : name;
          if (await existingEntry(path)) throw new Error('同名文件或目录已存在');
          await mutate(() => filesApi.createDirectory(absolute(path)));
          say(`已创建文件夹 ${name}`); await refresh();
        } catch (error) { say(error.message, true); }
      }));
      on($('[data-files-new-file]'), 'click', () => void task(async () => {
        const name = await ask({ title: '新建文件', label: '文件名', source: absolute(current), value: '' });
        if (name === null) return;
        try {
          if (name.includes('/') || !name.trim() || name === '.' || name === '..') throw new Error('文件名无效');
          const path = current ? `${current}/${name}` : name;
          if (await existingEntry(path)) throw new Error('同名文件或目录已存在');
          await mutate(() => filesApi.writeFile(absolute(path), ''));
          selected = path;
          await refresh();
          await openFile(path);
          $('[data-preview-edit]').click();
          say(`已创建文件 ${name}`);
        } catch (error) { say(error.message, true); }
      }));
      on(pathInput, 'blur', () => {
        if (submittingPath) return;
        const nav = $('[data-files-breadcrumbs]');
        nav.classList.remove('is-editing');
        renderBreadcrumbs();
      });
      on($('[data-files-breadcrumbs]'), 'click', (event) => {
        if (event.target.closest('button') || pathInput.contains(event.target)) return;
        if (!$('[data-files-breadcrumbs]').classList.contains('is-editing')) beginPathEdit();
      });
      on(pathInput, 'paste', (event) => {
        event.preventDefault();
        const text = event.clipboardData?.getData('text/plain') || '';
        document.execCommand('insertText', false, text.replace(/[\r\n]/g, ''));
      });
      on(pathInput, 'keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const value = pathInput.textContent;
          submittingPath = true;
          void task(async () => {
            try { await navigateInput(value); }
            finally {
              submittingPath = false;
              $('[data-files-breadcrumbs]').classList.remove('is-editing');
              renderBreadcrumbs();
            }
          });
        }
        if (event.key === 'Escape') { event.preventDefault(); pathInput.textContent = absolute(current); pathInput.blur(); }
      });
      on($('[data-preview-close]'), 'click', () => { preview.hidden = true; selected = null; });
      on($('[data-preview-edit]'), 'click', () => void task(async () => {
        if (!selected) return;
        const handler = handlers.get(extension(selected));
        if (typeof handler?.edit !== 'function') { $('[data-preview-mode]').textContent = '此文件类型不支持编辑'; return; }
        try {
          const editing = selected;
          const file = fileHandle(editing);
          if (await file.size() > MAX_EDIT_BYTES) throw new Error(`文件超过 ${MAX_EDIT_BYTES / 1024 / 1024} MiB，暂不支持编辑`);
          let original = await file.readBytes();
          const markup = await handler.edit(file);
          if (editing !== selected) return;
          previewBody.replaceChildren(safeMarkup(markup));
          $('[data-preview-mode]').textContent = '编辑中';
          $('[data-preview-save]').hidden = typeof handler.save !== 'function';
          if (typeof handler.save === 'function') {
            $('[data-preview-save]').onclick = async () => {
              try {
                await mutate(async () => {
                  const latest = await file.readBytes();
                  if (latest.length !== original.length || latest.some((value, i) => value !== original[i])) throw new Error('文件已在后台修改，请重新打开后再编辑');
                  if (editing !== selected) return;
                  await handler.save(previewBody, file);
                  original = await file.readBytes();
                });
                if (editing !== selected) return;
                say(`已保存 ${basename(editing)}`);
                $('[data-preview-mode]').textContent = '已保存';
              } catch (error) { say(error.message, true); }
            };
          }
        } catch (error) { say(error.message, true); }
      }));
      on(operation, 'click', (event) => { if (event.target === operation) operation.close(); });
      api.on('environment-files:open', ({ path } = {}) => void task(() => openDirectory(path || '')));
    });
}
