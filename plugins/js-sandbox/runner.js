const workerSource = String.raw`
const send = self.postMessage.bind(self);
const pending = new Map();
let next = 0;
function rpc(op, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    send({ kind: 'rpc', id, op, args });
  });
}
self.onmessage = async ({data}) => {
  if (data.kind === 'response') {
    const call = pending.get(data.id);
    pending.delete(data.id);
    if (call) data.error ? call.reject(new Error(data.error)) : call.resolve(data.value);
    return;
  }
  if (data.kind !== 'run') return;
  const fs = Object.freeze(Object.fromEntries(['readFile', 'writeFile', 'readBytes', 'writeBytes', 'fileSize', 'listFiles', 'deleteFile', 'listDirectory', 'createDirectory', 'deleteDirectory'].map(op => [op, (...args) => rpc(op, ...args)])));
  const env = Object.freeze(data.env);
  const fetch = (url) => rpc('fetch', String(url));
  const lines = [];
  let size = 0;
  const log = (...values) => {
    if (size >= 16000) return;
    const line = values.map(v => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)).join(' ').slice(0, 16000 - size);
    lines.push(line);
    size += line.length + 1;
  };
  const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
  const moduleRecords = new Map();
  function normalizeModulePath(value) {
    const parts = [];
    for (const part of String(value).replace(/\\/g, '/').split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) throw new Error('模块路径必须在 /workspace 内');
        parts.pop();
      } else parts.push(part);
    }
    return parts.join('/');
  }
  function resolveModulePath(specifier, parentPath) {
    const raw = String(specifier || '').trim().replace(/\\/g, '/');
    if (!raw) throw new Error('require 需要模块路径');
    if (raw.startsWith('/workspace/')) return normalizeModulePath(raw.slice('/workspace/'.length));
    if (raw === '/workspace') throw new Error('require 需要文件路径');
    if (raw.startsWith('/')) return normalizeModulePath(raw);
    if (raw.startsWith('./') || raw.startsWith('../')) {
      const base = parentPath ? parentPath.split('/').slice(0, -1).join('/') : '';
      return normalizeModulePath(base ? base + '/' + raw : raw);
    }
    return normalizeModulePath(raw);
  }
  function isMissingModuleError(error) {
    return error?.name === 'NotFoundError' || /not found|不存在/i.test(String(error?.message || ''));
  }
  async function loadModule(specifier, parentPath) {
    const path = resolveModulePath(specifier, parentPath);
    const base = path.split('/').pop();
    const candidates = /\.[^/]+$/.test(base) ? [path] : [path, path + '.js', path + '/index.js'];
    for (const candidate of candidates) {
      const cached = moduleRecords.get(candidate);
      if (cached) {
        if (cached.ready || cached.loading) return cached.module.exports;
      }
    }
    let found = '';
    let source = '';
    let lastError;
    for (const candidate of candidates) {
      try {
        source = await fs.readFile(candidate);
        found = candidate;
        break;
      } catch (error) {
        lastError = error;
        if (!isMissingModuleError(error)) throw error;
      }
    }
    if (!found) throw new Error('找不到模块：' + specifier + (lastError ? '（' + lastError.message + '）' : ''));
    const record = { module: { exports: {} }, ready: false, loading: null };
    moduleRecords.set(found, record);
    const moduleRequire = (nextSpecifier) => loadModule(nextSpecifier, found);
    record.loading = (async () => {
      const fn = new AsyncFunction('module', 'exports', 'require', 'fs', 'env', 'fetch', 'console', '"use strict";\n' + source + '\n//# sourceURL=lapis-doit-workspace/' + found);
      await fn(record.module, record.module.exports, moduleRequire, fs, env, fetch, { log, info: log, warn: log, error: log });
      record.ready = true;
      return record.module.exports;
    })();
    try { return await record.loading; }
    catch (error) { moduleRecords.delete(found); throw error; }
  }
  const requireFromRoot = (specifier) => loadModule(specifier, '');
  try {
    const value = await new AsyncFunction('fs', 'env', 'fetch', 'require', 'console', '"use strict";\n' + data.code)(fs, env, fetch, requireFromRoot, {log, info: log, warn: log, error: log});
    if (value !== undefined) log(value);
    send({kind: 'done', stdout: lines.join('\n'), stderr: '', exitCode: 0});
  } catch (e) { send({kind: 'done', stdout: lines.join('\n'), stderr: String(e?.message ?? e).slice(0, 4000), exitCode: 1}); }
};
send({ kind: 'ready' });`;

function connect(event) {
  if (event.source !== parent || event.origin !== location.origin || event.data !== 'lapis-doit-run' || !event.ports[0]) return;
  removeEventListener('message', connect);
  const port = event.ports[0];
  let url;
  try {
    url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.onmessage = ({ data }) => {
      if (data?.kind === 'ready') URL.revokeObjectURL(url);
      if (data?.kind === 'done') worker.terminate();
      port.postMessage(data);
    };
    worker.onerror = (error) => {
      URL.revokeObjectURL(url);
      worker.terminate();
      port.postMessage({ kind: 'workerError', message: error.message || 'Worker 加载失败' });
    };
    port.onmessage = ({ data }) => worker.postMessage(data);
  } catch (error) {
    if (url) URL.revokeObjectURL(url);
    port.postMessage({ kind: 'workerError', message: error.message });
  }
}
addEventListener('message', connect);
