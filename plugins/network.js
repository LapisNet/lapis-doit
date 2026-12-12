import { httpUrl } from '../js/core/sources.js';

export function networkPolicy(api) {
  const { id, network } = api.config.workspace;
  const policies = api.settings().networkPolicies;
  return policies && Object.hasOwn(policies, id) ? policies[id] : network;
}

export async function fetchText(api, value, { signal, timeout = 8000 } = {}) {
  if (typeof value !== 'string') throw new Error('需要有效的 HTTP(S) URL');
  const url = httpUrl(value);
  const policy = networkPolicy(api);
  if (policy.enabled && !policy.origins.includes(url.origin)) throw new Error(`网络白名单不允许访问 ${url.origin}`);
  const deadline = AbortSignal.timeout(timeout);
  const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const res = await fetch(url, { credentials: 'omit', redirect: 'error', signal: bound });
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
    if (signal?.aborted) throw signal.reason;
    if (deadline.aborted) throw new Error('网络请求超时');
    if (error.name === 'TypeError') throw new Error('网络请求失败：请检查目标地址、CORS 或重定向');
    throw error;
  }
}
