/*
 * Injected into HTML served by the frontend preview plugin. It runs inside the
 * preview iframe and exposes evaluation/screenshot operations to the parent
 * page through postMessage.
 */
(() => {
  if (window.__lapisDoItPreviewBridge) return;
  window.__lapisDoItPreviewBridge = true;

  const MAX_TEXT = 20000;
  const BRIDGE_URL = (() => {
    try { return document.currentScript?.src || ''; } catch { return ''; }
  })();
  const VENDOR_URL = BRIDGE_URL ? new URL('./vendor/html-to-image.min.js', BRIDGE_URL).href : '';
  const HTML_TO_IMAGE_URLS = [
    'https://esm.sh/html-to-image@1.11.13?bundle',
    'https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/+esm',
  ];
  let screenshotLibrary = null;

  const post = (message) => {
    try { window.parent.postMessage(message, '*'); } catch { /* the parent may have gone away */ }
  };
  const send = (kind, payload = {}) => post({ __lapisPreview: true, kind, ...payload });

  const stringify = (value) => {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (typeof value === 'function') return String(value);
    if (typeof Error !== 'undefined' && value instanceof Error) return String(value.stack || value.message || value);
    if (typeof Node !== 'undefined' && value instanceof Node) {
      return value.outerHTML ? value.outerHTML.slice(0, 4000) : String(value);
    }
    try {
      const text = JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item, 2);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  };

  const limit = (text) => {
    const value = String(text ?? '');
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n…（已截断）` : value;
  };

  const loadScreenshotLibrary = () => {
    if (!screenshotLibrary) {
      screenshotLibrary = (async () => {
        let lastError;
        if (typeof window.htmlToImage?.toPng === 'function') return window.htmlToImage;
        try {
          if (!VENDOR_URL) throw new Error('缺少本地截图库地址');
          await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = VENDOR_URL;
            script.onload = resolve;
            script.onerror = () => { script.remove(); reject(new Error('无法加载本地截图库')); };
            (document.head || document.documentElement).append(script);
          });
          if (typeof window.htmlToImage?.toPng === 'function') return window.htmlToImage;
        } catch (error) {
          lastError = error;
        }
        for (const url of HTML_TO_IMAGE_URLS) {
          try {
            const module = await import(url);
            const library = module.default && typeof module.default.toPng === 'function' ? module.default : module;
            if (typeof library.toPng !== 'function') throw new Error('html-to-image 导出无效');
            return library;
          } catch (error) {
            lastError = error;
          }
        }
        throw new Error(`无法加载截图库 html-to-image：${lastError?.message || lastError}`);
      })();
      screenshotLibrary.catch(() => { screenshotLibrary = null; });
    }
    return screenshotLibrary;
  };

  const screenshot = async (selector) => {
    const library = await loadScreenshotLibrary();
    const target = selector ? document.querySelector(selector) : document.documentElement;
    if (!target) throw new Error(`找不到截图元素：${selector}`);
    const bodyBackground = getComputedStyle(document.body).backgroundColor;
    const background = !bodyBackground || bodyBackground === 'transparent' || /rgba\([^)]*,\s*0(?:\.0+)?\)$/i.test(bodyBackground)
      ? '#ffffff' : bodyBackground;
    const dataUrl = await library.toPng(target, { pixelRatio: 1, cacheBust: false, backgroundColor: background });
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('截图生成失败'));
      image.src = dataUrl;
    });
    return { dataUrl, width: image.naturalWidth, height: image.naturalHeight };
  };

  const evaluate = async (code) => {
    if (typeof code !== 'string' || !code.trim()) throw new Error('code 不能为空');
    const logs = [];
    const saved = {};
    for (const level of ['log', 'info', 'warn', 'error']) {
      saved[level] = console[level];
      console[level] = (...args) => {
        try { logs.push(args.map((item) => typeof item === 'string' ? item : stringify(item)).join(' ')); } catch { /* ignore */ }
        try { saved[level].apply(console, args); } catch { /* ignore */ }
      };
    }
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const source = code.trim();
      let fn;
      try {
        fn = new AsyncFunction(`return (${source.replace(/;\s*$/, '')}\n);`);
      } catch {
        fn = new AsyncFunction(source);
      }
      const value = await fn.call(window);
      return { value: limit(stringify(value)), logs: limit(logs.join('\n')) };
    } catch (error) {
      return { error: limit(String(error?.stack || error?.message || error)), logs: limit(logs.join('\n')) };
    } finally {
      for (const level of ['log', 'info', 'warn', 'error']) console[level] = saved[level];
    }
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.__lapisPreview !== true || data.kind !== 'request') return;
    const base = { __lapisPreview: true, kind: 'response', id: data.id };
    try {
      if (data.action === 'eval') {
        const result = await evaluate(data.code);
        post({ ...base, ok: !result.error, ...result });
      } else if (data.action === 'screenshot') {
        const result = await screenshot(data.selector);
        post({ ...base, ok: true, ...result });
      } else {
        post({ ...base, ok: false, error: `未知预览操作：${data.action}` });
      }
    } catch (error) {
      post({ ...base, ok: false, error: String(error?.stack || error?.message || error) });
    }
  });

  const notifyLocation = () => send('location', { url: location.href, title: document.title });
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    if (typeof original !== 'function') continue;
    try {
      history[method] = function (...args) {
        const result = original.apply(this, args);
        notifyLocation();
        return result;
      };
    } catch { /* history may be read-only in exotic documents */ }
  }
  window.addEventListener('popstate', notifyLocation);
  window.addEventListener('hashchange', notifyLocation);
  window.addEventListener('pagehide', () => send('unloading'));

  const ready = () => send('ready', { url: location.href, title: document.title });
  if (document.readyState === 'complete') setTimeout(ready, 0);
  else window.addEventListener('load', ready, { once: true });
})();
