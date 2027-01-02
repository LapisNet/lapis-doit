import { DEFAULT_CONTENT_SIZE, WINDOW_DIMENSIONS } from './utils.js';

export function initPanelLayout(pc) {
  const { api, els } = pc;
  const { panel, header, form, tasks, menuToggle, menuPopover, menuDragHandle, modeButton, sizeSelect, menuModeButton, menuSizeSelect, toggle, chat, composer } = els;
  let position = null;
  let drag = null;
  let menuDrag = null;
  let suppressPanelClick = false;

  // Keep the window inside the viewport when it fits; when it is larger than the
  // viewport, allow panning across the full range so every edge is reachable.
  const clampWindowPosition = (value, size, viewport) => {
    const max = viewport - size;
    if (max >= 0) return Math.max(0, Math.min(value, max));
    return Math.max(max, Math.min(value, 0));
  };

  const placeMenuPopover = () => {
    if (!menuToggle || !menuPopover) return;
    if (menuPopover.dataset.userPositioned === 'true') return;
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
  pc.placeMenuPopover = placeMenuPopover;

  pc.on(menuDragHandle, 'pointerdown', (event) => {
    if (!menuPopover || menuPopover.hidden || !event.isPrimary || event.button !== 0) return;
    const rect = menuPopover.getBoundingClientRect();
    menuDrag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    menuDragHandle.setPointerCapture(event.pointerId);
    menuPopover.dataset.userPositioned = 'true';
    event.preventDefault();
  });
  pc.on(menuDragHandle, 'pointermove', (event) => {
    if (menuDrag?.id !== event.pointerId || !menuPopover) return;
    const width = menuPopover.offsetWidth, height = menuPopover.offsetHeight;
    const left = Math.max(8, Math.min(event.clientX - menuDrag.x, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(event.clientY - menuDrag.y, window.innerHeight - height - 8));
    Object.assign(menuPopover.style, { left: `${left}px`, top: `${top}px` });
  });
  const finishMenuDrag = (event) => {
    if (menuDrag && (event?.pointerId === undefined || event.pointerId === menuDrag.id)) menuDrag = null;
  };
  pc.on(menuDragHandle, 'pointerup', finishMenuDrag);
  pc.on(menuDragHandle, 'pointercancel', finishMenuDrag);
  pc.on(menuDragHandle, 'lostpointercapture', finishMenuDrag);

  const place = (x, y, { remember = true } = {}) => {
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const left = clampWindowPosition(x, width, window.innerWidth);
    const top = clampWindowPosition(y, height, window.innerHeight);
    if (remember) position = { left, top };
    Object.assign(panel.style, { margin: '0', inset: `${top}px auto auto ${left}px` });
    if (menuPopover && !menuPopover.hidden) placeMenuPopover();
  };
  pc.place = place;
  pc.consumeSuppressedPanelClick = () => {
    if (!suppressPanelClick) return false;
    suppressPanelClick = false;
    return true;
  };

  const dragZone = (target) => {
    if (!(target instanceof Element)) return null;
    if (target.closest('button, input, textarea, select, a, [contenteditable="true"]')) return null;
    if (target.closest('[data-fp-form]')) return target.closest('[data-fp-form]');
    return target.closest('.frontend-preview-head, .frontend-preview-tasks');
  };
  pc.on(panel, 'pointerdown', (event) => {
    if (pc.docked() || !event.isPrimary || event.button !== 0) return;
    const handle = dragZone(event.target);
    if (!handle) return;
    const rect = panel.getBoundingClientRect();
    suppressPanelClick = false;
    drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top, startX: event.clientX, startY: event.clientY, moved: false };
    handle.setPointerCapture(event.pointerId);
  });
  pc.on(panel, 'pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 2) drag.moved = true;
    place(event.clientX - drag.x, event.clientY - drag.y);
  });
  const finishDrag = (event) => {
    if (!drag || (event?.pointerId !== undefined && event.pointerId !== drag.id)) return;
    const moved = drag.moved;
    drag = null;
    if (moved) suppressPanelClick = true;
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
  pc.on(window, 'pointerup', finishDrag);
  pc.on(window, 'pointercancel', finishDrag);
  pc.on(panel, 'lostpointercapture', (event) => { if (drag?.id === event.pointerId) finishDrag(event); });
  pc.on(window, 'resize', () => {
    if (!pc.docked()) layout();
  });

  const computeFloatingScale = (dimensions, chromeHeight) => {
    const widthScale = Math.max(0.05, (window.innerWidth - 24) / dimensions.width);
    const heightScale = Math.max(0.05, (window.innerHeight - chromeHeight - 24) / dimensions.height);
    // Portrait viewports are width-limited, landscape viewports are height-limited.
    // Use the orientation's primary axis while still clamping the other axis so the
    // window always stays fully visible.
    if (window.innerWidth <= window.innerHeight) return Math.min(1, widthScale, heightScale);
    return Math.min(1, heightScale, widthScale);
  };

  const layout = () => {
    const full = pc.docked();
    const active = panel.open && full;
    if (active) api.notify('base-ui:panel', 'preview');
    if (panel.dataset.windowSize !== pc.windowSize()) panel.dataset.windowSize = pc.windowSize();
    if (sizeSelect.value !== pc.windowSize()) sizeSelect.value = pc.windowSize();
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
      const dimensions = pc.windowSize() === 'default' ? DEFAULT_CONTENT_SIZE : WINDOW_DIMENSIONS[pc.windowSize()];
      panel.style.setProperty('--fp-content-width', `${dimensions.width}px`);
      panel.style.setProperty('--fp-content-height', `${dimensions.height}px`);
      if (panel.open) {
        const getChromeHeight = () => form.offsetHeight;
        let chromeHeight = getChromeHeight();
        let scale = computeFloatingScale(dimensions, chromeHeight);
        // Narrower scaling can wrap the header controls, which increases chrome height.
        // Re-measure a couple of times so the final iframe still fits below that chrome.
        for (let pass = 0; pass < 3; pass++) {
          panel.style.setProperty('--fp-content-width', `${dimensions.width * scale}px`);
          panel.style.setProperty('--fp-content-height', `${dimensions.height * scale}px`);
          panel.style.setProperty('--fp-chrome-height', `${getChromeHeight()}px`);
          const nextChromeHeight = getChromeHeight();
          const nextScale = computeFloatingScale(dimensions, nextChromeHeight);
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
    if (menuSizeSelect && menuSizeSelect.value !== pc.windowSize()) menuSizeSelect.value = pc.windowSize();
    toggle.setAttribute('aria-expanded', String(panel.open));
    toggle.setAttribute('aria-pressed', String(panel.open));
    toggle.textContent = active ? (chat.querySelector('.tool-approval') ? '返回聊天 · 待确认' : '返回聊天') : '◫ 预览';
    pc.fitHistoryTasks();
  };
  pc.layout = layout;
}
