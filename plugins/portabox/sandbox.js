/**
 * Portabox (Alpine x86_64 Wasm) adapter and workspace synchronization.
 */

const WORKSPACE_DIR = '/workspace';
const quote = (value) => "'" + String(value).replaceAll("'", "'\"'\"'") + "'";

function resolvePath(inputPath = '.') {
  if (!inputPath || inputPath === '.') return WORKSPACE_DIR;
  if (inputPath.startsWith('/')) return inputPath;
  return `${WORKSPACE_DIR}/${inputPath}`.replace(/\/+/g, '/');
}

async function readStreamOrProp(obj, prop) {
  if (!obj) return '';
  const val = obj[prop];
  if (typeof val === 'function') {
    const res = await val.call(obj);
    return res == null ? '' : String(res);
  }
  return val == null ? '' : String(val);
}

export class PortaSandbox {
  constructor(store, env) {
    this.store = store;
    this.environment = Object.entries(env).filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key));
    this.instance = null;
    this.mode = 'initializing'; // 'portabox' | 'fallback' | 'initializing'
    this.errorReason = '';
  }

  async init(portaboxUrl, onStatus) {
    const notify = (msg) => onStatus && onStatus(msg);

    if (typeof SharedArrayBuffer === 'undefined' || !window.crossOriginIsolated) {
      this.mode = 'fallback';
      this.errorReason = '未开启跨源隔离 (COOP/COEP)，SharedArrayBuffer 不可用';
      notify('OPFS 降级模式 (无 SAB)');
      return { mode: this.mode, reason: this.errorReason };
    }

    try {
      notify('正在加载 portabox Wasm...');
      let mod;
      try { mod = await import(portaboxUrl); }
      catch (error) {
        throw new Error(`无法加载 PortaBox 模块（${portaboxUrl}）：${error.message}。请检查 CDN 可达性，或通过 moduleUrl 指定可访问的 ESM 打包入口。`);
      }
      const SandboxClass = mod.Sandbox || mod.default?.Sandbox || mod.default;

      if (!SandboxClass || typeof SandboxClass.create !== 'function') {
        throw new Error('portabox 模块未导出 Sandbox.create()');
      }

      notify('正在启动 Alpine Linux...');
      const base = new URL('../../containers/', import.meta.url).href;
      this.instance = await SandboxClass.create({
        wasmUrl: `${base}blinkenlib.wasm`,
        glueUrl: `${base}blinkenlib.js`,
        rootfsUrl: `${base}alpine-minirootfs-x86_64.tar.gz`,
      });
      this.mode = 'portabox';
      this.errorReason = '';

      await this.instance.mkDir(WORKSPACE_DIR).catch((error) => {
        if (!/exist/i.test(error.message)) throw error;
      });

      notify('Alpine Wasm 就绪');
      return { mode: this.mode };
    } catch (err) {
      console.warn('[sandbox] portabox init failed, switching to OPFS fallback:', err);
      this.mode = 'fallback';
      this.errorReason = err?.message || String(err);
      notify('OPFS 降级模式');
      return { mode: this.mode, reason: this.errorReason };
    }
  }

  async restoreFromOPFS() {
    const before = new Map();
    for (const path of await this.store.listAllFiles()) {
      before.set(`${WORKSPACE_DIR}/${path}`, await this.store.readFile(path));
    }
    const fs = this.instance._client?.host?.fs;
    if (!fs?.readdir) throw new Error('当前 PortaBox 版本不支持工作区同步');
    const directories = new Set([WORKSPACE_DIR]);
    for (const [path, content] of before) {
      let dir = WORKSPACE_DIR;
      for (const part of path.slice(WORKSPACE_DIR.length + 1).split('/').slice(0, -1)) {
        dir += `/${part}`;
        if (!directories.has(dir)) fs.mkdir(dir);
        directories.add(dir);
      }
      fs.writeFile(path, content);
    }
    return before;
  }

  async syncToOPFS(before) {
    const after = new Set(await this.listFiles());
    // Only touch files changed by this command. Never delete newly added host files.
    for (const path of new Set([...before.keys(), ...after])) {
      const content = after.has(path) ? await this.readFile(path) : undefined;
      if (content === before.get(path)) continue;
      let existing;
      try { existing = await this.store.readFile(path); }
      catch (error) {
        if (error.name !== 'NotFoundError' && !error.message.startsWith('File not found:')) throw error;
      }
      if (existing === content) continue;
      if (existing !== before.get(path)) throw new Error(`工作区文件已被其他操作修改：${path}`);
      if (content === undefined) await this.store.deleteFile(path);
      else await this.store.writeFile(path, content);
    }
  }

  async readFile(path) {
    const absPath = resolvePath(path);

    if (this.mode === 'portabox' && this.instance) {
      if (typeof this.instance.readFileToBuffer === 'function') {
        const buf = await this.instance.readFileToBuffer({ path: absPath });
        if (buf) return new TextDecoder().decode(buf);
        throw new Error(`文件不存在：${absPath}`);
      }
      const res = await this.runProgram('cat', ['--', absPath]);
      if (res.exitCode !== 0) {
        throw new Error(res.stderr || `Cannot read file: ${absPath}`);
      }
      return res.stdout;
    }

    return await this.store.readFile(absPath);
  }

  async listFiles(dir = '.') {
    const absDir = resolvePath(dir);
    if (this.mode === 'portabox' && this.instance) {
      // Portabox 0.1.7's public readdir wraps BusyBox find, which can hang in Blink.
      // The bundled local client exposes the mounted Emscripten FS directly.
      const fs = this.instance._client?.host?.fs;
      if (fs?.readdir) {
        const files = [];
        const walk = (dir) => {
          for (const name of fs.readdir(dir)) {
            if (name === '.' || name === '..') continue;
            const path = `${dir}/${name}`;
            const mode = fs.lstat(path).mode;
            if (fs.isDir(mode)) walk(path);
            else if (fs.isFile(mode)) files.push(path);
          }
        };
        walk(absDir);
        return files.sort();
      }
      throw new Error('当前 PortaBox 版本不支持可靠地列出工作区文件');
    }
    const all = await this.store.listAllFiles();
    return all.map((f) => `${WORKSPACE_DIR}/${f}`);
  }

  async runProgram(program, args, signal) {
    if (this.mode === 'portabox' && this.instance) {
      try {
        const res = await this.instance.runCommand({ cmd: program, args, signal });
        // PortaBox prefixes captured stdout with a synthetic "$ program" prompt.
        const captured = await readStreamOrProp(res, 'stdout');
        const banner = `$ ${program}\n`;
        const stdout = captured.startsWith(`\n${banner}`) ? captured.slice(banner.length + 1)
          : captured.startsWith(banner) ? captured.slice(banner.length) : captured;
        const stderr = await readStreamOrProp(res, 'stderr');
        const exitCode = typeof res?.exitCode === 'number' ? res.exitCode : 0;
        return { stdout, stderr, exitCode };
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        return { stdout: '', stderr: err?.message || String(err), exitCode: 1 };
      }
    }

    return { stdout: '', stderr: this.errorReason || 'Alpine 尚未就绪', exitCode: 127 };
  }

  runCommand(command, signal) {
    const simple = /^[\w./-]+(?:\s+[\w./=-]+)*$/.test(command.trim());
    if (simple && !this.environment.length) {
      const [program, ...args] = command.trim().split(/\s+/);
      if (/^(?:uname|id|echo|true|false|date)$/.test(program)) return this.runProgram(program, args, signal);
      // Avoid a shell fork in Blink for plain file operands. Direct programs start outside /workspace.
      if (program === 'ls' && args.every((arg) => !arg.startsWith('-'))) {
        return this.runProgram(program, args.length ? args.map(resolvePath) : [WORKSPACE_DIR], signal);
      }
      if (/^(?:cat|cp|mv|rm)$/.test(program) && args.length && args.every((arg) => !arg.startsWith('-'))) {
        return this.runProgram(program, args.map(resolvePath), signal);
      }
    }
    const env = this.environment.map(([key, value]) => `export ${key}=${quote(value)}; `).join('');
    const builtin = /^(?:cd|echo|pwd|export|unset|exit|true|false|read|set|test|exec)(?: |$)/.test(command.trim());
    return this.runProgram('sh', ['-c', `cd ${WORKSPACE_DIR} || exit 1; ${env}${simple && !builtin ? 'exec ' : ''}${command}`], signal);
  }

}
