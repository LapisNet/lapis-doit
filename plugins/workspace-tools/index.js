import { workspaceFileLimit } from '../workspace.js';

export async function activate(api) {
  const runtime = api.runtime;
  const result = ({ stdout, stderr, exitCode }) => [stdout, stderr && `[stderr] ${stderr}`, `[exit_code: ${exitCode}]`].filter(Boolean).join('\n');
  const tool = (name, description, fields, run, approval = false, required = Object.keys(fields)) => api.registerTool({
    schema: { type: 'function', function: { name, description, parameters: {
      type: 'object', required, properties: Object.fromEntries(Object.entries(fields).map(([key, description]) => [key, { type: 'string', description }])),
    } } }, run, approval,
  });
  await api.addTemplate({ slot: 'settings', html: `<fieldset data-workspace-settings>
    <legend>工作区</legend>
    <label><span>单个文本文件写入上限（MiB，默认 2；影响 write_file / append_file / insert_file / edit_file 与 run_js fs.writeFile）</span>
      <input type="number" data-workspace-max-file-mib min="0.001" step="0.001" placeholder="2">
    </label>
    <div class="row-actions">
      <button type="button" class="btn-secondary" data-workspace-save>保存工作区设置</button>
      <span role="status" data-workspace-status class="status-inline"></span>
    </div>
  </fieldset>` });
  // Resolve the active runtime after all plugins have registered.
  api.afterMount(() => {
    if (!runtime()) return;
    const shell = runtime().language === 'shell';
    const input = shell ? 'command' : 'code';
    tool(shell ? 'bash' : 'run_js', shell ? 'Run a shell command in Alpine.' : 'Run a JavaScript function body in a browser Worker, NOT Node.js. No Node built-ins, npm, or DOM. Top-level await works. Use injected async fs.readFile(path), fs.writeFile(path, text), fs.listFiles(dir?), fs.deleteFile(path) for text files in /workspace. Load reusable workspace JS files with await require("./helper.js") (async, CommonJS module.exports / exports). Also available: env.NAME, console.log and fetch(url) subject to workspace network settings.',
      { [input]: shell ? 'Shell command' : 'Raw JS function body, e.g. console.log(await fs.readFile("README.md")); do not require fs.' }, async (a, ctx) => result(await runtime().run(a[input], ctx)), true);
    tool('read_file', 'Read a workspace text file.', { path: 'Path in /workspace' }, async ({ path }) => (await runtime().readFile(path)).slice(0, 16000));
    tool('list_files', 'List workspace files.', { dir: 'Directory in /workspace' }, async ({ dir }) => (await runtime().listFiles(dir)).join('\n') || '(workspace is empty)', false, []);
    tool('write_file', 'Write a workspace text file, replacing existing content. For large files, write a first chunk then use append_file for subsequent chunks.', { path: 'Path in /workspace', content: 'Full text' }, async ({ path, content }) => `Wrote ${await runtime().writeFile(path, content)}`, true);
    tool('append_file', 'Append text to the end of a workspace text file. Creates the file if it does not exist. Use this for writing large files in chunks.', { path: 'Path in /workspace', content: 'Text to append' }, async ({ path, content }) => {
      if (typeof content !== 'string') throw new Error('content 必须是字符串');
      let text;
      try { text = await runtime().readFile(path); }
      catch (error) {
        if (error?.name !== 'NotFoundError' && !/not found|不存在/i.test(error?.message || '')) throw error;
        text = '';
      }
      const written = await runtime().writeFile(path, text + content);
      return `Appended ${content.length} characters to ${written}`;
    }, true);
    tool('insert_file', 'Insert text into a workspace text file before a 1-based line number. Use line 1 for the beginning; use the last line number + 1 to insert at the end.', { path: 'Path in /workspace', content: 'Text to insert', line: '1-based line number to insert before' }, async ({ path, content, line }) => {
      if (typeof content !== 'string') throw new Error('content 必须是字符串');
      const lineNumber = Number(line);
      if (!Number.isSafeInteger(lineNumber) || lineNumber < 1) throw new Error('line 必须是从 1 开始的正整数');
      const text = await runtime().readFile(path);
      if (text === '') {
        if (lineNumber !== 1) throw new Error('空文件只能插入到第 1 行');
        const written = await runtime().writeFile(path, content);
        return `Inserted ${content.length} characters at line 1 of ${written}`;
      }
      const lines = text.split('\n');
      if (lineNumber > lines.length + 1) throw new Error(`line 超出范围（1-${lines.length + 1}）`);
      let next;
      if (lineNumber === 1) next = `${content}\n${text}`;
      else if (lineNumber === lines.length + 1) next = text.endsWith('\n') ? `${text}${content}` : `${text}\n${content}`;
      else {
        const offset = lines.slice(0, lineNumber - 1).reduce((sum, part) => sum + part.length + 1, 0);
        next = `${text.slice(0, offset)}${content}\n${text.slice(offset)}`;
      }
      const written = await runtime().writeFile(path, next);
      return `Inserted ${content.length} characters at line ${lineNumber} of ${written}`;
    }, true);
    tool('create_directory', 'Create a directory in the workspace, including missing parent directories.', { path: 'Directory path in /workspace' }, async ({ path }) => {
      await runtime().createDirectory(path);
      return `Created directory ${path}`;
    }, true);
    tool('delete_directory', 'Recursively delete a directory in the workspace and all of its contents.', { path: 'Directory path in /workspace' }, async ({ path }) => {
      await runtime().deleteDirectory(path);
      return `Deleted directory ${path}`;
    }, true);
    tool('edit_file', 'Replace an exact snippet in a workspace text file.', { path: 'Path in /workspace', target: 'Exact existing text', replacement: 'New text' }, async ({ path, target, replacement }) => {
      const text = await runtime().readFile(path);
      if (!target || !text.includes(target)) throw new Error('没有找到要替换的片段');
      await runtime().writeFile(path, text.replace(target, () => replacement));
      return `Edited ${path}`;
    }, true);
  });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-workspace-settings]');
    if (!panel) return;
    const input = panel.querySelector('[data-workspace-max-file-mib]');
    const status = panel.querySelector('[data-workspace-status]');
    if (!input || !status) return;
    const mebibyte = 1024 * 1024;
    const read = () => { input.value = String(Number((workspaceFileLimit(api) / mebibyte).toFixed(4))); };
    read();
    api.on('settings', read);
    panel.querySelector('[data-workspace-save]')?.addEventListener('click', () => {
      const mib = Number(input.value);
      const bytes = Math.floor(mib * mebibyte);
      if (!Number.isFinite(mib) || !Number.isSafeInteger(bytes) || bytes < 1) {
        status.textContent = '请输入大于 0 的文件大小上限';
        return;
      }
      api.updateSettings({ maxTextFileBytes: bytes });
      status.textContent = `已设为 ${bytes} 字节（${Number((bytes / mebibyte).toFixed(4))} MiB）`;
    }, { signal: api.signal });
  });
  api.registerCommand('/ls', '列出工作区文件', async ([dir]) => (await runtime()?.listFiles(dir))?.join('\n') || '(工作区为空或未启用执行环境)');
  api.registerCommand('/sandbox', '查看执行环境与工作区状态', () => `${runtime()?.label || '无执行环境'} · ${api.store.mode.toUpperCase()} · ${api.config.workspace.id}`);
  api.registerCommand('/sync', '同步工作区文件', async () => `已同步 ${await runtime()?.sync() ?? 0} 个文件`);
}
