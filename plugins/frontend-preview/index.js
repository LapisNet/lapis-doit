const APP_ROOT = new URL('../../', import.meta.url);
const STORAGE_PREFIX = 'lapis-doit_preview_v1:';
const HISTORY_LIMIT = 50;
const HISTORY_MIN_ENTRY_CHARS = 5;
const WINDOW_SIZES = new Set(['default', 'phone', 'tablet', 'laptop', 'desktop']);
// Device presets describe the preview content (iframe viewport) size, not the outer window.
const WINDOW_DIMENSIONS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  laptop: { width: 1024, height: 768 },
  desktop: { width: 1280, height: 800 },
};
const DEFAULT_CONTENT_SIZE = { width: 750, height: 550 };
const RESERVED_ROUTES = ['js/', 'plugins/', 'configs/', 'tests/', 'docs/'];
const MIME_TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  xml: 'application/xml; charset=utf-8', svg: 'image/svg+xml', webmanifest: 'application/manifest+json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  ico: 'image/x-icon', bmp: 'image/bmp', wasm: 'application/wasm', pdf: 'application/pdf',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
};

function mimeType(path) {
  const name = path.split('/').pop() || '';
  const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return MIME_TYPES[extension] || 'application/octet-stream';
}

function isMissingFile(error) {
  return ['NotFoundError', 'TypeMismatchError'].includes(error?.name)
    || /not found|not a directory|is a directory|不存在|找不到/i.test(error?.message || '');
}

function directoryDisplay(directory) {
  return directory ? `/workspace/${directory}` : '/workspace';
}

function routeDisplay(relative) {
  try { return `/${decodeURI(relative)}`; } catch { return `/${relative}`; }
}

function formatPreviewLocation(value) {
  try {
    const url = new URL(value, location.href);
    if (url.origin === location.origin && url.pathname.startsWith(APP_ROOT.pathname)) {
      return `/${url.pathname.slice(APP_ROOT.pathname.length)}${url.search}${url.hash}`;
    }
    return url.href;
  } catch {
    return String(value ?? '');
  }
}

function isHashOnlyNavigation(previous, next) {
  try {
    const a = new URL(previous);
    const b = new URL(next);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search && a.hash !== b.hash;
  } catch {
    return false;
  }
}

function normalizeRouteValue(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('route 不能为空');
  const raw = value.trim();
  let url;
  if (/^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//')) {
    try { url = new URL(raw, location.href); }
    catch { throw new Error(`无效的预览路由：${raw}`); }
    if (url.origin !== APP_ROOT.origin) throw new Error('预览路由必须与当前应用同源');
    if (!url.pathname.startsWith(APP_ROOT.pathname)) throw new Error(`预览路由必须位于应用路径 ${APP_ROOT.pathname} 下`);
  } else {
    let path = raw.replace(/^\.\//, '').replace(/^\/+/, '');
    const base = APP_ROOT.pathname.replace(/^\/+/, '');
    if (base && path.startsWith(base)) path = path.slice(base.length);
    url = new URL(path, APP_ROOT);
  }
  if (url.search || url.hash) throw new Error('预览路由前缀不能包含查询或哈希');
  if (url.origin !== APP_ROOT.origin || !url.pathname.startsWith(APP_ROOT.pathname)) {
    throw new Error(`预览路由必须位于应用作用域 ${APP_ROOT.href} 内`);
  }
  let relative = url.pathname.slice(APP_ROOT.pathname.length);
  if (!relative.endsWith('/')) relative += '/';
  let decoded;
  try { decoded = decodeURIComponent(relative); } catch { throw new Error('预览路由包含无效的 URL 编码'); }
  if (!decoded || decoded === '/') throw new Error('不能绑定应用根路径；请使用更具体的路由，例如 __preview/app/');
  if (RESERVED_ROUTES.some((prefix) => decoded.startsWith(prefix)) || ['sw.js/', 'index.html/', 'catalog.json/', 'manager.css/'].includes(decoded)) {
    throw new Error(`预览路由不能占用应用自带资源：${routeDisplay(relative)}`);
  }
  return relative;
}

function normalizeDirectoryValue(store, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('directory 必须是工作区目录路径');
  let raw = value.trim();
  if (['.', '/', '/workspace', '/workspace/'].includes(raw)) return '';
  if (raw.startsWith('/workspace/')) raw = raw.slice('/workspace/'.length);
  else raw = raw.replace(/^\/+/, '');
  try { return store.normalize(raw); }
  catch { throw new Error(`无效的工作区目录：${value}`); }
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function injectBridge(html, bridgeUrl) {
  if (html.includes('data-lapis-doit-preview-bridge')) return html;
  const tag = `<script data-lapis-doit-preview-bridge src="${escapeAttribute(bridgeUrl)}"></script>`;
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (match) => match + tag);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (match) => match + tag);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + tag + html.slice(doctype[0].length);
  return tag + html;
}

export async function activate(api) {
  const { store } = api;
  const storageKey = `${STORAGE_PREFIX}${api.config.workspace.id}`;
  const bridgeUrl = api.asset('./bridge.js');
  const bindings = new Map();
  let history = [];
  let lastTarget = '';
  let ui = null;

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

  let autoBinding = null;
  let autoBindingKey = '';
  let autoBindingError = '';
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

  function headerFor(request, fields = {}) {
    const headers = new Headers(fields);
    headers.set('cache-control', 'no-store');
    if (request.headers.get('origin') === 'null') headers.set('access-control-allow-origin', 'null');
    return headers;
  }

  function plainResponse(request, status, message, fields = {}) {
    const body = request.method === 'HEAD' ? null : `${message}\n`;
    const headers = headerFor(request, { 'content-type': 'text/plain; charset=utf-8', ...fields });
    if (status >= 400) headers.set('x-lapis-preview-error', encodeURIComponent(message));
    return new Response(body, { status, headers });
  }

  async function serveBinding(binding, request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plainResponse(request, 405, '预览路由只支持 GET / HEAD', { allow: 'GET, HEAD' });
    }
    let requestUrl;
    try { requestUrl = new URL(request.url); } catch { return plainResponse(request, 400, '无效的请求地址'); }
    if (!requestUrl.pathname.startsWith(binding.prefixPath)) return plainResponse(request, 404, '未绑定到此预览路由');

    let relative;
    try { relative = decodeURIComponent(requestUrl.pathname.slice(binding.prefixPath.length)); }
    catch { return plainResponse(request, 400, '路径编码无效'); }
    if (relative.includes('\0') || relative.includes('\\')) return plainResponse(request, 400, '无效的预览路径');

    const hadSlash = relative === '' || relative.endsWith('/');
    const segments = relative.split('/').filter(Boolean);
    if (segments.some((segment) => segment === '.' || segment === '..')) return plainResponse(request, 400, '无效的预览路径');
    const hasExtension = !hadSlash && /\.[^./]+$/.test(segments.at(-1) || '');
    if (hadSlash) segments.push('index.html');

    const target = [binding.directory, ...segments].filter(Boolean).join('/');
    let filePath;
    try { filePath = store.normalize(`/workspace/${target}`); }
    catch { return plainResponse(request, 400, '路径必须位于工作区内'); }
    if (!filePath) return plainResponse(request, 400, '无效的预览路径');
    if (binding.directory && filePath !== binding.directory && !filePath.startsWith(`${binding.directory}/`)) {
      return plainResponse(request, 400, '路径超出绑定的目录');
    }

    const candidates = [filePath];
    if (!hadSlash && !hasExtension) candidates.push(`${filePath}/index.html`, `${filePath}.html`);
    const acceptsHtml = (request.headers.get('accept') || '').includes('text/html');
    const indexFallback = store.normalize(`/workspace/${[binding.directory, 'index.html'].filter(Boolean).join('/')}`);
    if (acceptsHtml && !hasExtension && indexFallback && !candidates.includes(indexFallback)) candidates.push(indexFallback);

    let bytes = null;
    let servedPath = '';
    for (const candidate of candidates) {
      try {
        bytes = await store.readBytes(candidate);
        servedPath = candidate;
        break;
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
    }
    if (!bytes) {
      return plainResponse(request, 404, `未找到预览文件：${relative || 'index.html'}\n目录：${directoryDisplay(binding.directory)}`);
    }

    let type = mimeType(servedPath);
    if (type.startsWith('text/html')) {
      const html = new TextDecoder('utf-8').decode(bytes);
      bytes = new TextEncoder().encode(injectBridge(html, bridgeUrl));
    }
    const headers = headerFor(request, { 'content-type': type, 'content-length': String(bytes.byteLength) });
    return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
  }

  function resolvePreviewTarget(value, currentBindings) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('请输入预览路径或 URL');
    const raw = value.trim();
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//');
    let url;
    if (hasScheme) {
      try { url = new URL(raw, location.href); } catch { throw new Error(`无效的预览地址：${raw}`); }
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('预览地址只支持 http:// 或 https://');
    } else {
      let path = raw.replace(/^\.\//, '').replace(/^\/+/, '');
      const base = APP_ROOT.pathname.replace(/^\/+/, '');
      if (base && path.startsWith(base)) path = path.slice(base.length);
      url = new URL(path, APP_ROOT);
    }

    const candidates = [...currentBindings.values()].sort((a, b) => b.route.length - a.route.length);
    const bound = hasScheme
      ? candidates.find((binding) => url.origin === APP_ROOT.origin && url.href.startsWith(binding.prefixHref))
      : candidates.find((binding) => url.href.startsWith(binding.prefixHref));
    if (bound) return { url: url.href, kind: 'bound', binding: bound };
    if (hasScheme) return { url: url.href, kind: 'direct' };

    let relativePath = url.pathname.slice(APP_ROOT.pathname.length);
    try { relativePath = decodeURIComponent(relativePath); } catch { /* keep encoded */ }
    if (relativePath.startsWith('workspace/')) relativePath = relativePath.slice('workspace/'.length);
    const clean = relativePath.replace(/\/+$/, '');
    const matchedDirectory = candidates
      .filter((binding) => binding.directory === '' || clean === binding.directory || clean.startsWith(`${binding.directory}/`))
      .sort((a, b) => b.directory.length - a.directory.length)[0];
    if (!matchedDirectory) {
      const available = [...currentBindings.values()].map((binding) => `${routeDisplay(binding.route)} → ${directoryDisplay(binding.directory)}`).join('；') || '无';
      throw new Error(`没有匹配的预览绑定：${raw}。先让助手用 preview_bind 绑定目录，或输入已绑定的路由/完整 URL。当前绑定：${available}`);
    }
    const remainder = matchedDirectory.directory === '' ? clean : (clean === matchedDirectory.directory ? '' : clean.slice(matchedDirectory.directory.length + 1));
    const suffix = relativePath.endsWith('/') && remainder ? '/' : '';
    const encoded = remainder ? remainder.split('/').map(encodeURIComponent).join('/') + suffix : '';
    const target = new URL(encoded + url.search + url.hash, matchedDirectory.prefixHref);
    return { url: target.href, kind: 'bound', binding: matchedDirectory };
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
  syncAutoRoute();

  await api.addStyle('./styles.css');
  await api.addTemplate({
    slot: 'header',
    html: '<button type="button" class="icon-btn frontend-preview-toggle" data-fp-toggle aria-expanded="false" aria-pressed="false">◫ 预览</button>',
  });
  await api.addTemplate({
    slot: 'settings',
    html: `<fieldset>
      <legend>前端预览</legend>
      <label class="checkbox-row"><input type="checkbox" data-fp-auto-route>自动创建工作区文件路由</label>
      <label>自动路由前缀
        <input type="text" data-fp-auto-route-path placeholder="__/files" spellcheck="false">
      </label>
      <span role="status" data-fp-auto-route-status></span>
    </fieldset>`,
  });
  await api.addTemplate({ path: './panel.html', selector: '#transcript', position: 'after' });
  api.registerCommand('/preview', '打开页面预览：/preview [路径或 URL]', async (args) => {
    if (!ui) throw new Error('预览界面尚未挂载');
    return ui.openFromCommand(args.join(' ').trim());
  });

  const registerTool = (definition) => api.registerTool(definition);
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_bind',
      description: 'Bind a same-origin URL path prefix (route) to a workspace directory for the built-in frontend preview. Files under that directory are served through the route with index.html and SPA fallback. Example: route "/__preview/app/" with directory "/workspace/dist". Returns the preview URL. Requires HTTPS or localhost.',
      parameters: { type: 'object', required: ['route', 'directory'], properties: {
        route: { type: 'string', description: 'URL path prefix under the app root, e.g. "/__preview/app/" (a trailing slash is added if missing).' },
        directory: { type: 'string', description: 'Workspace directory path, e.g. "/workspace/dist" or "dist".' },
      } },
    } },
    summary: (args) => `${args?.route || '?'} → ${args?.directory || '?'}`,
    async run(args) {
      const binding = await bindRoute(args.route, args.directory);
      return `Bound ${routeDisplay(binding.route)} -> ${directoryDisplay(binding.directory)}.\nPreview URL: ${binding.prefixHref}\nUse preview_open to show it; route paths and workspace paths are accepted by preview_open.`;
    },
  });
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_unbind',
      description: 'Remove a frontend preview route binding created by preview_bind.',
      parameters: { type: 'object', required: ['route'], properties: {
        route: { type: 'string', description: 'The bound preview route path, e.g. "/__preview/app/".' },
      } },
    } },
    summary: (args) => String(args?.route || ''),
    async run(args) {
      const binding = await unbindRoute(args.route);
      return `Unbound ${routeDisplay(binding.route)} (was ${directoryDisplay(binding.directory)}).`;
    },
  });
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_list',
      description: 'List current frontend preview route bindings and the last preview target.',
      parameters: { type: 'object', properties: {} },
    } },
    summary: () => '预览绑定',
    async run() {
      if (!bindings.size) return `No preview routes are bound.\nLast target: ${lastTarget || '(none)'}`;
      return `Preview routes:\n${[...bindings.values()].map((binding) => `${routeDisplay(binding.route)} -> ${directoryDisplay(binding.directory)}`).join('\n')}\nLast target: ${lastTarget || '(none)'}`;
    },
  });
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_open',
      description: 'Open the page preview panel or navigate it to a workspace path, a bound preview route path, or an http(s) URL. Waits for the page to load. Use this before preview_eval or preview_screenshot.',
      parameters: { type: 'object', properties: {
        target: { type: 'string', description: 'Optional app/workspace path or http(s) URL, e.g. "/__preview/app/index.html", "dist/index.html", or "https://example.com". Omit to open the last target.' },
      } },
    } },
    summary: (args) => String(args?.target || '当前预览'),
    async run(args) {
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.openPreview(args.target);
    },
  });
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_eval',
      description: 'Execute JavaScript inside the currently open, bound preview iframe. The code is a function body or expression; top-level await works, use return value for a JSON-serializable result, and console.log output is captured. Use it to inspect the preview DOM or click its controls. Use preview_open first if needed.',
      parameters: { type: 'object', required: ['code'], properties: {
        code: { type: 'string', description: 'JavaScript function body or expression to run in the preview iframe.' },
      } },
    } },
    approval: true,
    summary: (args) => String(args?.code || '').replace(/\s+/g, ' ').slice(0, 70),
    async run(args) {
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.evaluate(args.code);
    },
  });
  registerTool({
    schema: { type: 'function', function: {
      name: 'preview_screenshot',
      description: 'Capture a PNG screenshot of the currently open, bound preview HTML page and return it as an image so you can visually inspect rendered layout and styles. Optional selector limits the capture to a CSS element. Optional path saves the PNG into the workspace file system (parent directories are created; existing files are overwritten). Call preview_open first if needed; external URLs and non-HTML files are not supported.',
      parameters: { type: 'object', properties: {
        selector: { type: 'string', description: 'Optional CSS selector inside the preview document; omit for the full page.' },
        path: { type: 'string', description: 'Optional workspace file path for saving the PNG, e.g. "screenshots/home.png" or "/workspace/screenshots/home.png". Omit to return the image without saving it.' },
      } },
    } },
    summary: (args) => args?.selector ? `截屏 ${args.selector}` : '预览截屏',
    async run(args) {
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.screenshot(args.selector, args.path);
    },
  });

  api.afterMount(async (root) => {
    const $ = (selector) => root.querySelector(selector);
    const panel = $('.frontend-preview');
    const toggle = $('[data-fp-toggle]');
    const chat = $('.transcript');
    const composer = $('.composer-dock');
    const status = $('[data-fp-status]');
    const bindingsHint = $('[data-fp-bindings]');
    const empty = $('[data-fp-empty]');
    const errorPane = $('[data-fp-error]');
    const errorReason = $('[data-fp-error-reason]');
    const stage = $('[data-fp-stage]');
    const form = $('[data-fp-form]');
    const address = $('[data-fp-address]');
    const modeButton = $('[data-fp-mode]');
    const sizeSelect = $('[data-fp-size]');
    const menuToggle = $('[data-fp-menu-toggle]');
    const menuPopover = $('[data-fp-menu-popover]');
    const floatMenu = $('[data-fp-float-menu]');
    const menuSizeSelect = $('[data-fp-menu-size]');
    const menuModeButton = $('[data-fp-menu-mode]');
    const menuCloseButton = $('[data-fp-menu-close]');
    const tasks = $('[data-fp-tasks]');
    const taskList = $('[data-fp-task-list]');
    const taskDetail = $('[data-fp-task-detail]');
    const autoRouteToggle = $('[data-fp-auto-route]');
    const autoRoutePath = $('[data-fp-auto-route-path]');
    const autoRouteStatus = $('[data-fp-auto-route-status]');
    const header = panel?.querySelector('header');
    if (!panel || !toggle || !chat || !composer || !status || !empty || !errorPane || !errorReason || !stage || !form || !address || !modeButton || !sizeSelect || !header || !tasks || !taskList || !taskDetail) return;

    const on = (target, name, handler) => target?.addEventListener(name, handler, { signal: api.signal });
    const frame = document.createElement('iframe');
    frame.className = 'frontend-preview-frame';
    frame.title = '页面预览';
    frame.hidden = true;
    stage.append(frame);

    let current = null;
    let bridgeReady = false;
    let requestSequence = 0;
    let navigationChain = Promise.resolve();
    let drag = null;
    let position = null;
    let notice = '';
    let noticeError = false;
    let errorState = '';
    const pending = new Map();
    const loadWaiters = [];
    const bridgeWaiters = new Set();

    const previewFloating = () => Boolean(api.settings().previewFloating);
    const windowSize = () => {
      const value = api.settings().previewWindowSize;
      return WINDOW_SIZES.has(value) ? value : 'default';
    };
    // Measure the natural chrome height at the 100% outer width, then use the rest of the 480×384
    // frame for the iframe so that the outer window keeps height = 80% of width at 100%.
    const syncAutoRouteSetting = () => {
      const settings = api.settings();
      if (autoRouteToggle) autoRouteToggle.checked = Boolean(settings.previewAutoRoute);
      if (autoRoutePath) {
        const value = typeof settings.previewAutoRoutePath === 'string' && settings.previewAutoRoutePath.trim()
          ? settings.previewAutoRoutePath.trim() : '__/files';
        if (document.activeElement !== autoRoutePath) autoRoutePath.value = value;
        autoRoutePath.disabled = !settings.previewAutoRoute;
      }
      if (autoRouteStatus) autoRouteStatus.textContent = autoBindingError || (autoBinding ? `已启用：${routeDisplay(autoBinding.route)} → /workspace` : '');
    };
    const docked = () => !previewFloating();
    const setAddress = (url) => {
      if (document.activeElement !== address) address.value = formatPreviewLocation(url);
    };
    const refreshStatus = () => {
      const fallback = current?.url
        ? (current.title || (current.kind === 'bound' ? '已载入预览' : '已载入页面'))
        : (bindings.size ? `已绑定 ${bindings.size} 个路由` : '尚未绑定路由');
      status.textContent = notice || fallback;
      status.dataset.error = String(Boolean(notice && noticeError));
    };
    const say = (message, error = false) => { notice = message || ''; noticeError = error; refreshStatus(); };
    const refreshBindingsHint = () => {
      if (!bindingsHint) return;
      bindingsHint.textContent = bindings.size
        ? `已绑定：${[...bindings.values()].map((binding) => `${routeDisplay(binding.route)} → ${directoryDisplay(binding.directory)}`).join('；')}`
        : '还没有绑定预览路由。';
      refreshStatus();
    };
    const renderHistoryTasks = ({ fit = true } = {}) => {
      const activeUrl = current?.url || lastTarget;
      tasks.hidden = history.length === 0;
      taskList.replaceChildren(...history.map((entry) => {
        const url = entry.url;
        const item = document.createElement('div');
        item.className = 'frontend-preview-task';
        if (url === activeUrl) item.dataset.active = 'true';
        const main = document.createElement('button');
        main.type = 'button';
        main.className = 'frontend-preview-task-main';
        const label = document.createElement('span');
        label.className = 'frontend-preview-task-label';
        label.textContent = formatPreviewLocation(url);
        main.append(label);
        main.title = entry.title ? `${entry.title} — ${url}` : url;
        main.setAttribute('aria-label', `切换到 ${formatPreviewLocation(url)}`);
        main.addEventListener('click', () => {
          if (current?.url === url && !errorState) return;
          void queueNavigate(url).catch(() => {});
        });
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'frontend-preview-task-close';
        close.textContent = '×';
        close.title = '关闭此记录';
        close.setAttribute('aria-label', `关闭 ${formatPreviewLocation(url)}`);
        close.addEventListener('click', (event) => {
          event.stopPropagation();
          void closeHistoryEntry(url).catch(() => {});
        });
        item.append(main, close);
        return item;
      }));
      taskDetail.replaceChildren();
      const activeEntry = history.find((entry) => entry.url === activeUrl);
      if (!activeEntry) {
        taskDetail.hidden = true;
      } else {
        taskDetail.hidden = false;
        if (activeEntry.title) {
          const title = document.createElement('span');
          title.className = 'frontend-preview-task-detail-title';
          title.textContent = activeEntry.title;
          taskDetail.append(title, document.createTextNode(' — '));
        }
        const url = document.createElement('span');
        url.className = 'frontend-preview-task-detail-url';
        url.textContent = activeEntry.url;
        taskDetail.append(url);
      }
      if (fit) fitHistoryTasks();
    };

    const historyEntryMinWidth = (main) => {
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${HISTORY_MIN_ENTRY_CHARS}ch;`;
      main.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    };

    const fitHistoryTasks = () => {
      if (!panel.open || tasks.hidden || !history.length || taskList.clientWidth <= 0) return;
      const firstMain = taskList.querySelector('.frontend-preview-task-main');
      if (!firstMain) return;
      const minWidth = historyEntryMinWidth(firstMain);
      if (!(minWidth > 0)) return;
      let removed = false;
      while (history.length) {
        let width = Infinity;
        for (const main of taskList.querySelectorAll('.frontend-preview-task-main')) {
          width = Math.min(width, main.getBoundingClientRect().width);
        }
        if (!(width <= minWidth) && taskList.scrollWidth <= taskList.clientWidth + 1) break;
        history.shift();
        removed = true;
        taskList.querySelector('.frontend-preview-task')?.remove();
      }
      if (removed) {
        persist();
        // Re-render without re-entering the width-pruning loop. If pruning
        // removed the final entry, the history bar may have disappeared and a
        // floating default window must be measured again.
        renderHistoryTasks({ fit: false });
        if (panel.open && !docked()) layout();
      }
    };

    const settleBridgeWaiters = (value) => {
      for (const waiter of [...bridgeWaiters]) {
        clearTimeout(waiter.timer);
        bridgeWaiters.delete(waiter);
        waiter.resolve(value);
      }
    };
    const waitForBridge = (timeout = 5000) => {
      if (bridgeReady) return Promise.resolve(true);
      return new Promise((resolve) => {
        const waiter = { resolve };
        waiter.timer = setTimeout(() => { bridgeWaiters.delete(waiter); resolve(false); }, timeout);
        bridgeWaiters.add(waiter);
      });
    };
    const rejectPending = (message) => {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(new Error(message));
      }
    };
    const hideError = () => {
      errorState = '';
      errorPane.hidden = true;
      errorReason.hidden = true;
      errorReason.textContent = '';
    };
    const showError = (reason = '') => {
      rejectPending('预览加载失败');
      settleBridgeWaiters(false);
      bridgeReady = false;
      errorState = String(reason || '').trim();
      frame.hidden = true;
      frame.dataset.navigated = '';
      try { frame.src = 'about:blank'; } catch { /* ignore */ }
      empty.hidden = true;
      errorPane.hidden = false;
      errorReason.textContent = errorState;
      errorReason.hidden = !errorState;
    };
    const nextFrameLoad = (timeout = 30000) => new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      entry.timer = setTimeout(() => {
        const index = loadWaiters.indexOf(entry);
        if (index >= 0) loadWaiters.splice(index, 1);
        reject(new Error('预览页面载入超时'));
      }, timeout);
      loadWaiters.push(entry);
    });
    on(frame, 'load', () => {
      for (const entry of loadWaiters.splice(0)) {
        clearTimeout(entry.timer);
        entry.resolve();
      }
    });

    const requestFrame = (action, payload = {}, timeout = 20000) => new Promise((resolve, reject) => {
      if (!frame.contentWindow) { reject(new Error('预览页面尚未载入')); return; }
      const id = ++requestSequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('预览页面响应超时'));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      try {
        frame.contentWindow.postMessage({ __lapisPreview: true, kind: 'request', id, action, ...payload }, '*');
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });

    on(window, 'message', (event) => {
      if (!frame.contentWindow || event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.__lapisPreview !== true) return;
      if (data.kind === 'ready') {
        bridgeReady = true;
        current = current || { url: data.url, kind: 'bound', title: '' };
        current.url = data.url || current.url;
        current.kind = 'bound';
        current.title = data.title || '';
        setAddress(current.url);
        rememberUrl(current.url, data.title || '');
        settleBridgeWaiters(true);
      } else if (data.kind === 'location') {
        if (current) {
          current.url = data.url || current.url;
          current.kind = 'bound';
          current.title = data.title || current.title;
          setAddress(current.url);
          rememberUrl(current.url, data.title || '');
        }
      } else if (data.kind === 'unloading') {
        bridgeReady = false;
        rejectPending('预览页面已导航');
      } else if (data.kind === 'response') {
        const entry = pending.get(data.id);
        if (!entry) return;
        pending.delete(data.id);
        clearTimeout(entry.timer);
        entry.resolve(data);
      }
    });

    const layout = () => {
      const full = docked();
      const active = panel.open && full;
      if (active) api.notify('base-ui:panel', 'preview');
      if (panel.dataset.windowSize !== windowSize()) panel.dataset.windowSize = windowSize();
      if (sizeSelect.value !== windowSize()) sizeSelect.value = windowSize();
      panel.classList.toggle('is-docked', full);
      panel.classList.remove('show-title', 'show-history');
      // Keep one history list: docked mode shows it as the tab's bottom bar,
      // while floating mode nests the same list in the menu popover.
      if (full) panel.append(tasks);
      else menuPopover?.append(tasks);
      if (menuPopover && !menuPopover.hidden) placeMenuPopover();
      chat.classList.toggle('frontend-preview-hidden', active);
      composer.classList.toggle('frontend-preview-hidden', active);
      if (full) {
        panel.style.removeProperty('inset');
        panel.style.removeProperty('margin');
        panel.style.removeProperty('--fp-content-width');
        panel.style.removeProperty('--fp-content-height');
        panel.style.removeProperty('--fp-frame-width');
        panel.style.removeProperty('--fp-frame-height');
        panel.style.removeProperty('--fp-frame-scale');
      } else {
        const dimensions = windowSize() === 'default' ? DEFAULT_CONTENT_SIZE : WINDOW_DIMENSIONS[windowSize()];
        panel.style.setProperty('--fp-content-width', `${dimensions.width}px`);
        panel.style.setProperty('--fp-content-height', `${dimensions.height}px`);
        if (panel.open) {
          const widthScale = Math.min(1, Math.max(0.05, (window.innerWidth - 24) / dimensions.width));
          const getChromeHeight = () => form.offsetHeight;
          let chromeHeight = getChromeHeight();
          let scale = Math.min(widthScale, Math.max(0.05, (window.innerHeight - chromeHeight - 24) / dimensions.height));
          // Narrower scaling can wrap the header controls, which increases chrome height.
          // Re-measure a couple of times so the final iframe still fits below that chrome.
          for (let pass = 0; pass < 3; pass++) {
            panel.style.setProperty('--fp-content-width', `${dimensions.width * scale}px`);
            panel.style.setProperty('--fp-content-height', `${dimensions.height * scale}px`);
            panel.style.setProperty('--fp-chrome-height', `${getChromeHeight()}px`);
            const nextChromeHeight = getChromeHeight();
            const nextScale = Math.min(widthScale, Math.max(0.05, (window.innerHeight - nextChromeHeight - 24) / dimensions.height));
            if (Math.abs(nextScale - scale) < 0.005) break;
            chromeHeight = nextChromeHeight;
            scale = nextScale;
          }
          panel.style.setProperty('--fp-chrome-height', `${getChromeHeight()}px`);
          panel.style.setProperty('--fp-frame-width', `${dimensions.width}px`);
          panel.style.setProperty('--fp-frame-height', `${dimensions.height}px`);
          panel.style.setProperty('--fp-frame-scale', String(scale));
          panel.style.setProperty('--fp-content-width', `${dimensions.width * scale}px`);
          panel.style.setProperty('--fp-content-height', `${dimensions.height * scale}px`);
          if (position) place(position.left, position.top);
          else {
            // Center the responsive outer window; the iframe keeps its preset viewport and is scaled as a whole.
            const width = panel.offsetWidth;
            const height = panel.offsetHeight;
            const left = width <= window.innerWidth ? (window.innerWidth - width) / 2 : 0;
            const top = height <= window.innerHeight ? (window.innerHeight - height) / 2 : 0;
            place(left, top, { remember: false });
          }
        }
      }
      modeButton.textContent = full ? '小窗' : '标签页';
      if (menuModeButton) menuModeButton.textContent = full ? '切换为浮窗' : '切换标签页';
      if (menuSizeSelect && menuSizeSelect.value !== windowSize()) menuSizeSelect.value = windowSize();
      toggle.setAttribute('aria-expanded', String(panel.open));
      toggle.setAttribute('aria-pressed', String(panel.open));
      toggle.textContent = active ? (chat.querySelector('.tool-approval') ? '返回聊天 · 待确认' : '返回聊天') : '◫ 预览';
      fitHistoryTasks();
    };

    // Keep the window inside the viewport when it fits; when it is larger than the
    // viewport, allow panning across the full range so every edge is reachable.
    const clampWindowPosition = (value, size, viewport) => {
      const max = viewport - size;
      if (max >= 0) return Math.max(0, Math.min(value, max));
      return Math.max(max, Math.min(value, 0));
    };
    const placeMenuPopover = () => {
      if (!menuToggle || !menuPopover) return;
      const anchor = menuToggle.getBoundingClientRect();
      const gap = 6;
      const popoverWidth = menuPopover.getBoundingClientRect().width || Math.min(250, window.innerWidth - 64);
      const popoverHeight = menuPopover.getBoundingClientRect().height;
      let left = anchor.right + gap;
      if (left + popoverWidth > window.innerWidth - 8) left = anchor.left - popoverWidth - gap;
      left = Math.max(8, Math.min(left, window.innerWidth - popoverWidth - 8));
      const top = Math.max(8, Math.min(anchor.top, window.innerHeight - popoverHeight - 8));
      Object.assign(menuPopover.style, { left: `${left}px`, top: `${top}px` });
    };
    const place = (x, y, { remember = true } = {}) => {
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = clampWindowPosition(x, width, window.innerWidth);
      const top = clampWindowPosition(y, height, window.innerHeight);
      if (remember) position = { left, top };
      Object.assign(panel.style, { margin: '0', inset: `${top}px auto auto ${left}px` });
    };
    const dragZone = (target) => {
      if (!(target instanceof Element)) return null;
      if (target.closest('button, input, textarea, select, a, [contenteditable="true"]')) return null;
      if (target.closest('[data-fp-form]')) return target.closest('[data-fp-form]');
      return target.closest('.frontend-preview-head, .frontend-preview-tasks');
    };
    on(panel, 'pointerdown', (event) => {
      if (docked() || !event.isPrimary || event.button !== 0) return;
      const handle = dragZone(event.target);
      if (!handle) return;
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      handle.setPointerCapture(event.pointerId);
    });
    on(panel, 'pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      place(event.clientX - drag.x, event.clientY - drag.y);
    });
    const finishDrag = (event) => {
      if (!drag || (event?.pointerId !== undefined && event.pointerId !== drag.id)) return;
      drag = null;
      // If released where neither the title bar nor the bottom history bar is reachable, snap to the nearer one.
      const height = panel.offsetHeight;
      if (!position || height <= window.innerHeight) return;
      const headerBottom = header.getBoundingClientRect().bottom;
      const tasksReachable = !tasks.hidden && tasks.getBoundingClientRect().top <= window.innerHeight - 32;
      if (headerBottom >= 32 || tasksReachable) return;
      const topTarget = 0;
      const bottomTarget = window.innerHeight - height;
      const useBottom = !tasks.hidden && Math.abs(position.top - bottomTarget) < Math.abs(position.top - topTarget);
      place(position.left, useBottom ? bottomTarget : topTarget);
    };
    on(window, 'pointerup', finishDrag);
    on(window, 'pointercancel', finishDrag);
    on(panel, 'lostpointercapture', (event) => { if (drag?.id === event.pointerId) finishDrag(event); });
    on(window, 'resize', () => {
      if (!docked()) layout();
    });

    const showPanel = ({ load = true } = {}) => {
      if (!panel.open) panel.show();
      refreshBindingsHint();
      renderHistoryTasks();
      layout();
      if (load && !current?.url) {
        const target = defaultTarget();
        if (target) void queueNavigate(target).catch(() => {});
      }
    };
    const closePanel = () => {
      if (!panel.open) return;
      if (menuPopover) {
        menuPopover.hidden = true;
        menuToggle?.setAttribute('aria-expanded', 'false');
        floatMenu?.append(menuPopover);
      }
      panel.close();
      notice = '';
      noticeError = false;
      refreshStatus();
      layout();
      chat.querySelector('.tool-approval')?.scrollIntoView({ block: 'nearest' });
    };

    const probePreviewTarget = async (resolved) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const sameOrigin = new URL(resolved.url).origin === location.origin;
        if (resolved.kind === 'bound' || sameOrigin) {
          let response;
          try {
            response = await fetch(resolved.url, {
              method: 'HEAD', headers: { accept: 'text/html' }, cache: 'no-store', signal: controller.signal,
            });
          } catch (error) {
            throw new Error(controller.signal.aborted ? '请求超时' : `无法请求该地址：${error?.message || error}`);
          }
          if (!response.ok) {
            let detail = '';
            const encoded = response.headers.get('x-lapis-preview-error');
            if (encoded) {
              try { detail = decodeURIComponent(encoded); } catch { detail = encoded; }
            }
            throw new Error(detail || `HTTP ${response.status} ${response.statusText}`.trim());
          }
          return;
        }
        try {
          await fetch(resolved.url, {
            method: 'HEAD', mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: controller.signal,
          });
        } catch (error) {
          throw new Error(controller.signal.aborted ? '请求超时' : `无法访问该站点：${error?.message || error}`);
        }
      } finally {
        clearTimeout(timer);
      }
    };

    async function doNavigate(target, { quiet = false } = {}) {
      let resolved;
      try {
        hideError();
        resolved = resolvePreviewTarget(target, bindings);
        if (resolved.kind === 'bound' && !api.serviceWorker.supported) {
          throw new Error('当前环境不支持 Service Worker 路由预览（需要 HTTPS 或 localhost）');
        }
        if (!quiet) say('正在载入…');
        if (resolved.kind === 'bound') await api.serviceWorker.ready();
        const previousUrl = current?.url;
        if (previousUrl && current?.kind === 'bound' && bridgeReady && isHashOnlyNavigation(previousUrl, resolved.url)) {
          current.url = resolved.url;
          address.value = formatPreviewLocation(resolved.url);
          rememberUrl(resolved.url);
          notice = '';
          noticeError = false;
          refreshStatus();
          try { frame.contentWindow.location.hash = new URL(resolved.url).hash; }
          catch { frame.src = resolved.url; }
          return { ...resolved, bridgeReady: true, title: current.title || '' };
        }
        rejectPending('预览页面已导航');
        settleBridgeWaiters(false);
        bridgeReady = false;
        current = { url: resolved.url, kind: resolved.kind, title: '' };
        address.value = formatPreviewLocation(resolved.url);
        rememberUrl(resolved.url);
        await probePreviewTarget(resolved);
        const load = nextFrameLoad();
        frame.hidden = false;
        empty.hidden = true;
        if (previousUrl === resolved.url && frame.dataset.navigated === '1') {
          try { frame.contentWindow.location.reload(); }
          catch { frame.contentWindow.location.href = resolved.url; }
        } else {
          frame.dataset.navigated = '1';
          frame.src = resolved.url;
        }
        await load;
        if (resolved.kind === 'bound') {
          const ready = await waitForBridge();
          if (!ready) {
            say('已载入页面，但未检测到预览 bridge（可能不是 HTML 页面）');
            return { ...resolved, bridgeReady: false, title: current?.title || '' };
          }
        }
        notice = '';
        noticeError = false;
        refreshStatus();
        return { ...resolved, bridgeReady: resolved.kind === 'bound' && bridgeReady, title: current?.title || '' };
      } catch (error) {
        say(error?.message || String(error), true);
        showError(error?.message || String(error));
        throw error;
      }
    }

    const queueNavigate = (target) => {
      const run = navigationChain.then(() => doNavigate(target));
      navigationChain = run.catch(() => {});
      return run;
    };

    const ensureBridgePage = async () => {
      if (errorState) throw new Error(errorState);
      if (!current?.url) {
        const target = defaultTarget();
        if (!target) throw new Error('预览还没有打开。请先调用 preview_bind 绑定路由，再用 preview_open 打开页面。');
        await queueNavigate(target);
      }
      if (current?.kind !== 'bound') {
        throw new Error('当前预览不是由预览绑定托管的 HTML 页面，无法执行脚本或截图。请用 preview_open 打开绑定路由下的页面。');
      }
      if (!bridgeReady) {
        const ready = await waitForBridge();
        if (!ready) throw new Error('预览页面尚未就绪（或不是可注入 bridge 的 HTML 页面）。请等待页面加载后重试。');
      }
      return current;
    };

    const openPreview = async (target) => {
      if (typeof target === 'string' && target.trim()) {
        const value = target.trim();
        if (!panel.open) { panel.show(); refreshBindingsHint(); renderHistoryTasks(); layout(); }
        const info = await queueNavigate(value);
        return `Opened ${formatPreviewLocation(info.url)}${info.title ? ` — ${info.title}` : ''}${info.bridgeReady ? '' : '\n提示：该页面没有预览 bridge，只能显示，无法使用 preview_eval 或 preview_screenshot。'}`;
      }
      if (!panel.open) showPanel({ load: false });
      if (!current?.url || errorState) {
        const value = defaultTarget();
        if (!value) throw new Error('没有可打开的预览目标。先用 preview_bind 绑定路由，或向 preview_open 提供路径或 URL。');
        const info = await queueNavigate(value);
        return `Opened ${formatPreviewLocation(info.url)}${info.title ? ` — ${info.title}` : ''}`;
      }
      return `Preview is already open at ${formatPreviewLocation(current.url)}${current.title ? ` — ${current.title}` : ''}.`;
    };

    const evaluate = async (code) => {
      if (typeof code !== 'string' || !code.trim()) throw new Error('code 不能为空');
      await ensureBridgePage();
      const response = await requestFrame('eval', { code });
      const logs = response.logs ? `${response.logs}\n` : '';
      if (!response.ok) throw new Error(`${response.error || '预览脚本执行失败'}${response.logs ? `\n${response.logs}` : ''}`);
      return `${logs}${response.value ?? ''}`.trimEnd() || '(undefined)';
    };

    const screenshot = async (selector, savePath) => {
      let targetPath = '';
      if (savePath !== undefined && savePath !== null && typeof savePath !== 'string') throw new Error('path 必须是工作区文件路径字符串');
      if (typeof savePath === 'string' && savePath.trim()) {
        try { targetPath = store.normalize(savePath.trim()); }
        catch (error) { throw new Error(`无效的截图保存路径：${error?.message || error}`); }
        if (!targetPath) throw new Error('截图保存路径必须指向工作区内的文件');
      }
      await ensureBridgePage();
      const value = typeof selector === 'string' && selector.trim() ? selector.trim() : undefined;
      const response = await requestFrame('screenshot', { selector: value }, 90000);
      if (!response.ok) throw new Error(response.error || '预览截屏失败');
      const match = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i.exec(response.dataUrl || '');
      if (!match) throw new Error('预览截屏返回了无效的图片');
      if (targetPath) {
        try {
          const binary = atob(match[2]);
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
          await store.writeBytes(targetPath, bytes);
        } catch (error) {
          throw new Error(`无法保存预览截图到 /workspace/${targetPath}：${error?.message || error}`);
        }
      }
      const caption = `Screenshot of ${formatPreviewLocation(current.url)}${value ? ` (${value})` : ''} — ${response.width}×${response.height}px.${targetPath ? `\nSaved to /workspace/${targetPath}.` : ''}`;
      return { content: [
        { type: 'text', text: caption },
        { type: 'image', mediaType: match[1], data: match[2], name: targetPath ? targetPath.split('/').pop() : 'preview-screenshot.png' },
      ] };
    };

    const clearPreview = () => {
      rejectPending('预览已关闭');
      settleBridgeWaiters(false);
      bridgeReady = false;
      hideError();
      current = null;
      frame.dataset.navigated = '';
      frame.hidden = true;
      try { frame.src = 'about:blank'; } catch { /* ignore */ }
      empty.hidden = false;
      address.value = '';
      notice = '';
      noticeError = false;
      lastTarget = '';
      persist();
      renderHistoryTasks();
      refreshStatus();
      // The history bar is part of the floating window chrome. Re-measure the
      // default viewport after it disappears so the 480×384 frame does not
      // retain the height that was computed while the bar was visible.
      if (panel.open && !docked()) layout();
    };

    async function closeHistoryEntry(url) {
      const index = history.findIndex((entry) => entry.url === url);
      if (index < 0) return;
      const active = (current?.url || lastTarget) === url;
      history.splice(index, 1);
      if (!active) {
        persist();
        renderHistoryTasks();
        return;
      }
      const next = history[index]?.url || history[index - 1]?.url || '';
      if (next) await queueNavigate(next);
      else clearPreview();
    }

    ui = {
      openPreview,
      async openFromCommand(target) {
        if (!target) return openPreview();
        return openPreview(target);
      },
      evaluate,
      screenshot,
      historyChanged() {
        renderHistoryTasks();
        refreshStatus();
        // Adding the first history entry changes the chrome height. Re-run the
        // floating layout so the default preset keeps its fixed outer frame.
        if (panel.open && !docked()) layout();
      },
      bindingRemoved(prefix) {
        renderHistoryTasks();
        if (current?.url?.startsWith(prefix)) clearPreview();
        refreshStatus();
      },
      bindingsChanged() {
        refreshBindingsHint();
        syncAutoRouteSetting();
        renderHistoryTasks();
        refreshStatus();
      },
    };

    on(toggle, 'click', () => { if (panel.open) closePanel(); else showPanel(); });
    on($('[data-fp-close]'), 'click', closePanel);
    on(menuToggle, 'click', () => {
      if (!menuPopover) return;
      menuPopover.hidden = !menuPopover.hidden;
      menuToggle.setAttribute('aria-expanded', String(!menuPopover.hidden));
      if (!menuPopover.hidden) {
        document.body.append(menuPopover);
        placeMenuPopover();
      } else {
        floatMenu?.append(menuPopover);
      }
    });
    on(menuSizeSelect, 'change', () => {
      const value = WINDOW_SIZES.has(menuSizeSelect.value) ? menuSizeSelect.value : 'default';
      api.updateSettings({ previewWindowSize: value });
      layout();
    });
    on(menuModeButton, 'click', () => {
      api.updateSettings({ previewFloating: docked() });
      if (menuPopover) {
        menuPopover.hidden = true;
        floatMenu?.append(menuPopover);
      }
      layout();
    });
    on(menuCloseButton, 'click', closePanel);
    on(modeButton, 'click', () => {
      api.updateSettings({ previewFloating: docked() });
      layout();
    });
    on(sizeSelect, 'change', () => {
      const value = WINDOW_SIZES.has(sizeSelect.value) ? sizeSelect.value : 'default';
      api.updateSettings({ previewWindowSize: value });
      layout();
    });
    // The percentage readout follows the slider live; the window is resized only when the drag finishes.
    on($('[data-fp-reload]'), 'click', () => {
      if (!current?.url) { say('还没有可刷新的预览页面'); return; }
      void queueNavigate(current.url).catch(() => {});
    });
    on(form, 'submit', (event) => {
      event.preventDefault();
      const value = address.value.trim();
      if (!value) return;
      void queueNavigate(value).catch(() => {});
    });
    on(panel, 'keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        if (menuPopover && !menuPopover.hidden) {
          menuPopover.hidden = true;
          menuToggle?.setAttribute('aria-expanded', 'false');
          floatMenu?.append(menuPopover);
        } else closePanel();
      }
    });
    on(panel, 'click', (event) => {
      if (menuPopover && !menuPopover.hidden && !(event.target instanceof Element && event.target.closest('.frontend-preview-float-menu'))) {
        menuPopover.hidden = true;
        menuToggle?.setAttribute('aria-expanded', 'false');
        floatMenu?.append(menuPopover);
      }
    });
    api.on('base-ui:panel', (name) => {
      if (name !== 'preview' && panel.open && docked()) closePanel();
    });
    if (autoRouteToggle) {
      on(autoRouteToggle, 'change', () => {
        api.updateSettings({ previewAutoRoute: autoRouteToggle.checked });
      });
    }
    if (autoRoutePath) {
      on(autoRoutePath, 'change', () => {
        api.updateSettings({ previewAutoRoutePath: autoRoutePath.value.trim() || '__/files' });
      });
    }
    api.on('settings', () => {
      syncAutoRoute();
      syncAutoRouteSetting();
      refreshBindingsHint();
      renderHistoryTasks();
      layout();
    });
    api.on('tool:approval', () => { layout(); });
    const historyResizeObserver = new ResizeObserver(() => fitHistoryTasks());
    historyResizeObserver.observe(taskList);
    api.cleanup(() => historyResizeObserver.disconnect());
    syncAutoRouteSetting();
    refreshBindingsHint();
    refreshStatus();
    renderHistoryTasks();
    layout();
  });
}
