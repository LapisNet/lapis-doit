import { createModelPicker } from './model-picker.js';

export async function activate(api) {
  api.defaultLayout('./template.html', 'base');
  const view = api.config.layout?.view;
  if (!api.config.layout || view === 'base' || view === 'classic') await api.addStyle('./styles.css');
  const mountBase = (context) => mount({ ...context, signal: api.signal });
  api.registerView('base', mountBase);
  api.registerView('classic', mountBase); // Existing layout.view configurations
  // Select one skin before loading its assets, even when several are enabled.
  let skin;
  api.registerService('base-ui/v1', {
    showDialog: null,
    showPrompt: null,
    registerSkin({ priority = 0, apply }) {
      if (!skin || priority >= skin.priority) skin = { priority, apply };
    },
    dialog(options) {
      if (!this.showDialog) return Promise.reject(new Error('基础界面对话框尚未挂载'));
      return this.showDialog(options);
    },
    prompt(options) {
      if (!this.showPrompt) return Promise.reject(new Error('基础界面对话框尚未挂载'));
      return this.showPrompt(options);
    },
  });
  api.afterMount((root) => skin?.apply(root));
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function markdown(source) {
  const chunks = [];
  const put = (html) => `\u0000${chunks.push(html) - 1}\u0000`;
  return escape(source.replaceAll('\u0000', '')).replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => put(`<pre><button type="button" class="copy-code-btn">复制</button><code>${code}</code></pre>`))
    .replace(/`([^`\n]+)`/g, (_, code) => put(`<code>${code}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => put(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`))
    .replace(/^###? (.+)$/gm, '<h3>$1</h3>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>')
    .replace(/\u0000(\d+)\u0000/g, (_, index) => chunks[index]);
}

async function mount(api) {
  const { root, agent, signal } = api;
  const $ = (id) => root.querySelector(`#${id}`);
  const sharedDialog = document.createElement('dialog');
  sharedDialog.className = 'settings-dialog shared-dialog';
  sharedDialog.setAttribute('aria-labelledby', 'shared-dialog-title');
  sharedDialog.innerHTML = '<form method="dialog" class="settings-form"><div class="dialog-header"><h2 id="shared-dialog-title"></h2></div><div class="dialog-body"><p data-shared-dialog-message></p></div><div class="dialog-footer" data-shared-dialog-actions></div></form>';
  root.append(sharedDialog);
  const sharedService = api.service('base-ui/v1');
  sharedService.showDialog = ({ title, message = '', actions = [{ label: '确定', value: true, primary: true }] }) => new Promise((resolve) => {
    const heading = sharedDialog.querySelector('#shared-dialog-title');
    const content = sharedDialog.querySelector('[data-shared-dialog-message]');
    const footer = sharedDialog.querySelector('[data-shared-dialog-actions]');
    heading.textContent = String(title || '提示');
    content.textContent = String(message);
    footer.replaceChildren(...actions.map(({ label, value, primary }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = primary ? 'btn-primary' : 'btn-secondary';
      button.textContent = String(label);
      button.addEventListener('click', () => { sharedDialog.close(); resolve(value); }, { once: true });
      return button;
    }));
    const cancel = () => resolve(null);
    sharedDialog.addEventListener('cancel', cancel, { once: true });
    sharedDialog.addEventListener('close', cancel, { once: true });
    sharedDialog.showModal();
  });
  const promptDialog = document.createElement('dialog');
  promptDialog.className = 'settings-dialog shared-dialog user-prompt-dialog';
  promptDialog.setAttribute('aria-labelledby', 'prompt-dialog-title');
  promptDialog.innerHTML = `<form method="dialog" class="settings-form"><div class="dialog-header"><h2 id="prompt-dialog-title"></h2></div><div class="dialog-body"><p data-prompt-message></p><div class="row-actions" data-prompt-options></div><div class="prompt-questions" data-prompt-questions></div><label data-prompt-answer-field><span>你的回答</span><textarea data-prompt-input rows="3"></textarea></label><p role="status" data-prompt-status></p></div><div class="dialog-footer"><button type="button" class="btn-secondary" data-prompt-cancel>取消</button><button type="submit" class="btn-primary" data-prompt-submit>提交</button></div></form>`;
  root.append(promptDialog);
  let promptState = null;
  const finishPrompt = (value) => {
    const state = promptState;
    if (!state) return;
    promptState = null;
    state.cleanup?.();
    if (promptDialog.open) promptDialog.close();
    state.resolve(value);
  };
  promptDialog.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!promptState) return;
    const value = promptState.collect();
    if (value !== undefined) finishPrompt(value);
  });
  promptDialog.querySelector('[data-prompt-cancel]').addEventListener('click', () => finishPrompt(null));
  promptDialog.addEventListener('cancel', (event) => { event.preventDefault(); finishPrompt(null); });
  promptDialog.addEventListener('close', () => { if (promptState) finishPrompt(null); });
  sharedService.showPrompt = ({ title, message = '', placeholder = '', options = [], multiple = false, questions = [], signal: promptSignal } = {}) => new Promise((resolve) => {
    if (promptState) finishPrompt(null);
    const heading = promptDialog.querySelector('#prompt-dialog-title');
    const content = promptDialog.querySelector('[data-prompt-message]');
    const input = promptDialog.querySelector('[data-prompt-input]');
    const legacyField = promptDialog.querySelector('[data-prompt-answer-field]');
    const optionBox = promptDialog.querySelector('[data-prompt-options]');
    const questionsBox = promptDialog.querySelector('[data-prompt-questions]');
    const status = promptDialog.querySelector('[data-prompt-status]');
    heading.textContent = String(title || '请回答');
    content.textContent = String(message || '');
    content.classList.toggle('hidden', !content.textContent);
    status.textContent = '';
    input.value = '';
    input.placeholder = String(placeholder || '输入回答…');
    const normalized = (Array.isArray(questions) ? questions : []).map((item) => {
      if (typeof item === 'string') return { question: item.trim(), options: [], multiple: false, placeholder: '' };
      if (!item || typeof item !== 'object') return null;
      const text = String(item.question ?? item.prompt ?? item.text ?? '').trim();
      if (!text) return null;
      const choices = Array.isArray(item.options) ? item.options.map((option) => String(option)).filter(Boolean).slice(0, 20) : [];
      return { question: text, options: choices, multiple: !!item.multiple, placeholder: item.placeholder ? String(item.placeholder) : '' };
    }).filter(Boolean).slice(0, 20);
    const choices = Array.isArray(options) ? options.map((option) => String(option)).filter(Boolean).slice(0, 20) : [];
    let collect;
    if (normalized.length) {
      content.classList.toggle('hidden', !content.textContent);
      optionBox.replaceChildren();
      optionBox.classList.add('hidden');
      legacyField.classList.add('hidden');
      questionsBox.classList.remove('hidden');
      questionsBox.replaceChildren(...normalized.map((item, index) => {
        const block = document.createElement('div');
        block.className = 'prompt-question';
        block.dataset.promptQuestion = String(index);
        const text = document.createElement('p');
        text.className = 'prompt-question-text';
        text.textContent = item.question;
        block.append(text);
        if (item.options.length) {
          const group = document.createElement('div');
          group.className = 'prompt-question-options';
          group.setAttribute('role', 'group');
          group.setAttribute('aria-label', item.question);
          for (const choice of item.options) {
            const label = document.createElement('label');
            label.className = 'checkbox-row prompt-choice';
            const control = document.createElement('input');
            control.type = item.multiple ? 'checkbox' : 'radio';
            control.name = `prompt-question-${index}`;
            control.value = choice;
            const span = document.createElement('span');
            span.textContent = choice;
            label.append(control, span);
            group.append(label);
          }
          block.append(group);
        }
        const field = document.createElement('textarea');
        field.rows = 2;
        field.placeholder = item.placeholder || (item.options.length ? '其他回答（可选）' : '输入回答…');
        field.setAttribute('aria-label', `回答：${item.question}`);
        block.append(field);
        return block;
      }));
      collect = () => {
        const answers = [];
        for (const [index, item] of normalized.entries()) {
          const block = questionsBox.querySelector(`[data-prompt-question="${index}"]`);
          const text = block.querySelector('textarea')?.value.trim() || '';
          if (item.multiple) {
            const selected = [...block.querySelectorAll('input:checked')].map((control) => control.value);
            if (text && !selected.includes(text)) selected.push(text);
            if (!selected.length) {
              status.textContent = `请回答第 ${index + 1} 个问题`;
              block.querySelector('textarea')?.focus();
              return undefined;
            }
            answers.push(selected);
          } else {
            const selected = block.querySelector('input:checked')?.value || '';
            const answer = text || selected;
            if (!answer) {
              status.textContent = `请回答第 ${index + 1} 个问题`;
              block.querySelector('textarea')?.focus();
              return undefined;
            }
            answers.push(answer);
          }
        }
        return answers;
      };
    } else {
      questionsBox.replaceChildren();
      questionsBox.classList.add('hidden');
      legacyField.classList.remove('hidden');
      optionBox.classList.remove('hidden');
      if (!choices.length) {
        optionBox.replaceChildren();
        optionBox.classList.add('hidden');
      } else if (multiple) {
        optionBox.replaceChildren(...choices.map((choice) => {
          const label = document.createElement('label');
          label.className = 'checkbox-row prompt-choice';
          const control = document.createElement('input');
          control.type = 'checkbox';
          control.value = choice;
          const span = document.createElement('span');
          span.textContent = choice;
          label.append(control, span);
          return label;
        }));
      } else {
        optionBox.replaceChildren(...choices.map((choice) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn-secondary';
          button.textContent = choice;
          button.addEventListener('click', () => finishPrompt(choice));
          return button;
        }));
      }
      collect = () => {
        if (multiple) {
          const selected = [...optionBox.querySelectorAll('input:checked')].map((control) => control.value);
          const text = input.value.trim();
          if (text && !selected.includes(text)) selected.push(text);
          if (!selected.length) {
            status.textContent = '请选择或输入回答';
            input.focus();
            return undefined;
          }
          return selected;
        }
        const value = input.value.trim();
        if (!value) {
          status.textContent = '请输入回答';
          input.focus();
          return undefined;
        }
        return value;
      };
    }
    const onAbort = () => finishPrompt(null);
    if (promptSignal?.aborted) { resolve(null); return; }
    promptSignal?.addEventListener('abort', onAbort, { once: true });
    promptState = { resolve, cleanup: () => promptSignal?.removeEventListener('abort', onAbort), collect };
    promptDialog.showModal();
    (normalized.length ? questionsBox.querySelector('input, textarea') : input)?.focus();
  });
  signal.addEventListener('abort', () => {
    finishPrompt(null);
    sharedService.showDialog = null;
    sharedService.showPrompt = null;
    sharedDialog.remove();
    promptDialog.remove();
  }, { once: true });
  const refreshQuickModel = createModelPicker($('quick-model-select'), '快捷切换模型', signal);
  const refreshUpstreamModel = createModelPicker($('cfg-model-select'), '选择上游模型', signal);
  const transcript = $('transcript');
  const composer = $('composer-form');
  const prompt = $('prompt-input');
  if (!transcript || !composer || !prompt) throw new Error('base-ui 界面需要 transcript、composer-form 和 prompt-input');

  const dialog = $('settings-dialog');
  const popup = $('slash-popup');
  const media = matchMedia('(prefers-color-scheme: light)');
  let directRun, commandPending = false, busy = false, activeCommand = 0, matches = [];
  const listen = (element, event, fn) => element?.addEventListener(event, fn, { signal });
  const scroll = () => { transcript.scrollTop = transcript.scrollHeight; };
  const add = (className, text) => {
    $('welcome-banner')?.classList.add('hidden');
    const node = document.createElement('div');
    node.className = className;
    node.textContent = text || '';
    transcript.append(node);
    scroll();
    return node;
  };
  const note = (text) => { if (text) add('msg msg-system', text); };
  const user = (text) => {
    const line = document.createElement('div');
    line.className = 'msg-line';
    line.textContent = text;
    add('msg msg-user').append(line);
    scroll();
  };
  const assistant = (streaming = true) => {
    const el = add('msg msg-assistant');
    el.innerHTML = `<div class="msg-assistant-head"><span aria-hidden="true" class="agent-spinner ${streaming ? 'spinning' : ''}"></span><span class="assistant-label">${streaming ? '思考中…' : 'Agent'}</span></div>
      <details class="thinking-box hidden"><summary>思考过程</summary><div class="thinking-content"></div></details><div class="msg-body${streaming ? ' streaming' : ''}"></div>`;
    const body = el.querySelector('.msg-body');
    const delta = (text) => { body.innerHTML = markdown(text); scroll(); };
    const started = performance.now();
    return {
      thinking(text) {
        if (!text) return;
        el.querySelector('.thinking-box').classList.remove('hidden');
        el.querySelector('.thinking-content').textContent = text;
      },
      delta,
      finish() {
        el.querySelector('.agent-spinner').classList.remove('spinning');
        el.querySelector('.assistant-label').textContent = `Agent · ${((performance.now() - started) / 1000).toFixed(1)}s`;
        body.classList.remove('streaming');
      },
      result(reply, calls) {
        if (!reply.content && !reply.thinking && calls.length) el.remove();
        else delta(reply.content || (calls.length ? '' : '(空回复)'));
      },
    };
  };
  const tool = (name, summary) => {
    const card = add('tool-card');
    card.innerHTML = `<div class="tool-header"><span class="tool-bullet pending">●</span><span class="tool-name">${escape(name)}</span><span class="tool-summary">(${escape(summary)})</span></div>`;
    const output = document.createElement('div');
    output.className = 'tool-output hidden';
    card.append(output);
    card.querySelector('.tool-header').onclick = () => output.classList.toggle('collapsed');
    return {
      output(text, status) {
        card.querySelector('.tool-bullet').className = `tool-bullet ${status}`;
        output.classList.remove('hidden');
        output.textContent = `⎿ ${text}`;
        scroll();
      },
      approve(args, abort) {
        return new Promise((resolve) => {
          const box = document.createElement('div');
          box.className = 'tool-approval';
          box.innerHTML = `<strong>确认执行 ${escape(name)}</strong><pre>${escape(JSON.stringify(args, null, 2))}</pre><div class="tool-approval-actions"><button class="btn-primary" data-choice="allow">允许</button><button class="btn-secondary" data-choice="deny">拒绝</button></div>`;
          const finish = (allow) => { abort.removeEventListener('abort', cancel); box.remove(); api.notify('tool:approval', false); resolve(allow); };
          const cancel = () => finish(false);
          if (abort.aborted) { cancel(); return; }
          abort.addEventListener('abort', cancel, { once: true });
          box.onclick = (event) => { const choice = event.target.closest('[data-choice]')?.dataset.choice; if (choice) finish(choice === 'allow'); };
          card.append(box);
          api.notify('tool:approval', true);
          scroll();
        });
      },
    };
  };
  const setBusy = (value) => {
    busy = value;
    $('btn-stop')?.classList.toggle('hidden', !value);
    $('btn-send')?.classList.toggle('hidden', value);
    for (const button of root.querySelectorAll('#btn-new-session, #btn-sessions, #session-navigation button')) button.disabled = value;
    if ($('status-text')) $('status-text').textContent = value ? 'Agent 思考 / 执行中…' : '就绪 · 输入 /help 查看命令';
  };
  const turnView = { busy: setBusy, note, user, assistant, tool };
  const openSettings = () => {
    if (!dialog) return api.manager.open();
    const s = api.settings();
    for (const [id, value] of Object.entries({ provider: s.provider, 'base-url': s.baseUrl, 'api-key': s.apiKey, model: s.model, theme: s.theme, 'mcp-url': s.mcpUrl, 'mcp-token': s.mcpToken })) {
      if ($(`cfg-${id}`)) $(`cfg-${id}`).value = value || '';
    }
    if ($('cfg-api-key')) $('cfg-api-key').type = 'password';
    if ($('cfg-permission-mode')) $('cfg-permission-mode').value = permissionModeOf(s);
    if ($('cfg-max-tool-calls')) $('cfg-max-tool-calls').value = s.maxToolCalls ?? 0;
    if ($('cfg-provider-preset')) $('cfg-provider-preset').value = '';
    fetchedModels = [];
    fetchedContexts = null;
    $('model-select-wrap')?.classList.add('hidden');
    if (!dialog.open) dialog.showModal();
  };
  const permissionModeOf = (settings) => {
    if (settings.permissionMode === 'allow' || settings.permissionMode === 'ask') return settings.permissionMode;
    return settings.autoApprove ? 'allow' : 'ask';
  };
  const refresh = () => {
    const s = api.settings();
    const theme = s.theme === 'system' ? (media.matches ? 'light' : 'dark') : s.theme;
    document.documentElement.dataset.theme = theme;
    if ($('btn-theme')) $('btn-theme').textContent = ({ system: '◐ 自动', light: '☀ 亮色', dark: '☾ 暗色' })[s.theme] || '◐ 自动';
    const models = [...new Set([s.model, ...(Array.isArray(s.availableModels) ? s.availableModels : [])].filter(Boolean))];
    $('quick-model-select')?.replaceChildren(...(models.length ? models.map((id) => new Option(id, id)) : [new Option('未配置模型', '')]));
    if ($('quick-model-select')) $('quick-model-select').value = s.model || '';
    refreshQuickModel();
    const permission = permissionModeOf(s);
    for (const button of root.querySelectorAll('[data-permission]')) {
      const active = button.dataset.permission === permission;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', String(active));
    }
    for (const button of root.querySelectorAll('[data-effort]')) button.classList.toggle('active', button.dataset.effort === s.reasoningEffort);
  };
  const cycleTheme = () => {
    const themes = ['system', 'light', 'dark'];
    api.updateSettings({ theme: themes[(themes.indexOf(api.settings().theme) + 1) % themes.length] });
  };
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
    await renderHistory();
    resetComposer();
  };
  const resetComposer = () => {
    api.notify('base-ui:panel', 'chat');
    toggleSidebar(false);
    prompt.value = '';
    prompt.style.height = 'auto';
    hidePopup();
    prompt.focus();
  };
  const sessionAction = (run) => async (event) => {
    if (busy || commandPending || agent.busy) return;
    commandPending = true;
    try { await run(event); }
    catch (error) {
      if (sessionsDialog?.open) $('session-status').textContent = error.message;
      else note(error.message);
    } finally { commandPending = false; }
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
      button.disabled = busy;
      if (id === active) button.setAttribute('aria-current', 'true');
      const fork = document.createElement('button');
      fork.type = 'button';
      fork.className = 'session-fork';
      fork.dataset.fork = id;
      fork.disabled = busy;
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
    await renderHistory();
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
    await renderHistory();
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
      await renderHistory();
      prompt.value = '';
      prompt.style.height = 'auto';
      hidePopup();
    }
    await updateSessionList();
    $('session-status').textContent = '已删除会话';
  }));
  const localCommands = new Map([
    ['/help', { desc: '查看可用命令', run: () => commands().map(({ cmd, desc }) => `${cmd}  ${desc}`).join('\n') + (api.runtime()?.example ? `\n${api.runtime().example}` : '') }],
    ['/settings', { desc: '打开模型设置', run: openSettings }],
    ['/theme', { desc: '切换主题', run: cycleTheme }],
    ['/new', { desc: '新建会话并保留旧会话', run: newConversation, managesSession: true }],
    ['/sessions', { desc: '管理会话', run: openSessions }],
    ['/clear', { desc: '清空当前会话', run: async () => {
      await agent.clear();
      await renderHistory();
    } }],
  ]);
  const commands = () => [...api.manager.commands, ...[...localCommands, ...api.commands()].map(([cmd, { desc }]) => ({ cmd, desc }))];
  const hidePopup = () => { popup?.classList.add('hidden'); matches = []; activeCommand = 0; };
  const renderPopup = () => {
    if (!popup) return;
    matches = /^\/[\w-]*$/.test(prompt.value) ? commands().filter(({ cmd }) => cmd.startsWith(prompt.value)) : [];
    if (!matches.length) { hidePopup(); return; }
    activeCommand = Math.min(activeCommand, matches.length - 1);
    popup.replaceChildren(...matches.map(({ cmd, desc }, index) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.cmd = cmd;
      el.className = `slash-item${index === activeCommand ? ' active' : ''}`;
      el.innerHTML = `<span class="slash-item-cmd">${escape(cmd)}</span><span class="slash-item-desc">${escape(desc)}</span>`;
      return el;
    }));
    popup.classList.remove('hidden');
  };
  const useCompletion = (cmd) => {
    const subcommand = cmd === '/config' || cmd === '/plugin';
    prompt.value = `${cmd}${subcommand ? ' ' : ''}`;
    hidePopup();
    if (!subcommand) composer.requestSubmit();
    else prompt.focus();
  };

  api.on('note', note);
  api.on('settings', refresh);
  api.on('mounted', () => { refresh(); scroll(); });
  let mounted = false;
  api.on('mounted', () => { mounted = true; });
  signal.addEventListener('abort', () => { if (mounted) delete document.documentElement.dataset.theme; directRun?.abort(); }, { once: true });
  listen(media, 'change', refresh);
  listen($('btn-theme'), 'click', cycleTheme);
  listen($('btn-settings'), 'click', openSettings);
  listen($('btn-close-settings'), 'click', () => dialog.close());
  listen($('btn-stop'), 'click', () => { directRun?.abort(); agent.stop(); });
  listen($('btn-sync'), 'click', async () => {
    if (busy || commandPending) return;
    try { note(`已同步 ${await agent.task(() => api.runtime()?.sync()) ?? 0} 个文件`); } catch (error) { note(error.message); }
  });
  listen($('quick-model-select'), 'change', (event) => api.updateSettings({ model: event.target.value }));
  listen($('permission-bar'), 'click', (event) => {
    const permission = event.target.closest('[data-permission]')?.dataset.permission;
    if (permission) api.updateSettings({ permissionMode: permission, autoApprove: permission === 'allow' });
  });
  listen($('effort-bar'), 'click', (event) => {
    const effort = event.target.closest('[data-effort]')?.dataset.effort;
    if (effort) api.updateSettings({ reasoningEffort: effort });
  });
  listen($('btn-toggle-key'), 'click', () => { const key = $('cfg-api-key'); key.type = key.type === 'password' ? 'text' : 'password'; });
  listen($('btn-reset-settings'), 'click', () => { api.resetSettings(); openSettings(); });
  const get = (id) => $(`cfg-${id}`)?.value.trim() || '';
  const presets = (api.config.providers || []).filter((preset) => api.provider(preset.provider));
  $('cfg-provider')?.replaceChildren(...[...api.providers()].map(([id, p]) => new Option(p.label || id, id)));
  $('cfg-provider-preset')?.append(...presets.map((preset) => new Option(preset.label || preset.id, preset.id)));
  listen($('cfg-provider-preset'), 'change', (event) => {
    const preset = presets.find((p) => p.id === event.target.value);
    if (!preset) return;
    $('cfg-provider').value = preset.provider;
    $('cfg-base-url').value = preset.baseUrl;
    $('cfg-model').value = preset.model || '';
    $('cfg-api-key').value = '';
    fetchedModels = [];
    fetchedContexts = null;
    $('model-select-wrap')?.classList.add('hidden');
  });
  let fetchedModels = [];
  let fetchedContexts = null;
  for (const id of ['cfg-provider', 'cfg-base-url', 'cfg-api-key']) listen($(id), 'input', () => {
    fetchedModels = [];
    fetchedContexts = null;
    $('model-select-wrap')?.classList.add('hidden');
  });
  listen($('btn-fetch-models'), 'click', async (event) => {
    const button = event.currentTarget;
    const status = $('models-fetch-status');
    button.disabled = true;
    status.textContent = '正在获取…';
    try {
      const p = api.provider(get('provider'));
      if (!p?.fetchModels) throw new Error('此提供商不支持获取模型列表');
      const baseUrl = get('base-url'), apiKey = get('api-key'), provider = get('provider');
      const info = typeof p.fetchModelInfo === 'function'
        ? await p.fetchModelInfo({ baseUrl, apiKey })
        : { models: await p.fetchModels({ baseUrl, apiKey }), contexts: {} };
      const models = Array.isArray(info?.models) ? info.models : [];
      if (baseUrl !== get('base-url') || apiKey !== get('api-key') || provider !== get('provider') || !dialog.open) return;
      fetchedModels = models;
      fetchedContexts = info?.contexts && typeof info.contexts === 'object' && !Array.isArray(info.contexts) ? info.contexts : {};
      const select = $('cfg-model-select');
      select.replaceChildren(...fetchedModels.map((id) => new Option(id, id)));
      $('model-select-wrap').classList.toggle('hidden', !fetchedModels.length);
      if (fetchedModels.length) select.value = $('cfg-model').value = fetchedModels.includes(get('model')) ? get('model') : fetchedModels[0];
      refreshUpstreamModel();
      status.textContent = `已获取 ${fetchedModels.length} 个模型`;
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  listen($('cfg-model-select'), 'change', (event) => { $('cfg-model').value = event.target.value; });
  const mcp = api.service('mcp');
  const mcpSection = root.querySelector('[data-feature="mcp"]');
  if (!mcp) mcpSection?.remove();
  listen($('btn-test-mcp'), 'click', async () => {
    const status = $('mcp-test-result');
    try { status.textContent = `已连接 ${ (await mcp.connect(get('mcp-url'), get('mcp-token'))).length } 个工具`; }
    catch (error) { status.textContent = error.message; }
  });
  listen($('settings-form'), 'submit', async (event) => {
    event.preventDefault();
    const previous = api.settings();
    const provider = get('provider'), baseUrl = get('base-url');
    const permissionControl = $('cfg-permission-mode');
    const permissionMode = permissionControl ? (permissionControl.value === 'ask' ? 'ask' : 'allow') : permissionModeOf(previous);
    const sameEndpoint = provider === previous.provider && baseUrl === previous.baseUrl;
    const patch = { provider, baseUrl, apiKey: get('api-key'), model: get('model'), theme: get('theme'),
      permissionMode, autoApprove: permissionMode === 'allow',
      availableModels: fetchedModels.length ? fetchedModels : (sameEndpoint ? previous.availableModels : []),
      modelContextWindows: fetchedModels.length && fetchedContexts ? fetchedContexts : (sameEndpoint ? previous.modelContextWindows : {}) };
    if ($('cfg-max-tool-calls')) patch.maxToolCalls = Number(get('max-tool-calls'));
    if (mcp) Object.assign(patch, { mcpUrl: get('mcp-url'), mcpToken: get('mcp-token') });
    api.updateSettings(patch);
    dialog.close();
    if (mcp) {
      try { await mcp.connect(patch.mcpUrl, patch.mcpToken); }
      catch (error) { note(`MCP 连接失败：${error.message}`); }
    }
  });
  listen(transcript, 'click', async (event) => {
    const button = event.target.closest('.copy-code-btn');
    if (!button) return;
    try { await navigator.clipboard.writeText(button.nextElementSibling.textContent); button.textContent = '已复制'; }
    catch { button.textContent = '复制失败'; }
  });
  listen(prompt, 'input', () => {
    prompt.style.height = 'auto';
    prompt.style.height = `${Math.min(prompt.scrollHeight, 180)}px`;
    renderPopup();
  });
  listen(popup, 'click', (event) => { const cmd = event.target.closest('[data-cmd]')?.dataset.cmd; if (cmd) useCompletion(cmd); });
  listen(prompt, 'keydown', (event) => {
    if (event.isComposing) return;
    if (matches.length) {
      if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        activeCommand = (activeCommand + matches.length + (event.key === 'ArrowUp' ? -1 : 1)) % matches.length;
        renderPopup();
        return;
      }
      if (event.key === 'Escape') { hidePopup(); return; }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !matches.some((item) => item.cmd === prompt.value))) {
        event.preventDefault();
        useCompletion(matches[activeCommand].cmd);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); composer.requestSubmit(); }
  });
  listen(composer, 'submit', async (event) => {
    event.preventDefault();
    const text = prompt.value.trim();
    if (!text || busy || commandPending) return;
    prompt.value = '';
    prompt.style.height = 'auto';
    hidePopup();
    commandPending = true;
    try {
      if (/^\/(config|plugin)(?:\s|$)/.test(text)) {
        const output = await api.manager.command(text);
        if (signal.aborted) api.manager.announce(output);
        else note(output);
      } else if (text.startsWith('/')) {
        const [name, ...args] = text.split(/\s+/);
        const command = localCommands.get(name) || new Map(api.commands()).get(name);
        if (!command) throw new Error(`未知命令 ${name}，输入 /help 查看帮助`);
        const run = () => command.run(args, { view: turnView });
        note(await (command.managesSession || command.managesTask ? run() : agent.task(run)));
      } else if (text.startsWith('!')) {
        const runtime = api.runtime();
        if (!runtime) throw new Error('没有启用执行环境');
        const code = text.slice(1).trim();
        if (!code) return;
        directRun = new AbortController();
        setBusy(true);
        try {
          const name = runtime.language === 'shell' ? 'bash' : 'run_js';
          user(text);
          const card = tool(name, code);
          await agent.localTool({ name, input: text, summary: code, output: card.output, run: async () => {
            const { stdout, stderr, exitCode } = await runtime.run(code, { signal: directRun.signal });
            return { content: [stdout, stderr, `[exit_code: ${exitCode}]`].filter(Boolean).join('\n'), status: exitCode === 0 ? 'done' : 'error' };
          } });
        }
        finally { directRun = null; setBusy(false); }
      } else {
        await agent.submit(text, turnView);
      }
    } catch (error) { note(error.name === 'AbortError' ? '已中止本次生成' : error.message); }
    finally { commandPending = false; }
  });
  listen($('starter-chips'), 'click', (event) => {
    const button = event.target.closest('.starter-chip');
    if (!button || busy || commandPending) return;
    prompt.value = button.hasAttribute('data-runtime-example') ? api.runtime()?.example || '/sandbox' : button.dataset.prompt;
    composer.requestSubmit();
  });
  const runtime = api.runtime();
  if ($('storage-badge')) $('storage-badge').textContent = api.store.mode.toUpperCase();
  if ($('sandbox-badge')) $('sandbox-badge').querySelector('.badge-text').textContent = runtime?.label || '无执行环境';
  $('sandbox-badge')?.classList.toggle('ready', !!runtime);
  const renderTool = (name, summary, message) => tool(name, summary).output(
    message.status === 'interrupted' ? '执行未完成（页面已刷新或关闭）' : message.content,
    message.status === 'interrupted' || message.status === 'error' || (!message.status && /^Error:/.test(message.content)) ? 'error' : 'done',
  );
  const renderHistory = async () => {
    const history = await agent.history();
    transcript.querySelectorAll('.msg, .tool-card').forEach((node) => node.remove());
    $('welcome-banner')?.classList.remove('hidden');
    const toolCalls = new Map();
    for (const m of history) {
      if (m.role === 'user') {
        if (m.compacted) note(m.content);
        else user(m.content);
      }
      else if (m.role === 'system') note(m.content);
      else if (m.role === 'assistant') {
        if (m.content) assistant(false).delta(m.content);
        for (const call of m.tool_calls || []) toolCalls.set(call.id, call.function);
      } else if (m.role === 'tool') {
        const call = toolCalls.get(m.tool_call_id);
        renderTool(call?.name || '工具调用', m.summary ?? (call?.arguments || '').slice(0, 80), m);
      } else if (m.role === 'local_tool') {
        user(m.input);
        renderTool(m.name, m.summary, m);
      }
    }
  };
  api.on('history:changed', () => { void renderHistory(); });
  await renderHistory();
  await updateSidebar();
}
