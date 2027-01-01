// Chat transcript rendering: user / tool messages, notes, media previews and
// history replay. Assistant streaming cards live in assistant.js.

import { messageParts, messageText, partDataUrl } from '../../js/core/messages.js';
import { createAssistant } from './assistant.js';
import { escape, formatBytes, safeUrl } from './utils.js';

export function createTranscript(app) {
  const { api, root, agent, signal, $, listen, markdownExtensions = [] } = app;
  const { openLightbox } = app;
  const transcript = $('transcript');

  const isNearBottom = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
  const scrollToBottom = () => {
    const previous = transcript.style.scrollBehavior;
    transcript.style.scrollBehavior = 'auto';
    transcript.scrollTop = transcript.scrollHeight;
    transcript.style.scrollBehavior = previous;
  };
  const scroll = (force = false) => {
    if (force || isNearBottom()) scrollToBottom();
  };
  const updateRetryButtons = () => {
    transcript.querySelectorAll('.is-latest-retry').forEach((node) => node.classList.remove('is-latest-retry'));
    const assistants = transcript.querySelectorAll('.msg-assistant');
    if (assistants.length) assistants[assistants.length - 1].classList.add('is-latest-retry');
  };

  const add = (className, text, { forceScroll = false, skipScroll = false } = {}) => {
    $('welcome-banner')?.classList.add('hidden');
    const node = document.createElement('div');
    node.className = className;
    node.textContent = text || '';
    transcript.append(node);
    if (!skipScroll) scroll(forceScroll);
    return node;
  };

  const note = (text, options = {}) => {
    if (!text) return null;
    const node = add('msg msg-system', text, { skipScroll: Boolean(options.skipScroll) });
    if (options.retry && typeof agent.retryLast === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'msg-action-btn msg-retry-inline';
      btn.textContent = '重试上一轮';
      btn.addEventListener('click', () => { void handleRetry(); }, { signal });
      node.append(btn);
    }
    return node;
  };

  const renderMediaPart = (part, container) => {
    const url = safeUrl(partDataUrl(part) || part.url || '');
    if (!url) return false;
    const name = part.name || (part.type === 'image' ? 'image.png' : part.type === 'audio' ? 'audio' : part.type === 'video' ? 'video' : 'document.pdf');
    if (part.type === 'image') {
      const figure = document.createElement('figure');
      figure.className = 'msg-media-item msg-media-image';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'msg-media-img-btn';
      btn.title = `放大查看 ${name}`;
      btn.setAttribute('aria-label', `放大查看 ${name}`);
      const img = document.createElement('img');
      img.className = 'msg-media-img';
      img.src = url;
      img.alt = name;
      img.loading = 'lazy';
      btn.append(img);
      btn.addEventListener('click', () => openLightbox(url, name));
      const caption = document.createElement('figcaption');
      caption.className = 'msg-media-caption';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'msg-media-name';
      nameSpan.textContent = name;
      const dl = document.createElement('a');
      dl.className = 'msg-media-download';
      dl.href = url;
      dl.download = name;
      dl.textContent = '下载';
      caption.append(nameSpan, dl);
      figure.append(btn, caption);
      container.append(figure);
      return true;
    }
    if (part.type === 'audio') {
      const wrap = document.createElement('div');
      wrap.className = 'msg-media-item msg-media-audio';
      const label = document.createElement('div');
      label.className = 'msg-media-label';
      label.textContent = `♪ ${name}${part.size ? ` · ${formatBytes(part.size)}` : ''}`;
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = url;
      wrap.append(label, audio);
      container.append(wrap);
      return true;
    }
    if (part.type === 'video') {
      const wrap = document.createElement('div');
      wrap.className = 'msg-media-item msg-media-video';
      const label = document.createElement('div');
      label.className = 'msg-media-label';
      label.textContent = `▶ ${name}${part.size ? ` · ${formatBytes(part.size)}` : ''}`;
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.src = url;
      wrap.append(label, video);
      container.append(wrap);
      return true;
    }
    if (part.type === 'file') {
      const pill = document.createElement('div');
      pill.className = 'msg-media-item msg-media-file';
      const icon = document.createElement('span');
      icon.className = 'msg-file-icon';
      icon.textContent = 'PDF';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'msg-file-name';
      nameSpan.textContent = name;
      pill.append(icon, nameSpan);
      if (part.size) {
        const sizeSpan = document.createElement('span');
        sizeSpan.className = 'msg-file-size';
        sizeSpan.textContent = formatBytes(part.size);
        pill.append(sizeSpan);
      }
      const dl = document.createElement('a');
      dl.className = 'msg-media-download';
      dl.href = url;
      dl.download = name;
      dl.textContent = '下载';
      pill.append(dl);
      container.append(pill);
      return true;
    }
    return false;
  };

  const user = (content, { skipScroll = false } = {}) => {
    const el = add('msg msg-user', '', { forceScroll: !skipScroll, skipScroll });
    const parts = messageParts(content);
    const mediaParts = parts.filter((part) => part.type !== 'text');
    const textValue = parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    if (mediaParts.length) {
      const mediaBox = document.createElement('div');
      mediaBox.className = 'msg-media msg-user-media';
      let rendered = 0;
      for (const part of mediaParts) {
        if (renderMediaPart(part, mediaBox)) rendered++;
      }
      if (rendered) el.append(mediaBox);
    }
    if (textValue || !mediaParts.length) {
      const line = document.createElement('div');
      line.className = 'msg-line';
      line.textContent = textValue;
      el.append(line);
    }
    if (!skipScroll) scroll(true);
    return el;
  };

  const handleRetry = async () => {
    if (app.busy || app.commandPending || agent.busy || typeof agent.retryLast !== 'function') return;
    app.commandPending = true;
    try {
      await agent.retryLast(turnView);
    } catch (error) {
      note(error.name === 'AbortError' ? '已中止本次生成' : error.message, { retry: error.name !== 'AbortError' });
    } finally {
      app.commandPending = false;
      updateRetryButtons();
    }
  };

  const assistant = createAssistant({
    api,
    add,
    isNearBottom,
    scrollToBottom,
    markdownExtensions,
    renderMediaPart,
    updateRetryButtons,
    handleRetry,
  });
  const tool = (name, summary, { skipScroll = false } = {}) => {
    const card = add('tool-card', '', { skipScroll });
    card.innerHTML = `<div class="tool-header"><span class="tool-bullet pending">●</span><span class="tool-name">${escape(name)}</span><span class="tool-summary">(${escape(summary)})</span></div>`;
    const output = document.createElement('div');
    output.className = 'tool-output hidden';
    card.append(output);
    card.querySelector('.tool-header').onclick = () => output.classList.toggle('collapsed');
    return {
      output(text, status) {
        card.querySelector('.tool-bullet').className = `tool-bullet ${status}`;
        output.classList.remove('hidden');
        const parts = Array.isArray(text) ? messageParts(text) : null;
        const mediaParts = parts ? parts.filter((part) => part.type !== 'text') : [];
        if (!mediaParts.length) {
          output.textContent = `⎿ ${typeof text === 'string' ? text : messageText(text)}`;
        } else {
          output.replaceChildren();
          const textValue = messageText(text);
          if (textValue) {
            const line = document.createElement('div');
            line.className = 'tool-output-text';
            line.textContent = `⎿ ${textValue}`;
            output.append(line);
          }
          const box = document.createElement('div');
          box.className = 'tool-output-media';
          let rendered = 0;
          for (const part of mediaParts) if (renderMediaPart(part, box)) rendered++;
          if (rendered) output.append(box);
        }
        if (!skipScroll) scroll(false);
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
          scroll(false);
        });
      },
      prompt(options = {}, abort = options.signal) {
        return new Promise((resolve) => {
          if (abort?.aborted) { resolve(null); return; }
          const box = document.createElement('div');
          box.className = 'tool-prompt';
          const title = document.createElement('strong');
          title.textContent = String(options.title || '请回答');
          const form = document.createElement('form');
          form.className = 'prompt-form';
          const content = document.createElement('p');
          content.className = 'prompt-message';
          content.dataset.promptMessage = '';
          const optionBox = document.createElement('div');
          optionBox.className = 'row-actions';
          optionBox.dataset.promptOptions = '';
          const questionsBox = document.createElement('div');
          questionsBox.className = 'prompt-questions';
          questionsBox.dataset.promptQuestions = '';
          const legacyField = document.createElement('label');
          legacyField.dataset.promptAnswerField = '';
          const fieldLabel = document.createElement('span');
          fieldLabel.textContent = '你的回答';
          const input = document.createElement('textarea');
          input.rows = 3;
          input.dataset.promptInput = '';
          legacyField.append(fieldLabel, input);
          const status = document.createElement('p');
          status.setAttribute('role', 'status');
          status.dataset.promptStatus = '';
          form.append(content, optionBox, questionsBox, legacyField, status);
          const actions = document.createElement('div');
          actions.className = 'tool-approval-actions';
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn-secondary';
          cancelBtn.textContent = '取消';
          const submitBtn = document.createElement('button');
          submitBtn.type = 'submit';
          submitBtn.className = 'btn-primary';
          submitBtn.textContent = '提交';
          actions.append(cancelBtn, submitBtn);
          const { collect, normalized } = app.setupPromptFields({
            content, input, legacyField, optionBox, questionsBox, status,
            message: options.message,
            placeholder: options.placeholder,
            options: options.options,
            multiple: options.multiple,
            questions: options.questions,
            onQuickChoice: (choice) => finish(choice),
          });
          const finish = (value) => {
            abort?.removeEventListener?.('abort', onAbort);
            box.remove();
            resolve(value);
          };
          const onAbort = () => finish(null);
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            const value = collect();
            if (value !== undefined) finish(value);
          });
          cancelBtn.addEventListener('click', () => finish(null));
          abort?.addEventListener('abort', onAbort, { once: true });
          form.append(actions);
          box.append(title, form);
          card.append(box);
          scroll(false);
          (normalized.length ? questionsBox.querySelector('input, textarea') : input)?.focus({ preventScroll: true });
        });
      },
    };
  };

  const setBusy = (value) => {
    app.busy = value;
    $('btn-stop')?.classList.toggle('hidden', !value);
    $('btn-send')?.classList.toggle('hidden', value);
    for (const button of root.querySelectorAll('#btn-new-session, #btn-sessions, #session-navigation button, .msg-retry-btn, .msg-retry-inline')) {
      button.disabled = value;
    }
    if ($('status-text')) $('status-text').textContent = value ? 'Agent 思考 / 执行中…' : '就绪 · 输入 /help 查看命令';
  };
  const turnView = { busy: setBusy, note, user, assistant, tool };

  listen(transcript, 'click', async (event) => {
    const button = event.target.closest('.copy-code-btn');
    if (!button) return;
    const codeEl = button.closest('.code-block')?.querySelector('code') || button.nextElementSibling;
    try { await navigator.clipboard.writeText(codeEl?.textContent || ''); button.textContent = '已复制'; }
    catch { button.textContent = '复制失败'; }
    setTimeout(() => { button.textContent = '复制'; }, 1500);
  });

  const renderTool = (name, summary, message, opts = {}) => tool(name, summary, opts).output(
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
        if (m.compacted) note(m.content, { skipScroll: true });
        else user(m.content, { skipScroll: true });
      } else if (m.role === 'system') {
        note(m.content, { skipScroll: true });
      } else if (m.role === 'assistant') {
        const hasContent = Array.isArray(m.content) ? m.content.length > 0 : Boolean(m.content);
        const hasImages = Array.isArray(m.images) && m.images.length > 0;
        const hasThinking = Boolean(m.thinking);
        if (hasContent || hasImages || hasThinking) {
          assistant(false, { skipScroll: true }).result(m, m.tool_calls || []);
        }
        for (const call of m.tool_calls || []) toolCalls.set(call.id, call.function);
      } else if (m.role === 'tool') {
        const call = toolCalls.get(m.tool_call_id);
        renderTool(call?.name || '工具调用', m.summary ?? (call?.arguments || '').slice(0, 80), m, { skipScroll: true });
      } else if (m.role === 'local_tool') {
        user(m.input, { skipScroll: true });
        renderTool(m.name, m.summary, m, { skipScroll: true });
      }
    }
    updateRetryButtons();
    scroll(true);
    void app.updateContextUsage();
  };

  return { add, note, user, assistant, tool, setBusy, turnView, updateRetryButtons, scroll, handleRetry, renderHistory };
}
