import {
  APP_ROOT, HISTORY_LIMIT, directoryDisplay, normalizeDirectoryValue, normalizeRouteValue, routeDisplay,
} from './utils.js';

export function createBindingStore({ api, store, storageKey, serveBinding }) {
  const bindings = new Map();
  let history = [];
  let lastTarget = '';
  let ui = null;
  let autoBinding = null;
  let autoBindingKey = '';
  let autoBindingError = '';

  const defaultTarget = () => lastTarget || '';

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        bindings: Object.fromEntries([...bindings.values()].filter((binding) => !binding.auto).map((binding) => [binding.route, binding.directory])),
        history,
        lastTarget,
      }));
    } catch { /* localStorage may be unavailable or full */ }
  }

  const rememberUrl = (url, title = '') => {
    if (typeof url !== 'string' || !url) return;
    let entry = history.find((item) => item.url === url);
    if (!entry) {
      entry = { url, title: typeof title === 'string' ? title : '' };
      history.push(entry);
      while (history.length > HISTORY_LIMIT) history.shift();
    } else if (typeof title === 'string' && title) {
      entry.title = title;
    }
    lastTarget = url;
    persist();
    ui?.historyChanged?.();
  };

  function createBinding(relative, directory) {
    const url = new URL(relative, APP_ROOT);
    const binding = {
      route: relative,
      prefixHref: url.href,
      prefixPath: url.pathname,
      directory,
      auto: false,
      unregister: null,
    };
    binding.unregister = api.serviceWorker.register(`frontend-preview:${relative}`, {
      prefix: binding.prefixHref,
      priority: 1000 + relative.length,
      fetch: (request) => serveBinding(binding, request),
    });
    bindings.set(relative, binding);
    return binding;
  }

  const clearAutoBinding = () => {
    if (!autoBinding) return;
    const binding = autoBinding;
    autoBinding = null;
    autoBindingKey = '';
    try { binding.unregister?.(); } catch { /* ignore cleanup errors */ }
    if (bindings.get(binding.route) === binding) bindings.delete(binding.route);
  };

  const syncAutoRoute = () => {
    const settings = api.settings();
    const enabled = Boolean(settings.previewAutoRoute);
    const rawPath = typeof settings.previewAutoRoutePath === 'string' && settings.previewAutoRoutePath.trim()
      ? settings.previewAutoRoutePath.trim() : '__/files';
    const key = enabled ? rawPath : '';
    if (autoBinding && autoBindingKey === key) return;
    clearAutoBinding();
    autoBindingError = '';
    if (!enabled) {
      ui?.bindingsChanged?.();
      return;
    }
    if (!api.serviceWorker.supported) {
      autoBindingError = '需要 HTTPS 或 localhost 才能自动创建 Service Worker 路由';
      ui?.bindingsChanged?.();
      return;
    }
    let relative;
    try {
      relative = normalizeRouteValue(rawPath);
    } catch (error) {
      autoBindingError = error?.message || String(error);
      ui?.bindingsChanged?.();
      return;
    }
    if (bindings.has(relative)) {
      autoBindingError = `路由 ${routeDisplay(relative)} 已被其他预览绑定占用`;
      ui?.bindingsChanged?.();
      return;
    }
    try {
      const binding = createBinding(relative, '');
      binding.auto = true;
      autoBinding = binding;
      autoBindingKey = key;
    } catch (error) {
      autoBindingError = error?.message || String(error);
    }
    ui?.bindingsChanged?.();
  };

  function registerPromptInjector() {
    api.registerPromptInjector('frontend-preview:auto-route-context', async () => {
      const settings = api.settings();
      if (autoBinding) {
        const route = routeDisplay(autoBinding.route);
        const directory = directoryDisplay(autoBinding.directory);
        const href = autoBinding.prefixHref;
        return [
          '[前端预览自动工作区文件路由]',
          '当前状态：已开启。',
          `${route} 映射到工作区根目录 ${directory}，同源绝对地址为 ${href}。`,
          `工作区路径 ${directory}/images/example.png 可通过 ${href}images/example.png 访问。`,
          '要展示工作区图片，可在回答中使用 Markdown 图片语法 ![说明](该绝对URL) 内嵌显示；也可使用 Markdown 链接或调用 preview_open 打开对应工作区路径或路由地址。',
        ].join('\n');
      }
      if (settings.previewAutoRoute) {
        return [
          '[前端预览自动工作区文件路由]',
          '当前状态：设置已开启，但自动路由当前不可用（可能被手动绑定占用、前缀无效，或当前环境不支持 Service Worker）。',
          '不要假定 /workspace 有可用的自动路由；可调用 preview_list 查看当前实际绑定。',
        ].join('\n');
      }
      return [
        '[前端预览自动工作区文件路由]',
        '当前状态：已关闭。不要使用自动工作区文件路由展示或引用工作区文件。',
        '如用户需要展示工作区文件，请让用户开启“自动创建工作区文件路由”，或先调用 preview_list 查看现有手动绑定。',
      ].join('\n');
    }, { position: 'bottom' });
  }

  async function bindRoute(routeInput, directoryInput) {
    if (!api.serviceWorker.supported) throw new Error('当前环境不支持 Service Worker 路由预览（需要 HTTPS 或 localhost）');
    const relative = normalizeRouteValue(routeInput);
    const directory = normalizeDirectoryValue(store, directoryInput);
    try { await store.listDirectory(directory || ''); }
    catch { throw new Error(`预览目录不存在或不是目录：${directoryDisplay(directory)}`); }
    const existing = bindings.get(relative);
    if (existing?.auto) throw new Error(`路由 ${routeDisplay(relative)} 由自动工作区文件路由设置占用，请修改设置或换用其他路由`);
    const previousDirectory = existing?.directory;
    const binding = existing || createBinding(relative, directory);
    binding.directory = directory;
    try {
      await api.serviceWorker.ready();
    } catch (error) {
      if (existing) existing.directory = previousDirectory;
      else {
        binding.unregister?.();
        bindings.delete(relative);
      }
      persist();
      throw error;
    }
    lastTarget = binding.prefixHref;
    persist();
    ui?.bindingsChanged();
    return binding;
  }

  async function unbindRoute(routeInput) {
    const relative = normalizeRouteValue(routeInput);
    const binding = bindings.get(relative);
    if (!binding) throw new Error(`没有绑定预览路由：${routeDisplay(relative)}`);
    if (binding.auto) throw new Error(`路由 ${routeDisplay(relative)} 由自动工作区文件路由设置管理，请在设置中关闭`);
    binding.unregister?.();
    bindings.delete(relative);
    history = history.filter((entry) => !entry.url.startsWith(binding.prefixHref));
    if (lastTarget.startsWith(binding.prefixHref)) lastTarget = '';
    persist();
    if (api.serviceWorker.supported) await api.serviceWorker.ready();
    ui?.bindingRemoved?.(binding.prefixHref);
    ui?.bindingsChanged();
    return binding;
  }

  function restore() {
    const saved = (() => {
      try { return JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch { return null; }
    })();
    if (saved && typeof saved === 'object') {
      if (typeof saved.lastTarget === 'string') lastTarget = saved.lastTarget;
      if (Array.isArray(saved.history)) {
        const seen = new Set();
        history = [];
        for (const item of saved.history) {
          const url = typeof item === 'string' ? item : item?.url;
          if (typeof url !== 'string' || !url || seen.has(url)) continue;
          seen.add(url);
          history.push({ url, title: typeof item === 'object' && typeof item?.title === 'string' ? item.title : '' });
        }
        history = history.slice(-HISTORY_LIMIT);
      }
      if (saved.bindings && typeof saved.bindings === 'object') {
        for (const [storedRoute, storedDirectory] of Object.entries(saved.bindings)) {
          try {
            const relative = normalizeRouteValue(storedRoute);
            const directory = storedDirectory === '' ? '' : normalizeDirectoryValue(store, String(storedDirectory ?? ''));
            createBinding(relative, directory);
          } catch (error) {
            console.warn('[frontend-preview] 忽略无效的已保存绑定：', error?.message || error);
          }
        }
      }
    }
    if (saved?.bindings) persist();
  }

  const autoRouteStatusText = () => autoBindingError
    || (autoBinding ? `已启用：${routeDisplay(autoBinding.route)} → /workspace` : '');

  return {
    bindings,
    get history() { return history; },
    set history(value) { history = value; },
    get lastTarget() { return lastTarget; },
    set lastTarget(value) { lastTarget = value; },
    get ui() { return ui; },
    set ui(value) { ui = value; },
    defaultTarget,
    persist,
    rememberUrl,
    syncAutoRoute,
    registerPromptInjector,
    bindRoute,
    unbindRoute,
    restore,
    autoRouteStatusText,
  };
}
