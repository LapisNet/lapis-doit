import { HISTORY_MIN_ENTRY_CHARS, formatPreviewLocation } from './utils.js';

export function initPanelHistory(pc) {
  const { api, ctx, els } = pc;
  const { panel, tasks, taskList, taskDetail } = els;

  const historyEntryMinWidth = (main) => {
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${HISTORY_MIN_ENTRY_CHARS}ch;`;
    main.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  };

  const renderHistoryTasks = ({ fit = true } = {}) => {
    const history = ctx.history;
    const activeUrl = pc.current?.url || ctx.lastTarget;
    tasks.hidden = history.length === 0 || Boolean(api.settings().previewHistoryHidden);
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
        if (pc.current?.url === url && !pc.errorState) return;
        void pc.queueNavigate(url).catch(() => {});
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

  const fitHistoryTasks = () => {
    const history = ctx.history;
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
      ctx.persist();
      // Re-render without re-entering the width-pruning loop. If pruning
      // removed the final entry, the history bar may have disappeared and a
      // floating default window must be measured again.
      renderHistoryTasks({ fit: false });
      if (panel.open && !pc.docked()) pc.layout();
    }
  };

  async function closeHistoryEntry(url) {
    const history = ctx.history;
    const index = history.findIndex((entry) => entry.url === url);
    if (index < 0) return;
    const active = (pc.current?.url || ctx.lastTarget) === url;
    history.splice(index, 1);
    if (!active) {
      ctx.persist();
      renderHistoryTasks();
      return;
    }
    const next = history[index]?.url || history[index - 1]?.url || '';
    if (next) await pc.queueNavigate(next);
    else pc.clearPreview();
  }

  pc.renderHistoryTasks = renderHistoryTasks;
  pc.fitHistoryTasks = fitHistoryTasks;
  pc.closeHistoryEntry = closeHistoryEntry;
}
