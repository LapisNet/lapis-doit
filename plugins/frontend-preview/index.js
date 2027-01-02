import { STORAGE_PREFIX, directoryDisplay, routeDisplay } from './utils.js';
import { registerPreviewTools } from './tools.js';
import { createPreviewServer } from './server.js';
import { createBindingStore } from './bindings.js';
import { mountPreviewPanel } from './panel.js';

export async function activate(api) {
  const { store } = api;
  const storageKey = `${STORAGE_PREFIX}${api.config.workspace.id}`;
  const bridgeUrl = api.asset('./bridge.js');
  const { serveBinding, resolvePreviewTarget } = createPreviewServer({ store, bridgeUrl });
  const ctx = createBindingStore({ api, store, storageKey, serveBinding });
  ctx.registerPromptInjector();
  ctx.restore();
  ctx.syncAutoRoute();

  await api.addStyle('./styles.css');
  await api.addTemplate({
    slot: 'header',
    html: '<button type="button" class="icon-btn frontend-preview-toggle" data-fp-toggle aria-expanded="false" aria-pressed="false">◫ 预览</button>',
  });
  await api.addTemplate({
    slot: 'settings',
    html: `<fieldset>
      <legend>前端预览</legend>
      <label class="checkbox-row"><input type="checkbox" data-fp-hide-history>隐藏 URL 历史记录栏</label>
      <label class="checkbox-row"><input type="checkbox" data-fp-auto-route>自动创建工作区文件路由</label>
      <label>自动路由前缀
        <input type="text" data-fp-auto-route-path placeholder="__/files" spellcheck="false">
      </label>
      <span role="status" data-fp-auto-route-status></span>
    </fieldset>`,
  });
  await api.addTemplate({ path: './panel.html', selector: '#transcript', position: 'after' });
  api.registerCommand('/preview', '打开页面预览：/preview [路径或 URL]', async (args) => {
    if (!ctx.ui) throw new Error('预览界面尚未挂载');
    return ctx.ui.openFromCommand(args.join(' ').trim());
  });

  registerPreviewTools(api, {
    bindRoute: ctx.bindRoute,
    unbindRoute: ctx.unbindRoute,
    bindings: ctx.bindings,
    lastTarget: () => ctx.lastTarget,
    getUi: () => ctx.ui,
    directoryDisplay,
    routeDisplay,
  });

  api.afterMount(async (root) => {
    ctx.ui = mountPreviewPanel(api, root, ctx, resolvePreviewTarget);
  });
}
