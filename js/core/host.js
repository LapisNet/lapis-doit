import { httpUrl, importPlugin, mirrorUrl, parseConfig, readAsset, sourceUrl } from './sources.js';
import { proxiedUrl, proxyTemplate, workspaceNetworkPolicy } from './network.js';
import { fragment, insertTemplate } from './ui.js';
import { DEFAULT_SETTINGS, readSettings, saveSettings, WorkspaceOPFS } from '../storage.js';
import { createAgent } from './agent.js';
import { serviceWorkerBridge } from './service-worker.js';

export class PluginHost {
  constructor({ catalog, catalogUrl, mirror, gitSources, manager, shell, confirmPlugin }) {
    Object.assign(this, { catalog, catalogUrl, mirror, gitSources, manager, shell, confirmPlugin });
    this.builtins = new Set(Object.values(catalog.plugins).map((url) => httpUrl(url, catalogUrl).href));
  }

  resolve(source, kind, base) {
    if (kind === 'plugin' && (source === 'classic-ui' || source === httpUrl('./plugins/classic-ui/plugin.json', this.catalogUrl).href)) source = 'claudecode-like-ui';
    return sourceUrl(source, kind, this.catalog[`${kind}s`], base || this.catalogUrl, this.catalogUrl, this.gitSources);
  }

  async stage(state, preferredSources = [], progress = () => {}) {
    const read = (url, type) => readAsset(url, this.mirror, type);
    const configUrl = this.resolve(state.config, 'config');
    progress(`正在加载配置 ${state.config}…`);
    const config = parseConfig(await read(configUrl));
    const records = new Map();
    const runtimeOwners = new Map();
    const inventory = new Map();
    const disabled = new Set(state.disabled || []);
    const required = new Set();
    const approved = new Set(state.approved || []);
    const visit = async (source, base, chain = [], options = {}, explicit = false, requiredPlugin = false) => {
      const url = this.resolve(source, 'plugin', base);
      if (chain.includes(url)) throw new Error(`插件依赖循环：${[...chain, url].join(' → ')}`);
      const previous = [...records.values()].find((record) => record.url === url);
      if (previous) {
        if (explicit) previous.options = options;
        return;
      }
      progress(`正在加载插件清单 ${source}…`);
      const manifest = await read(url);
      if (manifest?.apiVersion !== 1 || !/^[a-z][a-z0-9-]*$/.test(manifest?.id ?? '') ||
          typeof manifest.version !== 'string' || typeof manifest.entry !== 'string' ||
          ![manifest.dependencies, manifest.capabilities].every((items) => items == null ||
            (Array.isArray(items) && items.every((item) => typeof item === 'string')))) {
        throw new Error(`无效的插件清单：${url}`);
      }
      inventory.set(manifest.id, { manifest, url });
      if (requiredPlugin) required.add(manifest.id);
      if (disabled.has(manifest.id) && !requiredPlugin) {
        if (chain.length) throw new Error(`无法停用 ${manifest.id}：还有插件依赖它`);
        return;
      }
      for (const dep of manifest.dependencies || []) await visit(dep, url, [...chain, url], {}, false, requiredPlugin);
      if (records.has(manifest.id)) throw new Error(`插件 ID 冲突：${manifest.id}`);
      const entry = httpUrl(manifest.entry, url).href;
      const trustKey = JSON.stringify([url, entry, manifest.version]);
      if (!(this.builtins.has(url) && new URL(entry).origin === new URL(url).origin) && !approved.has(trustKey)) {
        if (!this.confirmPlugin(manifest, url, entry)) throw new Error(`已取消加载 ${manifest.id}`);
        approved.add(trustKey);
      }
      records.set(manifest.id, { manifest, url, entry, options });
    };
    for (const item of config.requiredPlugins) await visit(item.source, configUrl, [], item.options, true, true);
    for (const item of config.plugins) await visit(item.source, configUrl, [], item.options, true);
    for (const source of state.extras || []) await visit(source, this.catalogUrl);

    const root = document.createElement('div');
    root.className = 'lapis-doit-layout';
    const controller = new AbortController();
    const cleanups = [];
    const styles = [];
    const mounts = [];
    const ready = [];
    const registries = Object.fromEntries(['commands', 'providers', 'runtimes', 'tools', 'toolSources', 'services', 'views', 'promptInjectors', 'userMessageTransformers'].map((key) => [key, new Map()]));
    const interceptorRegistry = new Map();
    let nextInterceptorSeq = 0;
    const INTERCEPTOR_SCOPES = new Set(['http', 'model', 'tool']);
    const registerInterceptor = (pluginId, name, handlerOrSpec, options = {}) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('无效的拦截器名称');
      if (interceptorRegistry.has(name)) throw new Error(`重复的 interceptors 注册：${name}`);
      const hooks = {};
      if (typeof handlerOrSpec === 'function') {
        const scope = options.scope || 'http';
        if (!INTERCEPTOR_SCOPES.has(scope)) throw new Error(`无效的拦截器作用域：${scope}`);
        hooks[scope] = handlerOrSpec;
      } else if (handlerOrSpec && typeof handlerOrSpec === 'object' && !Array.isArray(handlerOrSpec)) {
        for (const scope of INTERCEPTOR_SCOPES) {
          if (handlerOrSpec[scope] !== undefined) {
            if (typeof handlerOrSpec[scope] !== 'function') throw new Error(`拦截器 ${name} 的 ${scope} 钩子必须是函数`);
            hooks[scope] = handlerOrSpec[scope];
          }
        }
        if (!Object.keys(hooks).length) throw new Error(`拦截器 ${name} 至少需要一个 http、model 或 tool 钩子`);
      } else {
        throw new Error(`拦截器 ${name} 必须是函数或包含钩子的对象`);
      }
      const rawPriority = options.priority ?? (typeof handlerOrSpec === 'object' ? handlerOrSpec.priority : undefined) ?? 0;
      if (typeof rawPriority !== 'number' || !Number.isFinite(rawPriority)) {
        throw new Error(`拦截器 ${name} 的 priority 必须是有限数字`);
      }
      const rawKinds = options.kinds ?? (typeof handlerOrSpec === 'object' ? handlerOrSpec.kinds : undefined);
      if (rawKinds !== undefined && rawKinds !== null &&
          (!Array.isArray(rawKinds) || rawKinds.some((k) => typeof k !== 'string' || !k.trim()))) {
        throw new Error(`拦截器 ${name} 的 kinds 必须是字符串数组`);
      }
      const entry = {
        name,
        pluginId,
        scopes: Object.keys(hooks),
        hooks,
        priority: rawPriority,
        kinds: Array.isArray(rawKinds) ? [...rawKinds] : null,
        seq: nextInterceptorSeq++,
      };
      interceptorRegistry.set(name, entry);
      return () => { if (interceptorRegistry.get(name) === entry) interceptorRegistry.delete(name); };
    };
    const listInterceptors = () => [...interceptorRegistry.values()].map(({ name, pluginId, scopes, priority, kinds }) => ({
      name,
      pluginId,
      scopes: [...scopes],
      priority,
      kinds: kinds ? [...kinds] : null,
    }));
    const runInterceptorChain = async (scope, ctx, terminal, beforeNext) => {
      if (!ctx.meta || typeof ctx.meta !== 'object') ctx.meta = {};
      const active = ctx.meta._activeInterceptors instanceof Set
        ? ctx.meta._activeInterceptors
        : (ctx.meta._activeInterceptors = new Set());
      const kind = ctx.meta.kind;
      const list = [...interceptorRegistry.values()]
        .filter((entry) => typeof entry.hooks[scope] === 'function'
          && !active.has(entry.name)
          && (scope !== 'http' || !entry.kinds || !entry.kinds.length || (kind != null && entry.kinds.includes(kind))))
        .sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq));
      const dispatch = async (index) => {
        if (index >= list.length) {
          beforeNext?.();
          return await terminal();
        }
        const entry = list[index];
        let called = false;
        const next = async () => {
          if (called) throw new Error(`拦截器 ${entry.name} 多次调用了 next()`);
          called = true;
          beforeNext?.();
          return await dispatch(index + 1);
        };
        active.add(entry.name);
        try {
          return await entry.hooks[scope](ctx, next);
        } finally {
          active.delete(entry.name);
        }
      };
      return await dispatch(0);
    };
    const createFetch = (pluginId) => async (input, init = {}, meta = {}) => {
      const base = globalThis.location?.href;
      const isRequest = typeof Request !== 'undefined' && input instanceof Request;
      const allowProxy = init?.allowProxy === true || (isRequest && input.allowProxy === true);
      const rawUrl = isRequest ? input.url : (input instanceof URL ? input.href : String(input));
      const resolvedUrl = httpUrl(rawUrl, base).href;
      const headers = new Headers(isRequest ? input.headers : undefined);
      if (init.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      }
      const requestMethod = isRequest ? input.method : 'GET';
      const requestSignal = isRequest ? input.signal : undefined;
      const requestCredentials = isRequest ? input.credentials : undefined;
      const requestRedirect = isRequest ? input.redirect : undefined;
      let bodyValue = init.body !== undefined ? init.body : (isRequest ? input.body ?? undefined : undefined);
      let jsonParsed = false;
      let jsonValue;
      let jsonBaseline;
      const syncJsonToBody = () => {
        if (jsonParsed && jsonValue !== undefined) {
          const current = JSON.stringify(jsonValue);
          if (current !== jsonBaseline) {
            bodyValue = current;
            jsonBaseline = current;
          }
        }
      };
      const activeSet = meta._activeInterceptors instanceof Set ? new Set(meta._activeInterceptors) : new Set();
      const ctx = {
        url: resolvedUrl,
        method: (init.method || requestMethod || 'GET').toUpperCase(),
        headers,
        get body() { return bodyValue; },
        set body(value) {
          bodyValue = value;
          jsonParsed = false;
          jsonValue = undefined;
          jsonBaseline = undefined;
        },
        get json() {
          if (!jsonParsed) {
            jsonParsed = true;
            if (typeof bodyValue === 'string') {
              const trimmed = bodyValue.trim();
              if (trimmed && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
                try {
                  jsonValue = JSON.parse(bodyValue);
                  jsonBaseline = JSON.stringify(jsonValue);
                } catch {
                  jsonValue = undefined;
                  jsonBaseline = undefined;
                }
              }
            }
          }
          return jsonValue;
        },
        set json(value) {
          jsonParsed = true;
          jsonValue = value;
          if (value === undefined) {
            bodyValue = undefined;
            jsonBaseline = undefined;
          } else {
            bodyValue = JSON.stringify(value);
            jsonBaseline = bodyValue;
            if (!headers.has('content-type')) headers.set('content-type', 'application/json');
          }
        },
        signal: init.signal ?? requestSignal,
        credentials: init.credentials ?? requestCredentials,
        redirect: init.redirect ?? requestRedirect,
        meta: { kind: 'custom', pluginId, ...meta, _activeInterceptors: activeSet },
      };
      const validateUrl = typeof meta.validateUrl === 'function' ? meta.validateUrl : null;
      const terminal = async () => {
        syncJsonToBody();
        let finalUrl = httpUrl(ctx.url, base).href;
        if (validateUrl) await validateUrl(finalUrl);
        if (allowProxy) {
          const policy = workspaceNetworkPolicy(settings(), config.workspace);
          const template = proxyTemplate(policy?.proxy);
          if (template) finalUrl = proxiedUrl(template, finalUrl);
        }
        const fetchInit = {
          method: ctx.method,
          headers: ctx.headers,
        };
        if (ctx.body !== undefined) fetchInit.body = ctx.body;
        if (ctx.signal !== undefined) fetchInit.signal = ctx.signal;
        if (ctx.credentials !== undefined) fetchInit.credentials = ctx.credentials;
        if (ctx.redirect !== undefined) fetchInit.redirect = ctx.redirect;
        return await globalThis.fetch(finalUrl, fetchInit);
      };
      if (meta.bypassInterceptors === true || !allowProxy) return await terminal();
      return await runInterceptorChain('http', ctx, terminal, syncJsonToBody);
    };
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
      interceptorRegistry.clear();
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
      interceptors: listInterceptors,
      fetch: createFetch(null),
      resetSettings: () => { saveSettings({}); overrides = {}; notify('settings', settings()); return settings(); },
      on(name, handler) {
        const listener = (event) => handler(event.detail);
        events.addEventListener(name, listener, { signal: controller.signal });
      },
    };
    const agent = createAgent({
      ...shared,
      tools: registries.tools,
      toolSources: () => registries.toolSources.values(),
      promptInjectors: () => registries.promptInjectors.values(),
      userMessageTransformers: () => registries.userMessageTransformers.values(),
      runModelInterceptors: (ctx, terminal) => runInterceptorChain('model', ctx, terminal),
      runToolInterceptors: (ctx, terminal) => runInterceptorChain('tool', ctx, terminal),
    });
    shared.agent = agent;
    const serviceWorkerRoutes = new Map();
    const registerServiceWorkerRoute = (pluginId, name, spec) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('无效的 Service Worker 路由名称');
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error(`Service Worker 路由 ${name} 需要 { prefix, fetch } 配置`);
      const routeName = name.trim();
      if (serviceWorkerRoutes.has(routeName)) throw new Error(`重复的 Service Worker 路由：${routeName}`);
      const removeRoute = serviceWorkerBridge.add({
        name: routeName,
        pluginId,
        prefix: spec.prefix,
        fetch: spec.fetch,
        priority: spec.priority,
      });
      let active = true;
      const remove = () => {
        if (!active) return;
        active = false;
        serviceWorkerRoutes.delete(routeName);
        removeRoute();
      };
      serviceWorkerRoutes.set(routeName, remove);
      cleanups.push(remove);
      return remove;
    };
    const defaultLayout = { template: null };
    const place = (html, base, spec) => {
      const content = fragment(html, base);
      const nodes = [...content.childNodes];
      return insertTemplate(root, content, spec) ? nodes : [];
    };
    try {
      await store.init();
      for (const { manifest, url, entry, options } of records.values()) {
        progress(`正在加载插件 ${manifest.id}${manifest.version ? ` v${manifest.version}` : ''}…`);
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
          registerPromptInjector: (name, injector, options = {}) => {
            if (typeof name !== 'string' || !name.trim()) throw new Error('无效的提示词注入器名称');
            if (typeof injector !== 'function') throw new Error(`提示词注入器 ${name} 必须是函数`);
            const rawPosition = options?.position ?? 'bottom';
            const position = ({ top: 'top', prepend: 'top', before: 'top', bottom: 'bottom', append: 'bottom', after: 'bottom' })[rawPosition];
            if (!position) throw new Error(`提示词注入器 ${name} 的 position 必须是 top 或 bottom`);
            return register('promptInjectors', name, { pluginId: manifest.id, position, run: injector });
          },
          registerUserMessageTransformer: (name, transformer) => {
            if (typeof name !== 'string' || !name.trim()) throw new Error('无效的用户消息转换器名称');
            if (typeof transformer !== 'function') throw new Error(`用户消息转换器 ${name} 必须是函数`);
            return register('userMessageTransformers', name, { pluginId: manifest.id, run: transformer });
          },
          registerService: (name, service) => register('services', name, service),
          registerView: (name, mount) => register('views', name, mount),
          registerInterceptor: (name, handlerOrSpec, options) => registerInterceptor(manifest.id, name, handlerOrSpec, options),
          interceptors: listInterceptors,
          registerServiceWorkerRoute: (name, spec) => registerServiceWorkerRoute(manifest.id, name, spec),
          serviceWorker: {
            get supported() { return serviceWorkerBridge.supported; },
            ready: () => serviceWorkerBridge.ready(),
            register: (name, spec) => registerServiceWorkerRoute(manifest.id, name, spec),
          },
          fetch: createFetch(manifest.id),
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
      progress('正在加载界面…');
      const layout = config.layout || defaultLayout;
      const template = layout.template && httpUrl(layout.template, configUrl).href;
      if (template) place(await read(template, 'text'), template);
      if (!Array.isArray(layout.styles || []) || !Array.isArray(layout.inserts || [])) throw new Error('无效的布局样式或插入项');
      for (const path of layout.styles || []) await style(httpUrl(path, configUrl).href);
      for (const insert of layout.inserts || []) {
        const url = httpUrl(insert.template, configUrl).href;
        if (!place(await read(url, 'text'), url, insert).length) throw new Error(`找不到模板插入位置：${insert.selector || insert.slot}`);
      }
      progress('正在初始化界面…');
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
        records, inventory, approved: [...approved], required, agent, dispose, notify,
        runtime: config.runtime, runtimes: registries.runtimes,
        commit: () => {
          this.shell.replaceChildren(root);
          this.shell.removeAttribute('data-starting');
          this.shell.removeAttribute('data-error');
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
