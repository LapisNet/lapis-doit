import { httpUrl } from '../../js/core/sources.js';
import { fetchText, networkPolicy, proxyTemplate } from '../network.js';

export async function activate(api) {
  api.registerTool({
    schema: { type: 'function', function: {
      name: 'web_fetch', description: 'Fetch an HTTP(S) URL with a browser GET request and return the response text. Subject to CORS, the optional workspace proxy, and the workspace network policy. No credentials or redirects.',
      parameters: { type: 'object', required: ['url'], properties: { url: { type: 'string', description: 'Absolute HTTP(S) URL' } } },
    } },
    approval: true,
    summary: (args) => String(args.url || '').slice(0, 160),
    async run({ url }, { signal } = {}) {
      const { status, text, truncated } = await fetchText(api, url, { signal });
      return `HTTP ${status}\n\n${text}${truncated ? '\n… (truncated)' : ''}`;
    },
  });

  await api.addTemplate({ slot: 'settings', html: `
    <fieldset data-network-settings>
      <legend>工作区网络（web_fetch / JS）</legend>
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
