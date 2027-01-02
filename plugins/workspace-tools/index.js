import { workspaceFileLimit } from '../workspace.js';

export async function activate(api) {
  const runtime = api.runtime;
  const result = ({ stdout, stderr, exitCode }) => [stdout, stderr && `[stderr] ${stderr}`, `[exit_code: ${exitCode}]`].filter(Boolean).join('\n');
  const tool = (name, description, fields, run, approval = false, required = Object.keys(fields)) => api.registerTool({
    schema: { type: 'function', function: { name, description, parameters: {
      type: 'object', required, properties: Object.fromEntries(Object.entries(fields).map(([key, description]) => [key, { type: 'string', description }])),
    } } }, run, approval,
  });
  const truthy = (value) => value === true || /^(?:1|true|yes|on)$/i.test(String(value ?? '').trim());
  const workspaceRelative = (value) => {
    if (typeof value !== 'string') return '';
    let path = value.trim().replace(/\\/g, '/');
    if (!path || ['.', '/', '/workspace', '/workspace/'].includes(path)) return '';
    if (path.startsWith('/workspace/')) path = path.slice('/workspace/'.length);
    else path = path.replace(/^\/+/, '');
    path = path.replace(/\/+$/, '');
    if (!path || path.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`无效的工作区路径：${value}`);
    }
    return path;
  };
  const globSource = (glob) => {
    let source = '';
    for (let i = 0; i < glob.length; i++) {
      const char = glob[i];
      if (char === '*') {
        if (glob[i + 1] === '*') {
          i++;
          if (glob[i + 1] === '/') { i++; source += '(?:.*/)?'; }
          else source += '.*';
        } else source += '[^/]*';
      } else if (char === '?') source += '[^/]';
      else if (char === '[') {
        let index = i + 1;
        let negate = false;
        if (glob[index] === '!' || glob[index] === '^') { negate = true; index++; }
        let body = '';
        let closed = false;
        for (; index < glob.length; index++) {
          const item = glob[index];
          if (item === ']' && body) { closed = true; break; }
          body += item === '\\' ? '\\\\' : item;
        }
        if (closed) { source += `[${negate ? '^' : ''}${body}]`; i = index; }
        else source += '\\[';
      } else if (char === '{') {
        let depth = 1;
        let index = i + 1;
        let part = '';
        const parts = [];
        for (; index < glob.length; index++) {
          const item = glob[index];
          if (item === '{') depth++;
          else if (item === '}') { depth--; if (!depth) { parts.push(part); break; } }
          if (item === ',' && depth === 1) { parts.push(part); part = ''; }
          else part += item;
        }
        if (depth === 0) { source += `(?:${parts.map(globSource).join('|')})`; i = index; }
        else source += '\\{';
      } else source += char.replace(/[.+^$()|\\]/g, '\\$&');
    }
    return source;
  };
  const globRegExp = (pattern) => {
    if (typeof pattern !== 'string') throw new Error('请提供非空的 glob 模式');
    const normalized = workspaceRelative(pattern.trim().replace(/^(?:\.\/)+/, ''));
    if (!normalized) throw new Error('请提供非空的 glob 模式');
    if (normalized.split('/').some((part) => part === '..')) throw new Error(`无效的 glob 模式：${pattern}`);
    return new RegExp(`^${globSource(normalized)}$`);
  };
  const MAX_SEARCH_RESULTS = 200;
  await api.addTemplate({ slot: 'settings', html: `<fieldset data-workspace-settings>
    <legend>工作区</legend>
    <label><span>单个文本文件写入上限（MiB，默认 2；影响 write_file / append_file / insert_file / edit_file / replace_file 与 run_js fs.writeFile）</span>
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
    const countLines = (text) => text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
    const readFileTool = async ({ path, start_line, end_line }) => {
      const text = await runtime().readFile(path);
      const hasStart = start_line !== undefined && start_line !== null && start_line !== '';
      const hasEnd = end_line !== undefined && end_line !== null && end_line !== '';
      if (!hasStart && !hasEnd) return text.slice(0, 16000);
      const parseLine = (value, name) => {
        const number = Number(value);
        if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${name} 必须是从 1 开始的正整数`);
        return number;
      };
      const start = hasStart ? parseLine(start_line, 'start_line') : 1;
      const end = hasEnd ? parseLine(end_line, 'end_line') : null;
      if (end !== null && end < start) throw new Error('end_line 必须大于等于 start_line');
      if (!text) return '';
      const total = countLines(text);
      if (start > total) throw new Error(`start_line 超出范围（文件共 ${total} 行）`);
      const last = end === null ? total : Math.min(end, total);
      const lines = text.split('\n');
      if (text.endsWith('\n')) lines.pop();
      let result = lines.slice(start - 1, last).join('\n');
      if (text.endsWith('\n') && last === total) result += '\n';
      return result.slice(0, 16000);
    };
    const readLines = async (path, size) => {
      if (!Number.isFinite(size) || size > workspaceFileLimit(api)) return null;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await runtime().readBytes(path));
        if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return null;
        return countLines(text);
      } catch { return null; }
    };
    const listEntries = async (directory) => {
      const rows = [];
      for (const entry of await runtime().listDirectory(directory)) {
        if (entry.name === '.' || entry.name === '..') continue;
        const path = `/workspace/${workspaceRelative(entry.path)}`;
        if (entry.type === 'directory') {
          rows.push({ path, type: 'directory' });
          rows.push(...await listEntries(entry.path));
        } else if (entry.type === 'file') {
          let size = null;
          try { size = await runtime().fileSize(path); } catch { /* leave size unavailable */ }
          rows.push({ path, type: 'file', size, lines: await readLines(path, size) });
        }
      }
      return rows;
    };
    const listFilesTool = async ({ dir }) => {
      const base = workspaceRelative(dir);
      const entries = await listEntries(base);
      if (!entries.length) return '(workspace is empty)';
      entries.sort((a, b) => a.path.localeCompare(b.path));
      return JSON.stringify(entries);
    };
    tool(shell ? 'bash' : 'run_js', shell ? 'Run a shell command in Alpine.' : 'Run a JavaScript function body in a browser Worker, NOT Node.js. No Node built-ins, npm, or DOM. Top-level await works. Use injected async fs.readFile(path), fs.writeFile(path, text), fs.listFiles(dir?), fs.deleteFile(path) for text files in /workspace. Load reusable workspace JS files with await require("./helper.js") (async, CommonJS module.exports / exports). Also available: env.NAME, console.log and browser-compatible fetch(url, init?) returning a Response, subject to workspace network policy and proxy settings.',
      { [input]: shell ? 'Shell command' : 'Raw JS function body, e.g. console.log(await fs.readFile("README.md")); do not require fs.' }, async (a, ctx) => result(await runtime().run(a[input], ctx)), true);
    tool('read_file', 'Read a workspace text file. Optionally return only a 1-based inclusive line range using start_line and end_line. Output is capped at 16000 characters.', {
      path: 'Path in /workspace',
      start_line: 'Optional 1-based first line to return (default 1)',
      end_line: 'Optional 1-based last line to return (inclusive; default end of file)',
    }, readFileTool, false, ['path']);
    tool('list_files', 'List workspace files and directories as a JSON array. Each item has path and type ("file" or "directory"); files also include size in bytes and lines (null for binary or oversized files). Optional dir limits results to that directory.', { dir: 'Optional directory in /workspace' }, listFilesTool, false, []);
    tool('glob', 'Find workspace files whose paths match a glob pattern. Supports *, **, ?, [abc], [a-z], {js,ts}; patterns match workspace-relative paths or paths relative to dir, e.g. "**/*.js" or "src/**/*.{ts,tsx}".',
      { pattern: 'Glob pattern, e.g. **/*.js', dir: 'Optional directory in /workspace to search within' },
      async ({ pattern, dir }) => {
        const base = workspaceRelative(dir);
        const matcher = globRegExp(pattern);
        const files = await runtime().listFiles(base || undefined);
        const matches = [];
        for (const file of files) {
          const relative = workspaceRelative(file);
          const withinBase = base && (relative === base || relative.startsWith(`${base}/`))
            ? (relative === base ? '' : relative.slice(base.length + 1)) : relative;
          if (!matcher.test(relative) && !matcher.test(withinBase)) continue;
          matches.push(file);
          if (matches.length > 1000) break;
        }
        if (!matches.length) return '(no matches)';
        const truncated = matches.length > 1000;
        if (truncated) matches.length = 1000;
        matches.sort();
        return matches.join('\n') + (truncated ? '\n... (results truncated)' : '');
      }, false, ['pattern']);
    tool('grep', 'Search workspace text files by content and return matching lines with file paths and 1-based line numbers. pattern is a JavaScript regular expression unless literal is true. Supports optional path (file or directory), glob file filter, and ignore_case.',
      { pattern: 'Text or regular expression to search for', path: 'Optional workspace file or directory (default workspace root)', glob: 'Optional glob filter for workspace-relative file paths, e.g. **/*.js', literal: 'Set to true to match literal text instead of a regular expression', ignore_case: 'Set to true for case-insensitive matching' },
      async ({ pattern, path, glob, literal, ignore_case }) => {
        if (typeof pattern !== 'string' || !pattern) throw new Error('请提供非空的搜索内容');
        const base = workspaceRelative(path);
        const filter = glob ? globRegExp(glob) : null;
        let matcher;
        try {
          matcher = new RegExp(literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern, truthy(ignore_case) ? 'i' : '');
        } catch (error) {
          throw new Error(`无效的搜索正则表达式：${error.message}`);
        }
        const files = (await runtime().listFiles()).filter((file) => {
          const relative = workspaceRelative(file);
          if (base && relative !== base && !relative.startsWith(`${base}/`)) return false;
          if (filter && !filter.test(relative)) return false;
          return true;
        });
        const results = [];
        let truncated = false;
        for (const file of files.sort()) {
          let text;
          try { text = await runtime().readFile(file); }
          catch { continue; }
          if (text.slice(0, 4096).includes('\0')) continue;
          const lines = text.split(/\r?\n/);
          for (let index = 0; index < lines.length; index++) {
            matcher.lastIndex = 0;
            if (!matcher.test(lines[index])) continue;
            const line = lines[index].length > 500 ? `${lines[index].slice(0, 500)}…` : lines[index];
            results.push(`${file}:${index + 1}: ${line}`);
            if (results.length >= MAX_SEARCH_RESULTS) { truncated = true; break; }
          }
          if (truncated) break;
        }
        if (!results.length) return '(no matches)';
        return results.join('\n') + (truncated ? `\n... (results truncated to ${MAX_SEARCH_RESULTS} matches)` : '');
      }, false, ['pattern']);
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
    tool('edit_file', 'Replace a single 1-based line in a workspace text file with new content. Use insert_file to insert text and replace_file for exact text search-and-replace.',
      { path: 'Path in /workspace', line: '1-based line number to replace', content: 'New content for that line' },
      async ({ path, line, content }) => {
        if (typeof content !== 'string') throw new Error('content 必须是字符串');
        const lineNumber = Number(line);
        if (!Number.isSafeInteger(lineNumber) || lineNumber < 1) throw new Error('line 必须是从 1 开始的正整数');
        const text = await runtime().readFile(path);
        const lines = text.split('\n');
        if (lineNumber > lines.length) throw new Error(`line 超出范围（1-${lines.length}）`);
        lines.splice(lineNumber - 1, 1, ...content.split('\n'));
        await runtime().writeFile(path, lines.join('\n'));
        return `Edited ${path} at line ${lineNumber}`;
      }, true);
    tool('replace_file', 'Replace exact text occurrences in a workspace text file. By default replaces every occurrence; set n to replace only the 1-based nth occurrence. Use edit_file to replace a numbered line.',
      { path: 'Path in /workspace', target: 'Exact existing text', replacement: 'New text', n: 'Optional 1-based occurrence to replace (omit to replace all)' },
      async ({ path, target, replacement, n }) => {
        if (typeof target !== 'string' || !target) throw new Error('target 不能为空');
        if (typeof replacement !== 'string') throw new Error('replacement 必须是字符串');
        const text = await runtime().readFile(path);
        const positions = [];
        for (let index = text.indexOf(target); index >= 0; index = text.indexOf(target, index + target.length)) positions.push(index);
        if (!positions.length) throw new Error('没有找到要替换的片段');
        const raw = typeof n === 'string' ? n.trim().toLowerCase() : n;
        let chosen = positions;
        let occurrence = null;
        if (raw !== undefined && raw !== null && raw !== '' && raw !== 'all') {
          occurrence = Number(raw);
          if (!Number.isSafeInteger(occurrence) || occurrence < 1) throw new Error('n 必须是从 1 开始的正整数');
          if (occurrence > positions.length) throw new Error(`n 超出范围（共 ${positions.length} 处匹配）`);
          chosen = [positions[occurrence - 1]];
        }
        let next = '';
        let cursor = 0;
        for (const position of chosen) {
          next += text.slice(cursor, position) + replacement;
          cursor = position + target.length;
        }
        next += text.slice(cursor);
        await runtime().writeFile(path, next);
        return occurrence === null
          ? `Replaced ${chosen.length} occurrence${chosen.length === 1 ? '' : 's'} in ${path}`
          : `Replaced occurrence ${occurrence} in ${path}`;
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
