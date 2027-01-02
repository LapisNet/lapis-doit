import { httpUrl } from '../js/core/sources.js';
import { proxyTemplate, workspaceNetworkPolicy } from '../js/core/network.js';

export { proxyTemplate };

export function networkPolicy(api) {
  return workspaceNetworkPolicy(api.settings(), api.config.workspace);
}

function resolveRequest(api, value) {
  if (typeof value !== 'string') throw new Error('需要有效的 HTTP(S) URL');
  const checkUrl = (target) => {
    const parsed = httpUrl(target);
    const policy = networkPolicy(api);
    if (policy.enabled && !(policy.origins || []).includes(parsed.origin)) {
      throw new Error(`网络白名单不允许访问 ${parsed.origin}`);
    }
    return parsed;
  };
  const url = checkUrl(value);
  return { requestUrl: url.href, checkUrl };
}

function isAbortError(error, signal, deadline) {
  if (signal?.aborted) return signal.reason;
  if (deadline?.aborted) return new Error('网络请求超时');
  return null;
}

export async function fetchText(api, value, { signal, timeout = 8000 } = {}) {
  const { requestUrl, checkUrl } = resolveRequest(api, value);
  const deadline = AbortSignal.timeout(timeout);
  const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const init = { credentials: 'omit', redirect: 'error', signal: bound, allowProxy: true };
    const res = typeof api.fetch === 'function'
      ? await api.fetch(requestUrl, init, {
        kind: 'web-fetch',
        workspace: api.config.workspace.id,
        validateUrl: checkUrl,
      })
      : await globalThis.fetch(requestUrl, init);
    const decoder = new TextDecoder();
    const reader = res.body?.getReader();
    let text = '';
    let truncated = false;
    if (reader) {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) { text += decoder.decode(); break; }
          text += decoder.decode(value, { stream: true });
          if (text.length > 16000) { truncated = true; break; }
        }
      } finally { void reader.cancel().catch(() => {}); }
    }
    return { ok: res.ok, status: res.status, text: text.slice(0, 16000), truncated };
  } catch (error) {
    const abort = isAbortError(error, signal, deadline);
    if (abort) throw abort;
    if (error.name === 'TypeError') throw new Error('网络请求失败：请检查目标地址、CORS 或重定向');
    throw error;
  }
}

export async function fetchResponse(api, request, { signal, kind = 'js-sandbox' } = {}) {
  if (!request || typeof request !== 'object') throw new Error('需要有效的请求参数');
  const { requestUrl, checkUrl } = resolveRequest(api, request.url);
  const method = typeof request.method === 'string' && request.method ? request.method.toUpperCase() : 'GET';
  const init = {
    method,
    headers: Array.isArray(request.headers) ? request.headers : [],
    credentials: typeof request.credentials === 'string' ? request.credentials : 'same-origin',
    redirect: typeof request.redirect === 'string' ? request.redirect : 'follow',
    allowProxy: true,
  };
  if (method !== 'GET' && method !== 'HEAD' && request.body != null) init.body = request.body;
  if (signal) init.signal = signal;
  try {
    const res = typeof api.fetch === 'function'
      ? await api.fetch(requestUrl, init, {
        kind,
        workspace: api.config.workspace.id,
        validateUrl: checkUrl,
      })
      : await globalThis.fetch(requestUrl, init);
    const body = res.status === 204 || res.status === 205 || res.status === 304 ? null : await res.arrayBuffer();
    return {
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers],
      body,
      url: res.url || requestUrl,
      redirected: Boolean(res.redirected),
    };
  } catch (error) {
    const abort = isAbortError(error, signal);
    if (abort) throw abort;
    if (error.name === 'TypeError') throw new Error('网络请求失败：请检查目标地址、CORS 或重定向');
    throw error;
  }
}
