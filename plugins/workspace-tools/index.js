export function activate(api) {
  const runtime = api.runtime;
  const result = ({ stdout, stderr, exitCode }) => [stdout, stderr && `[stderr] ${stderr}`, `[exit_code: ${exitCode}]`].filter(Boolean).join('\n');
  const tool = (name, description, fields, run, approval = false, required = Object.keys(fields)) => api.registerTool({
    schema: { type: 'function', function: { name, description, parameters: {
      type: 'object', required, properties: Object.fromEntries(Object.entries(fields).map(([key, description]) => [key, { type: 'string', description }])),
    } } }, run, approval,
  });
  // Resolve the active runtime after all plugins have registered.
  api.afterMount(() => {
    if (!runtime()) return;
    const shell = runtime().language === 'shell';
    const input = shell ? 'command' : 'code';
    tool(shell ? 'bash' : 'run_js', shell ? 'Run a shell command in Alpine.' : 'Run a JavaScript function body in a browser Worker, NOT Node.js. No require, Node built-ins, npm, or DOM. Top-level await works. Use injected async fs.readFile(path), fs.writeFile(path, text), fs.listFiles(dir?), fs.deleteFile(path) for text files in /workspace. Also available: env.NAME, console.log and fetch(url) subject to workspace network settings.',
      { [input]: shell ? 'Shell command' : 'Raw JS function body, e.g. console.log(await fs.readFile("README.md")); do not require fs.' }, async (a, ctx) => result(await runtime().run(a[input], ctx)), true);
    tool('read_file', 'Read a workspace text file.', { path: 'Path in /workspace' }, async ({ path }) => (await runtime().readFile(path)).slice(0, 16000));
    tool('list_files', 'List workspace files.', { dir: 'Directory in /workspace' }, async ({ dir }) => (await runtime().listFiles(dir)).join('\n') || '(workspace is empty)', false, []);
    tool('write_file', 'Write a workspace text file.', { path: 'Path in /workspace', content: 'Full text' }, async ({ path, content }) => `Wrote ${await runtime().writeFile(path, content)}`, true);
    tool('edit_file', 'Replace an exact snippet in a workspace text file.', { path: 'Path in /workspace', target: 'Exact existing text', replacement: 'New text' }, async ({ path, target, replacement }) => {
      const text = await runtime().readFile(path);
      if (!target || !text.includes(target)) throw new Error('没有找到要替换的片段');
      await runtime().writeFile(path, text.replace(target, () => replacement));
      return `Edited ${path}`;
    }, true);
  });
  api.registerCommand('/ls', '列出工作区文件', async ([dir]) => (await runtime()?.listFiles(dir))?.join('\n') || '(工作区为空或未启用执行环境)');
  api.registerCommand('/sandbox', '查看执行环境与工作区状态', () => `${runtime()?.label || '无执行环境'} · ${api.store.mode.toUpperCase()} · ${api.config.workspace.id}`);
  api.registerCommand('/sync', '同步工作区文件', async () => `已同步 ${await runtime()?.sync() ?? 0} 个文件`);
}
