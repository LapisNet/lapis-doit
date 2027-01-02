import { WINDOW_SIZES, directoryDisplay, formatPreviewLocation, routeDisplay } from './utils.js';
import { initPanelLayout } from './panel-layout.js';
import { initPanelHistory } from './panel-history.js';
import { initPanelFrame } from './panel-frame.js';

export function mountPreviewPanel(api, root, ctx, resolvePreviewTarget) {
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
  const menuDragHandle = $('[data-fp-menu-drag-handle]');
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
  const historyHiddenToggle = $('[data-fp-hide-history]');
  const header = panel?.querySelector('header');
  if (!panel || !toggle || !chat || !composer || !status || !empty || !errorPane || !errorReason || !stage || !form || !address || !modeButton || !sizeSelect || !header || !tasks || !taskList || !taskDetail) return null;

  const on = (target, name, handler) => target?.addEventListener(name, handler, { signal: api.signal });
  const pc = {
    api, root, ctx, resolvePreviewTarget, $, on,
    els: {
      panel, toggle, chat, composer, status, bindingsHint, empty, errorPane, errorReason, stage, form, address,
      modeButton, sizeSelect, menuToggle, menuPopover, menuDragHandle, floatMenu, menuSizeSelect, menuModeButton,
      menuCloseButton, tasks, taskList, taskDetail, autoRouteToggle, autoRoutePath, autoRouteStatus,
      historyHiddenToggle, header,
    },
    current: null,
    bridgeReady: false,
    notice: '',
    noticeError: false,
    errorState: '',
  };

  pc.previewFloating = () => Boolean(api.settings().previewFloating);
  pc.windowSize = () => {
    const value = api.settings().previewWindowSize;
    return WINDOW_SIZES.has(value) ? value : 'default';
  };
  pc.docked = () => !pc.previewFloating();
  pc.setAddress = (url) => {
    if (document.activeElement !== address) address.value = formatPreviewLocation(url);
  };
  pc.refreshStatus = () => {
    const fallback = pc.current?.url
      ? (pc.current.title || (pc.current.kind === 'bound' ? '已载入预览' : '已载入页面'))
      : (ctx.bindings.size ? `已绑定 ${ctx.bindings.size} 个路由` : '尚未绑定路由');
    status.textContent = pc.notice || fallback;
    status.dataset.error = String(Boolean(pc.notice && pc.noticeError));
  };
  pc.say = (message, error = false) => { pc.notice = message || ''; pc.noticeError = error; pc.refreshStatus(); };
  pc.refreshBindingsHint = () => {
    if (!bindingsHint) return;
    bindingsHint.textContent = ctx.bindings.size
      ? `已绑定：${[...ctx.bindings.values()].map((binding) => `${routeDisplay(binding.route)} → ${directoryDisplay(binding.directory)}`).join('；')}`
      : '还没有绑定预览路由。';
    pc.refreshStatus();
  };
  // Measure the natural chrome height at the 100% outer width, then use the rest of the 480×384
  // frame for the iframe so that the outer window keeps height = 80% of width at 100%.
  pc.syncAutoRouteSetting = () => {
    const settings = api.settings();
    if (historyHiddenToggle) historyHiddenToggle.checked = Boolean(settings.previewHistoryHidden);
    if (autoRouteToggle) autoRouteToggle.checked = Boolean(settings.previewAutoRoute);
    if (autoRoutePath) {
      const value = typeof settings.previewAutoRoutePath === 'string' && settings.previewAutoRoutePath.trim()
        ? settings.previewAutoRoutePath.trim() : '__/files';
      if (document.activeElement !== autoRoutePath) autoRoutePath.value = value;
      autoRoutePath.disabled = !settings.previewAutoRoute;
    }
    if (autoRouteStatus) autoRouteStatus.textContent = ctx.autoRouteStatusText();
  };

  initPanelLayout(pc);
  initPanelHistory(pc);
  initPanelFrame(pc);

  const showPanel = ({ load = true } = {}) => {
    if (!panel.open) panel.show();
    pc.refreshBindingsHint();
    pc.renderHistoryTasks();
    pc.layout();
    if (load && !pc.current?.url) {
      const target = ctx.defaultTarget();
      if (target) void pc.queueNavigate(target).catch(() => {});
    }
  };
  pc.showPanel = showPanel;
  const closePanel = () => {
    if (!panel.open) return;
    if (menuPopover) {
      menuPopover.hidden = true;
      menuToggle?.setAttribute('aria-expanded', 'false');
      floatMenu?.append(menuPopover);
    }
    panel.close();
    pc.notice = '';
    pc.noticeError = false;
    pc.refreshStatus();
    pc.layout();
    chat.querySelector('.tool-approval')?.scrollIntoView({ block: 'nearest' });
  };
  pc.closePanel = closePanel;

  const ui = {
    openPreview: (target, options = {}) => pc.openPreview(target, { ...options, floating: true }),
    async openFromCommand(target) {
      if (!target) return pc.openPreview();
      return pc.openPreview(target);
    },
    evaluate: (code) => pc.evaluate(code),
    screenshot: (selector, savePath) => pc.screenshot(selector, savePath),
    historyChanged() {
      pc.renderHistoryTasks();
      pc.refreshStatus();
      // Adding the first history entry changes the chrome height. Re-run the
      // floating layout so the default preset keeps its fixed outer frame.
      if (panel.open && !pc.docked()) pc.layout();
    },
    bindingRemoved(prefix) {
      pc.renderHistoryTasks();
      if (pc.current?.url?.startsWith(prefix)) pc.clearPreview();
      pc.refreshStatus();
    },
    bindingsChanged() {
      pc.refreshBindingsHint();
      pc.syncAutoRouteSetting();
      pc.renderHistoryTasks();
      pc.refreshStatus();
    },
  };

  on(toggle, 'click', () => { if (panel.open) closePanel(); else showPanel(); });
  on($('[data-fp-close]'), 'click', closePanel);
  on($('[data-fp-bar-close]'), 'click', closePanel);
  on(menuToggle, 'click', () => {
    if (!menuPopover) return;
    menuPopover.hidden = !menuPopover.hidden;
    menuToggle.setAttribute('aria-expanded', String(!menuPopover.hidden));
    if (!menuPopover.hidden) {
      delete menuPopover.dataset.userPositioned;
      menuPopover.style.removeProperty('left');
      menuPopover.style.removeProperty('top');
      document.body.append(menuPopover);
      pc.placeMenuPopover();
    } else {
      floatMenu?.append(menuPopover);
    }
  });
  on(menuSizeSelect, 'change', () => {
    const value = WINDOW_SIZES.has(menuSizeSelect.value) ? menuSizeSelect.value : 'default';
    api.updateSettings({ previewWindowSize: value });
    pc.layout();
  });
  on(menuModeButton, 'click', () => {
    api.updateSettings({ previewFloating: pc.docked() });
    if (menuPopover) {
      menuPopover.hidden = true;
      floatMenu?.append(menuPopover);
    }
    pc.layout();
  });
  on(menuCloseButton, 'click', closePanel);
  on(modeButton, 'click', () => {
    api.updateSettings({ previewFloating: pc.docked() });
    pc.layout();
  });
  on(sizeSelect, 'change', () => {
    const value = WINDOW_SIZES.has(sizeSelect.value) ? sizeSelect.value : 'default';
    api.updateSettings({ previewWindowSize: value });
    pc.layout();
  });
  // The percentage readout follows the slider live; the window is resized only when the drag finishes.
  on($('[data-fp-reload]'), 'click', () => {
    if (!pc.current?.url) { pc.say('还没有可刷新的预览页面'); return; }
    void pc.queueNavigate(pc.current.url).catch(() => {});
  });
  on(form, 'submit', (event) => {
    event.preventDefault();
    const value = address.value.trim();
    if (!value) return;
    void pc.queueNavigate(value).catch(() => {});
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
    if (pc.consumeSuppressedPanelClick()) return;
    if (menuPopover && !menuPopover.hidden && !(event.target instanceof Element && event.target.closest('.frontend-preview-float-menu'))) {
      menuPopover.hidden = true;
      menuToggle?.setAttribute('aria-expanded', 'false');
      floatMenu?.append(menuPopover);
    }
  });
  api.on('base-ui:panel', (name) => {
    if (name !== 'preview' && panel.open && pc.docked()) closePanel();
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
  if (historyHiddenToggle) {
    on(historyHiddenToggle, 'change', () => {
      api.updateSettings({ previewHistoryHidden: historyHiddenToggle.checked });
    });
  }
  api.on('settings', () => {
    ctx.syncAutoRoute();
    pc.syncAutoRouteSetting();
    pc.refreshBindingsHint();
    pc.renderHistoryTasks();
    pc.layout();
  });
  api.on('tool:approval', () => { pc.layout(); });
  const historyResizeObserver = new ResizeObserver(() => pc.fitHistoryTasks());
  historyResizeObserver.observe(taskList);
  api.cleanup(() => historyResizeObserver.disconnect());
  pc.syncAutoRouteSetting();
  pc.refreshBindingsHint();
  pc.refreshStatus();
  pc.renderHistoryTasks();
  pc.layout();

  return ui;
}
