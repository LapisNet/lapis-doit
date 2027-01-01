// Composer: attachments, modality badges, slash-command completion and submit.

import {
  DEFAULT_ATTACHMENT_MAX_BYTES,
  DEFAULT_MESSAGE_MAX_BYTES,
} from '../../js/core/messages.js';
import {
  INPUT_MODALITY_KEYS,
  MODALITY_FULL_LABELS,
  MODALITY_SHORT_LABELS,
} from './constants.js';
import { effectiveModalities, formatInputModalities } from './modalities.js';
import {
  audioFormatFrom,
  escape,
  formatBytes,
  isTextFile,
  readFileAsDataUrl,
} from './utils.js';

export function createComposer(app) {
  const { api, signal, $, listen, composer, prompt, popup, attachmentsEl, attachmentInput, modalityBadgesBtn } = app;
  const { openLightbox } = app;

  let attachmentSeq = 0;
  let matches = [];
  let activeCommand = 0;

  const renderModalityBadges = () => {
    if (!modalityBadgesBtn) return;
    const eff = effectiveModalities(api);
    const active = INPUT_MODALITY_KEYS.filter((k) => eff.input.includes(k));
    const spec = formatInputModalities(eff.input);
    if (active.length) {
      modalityBadgesBtn.replaceChildren(...active.map((k) => {
        const badge = document.createElement('span');
        badge.className = 'modality-badge';
        badge.textContent = MODALITY_SHORT_LABELS[k];
        return badge;
      }));
      modalityBadgesBtn.title = `当前模型 ${spec}（支持：文本、${active.map((k) => MODALITY_FULL_LABELS[k]).join('、')}，点击打开设置调整）`;
    } else {
      const badge = document.createElement('span');
      badge.className = 'modality-badge is-text';
      badge.textContent = '纯文本';
      modalityBadgesBtn.replaceChildren(badge);
      modalityBadgesBtn.title = `当前模型 ${spec}（仅启用文本输入，点击打开设置调整）`;
    }
  };

  const renderAttachmentChips = () => {
    if (!attachmentsEl) return;
    attachmentsEl.classList.toggle('hidden', !app.pendingAttachments.length);
    if (!app.pendingAttachments.length) {
      attachmentsEl.replaceChildren();
      return;
    }
    const eff = effectiveModalities(api);
    attachmentsEl.replaceChildren(...app.pendingAttachments.map((item) => {
      const unsupported = item.modality !== 'text' && !eff.input.includes(item.modality);
      const chip = document.createElement('div');
      chip.className = `attachment-chip${unsupported ? ' is-unsupported' : ''}`;
      if (unsupported) {
        chip.title = `当前模型未启用「${MODALITY_FULL_LABELS[item.modality]}」输入模态，请点击模态徽章或打开设置开启`;
      } else {
        chip.title = `${item.name} (${formatBytes(item.size)})`;
      }
      if (item.modality === 'image' && item.previewUrl) {
        const thumbBtn = document.createElement('button');
        thumbBtn.type = 'button';
        thumbBtn.className = 'attachment-thumb-btn';
        thumbBtn.setAttribute('aria-label', `预览 ${item.name}`);
        const img = document.createElement('img');
        img.className = 'attachment-thumb';
        img.src = item.previewUrl;
        img.alt = item.name;
        thumbBtn.append(img);
        thumbBtn.addEventListener('click', () => openLightbox(item.previewUrl, item.name));
        chip.append(thumbBtn);
      } else {
        const icon = document.createElement('span');
        icon.className = `attachment-icon is-${item.modality}`;
        icon.textContent = ({ audio: '♪', video: '▶', file: 'PDF', text: 'TXT' })[item.modality] || 'FILE';
        chip.append(icon);
      }
      const meta = document.createElement('span');
      meta.className = 'attachment-meta';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'attachment-name';
      nameSpan.textContent = item.name;
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'attachment-size';
      sizeSpan.textContent = formatBytes(item.size);
      meta.append(nameSpan, sizeSpan);
      chip.append(meta);
      if (unsupported) {
        const warn = document.createElement('span');
        warn.className = 'attachment-warn';
        warn.textContent = '未启用';
        chip.append(warn);
      }
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'attachment-remove';
      removeBtn.textContent = '✕';
      removeBtn.setAttribute('aria-label', `移除 ${item.name}`);
      removeBtn.addEventListener('click', () => {
        app.pendingAttachments = app.pendingAttachments.filter((entry) => entry.id !== item.id);
        renderAttachmentChips();
      });
      chip.append(removeBtn);
      return chip;
    }));
  };

  const clearAttachments = () => {
    if (!app.pendingAttachments.length) return;
    app.pendingAttachments = [];
    renderAttachmentChips();
  };

  const addFiles = async (fileList) => {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    let totalBytes = app.pendingAttachments.reduce((sum, item) => sum + item.size, 0);
    for (const file of files) {
      if (file.size > DEFAULT_ATTACHMENT_MAX_BYTES) {
        app.note(`附件过大：${file.name}（${formatBytes(file.size)}），单个附件上限为 ${formatBytes(DEFAULT_ATTACHMENT_MAX_BYTES)}`);
        continue;
      }
      if (totalBytes + file.size > DEFAULT_MESSAGE_MAX_BYTES) {
        app.note(`附件总大小超出限制：当前消息上限为 ${formatBytes(DEFAULT_MESSAGE_MAX_BYTES)}`);
        break;
      }
      try {
        const mime = String(file.type || '').toLowerCase().split(';')[0];
        let item;
        if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
          const dataUrl = await readFileAsDataUrl(file);
          const data = dataUrl.split(',')[1] || '';
          item = {
            id: ++attachmentSeq,
            name: file.name || 'image.png',
            size: file.size,
            modality: 'image',
            previewUrl: dataUrl,
            part: { type: 'image', mediaType: mime, data, name: file.name || 'image.png', size: file.size },
          };
        } else if (mime.startsWith('audio/')) {
          const dataUrl = await readFileAsDataUrl(file);
          const data = dataUrl.split(',')[1] || '';
          const format = audioFormatFrom(file);
          item = {
            id: ++attachmentSeq,
            name: file.name || `audio.${format}`,
            size: file.size,
            modality: 'audio',
            part: { type: 'audio', mediaType: mime || `audio/${format}`, format, data, name: file.name || `audio.${format}`, size: file.size },
          };
        } else if (mime.startsWith('video/')) {
          const dataUrl = await readFileAsDataUrl(file);
          const data = dataUrl.split(',')[1] || '';
          item = {
            id: ++attachmentSeq,
            name: file.name || 'video.mp4',
            size: file.size,
            modality: 'video',
            part: { type: 'video', mediaType: mime || 'video/mp4', data, name: file.name || 'video.mp4', size: file.size },
          };
        } else if (mime === 'application/pdf' || /\.pdf$/i.test(file.name)) {
          const dataUrl = await readFileAsDataUrl(file);
          const data = dataUrl.split(',')[1] || '';
          item = {
            id: ++attachmentSeq,
            name: file.name || 'document.pdf',
            size: file.size,
            modality: 'file',
            part: { type: 'file', mediaType: 'application/pdf', data, name: file.name || 'document.pdf', size: file.size },
          };
        } else if (isTextFile(file)) {
          const text = await file.text();
          const name = file.name || 'note.txt';
          item = {
            id: ++attachmentSeq,
            name,
            size: file.size,
            modality: 'text',
            part: { type: 'text', text: `[附件: ${name}]\n${text}` },
          };
        } else {
          app.note(`不支持的文件类型：${file.name}（${file.type || '未知'}）`);
          continue;
        }
        app.pendingAttachments.push(item);
        totalBytes += file.size;
      } catch (error) {
        app.note(error.message || `读取附件失败：${file.name}`);
      }
    }
    renderAttachmentChips();
  };

  const localCommands = new Map([
    ['/help', { desc: '查看可用命令', run: () => commands().map(({ cmd, desc }) => `${cmd}  ${desc}`).join('\n') + (api.runtime()?.example ? `\n${api.runtime().example}` : '') }],
    ['/settings', { desc: '打开模型设置', run: app.openSettings }],
    ['/theme', { desc: '切换主题', run: app.cycleTheme }],
    ['/new', { desc: '新建会话并保留旧会话', run: app.newConversation, managesSession: true }],
    ['/sessions', { desc: '管理会话', run: app.openSessions }],
    ['/clear', { desc: '清空当前会话', run: async () => {
      await app.agent.clear();
      app.clearAttachments();
      await app.renderHistory();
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

  listen($('btn-attach'), 'click', () => attachmentInput?.click());
  listen(attachmentInput, 'change', async ({ target }) => {
    const files = [...(target.files || [])];
    target.value = '';
    await addFiles(files);
  });
  listen(prompt, 'paste', (event) => {
    const dt = event.clipboardData;
    if (!dt) return;
    const files = [];
    if (dt.files?.length) {
      files.push(...dt.files);
    } else if (dt.items?.length) {
      for (const item of dt.items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (!files.length) return;
    const hasText = Boolean(dt.getData('text/plain'));
    if (!hasText) event.preventDefault();
    void addFiles(files);
  });
  let dragDepth = 0;
  const hasFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  listen(composer, 'dragenter', (event) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    dragDepth++;
    composer.classList.add('is-dragging');
  });
  listen(composer, 'dragover', (event) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  listen(composer, 'dragleave', () => {
    if (!dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) composer.classList.remove('is-dragging');
  });
  listen(composer, 'drop', (event) => {
    dragDepth = 0;
    composer.classList.remove('is-dragging');
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    void addFiles(event.dataTransfer.files);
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
    const attachments = app.pendingAttachments;
    if ((!text && !attachments.length) || app.busy || app.commandPending) return;

    const isSlash = !attachments.length && text.startsWith('/');
    const isDirect = !attachments.length && text.startsWith('!');
    if (!isSlash && !isDirect && attachments.length) {
      const eff = effectiveModalities(api);
      const missing = [...new Set(
        attachments
          .filter((item) => item.modality !== 'text' && !eff.input.includes(item.modality))
          .map((item) => MODALITY_FULL_LABELS[item.modality] || item.modality),
      )];
      if (missing.length) {
        app.note(`当前模型未启用以下输入模态：${missing.join('、')}。请点击工具栏模态徽章或打开「设置」开启对应模态后再发送，或移除相关附件。`);
        return;
      }
    }

    prompt.value = '';
    prompt.style.height = 'auto';
    hidePopup();
    app.commandPending = true;
    try {
      if (/^\/(config|plugin)(?:\s|$)/.test(text) && !attachments.length) {
        const output = await api.manager.command(text);
        if (signal.aborted) api.manager.announce(output);
        else app.note(output);
      } else if (text.startsWith('/') && !attachments.length) {
        const [name, ...args] = text.split(/\s+/);
        const command = localCommands.get(name) || new Map(api.commands()).get(name);
        if (!command) throw new Error(`未知命令 ${name}，输入 /help 查看帮助`);
        const run = () => command.run(args, { view: app.turnView });
        app.note(await (command.managesSession || command.managesTask ? run() : app.agent.task(run)));
      } else if (text.startsWith('!') && !attachments.length) {
        const runtime = api.runtime();
        if (!runtime) throw new Error('没有启用执行环境');
        const code = text.slice(1).trim();
        if (!code) return;
        app.directRun = new AbortController();
        app.setBusy(true);
        try {
          const name = runtime.language === 'shell' ? 'bash' : 'run_js';
          app.user(text);
          const card = app.tool(name, code);
          await app.agent.localTool({ name, input: text, summary: code, output: card.output, run: async () => {
            const { stdout, stderr, exitCode } = await runtime.run(code, { signal: app.directRun.signal });
            return { content: [stdout, stderr, `[exit_code: ${exitCode}]`].filter(Boolean).join('\n'), status: exitCode === 0 ? 'done' : 'error' };
          } });
        }
        finally { app.directRun = null; app.setBusy(false); }
      } else {
        const parts = attachments.map((item) => item.part);
        clearAttachments();
        if (parts.length) await app.agent.submit({ text, parts }, app.turnView);
        else await app.agent.submit(text, app.turnView);
      }
    } catch (error) {
      app.note(error.name === 'AbortError' ? '已中止本次生成' : error.message, { retry: error.name !== 'AbortError' });
    } finally { app.commandPending = false; }
  });

  listen($('starter-chips'), 'click', (event) => {
    const button = event.target.closest('.starter-chip');
    if (!button || app.busy || app.commandPending) return;
    prompt.value = button.hasAttribute('data-runtime-example') ? api.runtime()?.example || '/sandbox' : button.dataset.prompt;
    composer.requestSubmit();
  });

  return { renderModalityBadges, renderAttachmentChips, clearAttachments, addFiles, commands, hidePopup, renderPopup, useCompletion };
}
