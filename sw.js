/*
 * Shared Service Worker router for Lapis DoIt plugins.
 * Page-side bridge: js/core/service-worker.js. Plugins register URL-prefix
 * routes; matching requests are forwarded to the page handler over a
 * MessageChannel so it can use the page's plugin APIs and workspace store.
 * Unmatched requests always pass through to the network.
 */

const SYNC_TYPE = 'lapis-doit-sw:sync';
const REQUEST_TYPE = 'lapis-doit-sw:request';
const ROUTE_CACHE = 'lapis-doit-service-worker-routes-v1';
const ROUTE_CACHE_PREFIX = new URL('./__lapis-doit__/sw-routes/', self.location).href;
const HANDLER_TIMEOUT_MS = 30000;

const routesByClient = new Map();
let loadPromise;
let routesLoaded = false;

function routeKey(clientId) {
  return new URL(encodeURIComponent(clientId), ROUTE_CACHE_PREFIX).href;
}

function sanitizeRoutes(routes) {
  if (!Array.isArray(routes)) throw new TypeError('routes must be an array');
  const scope = self.registration.scope;
  return routes.map((route) => {
    if (!route || typeof route.id !== 'string' || !route.id ||
        typeof route.name !== 'string' ||
        typeof route.prefix !== 'string' || !route.prefix.startsWith(scope) ||
        !Number.isFinite(route.priority) || !Number.isFinite(route.order)) {
      throw new TypeError('invalid service worker route');
    }
    if (new URL(route.prefix).origin !== self.location.origin) {
      throw new TypeError('service worker route prefix must be same-origin');
    }
    return { id: route.id, name: route.name, prefix: route.prefix, priority: route.priority, order: route.order };
  });
}

function loadRoutes() {
  if (!loadPromise) {
    loadPromise = (async () => {
      const cache = await caches.open(ROUTE_CACHE);
      const requests = await cache.keys();
      for (const request of requests) {
        if (!request.url.startsWith(ROUTE_CACHE_PREFIX)) continue;
        try {
          const clientId = decodeURIComponent(request.url.slice(ROUTE_CACHE_PREFIX.length));
          const response = await cache.match(request);
          const data = response ? await response.json() : null;
          if (!Array.isArray(data?.routes)) throw new TypeError('invalid route cache entry');
          routesByClient.set(clientId, sanitizeRoutes(data.routes));
        } catch {
          await cache.delete(request);
        }
      }
      routesLoaded = true;
    })();
  }
  return loadPromise;
}

async function saveRoutes(clientId, routes) {
  const cache = await caches.open(ROUTE_CACHE);
  const key = routeKey(clientId);
  if (routes.length) {
    await cache.put(key, new Response(JSON.stringify({ routes }), {
      headers: { 'content-type': 'application/json' },
    }));
  } else {
    await cache.delete(key);
  }
}

async function dropClient(clientId) {
  routesByClient.delete(clientId);
  const cache = await caches.open(ROUTE_CACHE);
  await cache.delete(routeKey(clientId));
}

async function pruneDeadClients() {
  const alive = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((client) => client.id));
  for (const clientId of [...routesByClient.keys()]) {
    if (!alive.has(clientId)) await dropClient(clientId);
  }
}

function errorResponse(status, message) {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function askClient(client, candidate, event) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      channel.port2.close();
      resolve({ timeout: true });
    }, HANDLER_TIMEOUT_MS);
    channel.port1.onmessage = (messageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(messageEvent.data || {});
    };
    channel.port1.onmessageerror = () => {
      clearTimeout(timer);
      channel.port1.close();
      resolve({ error: { message: '无法反序列化路由处理结果' } });
    };
    (async () => {
      let body = null;
      if (event.request.body) {
        try { body = await event.request.clone().arrayBuffer(); }
        catch { body = null; }
      }
      const requestInfo = {
        url: event.request.url,
        method: event.request.method,
        headers: [...event.request.headers],
        body,
        destination: event.request.destination,
        mode: event.request.mode,
        redirect: event.request.redirect,
        referrer: event.request.referrer,
        integrity: event.request.integrity,
      };
      client.postMessage({
        type: REQUEST_TYPE,
        routeId: candidate.id,
        route: candidate.name,
        clientId: event.clientId,
        request: requestInfo,
      }, [channel.port2]);
    })().catch((error) => {
      clearTimeout(timer);
      channel.port1.close();
      reject(error);
    });
  });
}

function buildResponse(payload, request) {
  if (payload.redirect) {
    if (![301, 302, 303, 307, 308].includes(payload.status)) throw new TypeError('invalid redirect status');
    return Response.redirect(payload.redirect, payload.status);
  }
  const noBody = request.method === 'HEAD' || payload.status === 204 || payload.status === 205 || payload.status === 304;
  return new Response(noBody ? null : payload.body ?? null, {
    status: payload.status ?? 200,
    statusText: payload.statusText || '',
    headers: payload.headers || [],
  });
}

function matchingRoutes(url, requester) {
  const candidates = [];
  for (const [clientId, routes] of routesByClient) {
    for (const route of routes) {
      if (url.startsWith(route.prefix)) candidates.push({ ...route, clientId });
    }
  }
  candidates.sort((a, b) =>
    (Number(b.clientId === requester) - Number(a.clientId === requester)) ||
    (b.priority - a.priority) ||
    (a.order - b.order));
  return candidates;
}

async function handleFetch(event) {
  const request = event.request;
  try {
    await loadRoutes();
    const candidates = matchingRoutes(request.url, event.clientId);
    if (!candidates.length) return fetch(request);

    for (const candidate of candidates) {
      const client = await self.clients.get(candidate.clientId);
      if (!client) {
        await dropClient(candidate.clientId);
        continue;
      }
      const reply = await askClient(client, candidate, event);
      if (reply.timeout) {
        return errorResponse(504, `Service Worker 路由“${candidate.name}”处理超时`);
      }
      if (reply.error) {
        const details = reply.error.stack ? `${reply.error.message}\n\n${reply.error.stack}` : (reply.error.message || 'unknown error');
        return errorResponse(500, `Service Worker 路由“${candidate.name}”处理失败：${details}`);
      }
      if (!reply.matched) continue;
      if (!reply.response) return errorResponse(502, `Service Worker 路由“${candidate.name}”没有返回可用的响应`);
      try {
        return buildResponse(reply.response, request);
      } catch (error) {
        return errorResponse(500, `Service Worker 路由“${candidate.name}”的响应无效：${error?.message || error}`);
      }
    }
    return fetch(request);
  } catch (error) {
    return errorResponse(500, `Service Worker 路由错误：${error?.message || error}`);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await loadRoutes();
    await self.clients.claim();
    await pruneDeadClients();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== SYNC_TYPE) return;
  const port = event.ports?.[0];
  event.waitUntil((async () => {
    try {
      const clientId = event.source?.id;
      if (!clientId) throw new Error('无法确定路由所属页面');
      const routes = sanitizeRoutes(data.routes);
      await loadRoutes();
      if (routes.length) routesByClient.set(clientId, routes);
      else routesByClient.delete(clientId);
      await saveRoutes(clientId, routes);
      await pruneDeadClients();
      port?.postMessage({ ok: true });
    } catch (error) {
      port?.postMessage({ ok: false, error: String(error?.message || error) });
    }
  })());
});

self.addEventListener('fetch', (event) => {
  if (routesLoaded && matchingRoutes(event.request.url, event.clientId).length === 0) return;
  event.respondWith(handleFetch(event));
});
