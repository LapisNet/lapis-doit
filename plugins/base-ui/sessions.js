// Session sidebar, session manager dialog, and import / export actions.

export function createSessions(app) {
  const { api, $, listen, agent, prompt } = app;
  const sessionsDialog = $('sessions-dialog');
  const sidebar = $('session-sidebar');
  const sidebarButton = $('btn-show-sidebar');

  const toggleSidebar = (open) => {
    sidebar?.classList.toggle('is-open', open);
    sidebarButton?.setAttribute('aria-expanded', String(open));
    if (open) $('btn-hide-sidebar')?.focus();
  };
  listen(sidebarButton, 'click', () => toggleSidebar(!sidebar?.classList.contains('is-open')));
  listen($('btn-hide-sidebar'), 'click', () => { toggleSidebar(false); sidebarButton?.focus(); });
  listen(sidebar, 'keydown', (event) => {
    if (event.key === 'Escape' && sidebar.classList.contains('is-open')) { toggleSidebar(false); sidebarButton?.focus(); }
  });
  if ($('session-workspace')) $('session-workspace').textContent = `工作区 · ${api.config.workspace.id}`;
  const showWorkspace = (local) => {
    const label = $('composer-workspace');
    if (!label) return;
    label.textContent = label.title = `工作区 ${api.config.workspace.id} · /workspace${local ? ` · 本机：${local}` : ''}`;
  };
  showWorkspace();
  api.on('local-files:directory', showWorkspace);

  const openSessions = async () => {
    if (!sessionsDialog) throw new Error('当前布局没有会话管理面板，可用 /new 新建会话');
    await updateSessionList();
    $('session-status').textContent = '';
    if (!sessionsDialog.open) sessionsDialog.showModal();
  };
  const newConversation = async () => {
    await agent.newSession();
    app.clearAttachments();
    await app.renderHistory();
    resetComposer();
  };
  const resetComposer = () => {
    api.notify('base-ui:panel', 'chat');
    toggleSidebar(false);
    prompt.value = '';
    prompt.style.height = 'auto';
    app.hidePopup();
    prompt.focus();
  };
  const sessionAction = (run) => async (event) => {
    if (app.busy || app.commandPending || agent.busy) return;
    app.commandPending = true;
    try { await run(event); }
    catch (error) {
      if (sessionsDialog?.open) $('session-status').textContent = error.message;
      else app.note(error.message);
    } finally { app.commandPending = false; }
  };
  const updateSessionList = async (selected) => {
    const select = $('session-list');
    if (!select) return;
    const { active, items } = await agent.sessions();
    select.replaceChildren(...items.map(({ id, title }) => new Option(id === active ? `${title}（当前）` : title, id)));
    select.value = items.some(({ id }) => id === selected) ? selected : active;
    $('session-title').value = items.find(({ id }) => id === select.value)?.title || '';
  };
  const updateSidebar = async () => {
    const nav = $('session-navigation');
    if (!nav) return;
    const focused = nav.contains(document.activeElement) ? document.activeElement : null;
    const { active, items } = await agent.sessions();
    const rows = items.map(({ id, title }) => {
      const row = document.createElement('div');
      row.className = 'session-nav-row';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-nav-item';
      button.dataset.session = id;
      button.textContent = button.title = title;
      button.disabled = app.busy;
      if (id === active) button.setAttribute('aria-current', 'true');
      const fork = document.createElement('button');
      fork.type = 'button';
      fork.className = 'session-fork';
      fork.dataset.fork = id;
      fork.disabled = app.busy;
      fork.title = `Fork 会话：${title}`;
      fork.setAttribute('aria-label', fork.title);
      fork.innerHTML = `<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <circle cx="5" cy="4" r="2"/><circle cx="15" cy="4" r="2"/><circle cx="10" cy="16" r="2"/>
        <path d="M5 6v1q0 3 5 3t5-3V6M10 10v4"/></svg>`;
      row.append(button, fork);
      return row;
    });
    nav.replaceChildren(...rows);
    if (focused) {
      const key = focused.dataset.fork ? 'fork' : 'session';
      [...nav.querySelectorAll('button')].find((button) => button.dataset[key] === focused.dataset[key])?.focus({ preventScroll: true });
    }
  };
  api.on('sessions:changed', updateSidebar);
  listen($('session-navigation'), 'click', sessionAction(async (event) => {
    const action = event.target.closest('button')?.dataset;
    if (action?.fork) await agent.forkSession(action.fork);
    else if (action?.session) await agent.selectSession(action.session);
    else return;
    app.clearAttachments();
    await app.renderHistory();
    resetComposer();
  }));
  listen($('btn-new-session'), 'click', sessionAction(newConversation));
  listen($('btn-sessions'), 'click', sessionAction(openSessions));
  listen($('btn-close-sessions'), 'click', () => sessionsDialog.close());
  const exportSessions = async (all) => {
    const { items } = await agent.sessions();
    const selected = all ? items : items.filter(({ id }) => id === $('session-list').value);
    const parts = [];
    for (const { id } of selected) parts.push(JSON.stringify(await agent.history(id), null, all ? 0 : 2), '\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(parts, { type: all ? 'application/x-ndjson' : 'application/json' }));
    link.download = all ? 'sessions.jsonl' : `${selected[0].title.replace(/[\\/:*?"<>|]/g, '_')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  listen($('btn-export-session'), 'click', sessionAction(() => exportSessions(false)));
  listen($('btn-export-sessions'), 'click', sessionAction(() => exportSessions(true)));
  listen($('btn-import-sessions'), 'click', () => $('session-files').click());
  listen($('session-files'), 'change', sessionAction(async ({ target }) => {
    const files = [...target.files];
    target.value = '';
    const histories = [];
    for (const file of files) {
      const text = await file.text();
      const lines = /\.jsonl$/i.test(file.name) ? text.split(/\r?\n/) : [text];
      for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        try { histories.push(JSON.parse(line)); }
        catch { throw new Error(`${file.name} 第 ${index + 1} 条 JSON 无效`); }
      }
    }
    const ids = await agent.importSessions(histories);
    await updateSessionList(ids[0]);
    $('session-status').textContent = `已导入 ${ids.length} 个会话`;
  }));
  listen($('session-list'), 'change', (event) => { void updateSessionList(event.target.value); });
  listen($('btn-open-session'), 'click', sessionAction(async () => {
    await agent.selectSession($('session-list').value);
    app.clearAttachments();
    await app.renderHistory();
    sessionsDialog.close();
    resetComposer();
  }));
  listen($('btn-rename-session'), 'click', sessionAction(async () => {
    const id = $('session-list').value;
    await agent.renameSession(id, $('session-title').value);
    await updateSessionList(id);
    $('session-status').textContent = '已重命名';
  }));
  listen($('btn-delete-session'), 'click', sessionAction(async () => {
    const id = $('session-list').value;
    if (!confirm(`删除会话「${$('session-title').value}」？`)) return;
    const { active } = await agent.sessions();
    await agent.deleteSession(id);
    if (id === active) {
      app.clearAttachments();
      await app.renderHistory();
      prompt.value = '';
      prompt.style.height = 'auto';
      app.hidePopup();
    }
    await updateSessionList();
    $('session-status').textContent = '已删除会话';
  }));

  return { toggleSidebar, showWorkspace, openSessions, newConversation, resetComposer, sessionAction, updateSessionList, updateSidebar, exportSessions };
}
