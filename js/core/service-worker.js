/**
 * Page-side bridge for the shared Service Worker router (sw.js).
 * Plugins register URL-prefix routes; matching requests are forwarded here
 * over a MessageChannel so handlers can use the page's plugin APIs.
 */

const SW_URL = new URL('../../sw.js', import.meta.url).href;
const SW_SCOPE = new URL('../../', import.meta.url).href;
const SYNC_TYPE = 'lapis-doit-sw:sync';
const REQUEST_TYPE = 'lapis-doit-sw:request';
const REGISTER_TIMEOUT_MS = 15000;
const SYNC_TIMEOUT_MS = 10000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
const entries = new Map();
let nextRouteId = 1;
let nextOrder = 1;
let registrationPromise = null;
let syncChain = Promise.resolve();

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function normalizePrefix(prefix) {
  if (typeof prefix !== 'string' || !prefix.trim()) throw new Error('Service Worker 路由需要 prefix 字符串');
  let url;
  try { url = new URL(prefix.trim(), SW_SCOPE); }
  catch { throw new Error(`无效的 Service Worker 路由前缀：${prefix}`); }
  if (url.origin !== new URL(SW_SCOPE).origin || !url.href.startsWith(SW_SCOPE)) {
    throw new Error(`Service Worker 路由前缀必须位于应用作用域 ${SW_SCOPE} 内：${prefix}`);
  }
  if (url.search || url.hash) throw new Error(`Service Worker 路由前缀不能包含查询或哈希：${prefix}`);
  return url.href;
}

function add({ name, pluginId = null, prefix, fetch: fetchHandler, priority = 0 }) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('无效的 Service Worker 路由名称');
  if (typeof fetchHandler !== 'function') throw new Error(`Service Worker 路由 ${name} 需要 fetch(request, context) 函数`);
  if (typeof priority !== 'number' || !Number.isFinite(priority)) throw new Error(`Service Worker 路由 ${name} 的 priority 必须是有限数字`);
  const entry = {
    id: `lapis-doit-sw-route-${nextRouteId++}`,
    name: name.trim(),
    pluginId,
    prefix: normalizePrefix(prefix),
    fetch: fetchHandler,
    priority,
    order: nextOrder++,
  };
  entries.set(entry.id, entry);
  if (supported) scheduleSync();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (entries.delete(entry.id) && supported) scheduleSync();
  };
}

function ensureRegistration() {
  if (!supported) return Promise.reject(new Error('当前环境不支持 Service Worker（需要 HTTPS 或 localhost）'));
  if (!registrationPromise) {
    registrationPromise = (async () => {
      const registration = await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE, updateViaCache: 'none' });
      await withTimeout(navigator.serviceWorker.ready, REGISTER_TIMEOUT_MS, 'Service Worker 启动超时');
      return registration;
    })().catch((error) => {
      registrationPromise = null;
      throw error;
    });
  }
  return registrationPromise;
}

async function ensureController() {
  await ensureRegistration();
  const hasOurController = () => navigator.serviceWorker.controller?.scriptURL === SW_URL;
  if (hasOurController()) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      reject(new Error('Service Worker 未能接管当前页面'));
    }, REGISTER_TIMEOUT_MS);
    function onChange() {
      if (!hasOurController()) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      resolve();
    }
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    onChange();
  });
}

async function performSync() {
  await ensureController();
  const routes = [...entries.values()].map(({ id, name, prefix, priority, order }) => ({ id, name, prefix, priority, order }));
  const worker = navigator.serviceWorker.controller;
  await new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('Service Worker 路由同步超时'));
    }, SYNC_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      if (event.data?.ok) resolve();
      else reject(new Error(event.data?.error || 'Service Worker 路由同步失败'));
    };
    try {
      worker.postMessage({ type: SYNC_TYPE, routes }, [channel.port2]);
    } catch (error) {
      clearTimeout(timer);
      channel.port1.close();
      reject(error);
    }
  });
}

function requestSync() {
  const run = syncChain.then(performSync);
  syncChain = run.catch(() => {});
  return run;
}

function scheduleSync() {
  requestSync().catch((error) => console.warn('[lapis-doit service worker]', error?.message || error));
}

function ready() {
  if (!supported) return Promise.reject(new Error('当前环境不支持 Service Worker（需要 HTTPS 或 localhost）'));
  return requestSync();
}

async function serializeResponse(response, requestUrl) {
  const status = response.status;
  if (REDIRECT_STATUSES.has(status)) {
    const location = response.headers.get('location');
    if (location) return { status, redirect: new URL(location, requestUrl).href };
  }
  let body = null;
  if (response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength) body = buffer;
  }
  return {
    status,
    statusText: response.statusText,
    headers: [...response.headers],
    body,
  };
}

async function answerRouteRequest(entry, data, port) {
  try {
    const info = data.request || {};
    const init = { method: info.method || 'GET', headers: info.headers || [] };
    if (info.body && init.method !== 'GET' && init.method !== 'HEAD') init.body = info.body;
    const request = new Request(info.url, init);
    const result = await entry.fetch(request, {
      route: entry.name,
      destination: info.destination,
      mode: info.mode,
      redirect: info.redirect,
      referrer: info.referrer,
      integrity: info.integrity,
      clientId: data.clientId,
    });
    if (result == null) {
      port.postMessage({ matched: false });
      return;
    }
    let response = result;
    if (!(response instanceof Response)) {
      if (typeof response !== 'object' || Array.isArray(response)) {
        throw new TypeError(`Service Worker 路由 ${entry.name} 的 fetch 必须返回 Response 或 { status, headers, body }，或者返回 null 跳过`);
      }
      response = new Response(response.body ?? null, response);
    }
    if (response.status === 0) throw new TypeError(`Service Worker 路由 ${entry.name} 返回了不可用的 Response`);
    const serialized = await serializeResponse(response, info.url);
    port.postMessage({ matched: true, response: serialized }, serialized.body ? [serialized.body] : []);
  } catch (error) {
    try {
      port.postMessage({ matched: true, error: { message: String(error?.message || error), stack: String(error?.stack || '') } });
    } catch { /* the service worker may have timed out and closed the port */ }
  } finally {
    port.close();
  }
}

function onWorkerRequest(event) {
  const data = event.data;
  if (!data || data.type !== REQUEST_TYPE || !event.ports?.[0]) return;
  const port = event.ports[0];
  const entry = entries.get(data.routeId);
  if (!entry) {
    port.postMessage({ matched: false });
    port.close();
    return;
  }
  void answerRouteRequest(entry, data, port).catch((error) => {
    console.warn('[lapis-doit service worker]', error?.message || error);
  });
}

if (supported) {
  navigator.serviceWorker.addEventListener('message', onWorkerRequest);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (entries.size) scheduleSync();
  });
}

export const serviceWorkerBridge = { supported, add, ready };
