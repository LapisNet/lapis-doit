import { WINDOW_SIZES, formatPreviewLocation, isHashOnlyNavigation } from './utils.js';

export function initPanelFrame(pc) {
  const { api, ctx } = pc;
  const store = api.store;
  const { panel, stage, empty, errorPane, errorReason, address } = pc.els;

  const frame = document.createElement('iframe');
  frame.className = 'frontend-preview-frame';
  frame.title = '页面预览';
  frame.hidden = true;
  stage.append(frame);

  let requestSequence = 0;
  let navigationChain = Promise.resolve();
  const pending = new Map();
  const loadWaiters = [];
  const bridgeWaiters = new Set();

  const settleBridgeWaiters = (value) => {
    for (const waiter of [...bridgeWaiters]) {
      clearTimeout(waiter.timer);
      bridgeWaiters.delete(waiter);
      waiter.resolve(value);
    }
  };
  const waitForBridge = (timeout = 5000) => {
    if (pc.bridgeReady) return Promise.resolve(true);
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
    pc.errorState = '';
    errorPane.hidden = true;
    errorReason.hidden = true;
    errorReason.textContent = '';
  };
  const showError = (reason = '') => {
    rejectPending('预览加载失败');
    settleBridgeWaiters(false);
    pc.bridgeReady = false;
    pc.errorState = String(reason || '').trim();
    frame.hidden = true;
    frame.dataset.navigated = '';
    try { frame.src = 'about:blank'; } catch { /* ignore */ }
    empty.hidden = true;
    errorPane.hidden = false;
    errorReason.textContent = pc.errorState;
    errorReason.hidden = !pc.errorState;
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
  pc.on(frame, 'load', () => {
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

  pc.on(window, 'message', (event) => {
    if (!frame.contentWindow || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || data.__lapisPreview !== true) return;
    if (data.kind === 'ready') {
      pc.bridgeReady = true;
      pc.current = pc.current || { url: data.url, kind: 'bound', title: '' };
      pc.current.url = data.url || pc.current.url;
      pc.current.kind = 'bound';
      pc.current.title = data.title || '';
      pc.setAddress(pc.current.url);
      ctx.rememberUrl(pc.current.url, data.title || '');
      settleBridgeWaiters(true);
    } else if (data.kind === 'location') {
      if (pc.current) {
        pc.current.url = data.url || pc.current.url;
        pc.current.kind = 'bound';
        pc.current.title = data.title || pc.current.title;
        pc.setAddress(pc.current.url);
        ctx.rememberUrl(pc.current.url, data.title || '');
      }
    } else if (data.kind === 'unloading') {
      pc.bridgeReady = false;
      rejectPending('预览页面已导航');
    } else if (data.kind === 'response') {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      entry.resolve(data);
    }
  });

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
      resolved = pc.resolvePreviewTarget(target, ctx.bindings);
      if (resolved.kind === 'bound' && !api.serviceWorker.supported) {
        throw new Error('当前环境不支持 Service Worker 路由预览（需要 HTTPS 或 localhost）');
      }
      if (!quiet) pc.say(`正在加载 ${formatPreviewLocation(resolved.url)}…`);
      if (resolved.kind === 'bound') await api.serviceWorker.ready();
      const previousUrl = pc.current?.url;
      if (previousUrl && pc.current?.kind === 'bound' && pc.bridgeReady && isHashOnlyNavigation(previousUrl, resolved.url)) {
        pc.current.url = resolved.url;
        address.value = formatPreviewLocation(resolved.url);
        ctx.rememberUrl(resolved.url);
        pc.notice = '';
        pc.noticeError = false;
        pc.refreshStatus();
        try { frame.contentWindow.location.hash = new URL(resolved.url).hash; }
        catch { frame.src = resolved.url; }
        return { ...resolved, bridgeReady: true, title: pc.current.title || '' };
      }
      rejectPending('预览页面已导航');
      settleBridgeWaiters(false);
      pc.bridgeReady = false;
      pc.current = { url: resolved.url, kind: resolved.kind, title: '' };
      address.value = formatPreviewLocation(resolved.url);
      ctx.rememberUrl(resolved.url);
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
          pc.say('已载入页面，但未检测到预览 bridge（可能不是 HTML 页面）');
          return { ...resolved, bridgeReady: false, title: pc.current?.title || '' };
        }
      }
      pc.notice = '';
      pc.noticeError = false;
      pc.refreshStatus();
      return { ...resolved, bridgeReady: resolved.kind === 'bound' && pc.bridgeReady, title: pc.current?.title || '' };
    } catch (error) {
      pc.say(error?.message || String(error), true);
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
    if (pc.errorState) throw new Error(pc.errorState);
    if (!pc.current?.url) {
      const target = ctx.defaultTarget();
      if (!target) throw new Error('预览还没有打开。请先调用 preview_bind 绑定路由，再用 preview_open 打开页面。');
      await queueNavigate(target);
    }
    if (pc.current?.kind !== 'bound') {
      throw new Error('当前预览不是由预览绑定托管的 HTML 页面，无法执行脚本或截图。请用 preview_open 打开绑定路由下的页面。');
    }
    if (!pc.bridgeReady) {
      const ready = await waitForBridge();
      if (!ready) throw new Error('预览页面尚未就绪（或不是可注入 bridge 的 HTML 页面）。请等待页面加载后重试。');
    }
    return pc.current;
  };

  const openPreview = async (target, { floating = false, size } = {}) => {
    const patch = {};
    if (floating) patch.previewFloating = true;
    if (size !== undefined && size !== null && size !== '') {
      if (!WINDOW_SIZES.has(size)) throw new Error(`不支持的预览窗口尺寸：${size}。可选值：${[...WINDOW_SIZES].join('、')}。`);
      patch.previewWindowSize = size;
    }
    if (Object.keys(patch).length) api.updateSettings(patch);
    if (typeof target === 'string' && target.trim()) {
      const value = target.trim();
      if (!panel.open) { panel.show(); pc.refreshBindingsHint(); pc.renderHistoryTasks(); pc.layout(); }
      const info = await queueNavigate(value);
      return `Opened ${formatPreviewLocation(info.url)}${info.title ? ` — ${info.title}` : ''}${info.bridgeReady ? '' : '\n提示：该页面没有预览 bridge，只能显示，无法使用 preview_eval 或 preview_screenshot。'}`;
    }
    if (!panel.open) pc.showPanel({ load: false });
    if (!pc.current?.url || pc.errorState) {
      const value = ctx.defaultTarget();
      if (!value) throw new Error('没有可打开的预览目标。先用 preview_bind 绑定路由，或向 preview_open 提供路径或 URL。');
      const info = await queueNavigate(value);
      return `Opened ${formatPreviewLocation(info.url)}${info.title ? ` — ${info.title}` : ''}`;
    }
    return `Preview is already open at ${formatPreviewLocation(pc.current.url)}${pc.current.title ? ` — ${pc.current.title}` : ''}.`;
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
    const caption = `Screenshot of ${formatPreviewLocation(pc.current.url)}${value ? ` (${value})` : ''} — ${response.width}×${response.height}px.${targetPath ? `\nSaved to /workspace/${targetPath}.` : ''}`;
    return { content: [
      { type: 'text', text: caption },
      { type: 'image', mediaType: match[1], data: match[2], name: targetPath ? targetPath.split('/').pop() : 'preview-screenshot.png' },
    ] };
  };

  const clearPreview = () => {
    rejectPending('预览已关闭');
    settleBridgeWaiters(false);
    pc.bridgeReady = false;
    hideError();
    pc.current = null;
    frame.dataset.navigated = '';
    frame.hidden = true;
    try { frame.src = 'about:blank'; } catch { /* ignore */ }
    empty.hidden = false;
    address.value = '';
    pc.notice = '';
    pc.noticeError = false;
    ctx.lastTarget = '';
    ctx.persist();
    pc.renderHistoryTasks();
    pc.refreshStatus();
    // The history bar is part of the floating window chrome. Re-measure the
    // default viewport after it disappears so the 480×384 frame does not
    // retain the height that was computed while the bar was visible.
    if (panel.open && !pc.docked()) pc.layout();
  };

  pc.queueNavigate = queueNavigate;
  pc.ensureBridgePage = ensureBridgePage;
  pc.openPreview = openPreview;
  pc.evaluate = evaluate;
  pc.screenshot = screenshot;
  pc.clearPreview = clearPreview;
}
