import { PortaSandbox } from './sandbox.js';
import { workspaceFiles } from '../workspace.js';

const swUrl = new URL('../../coi-serviceworker.js', import.meta.url).href;
const bundledModuleUrl = 'https://esm.sh/portabox@0.1.7?bundle';

function resolveModuleUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return bundledModuleUrl;
  const url = new URL(value.trim(), document.baseURI);
  // jsDelivr's generated ESM points to a GitHub dependency it cannot resolve.
  if (url.hostname === 'cdn.jsdelivr.net' &&
      (/^\/npm\/portabox(?:@[^/]+)?(?:\/|$)/i.test(url.pathname) ||
       /^\/npm\/webix@github(?:%3a|:)/i.test(url.pathname))) return bundledModuleUrl;
  return url.href;
}

// The current webix bundle uses TextEncoder.encodeInto on shared Wasm memory.
// Chromium only accepts an unshared destination for that method.
async function withSharedEncoding(run) {
  const prototype = TextEncoder.prototype;
  const native = prototype.encodeInto;
  const compatible = function (source, dest) {
    if (!(dest?.buffer instanceof SharedArrayBuffer)) return native.call(this, source, dest);
    const buffer = new Uint8Array(Math.min(dest.length, String(source).length * 3));
    const result = native.call(this, source, buffer);
    dest.set(buffer.subarray(0, result.written));
    return result;
  };
  prototype.encodeInto = compatible;
  try { return await run(); }
  finally { if (prototype.encodeInto === compatible) prototype.encodeInto = native; }
}

export function activate(api) {
  const { store, config, signal } = api;
  let queue = Promise.resolve();
  const use = (run, runSignal) => {
    const result = queue.then(() => withSharedEncoding(async () => {
      signal.throwIfAborted();
      runSignal?.throwIfAborted();
      if (!window.crossOriginIsolated) throw new Error('Alpine 需要跨源隔离，请先输入 /coi 或以带 COOP/COEP 头的服务器打开');
      // Blink can hang on the second command in a single instance.
      const sandbox = new PortaSandbox(store, config.workspace.env);
      try {
        const state = await sandbox.init(resolveModuleUrl(api.options.moduleUrl || api.settings().portaboxUrl));
        if (state.mode !== 'portabox') throw new Error(state.reason);
        signal.throwIfAborted();
        return await run(sandbox);
      } finally {
        const instance = sandbox.instance;
        if (instance?.dispose) await instance.dispose();
        else await instance?.stop?.();
      }
    }));
    queue = result.catch(() => {});
    return result;
  };
  api.registerRuntime('portabox', {
    label: 'Alpine Wasm', language: 'shell', example: '!uname -a',
    instructions: 'Use bash for shell commands inside Alpine. The workspace is /workspace.',
    run: (command, { signal: runSignal } = {}) => use(async (sandbox) => {
      runSignal?.throwIfAborted();
      const before = await sandbox.restoreFromOPFS();
      runSignal?.throwIfAborted();
      const commandSignal = AbortSignal.any([signal, AbortSignal.timeout(15000), ...(runSignal ? [runSignal] : [])]);
      const result = await sandbox.runCommand(command, commandSignal);
      await sandbox.syncToOPFS(before);
      return result;
    }, runSignal),
    ...workspaceFiles(store),
  });
  api.registerCommand('/coi', '启用跨源隔离；/coi off 停用自动加头（需要刷新）', async ([mode]) => {
    if (!navigator.serviceWorker) throw new Error('当前地址无法注册 Service Worker，请使用 HTTPS 或 localhost');
    if (mode === 'off') {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration?.active?.scriptURL !== swUrl) return '没有启用 PortaCode 的 COI Service Worker';
      await registration.unregister();
      location.reload();
      return;
    }
    if (window.crossOriginIsolated) return '跨源隔离已启用';
    await navigator.serviceWorker.register(swUrl);
    await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('Service Worker 就绪超时')), 8000))]);
    location.reload();
  });
  api.on('mounted', () => {
    if (config.runtime === 'portabox' && !window.crossOriginIsolated) api.notify('note', 'Alpine 需要跨源隔离。可输入 /coi 启用，或使用 server.py 启动。');
  });
}
