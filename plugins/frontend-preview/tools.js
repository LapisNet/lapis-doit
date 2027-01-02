export function registerPreviewTools(api, { bindRoute, unbindRoute, bindings, lastTarget, getUi, directoryDisplay, routeDisplay }) {
  const register = (definition) => api.registerTool(definition);
  register({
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
  register({
    schema: { type: 'function', function: {
      name: 'preview_unbind', description: 'Remove a frontend preview route binding created by preview_bind.',
      parameters: { type: 'object', required: ['route'], properties: { route: { type: 'string', description: 'The bound preview route path, e.g. "/__preview/app/".' } } },
    } },
    summary: (args) => String(args?.route || ''),
    async run(args) {
      const binding = await unbindRoute(args.route);
      return `Unbound ${routeDisplay(binding.route)} (was ${directoryDisplay(binding.directory)}).`;
    },
  });
  register({
    schema: { type: 'function', function: { name: 'preview_list', description: 'List current frontend preview route bindings and the last preview target.', parameters: { type: 'object', properties: {} } } },
    summary: () => '预览绑定',
    async run() {
      const target = lastTarget();
      if (!bindings.size) return `No preview routes are bound.\nLast target: ${target || '(none)'}`;
      return `Preview routes:\n${[...bindings.values()].map((binding) => `${routeDisplay(binding.route)} -> ${directoryDisplay(binding.directory)}`).join('\n')}\nLast target: ${target || '(none)'}`;
    },
  });
  register({
    schema: { type: 'function', function: {
      name: 'preview_open', description: 'Open the page preview in a floating small window (never a docked tab) or navigate it to a workspace path, a bound preview route path, or an http(s) URL. Waits for the page to load. Use this before preview_eval or preview_screenshot. Optional size selects the floating window size and aspect ratio: default 750×550 (landscape), phone 390×844 (portrait), tablet 768×1024 (portrait), laptop 1024×768 (landscape), desktop 1280×800 (landscape); pass size without target to resize the current floating window.',
      parameters: { type: 'object', properties: {
        target: { type: 'string', description: 'Optional app/workspace path or http(s) URL, e.g. "/__preview/app/index.html", "dist/index.html", or "https://example.com". Omit to open the last target or keep the current page.' },
        size: { type: 'string', enum: ['default', 'phone', 'tablet', 'laptop', 'desktop'], description: 'Optional floating window size: default 750×550 (landscape), phone 390×844 (portrait), tablet 768×1024 (portrait), laptop 1024×768 (landscape), desktop 1280×800 (landscape).' },
      } },
    } },
    summary: (args) => `${args?.target || '当前预览'}${args?.size ? `（${args.size}）` : ''}`,
    async run(args) {
      const ui = getUi();
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.openPreview(args.target, { size: args.size });
    },
  });
  register({
    schema: { type: 'function', function: {
      name: 'preview_eval', description: 'Execute JavaScript inside the currently open, bound preview iframe. The code is a function body or expression; top-level await works, use return value for a JSON-serializable result, and console.log output is captured. Use it to inspect the preview DOM or click its controls. Use preview_open first if needed.',
      parameters: { type: 'object', required: ['code'], properties: { code: { type: 'string', description: 'JavaScript function body or expression to run in the preview iframe.' } } },
    } },
    approval: true,
    summary: (args) => String(args?.code || '').replace(/\s+/g, ' ').slice(0, 70),
    async run(args) {
      const ui = getUi();
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.evaluate(args.code);
    },
  });
  register({
    schema: { type: 'function', function: {
      name: 'preview_screenshot', description: 'Capture a PNG screenshot of the currently open, bound preview HTML page and return it as an image so you can visually inspect rendered layout and styles. Optional selector limits the capture to a CSS element. Optional path saves the PNG into the workspace file system (parent directories are created; existing files are overwritten). Call preview_open first if needed; external URLs and non-HTML files are not supported.',
      parameters: { type: 'object', properties: {
        selector: { type: 'string', description: 'Optional CSS selector inside the preview document; omit for the full page.' },
        path: { type: 'string', description: 'Optional workspace file path for saving the PNG, e.g. "screenshots/home.png" or "/workspace/screenshots/home.png". Omit to return the image without saving it.' },
      } },
    } },
    summary: (args) => args?.selector ? `截屏 ${args.selector}` : '预览截屏',
    async run(args) {
      const ui = getUi();
      if (!ui) throw new Error('预览界面尚未挂载');
      return ui.screenshot(args.selector, args.path);
    },
  });
}
