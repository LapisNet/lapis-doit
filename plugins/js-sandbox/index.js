import { workspaceFileLimit, workspaceFiles } from '../workspace.js';
import { loadJSZipSource } from '../jszip.js';
import { fetchResponse } from '../network.js';

const STARTUP_MS = 5000;
const EXECUTION_MS = 10000;
const ROUTE_TIMEOUT_MS = 30000;
const runner = new URL('./runner.html', import.meta.url);

export function activate(api) {
  const { store, config, signal: lifetime } = api;
  const files = workspaceFiles(store, () => workspaceFileLimit(api));
  const ops = new Map(['readFile', 'writeFile', 'readBytes', 'writeBytes', 'fileSize', 'listFiles', 'deleteFile', 'listDirectory', 'createDirectory', 'deleteDirectory'].map((name) => [name, files[name]]));
  const sessions = new Set();
  let sessionSeq = 0;

  const run = (code, { signal } = {}) => {
    if (typeof code !== 'string') throw new Error('需要 JS 源码');
    const runAbort = new AbortController();
    const bound = AbortSignal.any([runAbort.signal, lifetime, ...(signal ? [signal] : [])]);
    bound.throwIfAborted();
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.sandbox = 'allow-scripts';
      // Opaque iframe navigations may bypass the COI Service Worker on static hosts.
      if (window.crossOriginIsolated && 'credentialless' in frame) frame.credentialless = true;
      frame.title = 'Lapis DoIt JS runner';
      const { port1, port2 } = new MessageChannel();
      const session = {
        id: ++sessionSeq,
        frame,
        port1,
        closed: false,
        settled: false,
        done: false,
        routeSeq: 0,
        activeRoutes: new Map(),
        pendingRoutes: new Map(),
      };
      sessions.add(session);
      let operations = 0;
      let running = false;
      let timer;
      let closeRequested = false;

      const settle = (value) => {
        if (session.settled) return;
        session.settled = true;
        resolve(value);
      };
      const close = () => {
        if (session.closed) return;
        session.closed = true;
        sessions.delete(session);
        clearTimeout(timer);
        bound.removeEventListener('abort', onExecAbort);
        lifetime.removeEventListener('abort', onLifetimeAbort);
        runAbort.abort();
        for (const unregister of session.activeRoutes.values()) {
          try { unregister(); } catch { /* ignore cleanup errors */ }
        }
        session.activeRoutes.clear();
        for (const entry of session.pendingRoutes.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('沙盒已结束'));
        }
        session.pendingRoutes.clear();
        frame.remove();
        port1.close();
      };
      const closeIfIdle = () => {
        if (closeRequested && session.done && !session.closed && !session.activeRoutes.size && !session.pendingRoutes.size) close();
      };
      session.close = close;
      const fail = (error) => {
        if (!session.settled) {
          session.settled = true;
          reject(error);
        }
        close();
      };
      const onExecAbort = () => fail(bound.reason);
      const onLifetimeAbort = () => close();
      const responseFromSerialized = (data) => {
        if (!data || typeof data !== 'object') throw new Error('沙盒路由返回了无效的响应');
        const status = Number.isInteger(data.status) ? data.status : 200;
        const noBody = status === 204 || status === 205 || status === 304 || data.body == null;
        return new Response(noBody ? null : data.body, {
          status,
          statusText: data.statusText || '',
          headers: data.headers || [],
        });
      };
      const dispatchRoute = (name, request) => new Promise(async (resolve, reject) => {
        if (session.closed) { resolve(null); return; }
        const id = ++session.routeSeq;
        operations = 0;
        const entry = { resolve, reject, timer: null };
        entry.timer = setTimeout(() => {
          if (session.pendingRoutes.get(id) === entry) session.pendingRoutes.delete(id);
          reject(new Error(`沙盒路由“${name}”处理超时`));
        }, ROUTE_TIMEOUT_MS);
        session.pendingRoutes.set(id, entry);
        try {
          const method = request.method || 'GET';
          const body = method === 'GET' || method === 'HEAD' ? null : await request.arrayBuffer();
          port1.postMessage({
            kind: 'route',
            id,
            name,
            request: {
              url: request.url,
              method,
              headers: [...request.headers],
              body,
              destination: request.destination,
              mode: request.mode,
              redirect: request.redirect,
              referrer: request.referrer,
              integrity: request.integrity,
            },
          });
        } catch (error) {
          if (session.pendingRoutes.get(id) === entry) session.pendingRoutes.delete(id);
          clearTimeout(entry.timer);
          reject(error);
        }
      });
      const registrationName = (name) => {
        if (typeof name !== 'string' || !name.trim()) throw new Error('无效的 Service Worker 路由名称');
        return name.trim();
      };
      const handleOp = async (op, args = []) => {
        if (op === 'fetch') return await fetchResponse(api, args[0], { signal: bound });
        if (op === 'jszip:source') return await loadJSZipSource(api.fetch ? api.fetch.bind(api) : globalThis.fetch);
        if (op === 'sw:ready') {
          if (!api.serviceWorker?.supported) throw new Error('当前环境不支持 Service Worker（需要 HTTPS 或 localhost）');
          return await api.serviceWorker.ready();
        }
        if (op === 'sw:register') {
          const name = registrationName(args[0]);
          const spec = args[1] && typeof args[1] === 'object' ? args[1] : {};
          if (session.activeRoutes.has(name)) throw new Error(`重复的 Service Worker 路由：${name}`);
          if (!api.serviceWorker?.supported) throw new Error('当前环境不支持 Service Worker（需要 HTTPS 或 localhost）');
          if (typeof spec.prefix !== 'string' || !spec.prefix.trim()) throw new Error('Service Worker 路由需要 prefix 字符串');
          const priority = spec.priority === undefined ? 0 : spec.priority;
          if (typeof priority !== 'number' || !Number.isFinite(priority)) throw new Error('Service Worker 路由的 priority 必须是有限数字');
          const unregister = api.serviceWorker.register(`js-sandbox:${session.id}:${name}`, {
            prefix: spec.prefix,
            priority,
            fetch: (request) => dispatchRoute(name, request),
          });
          session.activeRoutes.set(name, unregister);
          return true;
        }
        if (op === 'sw:unregister') {
          const name = registrationName(args[0]);
          const unregister = session.activeRoutes.get(name);
          if (unregister) {
            session.activeRoutes.delete(name);
            unregister();
          }
          if (session.done && !session.activeRoutes.size) closeRequested = true;
          return true;
        }
        const operation = ops.get(op);
        if (!operation) throw new Error('不支持的操作');
        return await operation(...args);
      };

      bound.addEventListener('abort', onExecAbort, { once: true });
      timer = setTimeout(() => fail(new Error('run_js 执行器启动超时：请检查 runner.html、runner.js 是否部署，以及 CSP 或 COEP 是否拦截了执行器')), STARTUP_MS);
      // Only the runner receives the port; its sandboxed origin is opaque.
      frame.addEventListener('load', () => frame.contentWindow.postMessage('lapis-doit-run', '*', [port2]), { once: true });
      port1.onmessage = async ({ data }) => {
        if (data?.kind === 'ready' && !running) {
          running = true;
          clearTimeout(timer);
          timer = setTimeout(() => fail(new DOMException('run_js 执行超时（10 秒）', 'TimeoutError')), EXECUTION_MS);
          port1.postMessage({
            kind: 'run',
            code,
            env: config.workspace.env,
            serviceWorkerSupported: Boolean(api.serviceWorker?.supported),
          });
        } else if (data?.kind === 'workerError') {
          if (!session.settled) fail(new Error(`run_js ${running ? 'Worker 运行失败' : '执行器启动失败'}：${data.message}`));
          else close();
        } else if (data?.kind === 'done' && running) {
          if (session.done) return;
          session.done = true;
          clearTimeout(timer);
          const result = {
            stdout: String(data.stdout || '').slice(0, 16000),
            stderr: String(data.stderr || '').slice(0, 4000),
            exitCode: data.exitCode === 0 ? 0 : 1,
          };
          if (data.keepAlive) {
            bound.removeEventListener('abort', onExecAbort);
            if (lifetime.aborted) {
              settle(result);
              close();
            } else {
              lifetime.addEventListener('abort', onLifetimeAbort, { once: true });
              settle(result);
            }
          } else {
            settle(result);
            close();
          }
        } else if (data?.kind === 'routeResponse' && session.pendingRoutes.has(data.id)) {
          const entry = session.pendingRoutes.get(data.id);
          session.pendingRoutes.delete(data.id);
          clearTimeout(entry.timer);
          if (data.matched === false) entry.resolve(null);
          else if (data.error) entry.reject(new Error(data.error.message || String(data.error)));
          else {
            try { entry.resolve(responseFromSerialized(data.response)); }
            catch (error) { entry.reject(error); }
          }
          closeIfIdle();
        } else if (data?.kind === 'rpc' && running && !bound.aborted) {
          const response = { kind: 'response', id: data.id };
          try {
            if (++operations > 128) throw new Error('本次执行已达操作上限');
            response.value = await handleOp(data.op, data.args);
          } catch (error) { response.error = error.message; }
          if (!bound.aborted) port1.postMessage(response);
          if (closeRequested) setTimeout(closeIfIdle, 0);
        }
      };
      frame.src = runner.href;
      document.body.append(frame);
    });
  };

  api.cleanup(() => {
    for (const session of [...sessions]) {
      try { session.close?.(); } catch { /* ignore */ }
    }
    sessions.clear();
  });

  api.registerRuntime('js-sandbox', {
    label: 'JavaScript', language: 'javascript', example: '!console.log(await fs.listFiles())',
    instructions: 'run_js runs in a browser Worker, not Node.js or Bash. Pass a JavaScript function body (no Markdown fences); top-level await is supported. No Node built-ins (node:fs, path, process, Buffer), npm, or DOM. Use the injected async fs API for text in /workspace, e.g. console.log(await fs.readFile("src/app.js")); use env.NAME for workspace variables, not process.env. fetch(url, init?) follows the browser Fetch API, returns a Response, and obeys workspace network policy and proxy settings. Reusable JS files in /workspace can be loaded with await require("./helper.js"); require is async, paths resolve from /workspace or the requiring file, and modules use CommonJS module.exports / exports. Also available: JSZip (or await require("jszip")) and serviceWorker (alias sw).register(name, { prefix, fetch, priority? }) for Service Worker routes backed by this sandbox; route handlers may return a Response or { status, headers, body }.',
    run, ...files,
  });
}
