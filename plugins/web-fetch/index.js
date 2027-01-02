import { httpUrl } from '../../js/core/sources.js';
import { fetchResponse, fetchText, networkPolicy, proxyTemplate } from '../network.js';

const urlProperty = { type: 'string', description: 'Absolute HTTP(S) URL' };
const methodProperty = { type: 'string', description: 'HTTP method, e.g. GET, POST, PUT, PATCH, DELETE, HEAD (default GET)' };
const headersProperty = { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional HTTP request headers as a JSON object' };
const bodyProperty = { type: 'string', description: 'Request body for non-GET/HEAD methods' };

const formatTextResult = ({ status, text, truncated }) =>
  `HTTP ${status}\n\n${text}${truncated ? '\n… (truncated)' : ''}`;

const requestMethod = (method) => typeof method === 'string' && method.trim() ? method.trim().toUpperCase() : 'GET';

export async function activate(api) {
  api.registerTool({
    schema: { type: 'function', function: {
      name: 'cat_url', description: 'Fetch an HTTP(S) URL with a simple credential-free browser GET request and return the response text. No custom headers/body, credentials, or redirects. Subject to CORS, the workspace network policy, and the optional workspace proxy.',
      parameters: { type: 'object', required: ['url'], properties: { url: urlProperty } },
    } },
    approval: true,
    summary: (args) => String(args.url || '').slice(0, 160),
    async run({ url }, { signal } = {}) {
      return formatTextResult(await fetchText(api, url, { signal }));
    },
  });

  api.registerTool({
    schema: { type: 'function', function: {
      name: 'web_fetch', description: 'Fetch an HTTP(S) URL with a browser request and return the response text (truncated to 16000 characters). Supports custom method, request headers, and request body; credentials are omitted and redirects are rejected. Subject to CORS, the workspace network policy, and the optional workspace proxy.',
      parameters: { type: 'object', required: ['url'], properties: { url: urlProperty, method: methodProperty, headers: headersProperty, body: bodyProperty } },
    } },
    approval: true,
    summary: (args) => `${requestMethod(args.method)} ${String(args.url || '')}`.trim().slice(0, 160),
    async run({ url, method, headers, body }, { signal } = {}) {
      return formatTextResult(await fetchText(api, url, { method, headers, body, signal }));
    },
  });

  api.registerTool({
    schema: { type: 'function', function: {
      name: 'download_url', description: 'Download an HTTP(S) URL and save the response bytes to a workspace file. Supports optional method, request headers, and request body; credentials are omitted and redirects are followed. Subject to CORS, the workspace network policy, and the optional workspace proxy.',
      parameters: { type: 'object', required: ['url', 'path'], properties: {
        url: urlProperty,
        path: { type: 'string', description: 'Destination workspace path, e.g. /workspace/downloads/file.png' },
        method: methodProperty,
        headers: headersProperty,
        body: bodyProperty,
      } },
    } },
    approval: true,
    summary: (args) => `${requestMethod(args.method)} ${String(args.url || '')} -> ${String(args.path || '')}`.trim().slice(0, 160),
    async run({ url, path, method, headers, body }, { signal } = {}) {
      if (typeof path !== 'string' || !path.trim()) throw new Error('需要目标工作区文件路径');
      if (path.trim().endsWith('/')) throw new Error(`无效的工作区文件路径：${path}`);
      const cleanPath = api.store.normalize(path.trim());
      if (!cleanPath) throw new Error('需要目标工作区文件路径');
      const request = requestMethod(method);
      if (body !== undefined && body !== null) {
        if (typeof body !== 'string') throw new Error('请求正文必须是字符串');
        if ((request === 'GET' || request === 'HEAD') && body !== '') throw new Error(`${request} 请求不能包含请求正文`);
      }
      const response = await fetchResponse(api, {
        url, method: request, headers, body, credentials: 'omit', redirect: 'follow',
      }, { signal, kind: 'web-fetch' });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`下载失败：HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`);
      }
      const bytes = response.body ? new Uint8Array(response.body) : new Uint8Array();
      await api.store.writeBytes(cleanPath, bytes);
      return `HTTP ${response.status}\nSaved ${bytes.byteLength} bytes to /workspace/${cleanPath}`;
    },
  });

  await api.addTemplate({ slot: 'settings', html: `
    <fieldset data-network-settings>
      <legend>工作区网络（网络工具 / JS）</legend>
      <label class="checkbox-row"><input type="checkbox" data-network-enabled> 启用网络白名单</label>
      <label><span>允许的来源（每行一个，例如 https://example.com）</span><textarea rows="3" data-network-origins></textarea></label>
      <label><span>代理 URL（可选，{url} 替换为原始地址，{urlEncoded} 替换为编码后的地址）</span><input type="text" data-network-proxy placeholder="https://proxy.cors.dev/{url}" autocomplete="off" spellcheck="false"></label>
      <div class="row-actions"><button class="btn-secondary" type="button" data-network-save>保存网络设置</button><span role="status" class="status-inline" data-network-status></span></div>
    </fieldset>` });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-network-settings]');
    if (!panel) return;
    const enabled = panel.querySelector('[data-network-enabled]');
    const origins = panel.querySelector('[data-network-origins]');
    const proxy = panel.querySelector('[data-network-proxy]');
    const status = panel.querySelector('[data-network-status]');
    const read = () => {
      const policy = networkPolicy(api);
      enabled.checked = Boolean(policy.enabled);
      origins.value = (policy.origins || []).join('\n');
      proxy.value = policy.proxy || '';
    };
    read();
    api.on('settings', read);
    panel.querySelector('[data-network-save]').addEventListener('click', () => {
      try {
        const values = [...new Set(origins.value.split(/\s+/).filter(Boolean).map((value) => {
          const url = httpUrl(value);
          if (url.pathname !== '/' || url.search || url.hash) throw new Error(`请输入来源而不是完整路径：${value}`);
          return url.origin;
        }))];
        const template = proxyTemplate(proxy.value);
        const policy = { ...networkPolicy(api) };
        delete policy.modelProxy;
        api.updateSettings({ networkPolicies: { ...api.settings().networkPolicies, [api.config.workspace.id]: { ...policy, enabled: enabled.checked, origins: values, proxy: template } } });
        const summary = enabled.checked ? `已启用白名单（${values.length} 个来源）` : '白名单已关闭';
        status.textContent = `${summary}${template ? '，已设置代理' : ''}`;
      } catch (error) { status.textContent = error.message; }
    }, { signal: api.signal });
  });
}
