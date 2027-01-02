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

function normalizeHeaders(value) {
  const pairs = [];
  if (value == null) return pairs;
  try {
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (!Array.isArray(entry) || entry.length !== 2) throw new Error('请求头数组项应为 [name, value]');
        pairs.push([String(entry[0]), String(entry[1])]);
      }
    } else if (typeof value === 'object') {
      for (const [name, headerValue] of Object.entries(value)) {
        if (headerValue == null) continue;
        pairs.push([name, String(headerValue)]);
      }
    } else {
      throw new Error('请求头必须是对象或 [name, value] 数组');
    }
    new Headers(pairs);
  } catch (error) {
    if (String(error?.message || '').startsWith('请求头')) throw error;
    throw new Error(`无效的请求头：${error.message}`);
  }
  return pairs;
}

export async function fetchText(api, value, { method = 'GET', headers, body, signal, timeout = 8000 } = {}) {
  const { requestUrl, checkUrl } = resolveRequest(api, value);
  const requestMethod = typeof method === 'string' && method.trim() ? method.trim().toUpperCase() : 'GET';
  const requestHeaders = normalizeHeaders(headers);
  let requestBody;
  if (body !== undefined && body !== null) {
    if (typeof body !== 'string') throw new Error('请求正文必须是字符串');
    if (requestMethod === 'GET' || requestMethod === 'HEAD') {
      if (body !== '') throw new Error(`${requestMethod} 请求不能包含请求正文`);
    } else requestBody = body;
  }
  const deadline = AbortSignal.timeout(timeout);
  const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const init = { method: requestMethod, credentials: 'omit', redirect: 'error', signal: bound, allowProxy: true };
    if (requestHeaders.length) init.headers = requestHeaders;
    if (requestBody !== undefined) init.body = requestBody;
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
    headers: normalizeHeaders(request.headers),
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
