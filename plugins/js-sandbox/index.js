import { workspaceFileLimit, workspaceFiles } from '../workspace.js';

const STARTUP_MS = 5000;
const EXECUTION_MS = 10000;
const runner = new URL('./runner.html', import.meta.url);

export function activate(api) {
  const { store, config, signal: lifetime } = api;
  const files = workspaceFiles(store, () => workspaceFileLimit(api));
  const ops = new Map(['readFile', 'writeFile', 'readBytes', 'writeBytes', 'fileSize', 'listFiles', 'deleteFile', 'listDirectory', 'createDirectory', 'deleteDirectory'].map((name) => [name, files[name]]));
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
      let operations = 0;
      let running = false;
      let timer;
      const close = () => {
        clearTimeout(timer);
        bound.removeEventListener('abort', abort);
        runAbort.abort();
        frame.remove();
        port1.close();
        port2.close();
      };
      const fail = (error) => { close(); reject(error); };
      const abort = () => fail(bound.reason);
      bound.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => fail(new Error('run_js 执行器启动超时：请检查 runner.html、runner.js 是否部署，以及 CSP 或 COEP 是否拦截了执行器')), STARTUP_MS);
      // Only the runner receives the port; its sandboxed origin is opaque.
      frame.addEventListener('load', () => frame.contentWindow.postMessage('lapis-doit-run', '*', [port2]), { once: true });
      port1.onmessage = async ({ data }) => {
        if (data?.kind === 'ready' && !running) {
          running = true;
          clearTimeout(timer);
          timer = setTimeout(() => fail(new DOMException('run_js 执行超时（10 秒）', 'TimeoutError')), EXECUTION_MS);
          port1.postMessage({ kind: 'run', code, env: config.workspace.env });
        } else if (data?.kind === 'workerError') {
          fail(new Error(`run_js ${running ? 'Worker 运行失败' : '执行器启动失败'}：${data.message}`));
        } else if (data?.kind === 'done' && running) {
          close();
          resolve({ stdout: String(data.stdout || '').slice(0, 16000), stderr: String(data.stderr || '').slice(0, 4000), exitCode: data.exitCode === 0 ? 0 : 1 });
        } else if (data?.kind === 'rpc' && running && !bound.aborted) {
          const response = { kind: 'response', id: data.id };
          try {
            if (++operations > 128) throw new Error('本次执行已达操作上限');
            if (data.op === 'fetch') response.value = await fetchText(api, data.args[0], { signal: bound });
            else {
              const op = ops.get(data.op);
              if (!op) throw new Error('不支持的操作');
              response.value = await op(...data.args);
            }
          } catch (error) { response.error = error.message; }
          if (!bound.aborted) port1.postMessage(response);
        }
      };
      frame.src = runner.href;
      document.body.append(frame);
    });
  };
  api.registerRuntime('js-sandbox', {
    label: 'JavaScript', language: 'javascript', example: '!console.log(await fs.listFiles())',
    instructions: 'run_js runs in a browser Worker, not Node.js or Bash. Pass a JavaScript function body (no Markdown fences); top-level await is supported. No Node built-ins (node:fs, path, process, Buffer), npm, or DOM. Use the injected async fs API for text in /workspace, e.g. console.log(await fs.readFile("src/app.js")); use env.NAME for workspace variables, not process.env. fetch(url) follows workspace network settings. Reusable JS files in /workspace can be loaded with await require("./helper.js"); require is async, paths resolve from /workspace or the requiring file, and modules use CommonJS module.exports / exports.',
    run, ...files,
  });
}
import { fetchText } from '../network.js';
