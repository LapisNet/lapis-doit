import { httpUrl, importPlugin, mirrorUrl, parseConfig, readAsset, sourceUrl } from './sources.js';
import { fragment, insertTemplate } from './ui.js';
import { DEFAULT_SETTINGS, readSettings, saveSettings, WorkspaceOPFS } from '../storage.js';
import { createAgent } from './agent.js';

export class PluginHost {
  constructor({ catalog, catalogUrl, mirror, gitSources, manager, shell, confirmPlugin }) {
    Object.assign(this, { catalog, catalogUrl, mirror, gitSources, manager, shell, confirmPlugin });
    this.builtins = new Set(Object.values(catalog.plugins).map((url) => httpUrl(url, catalogUrl).href));
  }

  resolve(source, kind, base) {
    if (kind === 'plugin' && (source === 'classic-ui' || source === httpUrl('./plugins/classic-ui/plugin.json', this.catalogUrl).href)) source = 'claudecode-like-ui';
    return sourceUrl(source, kind, this.catalog[`${kind}s`], base || this.catalogUrl, this.catalogUrl, this.gitSources);
  }

  async stage(state, preferredSources = []) {
    const read = (url, type) => readAsset(url, this.mirror, type);
    const configUrl = this.resolve(state.config, 'config');
    const config = parseConfig(await read(configUrl));
    const records = new Map();
    const runtimeOwners = new Map();
    const inventory = new Map();
    const disabled = new Set(state.disabled || []);
    disabled.delete('base-ui');
    const approved = new Set(state.approved || []);
    const visit = async (source, base, chain = [], options = {}, explicit = false) => {
      const url = this.resolve(source, 'plugin', base);
      if (chain.includes(url)) throw new Error(`插件依赖循环：${[...chain, url].join(' → ')}`);
      const previous = [...records.values()].find((record) => record.url === url);
      if (previous) {
        if (explicit) previous.options = options;
        return;
      }
      const manifest = await read(url);
      if (manifest?.apiVersion !== 1 || !/^[a-z][a-z0-9-]*$/.test(manifest?.id ?? '') ||
          typeof manifest.version !== 'string' || typeof manifest.entry !== 'string' ||
          ![manifest.dependencies, manifest.capabilities].every((items) => items == null ||
            (Array.isArray(items) && items.every((item) => typeof item === 'string')))) {
        throw new Error(`无效的插件清单：${url}`);
      }
      inventory.set(manifest.id, { manifest, url });
      if (disabled.has(manifest.id)) {
        if (chain.length) throw new Error(`无法停用 ${manifest.id}：还有插件依赖它`);
        return;
      }
      for (const dep of manifest.dependencies || []) await visit(dep, url, [...chain, url]);
      if (records.has(manifest.id)) throw new Error(`插件 ID 冲突：${manifest.id}`);
      const entry = httpUrl(manifest.entry, url).href;
      const trustKey = JSON.stringify([url, entry, manifest.version]);
      if (!(this.builtins.has(url) && new URL(entry).origin === new URL(url).origin) && !approved.has(trustKey)) {
        if (!this.confirmPlugin(manifest, url, entry)) throw new Error(`已取消加载 ${manifest.id}`);
        approved.add(trustKey);
      }
      records.set(manifest.id, { manifest, url, entry, options });
    };
    await visit('base-ui', this.catalogUrl);
    for (const item of config.plugins) await visit(item.source, configUrl, [], item.options, true);
    for (const source of state.extras || []) await visit(source, this.catalogUrl);

    const root = document.createElement('div');
    root.className = 'porta-layout';
    const controller = new AbortController();
    const cleanups = [];
    const styles = [];
    const mounts = [];
    const ready = [];
    const registries = Object.fromEntries(['commands', 'providers', 'runtimes', 'tools', 'toolSources', 'services', 'views'].map((key) => [key, new Map()]));
    const events = new EventTarget();
    const store = new WorkspaceOPFS(config.workspace.id);
    const preset = { ...DEFAULT_SETTINGS, ...config.settings };
    let overrides = readSettings();
    const reloadSettings = () => { overrides = readSettings(); };
    const settings = () => ({ ...preset, ...overrides });
    const updateSettings = (patch) => {
      const next = { ...overrides, ...patch };
      saveSettings(next);
      overrides = next;
      notify('settings', settings());
    };
    const notify = (name, detail) => events.dispatchEvent(new CustomEvent(name, { detail }));
    const dispose = () => {
      controller.abort();
      for (const fn of cleanups.reverse()) {
        try { fn(); } catch (error) { console.error(error); }
      }
      root.remove();
    };
    const register = (type, name, value) => {
      const registry = registries[type];
      if (registry.has(name)) throw new Error(`重复的 ${type} 注册：${name}`);
      registry.set(name, value);
      return () => { if (registry.get(name) === value) registry.delete(name); };
    };
    const style = (url) => new Promise((resolve, reject) => {
      const el = document.createElement('link');
      el.rel = 'stylesheet';
      el.media = 'not all';
      el.href = mirrorUrl(url, this.mirror);
      const timer = setTimeout(() => reject(new Error(`样式加载超时：${url}`)), 12000);
      el.onload = () => { clearTimeout(timer); resolve(); };
      el.onerror = () => { clearTimeout(timer); reject(new Error(`无法加载样式：${url}`)); };
      styles.push(el);
      cleanups.push(() => { clearTimeout(timer); el.remove(); });
      document.head.append(el);
    });
    const shared = {
      root, config, store, settings, updateSettings, notify,
      commands: () => registries.commands.entries(), providers: () => registries.providers.entries(),
      provider: (id) => registries.providers.get(id), runtime: (id = config.runtime) => registries.runtimes.get(id),
      runtimes: () => registries.runtimes.entries(),
      service: (id) => registries.services.get(id), manager: this.manager,
      resetSettings: () => { saveSettings({}); overrides = {}; notify('settings', settings()); return settings(); },
      on(name, handler) {
        const listener = (event) => handler(event.detail);
        events.addEventListener(name, listener, { signal: controller.signal });
      },
    };
    const agent = createAgent({ ...shared, tools: registries.tools, toolSources: () => registries.toolSources.values() });
    shared.agent = agent;
    const defaultLayout = { template: null };
    const place = (html, base, spec) => {
      const content = fragment(html, base);
      const nodes = [...content.childNodes];
      return insertTemplate(root, content, spec) ? nodes : [];
    };
    try {
      await store.init();
      for (const { manifest, url, entry, options } of records.values()) {
        const module = await importPlugin(entry, this.mirror);
        if (typeof module.activate !== 'function') throw new Error(`${manifest.id} 未导出 activate(api)`);
        const asset = (path) => httpUrl(path, url).href;
        const api = {
          ...shared, id: manifest.id, options, signal: controller.signal,
          asset, read: (path, type = 'text') => read(asset(path), type),
          registerCommand: (name, desc, run, options = {}) => {
            if (!/^\/[a-z][\w-]*$/.test(name) || ['/config', '/plugin'].includes(name)) throw new Error(`无效或保留的命令：${name}`);
            return register('commands', name, { desc, run, ...options });
          },
          registerProvider: (id, adapter) => register('providers', id, adapter),
          registerRuntime: (id, runtime) => {
            const remove = register('runtimes', id, runtime);
            runtimeOwners.set(id, url);
            return remove;
          },
          registerTool: (tool) => register('tools', tool.schema.function.name, tool),
          registerToolSource: (name, source) => register('toolSources', name, source),
          registerService: (name, service) => register('services', name, service),
          registerView: (name, mount) => register('views', name, mount),
          defaultLayout: (path, view) => {
            if (defaultLayout.template) return;
            defaultLayout.template = asset(path);
            defaultLayout.view = view;
          },
          addStyle: (path) => style(asset(path)),
          addTemplate: async ({ path, html, ...spec }) => {
            const base = path ? asset(path) : url;
            const source = path ? await read(base, 'text') : html;
            let nodes = [];
            mounts.push(() => { nodes = place(source, base, spec); });
            return () => nodes.forEach((node) => node.remove());
          },
          afterMount: (fn) => ready.push(fn),
          cleanup: (fn) => cleanups.push(fn),
        };
        const cleanup = await module.activate(api);
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
      const runtimeIds = [...registries.runtimes.keys()];
      const preferred = [...preferredSources].reverse().map((url) => runtimeIds.find((id) => runtimeOwners.get(id) === url)).find(Boolean);
      const selected = [preferred, state.runtime, config.runtime].find((id) => registries.runtimes.has(id));
      if (!selected && config.runtime && !disabled.has(config.runtime) && !state.runtime && !runtimeIds.length) {
        throw new Error(`没有注册执行环境：${config.runtime}`);
      }
      config.runtime = selected || runtimeIds[0] || null;
      const layout = config.layout || defaultLayout;
      const template = layout.template && httpUrl(layout.template, configUrl).href;
      if (template) place(await read(template, 'text'), template);
      if (!Array.isArray(layout.styles || []) || !Array.isArray(layout.inserts || [])) throw new Error('无效的布局样式或插入项');
      for (const path of layout.styles || []) await style(httpUrl(path, configUrl).href);
      for (const insert of layout.inserts || []) {
        const url = httpUrl(insert.template, configUrl).href;
        if (!place(await read(url, 'text'), url, insert).length) throw new Error(`找不到模板插入位置：${insert.selector || insert.slot}`);
      }
      for (const mount of mounts) mount();
      const viewId = layout.view;
      if (viewId) {
        const view = registries.views.get(viewId);
        if (!view) throw new Error(`没有注册界面：${viewId}`);
        await view(shared);
      } else if (!template) {
        const note = document.createElement('p');
        note.textContent = '没有启用界面插件。可通过「配置与插件」加载界面。';
        root.append(note);
      }
      for (const run of ready) await run(root);
      return {
        records, inventory, approved: [...approved], agent, dispose, notify,
        runtime: config.runtime, runtimes: registries.runtimes,
        commit: () => {
          this.shell.replaceChildren(root);
          this.manager.mount(root);
          reloadSettings();
          for (const el of styles) el.media = 'all';
          notify('mounted');
        },
      };
    } catch (error) {
      dispose();
      throw error;
    }
  }
}
