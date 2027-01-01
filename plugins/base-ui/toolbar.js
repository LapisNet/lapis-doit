// Top-bar tool group: keeps a bounded visible slice and scrolls it with arrows.

import { topbarArrowThreshold, topbarVisibleCount } from './utils.js';

export function createToolbar({ api, root, signal, listen }) {
  const toolbar = root.querySelector('[data-toolbar]');
  const toolbarWindow = root.querySelector('[data-toolbar-window]');
  const toolbarLeft = root.querySelector('[data-toolbar-left]');
  const toolbarRight = root.querySelector('[data-toolbar-right]');
  if (!toolbar || !toolbarWindow || !toolbarLeft || !toolbarRight) return;

  const headerSlot = toolbarWindow.querySelector('[data-slot="header"]');
  const toolbarTail = toolbarWindow.querySelector('.topbar-tools-tail');
  const toolbarItems = () => headerSlot ? [...headerSlot.children].filter((item) => !item.hidden) : [];
  const toolbarLayout = (items) => {
    const gap = parseFloat(getComputedStyle(toolbarWindow).columnGap) || 0;
    const widths = items.map((item) => {
      const style = getComputedStyle(item);
      let width = parseFloat(style.width) || item.offsetWidth;
      if (style.boxSizing !== 'border-box') {
        width += (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
          + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
      }
      return width;
    });
    const starts = [];
    let position = 0;
    for (const width of widths) {
      starts.push(position);
      position += width + gap;
    }
    return { gap, widths, starts };
  };
  const updateToolbar = () => {
    const items = toolbarItems();
    const settings = api.settings();
    const showArrows = items.length > topbarArrowThreshold(settings);
    toolbarLeft.hidden = !showArrows;
    toolbarRight.hidden = !showArrows;
    if (toolbarTail) toolbarTail.hidden = !showArrows;
    if (!showArrows) {
      toolbarWindow.style.removeProperty('max-width');
      if (toolbarWindow.scrollLeft) toolbarWindow.scrollLeft = 0;
      toolbarLeft.disabled = true;
      toolbarRight.disabled = true;
      return;
    }
    // Used widths and the flex gap describe layout without the :active scale transform.
    const { gap, widths, starts } = toolbarLayout(items);
    let first = 0;
    for (let index = 0; index < items.length - 1; index++) {
      if (starts[index + 1] <= toolbarWindow.scrollLeft + 1) first = index + 1;
      else break;
    }
    const visible = topbarVisibleCount(settings);
    const last = Math.min(items.length - 1, first + visible - 1);
    let width = widths[first];
    for (let index = first + 1; index <= last; index++) width += gap + widths[index];
    // 1px of slack absorbs integer scrollLeft rounding without exposing the next button (gap is larger).
    toolbarWindow.style.maxWidth = `${Math.ceil(width + 1)}px`;
    // The spacer after the last item supplies trailing scroll room for subpixel widths;
    // measure the right edge from the last item itself so the arrow disables at the true end.
    const contentEnd = starts[starts.length - 1] + widths[widths.length - 1];
    const max = Math.max(0, contentEnd - toolbarWindow.clientWidth);
    toolbarLeft.disabled = toolbarWindow.scrollLeft <= 1;
    toolbarRight.disabled = toolbarWindow.scrollLeft >= max - 1;
  };
  const scrollToolbar = (direction) => {
    const items = toolbarItems();
    if (!items.length) return;
    const { starts } = toolbarLayout(items);
    const current = toolbarWindow.scrollLeft;
    const target = direction > 0
      ? starts.find((start) => start > current + 1)
      : [...starts].reverse().find((start) => start < current - 1);
    if (target === undefined) return;
    toolbarWindow.scrollTo({ left: Math.max(0, Math.floor(target)), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  listen(toolbarLeft, 'click', () => scrollToolbar(-1));
  listen(toolbarRight, 'click', () => scrollToolbar(1));
  toolbarWindow.addEventListener('scroll', updateToolbar, { passive: true, signal });
  const toolbarObserver = new MutationObserver(updateToolbar);
  if (headerSlot) toolbarObserver.observe(headerSlot, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'],
  });
  const toolbarResize = new ResizeObserver(updateToolbar);
  toolbarResize.observe(toolbarWindow);
  toolbarResize.observe(toolbar);
  api.on('mounted', updateToolbar);
  api.on('settings', updateToolbar);
  signal.addEventListener('abort', () => {
    toolbarObserver.disconnect();
    toolbarResize.disconnect();
  }, { once: true });
  updateToolbar();
}
