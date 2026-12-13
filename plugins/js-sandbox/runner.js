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
  try {
    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
    const value = await new AsyncFunction('fs', 'env', 'fetch', 'console', '"use strict";\n' + data.code)(fs, env, fetch, {log, info: log, warn: log, error: log});
    if (value !== undefined) log(value);
    send({kind: 'done', stdout: lines.join('\n'), stderr: '', exitCode: 0});
  } catch (e) { send({kind: 'done', stdout: lines.join('\n'), stderr: String(e?.message ?? e).slice(0, 4000), exitCode: 1}); }
};
send({ kind: 'ready' });`;

function connect(event) {
  if (event.source !== parent || event.origin !== location.origin || event.data !== 'porta-run' || !event.ports[0]) return;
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
