import { httpUrl } from '../../js/core/sources.js';
import { fetchText, networkPolicy } from '../network.js';

export async function activate(api) {
  api.registerTool({
    schema: { type: 'function', function: {
      name: 'web_fetch', description: 'Fetch an HTTP(S) URL with a browser GET request and return the response text. Subject to CORS and the workspace network policy. No credentials or redirects.',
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
      <div class="row-actions"><button class="btn-secondary" type="button" data-network-save>保存网络设置</button></div>
      <p role="status" data-network-status></p>
    </fieldset>` });
  api.afterMount((root) => {
    const panel = root.querySelector('[data-network-settings]');
    if (!panel) return;
    const enabled = panel.querySelector('[data-network-enabled]');
    const origins = panel.querySelector('[data-network-origins]');
    const status = panel.querySelector('[data-network-status]');
    const read = () => {
      const policy = networkPolicy(api);
      enabled.checked = policy.enabled;
      origins.value = policy.origins.join('\n');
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
        api.updateSettings({ networkPolicies: { ...api.settings().networkPolicies, [api.config.workspace.id]: { enabled: enabled.checked, origins: values } } });
        status.textContent = enabled.checked ? `已启用白名单（${values.length} 个来源）` : '白名单已关闭';
      } catch (error) { status.textContent = error.message; }
    }, { signal: api.signal });
  });
}
