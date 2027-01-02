const workerSource = String.raw`
const send = self.postMessage.bind(self);
const pending = new Map();
const routes = new Map();
let next = 0;
function rpc(op, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    send({ kind: 'rpc', id, op, args });
  });
}
function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');
}
async function sandboxFetch(input, init) {
  const options = init == null ? {} : init;
  if (typeof options !== 'object') throw new TypeError('fetch init must be an object');
  const isRequest = typeof Request !== 'undefined' && input instanceof Request;
  const rawUrl = isRequest ? input.url : (typeof URL !== 'undefined' && input instanceof URL ? input.href : String(input));
  let url = rawUrl;
  let request;
  try {
    if (isRequest) {
      request = new Request(input, options);
      url = request.url;
    } else {
      let absolute = true;
      try { new URL(rawUrl); } catch { absolute = false; }
      const probeUrl = absolute ? rawUrl : new URL(rawUrl, 'http://sandbox.invalid/').href;
      request = new Request(probeUrl, options);
    }
  } catch (error) {
    throw error instanceof TypeError ? error : new TypeError(String(error?.message || error));
  }
  const signal = request.signal;
  if (signal?.aborted) throw abortError(signal);
  let body = null;
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null) {
    body = new Uint8Array(await request.arrayBuffer());
  }
  const payload = {
    url,
    method: request.method,
    headers: [...request.headers],
    body,
    credentials: request.credentials,
    redirect: request.redirect,
  };
  let value;
  try {
    value = await new Promise((resolve, reject) => {
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        reject(abortError(signal));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      rpc('fetch', payload).then(
        (result) => {
          if (done) return;
          done = true;
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
        (error) => {
          if (done) return;
          done = true;
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new TypeError(String(error?.message || error || 'Failed to fetch'));
  }
  const noBody = value.status === 204 || value.status === 205 || value.status === 304 || value.body == null;
  const response = new Response(noBody ? null : value.body, {
    status: value.status,
    statusText: value.statusText || '',
    headers: value.headers || [],
  });
  for (const [key, val] of [['url', value.url || url], ['redirected', Boolean(value.redirected)], ['type', 'basic']]) {
    try { Object.defineProperty(response, key, { value: val }); } catch {}
  }
  return response;
}
async function serializeResponse(response) {
  let body = null;
  if (response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength) body = buffer;
  }
  return { status: response.status, statusText: response.statusText, headers: [...response.headers], body };
}
async function handleRoute(data) {
  const id = data.id;
  const route = routes.get(data.name);
  if (!route) {
    send({ kind: 'routeResponse', id, matched: false });
    return;
  }
  try {
    const info = data.request || {};
    const init = { method: info.method || 'GET', headers: info.headers || [] };
    if (info.body && init.method !== 'GET' && init.method !== 'HEAD') init.body = info.body;
    const request = new Request(info.url, init);
    const result = await route.fetch(request, {
      route: data.name,
      destination: info.destination,
      mode: info.mode,
      redirect: info.redirect,
      referrer: info.referrer,
      integrity: info.integrity,
    });
    if (result == null) {
      send({ kind: 'routeResponse', id, matched: false });
      return;
    }
    let response = result;
    if (!(response instanceof Response)) {
      if (typeof response !== 'object' || Array.isArray(response)) {
        throw new TypeError('路由 fetch 必须返回 Response 或 { status, headers, body }，或者返回 null 跳过');
      }
      response = new Response(response.body ?? null, response);
    }
    if (response.status === 0) throw new TypeError('路由返回了不可用的 Response');
    const serialized = await serializeResponse(response);
    send({ kind: 'routeResponse', id, matched: true, response: serialized });
  } catch (error) {
    send({ kind: 'routeResponse', id, error: { message: String(error?.message || error), stack: String(error?.stack || '') } });
  }
}
self.onmessage = async ({data}) => {
  if (data.kind === 'response') {
    const call = pending.get(data.id);
    pending.delete(data.id);
    if (call) data.error ? call.reject(new Error(data.error)) : call.resolve(data.value);
    return;
  }
  if (data.kind === 'route') {
    void handleRoute(data);
    return;
  }
  if (data.kind !== 'run') return;
  const fs = Object.freeze(Object.fromEntries(['readFile', 'writeFile', 'readBytes', 'writeBytes', 'fileSize', 'listFiles', 'deleteFile', 'listDirectory', 'createDirectory', 'deleteDirectory'].map(op => [op, (...args) => rpc(op, ...args)])));
  const env = Object.freeze(data.env);
  const fetch = sandboxFetch;
  const lines = [];
  let size = 0;
  const log = (...values) => {
    if (size >= 16000) return;
    const line = values.map(v => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)).join(' ').slice(0, 16000 - size);
    lines.push(line);
    size += line.length + 1;
  };
  const logger = { log, info: log, warn: log, error: log };
  let JSZipClass = null;
  const ensureJSZip = async () => {
    if (JSZipClass) return JSZipClass;
    const source = await rpc('jszip:source');
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
      const module = await import(url);
      JSZipClass = module.default || module;
    } finally {
      URL.revokeObjectURL(url);
    }
    return JSZipClass;
  };
  const serviceWorker = {
    supported: Boolean(data.serviceWorkerSupported),
    ready: () => rpc('sw:ready'),
    async register(name, spec) {
      if (typeof name !== 'string' || !name.trim()) throw new Error('无效的 Service Worker 路由名称');
      const routeName = name.trim();
      if (!spec || typeof spec !== 'object' || typeof spec.prefix !== 'string' || !spec.prefix.trim()) throw new Error('Service Worker 路由需要 { prefix, fetch }');
      if (typeof spec.fetch !== 'function') throw new Error('Service Worker 路由需要 fetch(request) 函数');
      if (spec.priority !== undefined && (typeof spec.priority !== 'number' || !Number.isFinite(spec.priority))) throw new Error('priority 必须是有限数字');
      if (routes.has(routeName)) throw new Error('重复的 Service Worker 路由：' + routeName);
      routes.set(routeName, { prefix: spec.prefix.trim(), fetch: spec.fetch });
      try {
        await rpc('sw:register', routeName, { prefix: spec.prefix.trim(), priority: spec.priority ?? 0 });
      } catch (error) {
        routes.delete(routeName);
        throw error;
      }
      return async () => {
        if (!routes.has(routeName)) return;
        routes.delete(routeName);
        await rpc('sw:unregister', routeName);
      };
    },
    async unregister(name) {
      if (typeof name !== 'string' || !name.trim()) return;
      const key = name.trim();
      if (!routes.delete(key)) return;
      await rpc('sw:unregister', key);
    },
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
  const loadRequire = (specifier, parentPath) => {
    if (typeof specifier === 'string' && specifier.trim().toLowerCase() === 'jszip') return ensureJSZip();
    return loadModule(specifier, parentPath);
  };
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
    const moduleRequire = (nextSpecifier) => loadRequire(nextSpecifier, found);
    record.loading = (async () => {
      const JSZip = /\bJSZip\b/.test(source) ? await ensureJSZip() : null;
      const fn = new AsyncFunction('module', 'exports', 'require', 'fs', 'env', 'fetch', 'console', 'JSZip', 'serviceWorker', 'sw', '"use strict";\n' + source + '\n//# sourceURL=lapis-doit-workspace/' + found);
      await fn(record.module, record.module.exports, moduleRequire, fs, env, fetch, logger, JSZip, serviceWorker, serviceWorker);
      record.ready = true;
      return record.module.exports;
    })();
    try { return await record.loading; }
    catch (error) { moduleRecords.delete(found); throw error; }
  }
  const requireFromRoot = (specifier) => loadRequire(specifier, '');
  try {
    const JSZip = /\bJSZip\b/.test(data.code) ? await ensureJSZip() : null;
    const value = await new AsyncFunction('fs', 'env', 'fetch', 'require', 'console', 'JSZip', 'serviceWorker', 'sw', '"use strict";\n' + data.code)(fs, env, fetch, requireFromRoot, logger, JSZip, serviceWorker, serviceWorker);
    if (value !== undefined) log(value);
    send({kind:'done', stdout: lines.join('\n'), stderr: '', exitCode: 0, keepAlive: routes.size > 0});
  } catch (e) { send({kind:'done', stdout: lines.join('\n'), stderr: String(e?.message ?? e).slice(0, 4000), exitCode: 1}); }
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
      if (data?.kind === 'done' && !data.keepAlive) worker.terminate();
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
