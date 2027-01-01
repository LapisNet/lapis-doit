// Assistant message card: streaming text / thinking rendering and result replay.

import { messageParts, messageText, partDataUrl } from '../../js/core/messages.js';
import { markdown } from './markdown.js';
import {
  formatDuration,
  leadingExcerpt,
  streamRenderInterval,
  trailingExcerpt,
} from './utils.js';

export function createAssistant({
  api,
  add,
  isNearBottom,
  scrollToBottom,
  markdownExtensions,
  renderMediaPart,
  updateRetryButtons,
  handleRetry,
}) {
  const assistant = (streaming = true, { skipScroll = false } = {}) => {
    const el = add('msg msg-assistant', '', { skipScroll });
    el.innerHTML = `<div class="msg-assistant-head">
        <span aria-hidden="true" class="agent-spinner ${streaming ? 'spinning' : ''}"></span>
        <span class="assistant-label">${streaming ? '思考中…' : 'Agent'}</span>
        <div class="msg-actions">
          <button type="button" class="msg-action-btn msg-copy-btn" title="复制回复" aria-label="复制回复">复制</button>
          <button type="button" class="msg-action-btn msg-retry-btn" title="重试上一轮" aria-label="重试上一轮">重试</button>
        </div>
      </div>
      <div class="thinking-box hidden" data-thinking-state="collapsed">
        <button type="button" class="thinking-toggle" aria-expanded="false">
          <span class="thinking-chevron" aria-hidden="true">▸</span>
          <span class="thinking-title">思考中…</span>
          <span class="thinking-meta"></span>
          <span class="thinking-action">展开</span>
        </button>
        <div class="thinking-preview"></div>
        <div class="thinking-content" hidden>
          <div class="thinking-text"></div>
          <button type="button" class="thinking-collapse-btn hidden">收起思考</button>
        </div>
      </div>
      <div class="msg-body${streaming ? ' streaming' : ''}"></div>
      <div class="msg-media msg-assistant-media hidden"></div>`;

    const spinner = el.querySelector('.agent-spinner');
    const label = el.querySelector('.assistant-label');
    const copyBtn = el.querySelector('.msg-copy-btn');
    const retryBtn = el.querySelector('.msg-retry-btn');
    const thinkingBox = el.querySelector('.thinking-box');
    const toggleBtn = el.querySelector('.thinking-toggle');
    const chevron = el.querySelector('.thinking-chevron');
    const titleEl = el.querySelector('.thinking-title');
    const metaEl = el.querySelector('.thinking-meta');
    const actionLabel = el.querySelector('.thinking-action');
    const previewEl = el.querySelector('.thinking-preview');
    const contentWrap = el.querySelector('.thinking-content');
    const thinkingTextEl = el.querySelector('.thinking-text');
    const collapseBottomBtn = el.querySelector('.thinking-collapse-btn');
    const body = el.querySelector('.msg-body');
    const mediaBox = el.querySelector('.msg-assistant-media');

    const started = performance.now();
    const renderInterval = streamRenderInterval(api.settings());
    let rawText = '';
    let thinkingValue = '';
    let thinkingStartedAt = null;
    let thinkingDurationMs = null;
    let thinkingEnded = false;
    let userToggled = false;
    let expanded = false;
    let sawDelta = false;
    let renderedText = '';
    let textDirty = false;
    let textTimer = null;
    let lastTextRender = 0;
    let pendingTextScroll = false;
    let thinkingDirty = false;
    let thinkingTimer = null;
    let lastThinkingRender = 0;
    let pendingThinkingScroll = false;

    const flushText = () => {
      if (textTimer) {
        clearTimeout(textTimer);
        textTimer = null;
      }
      if (!textDirty) return;
      textDirty = false;
      const wasNearBottom = isNearBottom();
      if (renderedText !== rawText) {
        renderedText = rawText;
        body.innerHTML = rawText ? markdown(rawText, markdownExtensions) : '';
      }
      if (pendingTextScroll && !skipScroll && wasNearBottom) scrollToBottom();
      pendingTextScroll = false;
      lastTextRender = performance.now();
    };

    const scheduleTextRender = () => {
      textDirty = true;
      if (textTimer) return;
      const wait = renderInterval - (performance.now() - lastTextRender);
      if (wait <= 0) flushText();
      else textTimer = setTimeout(flushText, wait);
    };

    const flushThinking = () => {
      if (thinkingTimer) {
        clearTimeout(thinkingTimer);
        thinkingTimer = null;
      }
      if (!thinkingDirty) return;
      const shouldScroll = pendingThinkingScroll && !skipScroll && !expanded && !thinkingEnded && isNearBottom();
      applyThinkingState();
      if (shouldScroll) scrollToBottom();
    };

    const scheduleThinkingRender = () => {
      thinkingDirty = true;
      if (thinkingTimer) return;
      const wait = renderInterval - (performance.now() - lastThinkingRender);
      if (wait <= 0) flushThinking();
      else thinkingTimer = setTimeout(flushThinking, wait);
    };

    const applyThinkingState = () => {
      if (thinkingTimer) {
        clearTimeout(thinkingTimer);
        thinkingTimer = null;
      }
      thinkingDirty = false;
      pendingThinkingScroll = false;
      thinkingBox.dataset.thinkingState = expanded ? 'expanded' : 'collapsed';
      toggleBtn.setAttribute('aria-expanded', String(expanded));
      chevron.textContent = expanded ? '▾' : '▸';
      actionLabel.textContent = expanded ? '收起' : '展开';
      previewEl.hidden = expanded;
      contentWrap.hidden = !expanded;
      thinkingTextEl.textContent = thinkingValue;
      collapseBottomBtn.classList.toggle('hidden', thinkingValue.length < 280);
      if (!expanded) {
        previewEl.textContent = thinkingEnded ? leadingExcerpt(thinkingValue) : trailingExcerpt(thinkingValue);
      }
      if (thinkingEnded) {
        titleEl.textContent = thinkingDurationMs != null && Number.isFinite(thinkingDurationMs)
          ? `已思考 ${formatDuration(thinkingDurationMs)}`
          : '思考过程';
      } else {
        const elapsed = thinkingStartedAt != null ? performance.now() - thinkingStartedAt : 0;
        titleEl.textContent = elapsed >= 100 ? `思考中… ${formatDuration(elapsed)}` : '思考中…';
      }
      metaEl.textContent = thinkingValue.length ? `${thinkingValue.length} 字` : '';
      lastThinkingRender = performance.now();
    };

    const endThinking = (durationMs) => {
      if (!thinkingValue) return;
      thinkingEnded = true;
      if (durationMs != null && Number.isFinite(Number(durationMs))) {
        thinkingDurationMs = Number(durationMs);
      } else if (thinkingStartedAt != null && thinkingDurationMs == null) {
        thinkingDurationMs = performance.now() - thinkingStartedAt;
      }
      if (!userToggled) expanded = false;
      applyThinkingState();
    };

    toggleBtn.addEventListener('click', () => {
      userToggled = true;
      expanded = !expanded;
      applyThinkingState();
    });
    collapseBottomBtn.addEventListener('click', () => {
      userToggled = true;
      expanded = false;
      applyThinkingState();
      toggleBtn.focus({ preventScroll: true });
    });
    copyBtn.addEventListener('click', async () => {
      const value = rawText || body.textContent || '';
      try {
        await navigator.clipboard.writeText(value);
        copyBtn.textContent = '已复制';
      } catch {
        copyBtn.textContent = '复制失败';
      }
      setTimeout(() => { copyBtn.textContent = '复制'; }, 1500);
    });
    retryBtn.addEventListener('click', () => { void handleRetry(); });

    const renderOutputImages = (reply) => {
      const fromContent = messageParts(reply?.content).filter((part) => part.type === 'image');
      const fromImages = Array.isArray(reply?.images) ? reply.images : [];
      const seen = new Set();
      const all = [];
      for (const item of [...fromContent, ...fromImages]) {
        const normalized = typeof item === 'string'
          ? { type: 'image', url: item, name: 'generated-image.png' }
          : (item && typeof item === 'object' ? { ...item, type: 'image' } : null);
        if (!normalized) continue;
        const key = partDataUrl(normalized) || normalized.url || '';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        all.push(normalized);
      }
      mediaBox.replaceChildren();
      let rendered = 0;
      for (const part of all) {
        if (renderMediaPart(part, mediaBox)) rendered++;
      }
      mediaBox.classList.toggle('hidden', !rendered);
      return rendered;
    };

    const delta = (text, options = {}) => {
      const value = messageText(text);
      if (value && !sawDelta) {
        sawDelta = true;
        if (thinkingValue && !thinkingEnded) endThinking();
      }
      rawText = value;
      pendingTextScroll = !options.skipScroll && !skipScroll;
      scheduleTextRender();
    };

    const thinking = (text, options = {}) => {
      if (!text) return;
      thinkingValue = String(text);
      if (options.durationMs != null && Number.isFinite(Number(options.durationMs))) {
        thinkingDurationMs = Number(options.durationMs);
        thinkingEnded = true;
      } else if (options.ended) {
        thinkingEnded = true;
        if (thinkingStartedAt != null && thinkingDurationMs == null) {
          thinkingDurationMs = performance.now() - thinkingStartedAt;
        }
      } else if (thinkingStartedAt == null) {
        thinkingStartedAt = performance.now();
      }
      thinkingBox.classList.remove('hidden');
      pendingThinkingScroll = !options.skipScroll && !skipScroll;
      if (thinkingEnded) applyThinkingState();
      else scheduleThinkingRender();
    };

    updateRetryButtons();

    return {
      thinking,
      delta,
      finish() {
        flushText();
        spinner.classList.remove('spinning');
        label.textContent = `Agent · ${((performance.now() - started) / 1000).toFixed(1)}s`;
        body.classList.remove('streaming');
        if (thinkingValue && !thinkingEnded) endThinking(thinkingStartedAt != null ? performance.now() - thinkingStartedAt : performance.now() - started);
        updateRetryButtons();
      },
      result(reply = {}, calls = []) {
        const text = messageText(reply.content);
        const imageCount = renderOutputImages(reply);
        if (reply.thinking) {
          thinking(reply.thinking, { durationMs: reply.thinkingDurationMs, ended: true, skipScroll: true });
        } else if (thinkingValue && !thinkingEnded) {
          endThinking(reply.thinkingDurationMs);
        }
        if (!text && !reply.thinking && !imageCount && calls.length) {
          el.remove();
          updateRetryButtons();
          return;
        }
        if (text) delta(text, { skipScroll });
        else if (!calls.length && !imageCount && !reply.thinking) delta('(空回复)', { skipScroll });
        else if (!calls.length && !imageCount && reply.thinking) { rawText = ''; body.innerHTML = ''; }
        flushText();
        copyBtn.classList.toggle('hidden', !rawText);
        updateRetryButtons();
      },
    };
  };

  return assistant;
}
