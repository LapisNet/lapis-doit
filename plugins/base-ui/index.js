import { createModelPicker } from './model-picker.js';
import {
  DEFAULT_ATTACHMENT_MAX_BYTES,
  DEFAULT_MESSAGE_MAX_BYTES,
  effectiveModelModalities,
  normalizeModalities,
  defaultModalitiesForProvider,
  partDataUrl,
  messageParts,
  messageText,
} from '../../js/core/messages.js';

const TOPBAR_VISIBLE_DEFAULT = 1;
const TOPBAR_ARROW_THRESHOLD_DEFAULT = 3;
const STREAM_RENDER_INTERVAL_DEFAULT = 20;
const STREAM_RENDER_INTERVAL_MAX = 5000;
const boundedCount = (value, fallback, min, max) => {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
};
const topbarVisibleCount = (settings) => boundedCount(settings?.topbarVisibleCount, TOPBAR_VISIBLE_DEFAULT, 1, 20);
const topbarArrowThreshold = (settings) => boundedCount(settings?.topbarArrowThreshold, TOPBAR_ARROW_THRESHOLD_DEFAULT, 0, 100);
const streamRenderInterval = (settings) => boundedCount(settings?.streamRenderIntervalMs, STREAM_RENDER_INTERVAL_DEFAULT, 0, STREAM_RENDER_INTERVAL_MAX);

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

const INPUT_MODALITY_KEYS = ['image', 'audio', 'video', 'file'];
const MODALITY_SHORT_LABELS = { image: '图', audio: '音', video: '视', file: 'PDF' };
const MODALITY_FULL_LABELS = { image: '图片', audio: '音频', video: '视频', file: 'PDF 文档' };
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'html', 'htm', 'css', 'scss', 'csv', 'tsv', 'xml', 'svg', 'yaml', 'yml',
  'toml', 'ini', 'conf', 'sh', 'bash', 'zsh', 'bat', 'ps1', 'log', 'sql', 'go',
  'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'rb', 'php', 'lua', 'r', 'vue', 'svelte',
]);
const AUDIO_MIME_TO_FORMAT = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
};

const safeUrl = (url) => {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  return /^(?:https?:\/\/|data:|blob:)/i.test(trimmed) ? trimmed : '';
};

const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

const formatDuration = (ms) => `${Math.max(0, (Number(ms) || 0) / 1000).toFixed(1)}s`;

const formatTokenCount = (n) => {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
  return String(num);
};

const trailingExcerpt = (text, maxChars = 180) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `…${clean.slice(-maxChars)}` : clean;
};

const leadingExcerpt = (text, maxChars = 180) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
};

const audioFormatFrom = (file) => {
  const mime = String(file.type || '').toLowerCase().split(';')[0];
  if (AUDIO_MIME_TO_FORMAT[mime]) return AUDIO_MIME_TO_FORMAT[mime];
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return ['wav', 'mp3', 'ogg', 'webm', 'flac', 'm4a', 'aac'].includes(ext) ? ext : 'wav';
};

const isTextFile = (file) => {
  const mime = String(file.type || '').toLowerCase().split(';')[0];
  if (mime.startsWith('text/')) return true;
  if (['application/json', 'application/javascript', 'application/xml', 'image/svg+xml', 'application/x-yaml', 'application/x-sh'].includes(mime)) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
};

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
  reader.readAsDataURL(file);
});

const splitTableRow = (line) => {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
};

const isTableSeparator = (line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
  || /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);

const tableAligns = (line) => splitTableRow(line).map((cell) => {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return left ? 'left' : '';
});

function markdown(source) {
  const chunks = [];
  const codeTokens = new Set();
  const put = (html, isCodeBlock = false) => {
    const id = chunks.push(html) - 1;
    const token = `\u0000${id}\u0000`;
    if (isCodeBlock) codeTokens.add(token);
    return token;
  };
  const restore = (text) => {
    let out = text;
    for (let pass = 0; pass < 4 && out.includes('\u0000'); pass++) {
      out = out.replace(/\u0000(\d+)\u0000/g, (_, index) => chunks[Number(index)] ?? '');
    }
    return out;
  };
  const inline = (line) => line
    .replace(/`([^`\n]+)`/g, (_, code) => put(`<code>${code}</code>`))
    .replace(/!\[([^\]\n]*)\]\(((?:https?:\/\/|\/(?!\/))[^\s)]+)\)/g, (match, alt, url) => {
      try {
        const resolved = new URL(url.replace(/&amp;/g, '&'), globalThis.location?.href || 'http://localhost/');
        if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return match;
        return put(`<img class="md-image" style="display:block;max-width:100%;height:auto" src="${escape(resolved.href)}" alt="${alt}" loading="lazy" decoding="async">`);
      } catch {
        return match;
      }
    })
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => put(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`))
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\\])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Escape FIRST to guarantee zero XSS before injecting any HTML tags.
  const escaped = escape(String(source ?? '').replaceAll('\u0000', ''));
  const withCode = escaped.replace(/```([^\n`]*)\r?\n([\s\S]*?)```/g, (_, rawLang, code) => {
    const lang = rawLang.trim().split(/\s+/)[0] || '';
    const langLabel = lang || 'text';
    const cleanCode = code.replace(/\r?\n$/, '');
    return put(`<div class="code-block"><div class="code-block-head"><span class="code-lang">${langLabel}</span><button type="button" class="copy-code-btn">复制</button></div><pre><code>${cleanCode}</code></pre></div>`, true);
  });

  const lines = withCode.split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { i++; continue; }
    if (codeTokens.has(trimmed)) { blocks.push(trimmed); i++; continue; }
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) { blocks.push('<hr>'); i++; continue; }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^&gt;(?: |$)/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^&gt;(?: |$)/.test(lines[i])) {
        quoteLines.push(inline(lines[i].replace(/^&gt; ?/, '')));
        i++;
      }
      blocks.push(`<blockquote>${quoteLines.join('<br>')}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = tableAligns(lines[i + 1]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !codeTokens.has(lines[i].trim())) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const attr = (idx) => aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '';
      const thead = `<thead><tr>${headers.map((h, idx) => `<th${attr(idx)}>${inline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows.map((row) => `<tr>${headers.map((_, idx) => `<td${attr(idx)}>${inline(row[idx] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      blocks.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    const para = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim || codeTokens.has(curTrim) || /^(?:---|\*\*\*|___)\s*$/.test(curTrim)
        || /^#{1,4}\s+.+$/.test(cur) || /^&gt;(?: |$)/.test(cur)
        || /^\s*[-*+]\s+/.test(cur) || /^\s*\d+\.\s+/.test(cur)
        || (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))) break;
      para.push(inline(cur));
      i++;
    }
    if (para.length) blocks.push(`<p>${para.join('<br>')}</p>`);
    else if (i < lines.length) {
      // Unknown line shape (for example a heading marker still being streamed):
      // render it as text and always advance so a partial frame cannot loop forever.
      blocks.push(`<p>${inline(lines[i])}</p>`);
      i++;
    }
  }
  return restore(blocks.join(''));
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

  const lightbox = document.createElement('dialog');
  lightbox.className = 'media-lightbox';
  lightbox.id = 'media-lightbox';
  lightbox.setAttribute('aria-label', '图片预览');
  lightbox.innerHTML = `<div class="media-lightbox-shell">
    <div class="media-lightbox-bar">
      <span class="media-lightbox-caption" data-lightbox-caption></span>
      <div class="media-lightbox-actions">
        <a class="btn-secondary btn-compact media-lightbox-download" data-lightbox-download download>下载</a>
        <button type="button" class="icon-btn media-lightbox-close" data-lightbox-close aria-label="关闭预览">✕</button>
      </div>
    </div>
    <div class="media-lightbox-body"><img data-lightbox-img alt=""></div>
  </div>`;
  root.append(lightbox);
  const openLightbox = (url, name = 'image.png') => {
    const safe = safeUrl(url);
    if (!safe) return;
    const img = lightbox.querySelector('[data-lightbox-img]');
    const caption = lightbox.querySelector('[data-lightbox-caption]');
    const dl = lightbox.querySelector('[data-lightbox-download]');
    img.src = safe;
    img.alt = name;
    caption.textContent = name;
    dl.href = safe;
    dl.download = name;
    if (!lightbox.open) lightbox.showModal();
  };
  lightbox.querySelector('[data-lightbox-close]').addEventListener('click', () => lightbox.close(), { signal });
  lightbox.addEventListener('click', (event) => { if (event.target === lightbox) lightbox.close(); }, { signal });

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

  const setupPromptFields = ({ content, input, legacyField, optionBox, questionsBox, status, message = '', placeholder = '', options = [], multiple = false, questions = [], onQuickChoice }) => {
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
          button.addEventListener('click', () => onQuickChoice(choice));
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
    return { collect, normalized };
  };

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
    const { collect, normalized } = setupPromptFields({
      content, input, legacyField, optionBox, questionsBox, status,
      message, placeholder, options, multiple, questions,
      onQuickChoice: (choice) => finishPrompt(choice),
    });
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
    lightbox.remove();
  }, { once: true });

  const refreshQuickModel = createModelPicker($('quick-model-select'), '快捷切换模型', signal);
  const refreshUpstreamModel = createModelPicker($('cfg-model-select'), '选择上游模型', signal);
  const transcript = $('transcript');
  const composer = $('composer-form');
  const prompt = $('prompt-input');
  if (!transcript || !composer || !prompt) throw new Error('base-ui 界面需要 transcript、composer-form 和 prompt-input');

  const dialog = $('settings-dialog');
  const popup = $('slash-popup');
  const attachmentsEl = $('composer-attachments');
  const attachmentInput = $('attachment-input');
  const modalityBadgesBtn = $('model-modality-badges');
  const media = matchMedia('(prefers-color-scheme: light)');
  let directRun, commandPending = false, busy = false, activeCommand = 0, matches = [];
  let pendingAttachments = [];
  let attachmentSeq = 0;
  let contextUpdateSeq = 0;
  let fetchedModels = [];
  let fetchedContexts = null;
  let fetchedModalities = null;
  let draftModalityOverrides = {};

  const listen = (element, event, fn) => element?.addEventListener(event, fn, { signal });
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
    if (busy || commandPending || agent.busy || typeof agent.retryLast !== 'function') return;
    commandPending = true;
    try {
      await agent.retryLast(turnView);
    } catch (error) {
      note(error.name === 'AbortError' ? '已中止本次生成' : error.message, { retry: error.name !== 'AbortError' });
    } finally {
      commandPending = false;
      updateRetryButtons();
    }
  };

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
        body.innerHTML = rawText ? markdown(rawText) : '';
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
          const { collect, normalized } = setupPromptFields({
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
    busy = value;
    $('btn-stop')?.classList.toggle('hidden', !value);
    $('btn-send')?.classList.toggle('hidden', value);
    for (const button of root.querySelectorAll('#btn-new-session, #btn-sessions, #session-navigation button, .msg-retry-btn, .msg-retry-inline')) {
      button.disabled = value;
    }
    if ($('status-text')) $('status-text').textContent = value ? 'Agent 思考 / 执行中…' : '就绪 · 输入 /help 查看命令';
  };
  const turnView = { busy: setBusy, note, user, assistant, tool };

  const permissionModeOf = (settings) => {
    if (settings.permissionMode === 'allow' || settings.permissionMode === 'ask') return settings.permissionMode;
    return settings.autoApprove ? 'allow' : 'ask';
  };

  const effectiveModalities = (s = api.settings()) => effectiveModelModalities(s, s.provider, s.model);
  const formatInputModalities = (input) => `Input: [${['text', ...INPUT_MODALITY_KEYS.filter((k) => input.includes(k))].join(', ')}]`;

  const renderModalityBadges = () => {
    if (!modalityBadgesBtn) return;
    const eff = effectiveModalities();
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
    attachmentsEl.classList.toggle('hidden', !pendingAttachments.length);
    if (!pendingAttachments.length) {
      attachmentsEl.replaceChildren();
      return;
    }
    const eff = effectiveModalities();
    attachmentsEl.replaceChildren(...pendingAttachments.map((item) => {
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
        pendingAttachments = pendingAttachments.filter((entry) => entry.id !== item.id);
        renderAttachmentChips();
      });
      chip.append(removeBtn);
      return chip;
    }));
  };

  const clearAttachments = () => {
    if (!pendingAttachments.length) return;
    pendingAttachments = [];
    renderAttachmentChips();
  };

  const addFiles = async (fileList) => {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    let totalBytes = pendingAttachments.reduce((sum, item) => sum + item.size, 0);
    for (const file of files) {
      if (file.size > DEFAULT_ATTACHMENT_MAX_BYTES) {
        note(`附件过大：${file.name}（${formatBytes(file.size)}），单个附件上限为 ${formatBytes(DEFAULT_ATTACHMENT_MAX_BYTES)}`);
        continue;
      }
      if (totalBytes + file.size > DEFAULT_MESSAGE_MAX_BYTES) {
        note(`附件总大小超出限制：当前消息上限为 ${formatBytes(DEFAULT_MESSAGE_MAX_BYTES)}`);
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
          note(`不支持的文件类型：${file.name}（${file.type || '未知'}）`);
          continue;
        }
        pendingAttachments.push(item);
        totalBytes += file.size;
      } catch (error) {
        note(error.message || `读取附件失败：${file.name}`);
      }
    }
    renderAttachmentChips();
  };

  const updateContextUsage = async () => {
    const el = $('context-usage');
    if (!el) return;
    const seq = ++contextUpdateSeq;
    try {
      const history = await agent.history();
      if (seq !== contextUpdateSeq || signal.aborted) return;
      const cm = api.service('context-manager/v1');
      if (!cm?.estimate) { el.textContent = ''; return; }
      const visible = history.filter((m) => m.role !== 'local_tool');
      const estimated = cm.estimate(visible);
      const s = api.settings();
      const modelWin = Number(s.modelContextWindows?.[s.model]) || 0;
      const cfgWin = Number(s.contextWindow) || 0;
      const effectiveWin = cfgWin > 0 ? cfgWin : (modelWin > 0 ? Math.floor(modelWin * 0.95) : 0);
      el.textContent = effectiveWin > 0
        ? `上下文 ~${formatTokenCount(estimated)} / ${formatTokenCount(effectiveWin)}`
        : `上下文 ~${formatTokenCount(estimated)}`;
      el.title = effectiveWin > 0
        ? `估算已用约 ${estimated} tokens（窗口上限约 ${effectiveWin} tokens）`
        : `估算已用约 ${estimated} tokens`;
    } catch {
      if (seq === contextUpdateSeq) el.textContent = '';
    }
  };

  const get = (id) => $(`cfg-${id}`)?.value.trim() || '';

  const draftEffectiveModalities = (targetModel = get('model')) => {
    const previous = api.settings();
    const provider = get('provider') || previous.provider;
    const sameEndpoint = provider === previous.provider && get('base-url') === previous.baseUrl;
    const modelModalities = fetchedModels.length && fetchedModalities
      ? fetchedModalities
      : (sameEndpoint ? (previous.modelModalities || {}) : {});
    return effectiveModelModalities(
      { modelModalities, modelModalityOverrides: draftModalityOverrides },
      provider,
      targetModel,
    );
  };

  const draftKnownModels = () => {
    const previous = api.settings();
    const provider = get('provider') || previous.provider;
    const sameEndpoint = provider === previous.provider && get('base-url') === previous.baseUrl;
    const available = fetchedModels.length ? fetchedModels : (sameEndpoint ? (previous.availableModels || []) : []);
    const upstream = fetchedModels.length && fetchedModalities
      ? fetchedModalities
      : (sameEndpoint ? (previous.modelModalities || {}) : {});
    return [...new Set([
      get('model'),
      ...available,
      ...Object.keys(upstream || {}),
      ...Object.keys(draftModalityOverrides || {}),
    ].filter(Boolean))];
  };

  const syncModalitySettingsUI = () => {
    const field = $('cfg-modalities-field');
    if (!field) return;
    const currentModel = get('model');
    const eff = draftEffectiveModalities(currentModel);
    for (const input of field.querySelectorAll('[data-modality-input]')) {
      input.checked = eff.input.includes(input.dataset.modalityInput);
    }
    const modelEl = $('cfg-modalities-model');
    if (modelEl) modelEl.textContent = currentModel || '未选择模型';
    const summaryEl = $('cfg-modalities-summary');
    if (summaryEl) summaryEl.textContent = formatInputModalities(eff.input);
    const sourceEl = $('cfg-modalities-source');
    if (sourceEl) {
      sourceEl.textContent = ({ override: '手动覆盖', upstream: '自动检测', default: '协议默认' })[eff.source] || '协议默认';
    }
    $('btn-reset-modalities')?.classList.toggle('hidden', eff.source !== 'override');

    const listEl = $('cfg-modalities-list');
    if (!listEl) return;
    const models = draftKnownModels();
    listEl.classList.toggle('hidden', !models.length);
    if (!models.length) {
      listEl.replaceChildren();
      return;
    }
    listEl.replaceChildren(...models.map((id) => {
      const rowEff = draftEffectiveModalities(id);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `modality-model-row${id === currentModel ? ' is-active' : ''}`;
      row.dataset.modalityModel = id;
      const nameSpan = document.createElement('span');
      nameSpan.className = 'modality-row-name';
      nameSpan.textContent = id;
      nameSpan.title = id;
      const specSpan = document.createElement('code');
      specSpan.className = 'modality-row-spec';
      specSpan.textContent = formatInputModalities(rowEff.input);
      row.append(nameSpan, specSpan);
      if (rowEff.source === 'override') {
        const tag = document.createElement('span');
        tag.className = 'modality-row-tag';
        tag.textContent = '覆盖';
        row.append(tag);
      }
      row.addEventListener('click', () => {
        if ($('cfg-model')) $('cfg-model').value = id;
        const select = $('cfg-model-select');
        if (select && [...select.options].some((option) => option.value === id)) {
          select.value = id;
          refreshUpstreamModel();
        }
        syncModalitySettingsUI();
      });
      return row;
    }));
  };

  const mcp = api.service('mcp');
  const mcpSection = root.querySelector('[data-feature="mcp"]');
  if (!mcp) mcpSection?.remove();
  let mcpTestId = 0;
  const makeMcpServerRow = (server = {}, index = 0) => {
    const row = document.createElement('div');
    row.className = 'mcp-server-row';
    row.setAttribute('data-mcp-row', '');
    const head = document.createElement('div');
    head.className = 'mcp-server-row-head';
    const title = document.createElement('strong');
    title.className = 'mcp-server-title';
    title.textContent = `MCP Server ${index + 1}`;
    head.append(title);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary btn-compact';
    remove.dataset.mcpRemove = '';
    remove.title = '删除此 MCP Server';
    remove.textContent = '删除';
    head.append(remove);
    row.append(head);
    const addField = (labelText, control) => {
      const label = document.createElement('label');
      const caption = document.createElement('span');
      caption.textContent = labelText;
      label.append(caption, control);
      row.append(label);
    };
    const input = (type, datasetKey, value, placeholder) => {
      const element = document.createElement('input');
      element.type = type;
      element.autocomplete = 'off';
      element.placeholder = placeholder;
      element.dataset[datasetKey] = '';
      element.value = typeof value === 'string' ? value : '';
      return element;
    };
    addField('名称', input('text', 'mcpName', server.name, `mcp${index + 1}`));
    addField('Endpoint URL (需支持 CORS)', input('url', 'mcpUrl', server.url, 'https://your-mcp-server.example.com/mcp'));
    const headers = document.createElement('textarea');
    headers.rows = 2;
    headers.spellcheck = false;
    headers.autocomplete = 'off';
    headers.placeholder = 'Authorization: Bearer ...\nX-API-Key: ...';
    headers.dataset.mcpHeaders = '';
    headers.value = server.headers && typeof server.headers === 'object'
      ? Object.entries(server.headers).map(([name, value]) => `${name}: ${value}`).join('\n')
      : '';
    addField('自定义 Headers（可选，每行一个 Name: value）', headers);
    return row;
  };
  const renderMcpServers = (servers) => {
    const list = $('cfg-mcp-servers');
    if (!list) return;
    list.replaceChildren(...(Array.isArray(servers) ? servers : []).map((server, index) => makeMcpServerRow(server, index)));
  };
  const parseMcpHeaders = (text) => {
    const headers = {};
    for (const [index, raw] of String(text || '').split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (!line) continue;
      const separator = line.indexOf(':');
      if (separator <= 0) throw new Error(`自定义 Headers 第 ${index + 1} 行应为 Name: value`);
      const name = line.slice(0, separator).trim();
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
        throw new Error(`自定义 Headers 第 ${index + 1} 行名称无效：${name}`);
      }
      headers[name] = line.slice(separator + 1).trim();
    }
    return headers;
  };
  const collectMcpServers = () => [...($('cfg-mcp-servers')?.querySelectorAll('[data-mcp-row]') || [])].map((row) => ({
    name: row.querySelector('[data-mcp-name]').value.trim(),
    url: row.querySelector('[data-mcp-url]').value.trim(),
    headers: parseMcpHeaders(row.querySelector('[data-mcp-headers]').value),
  })).filter((server) => server.url);
  const describeMcpResult = (result) => {
    if (!result?.servers?.length) return '未配置 MCP Server';
    const failures = result.servers.filter((server) => server.error);
    const connected = result.servers.length - failures.length;
    const pieces = [];
    if (connected) pieces.push(`已连接 ${connected} 个 MCP Server，共 ${result.totalTools} 个工具`);
    if (failures.length) pieces.push(`${failures.length} 个连接失败：${failures.map((server) => `${server.name}：${server.error}`).join('；')}`);
    return pieces.join('；');
  };
  listen($('btn-add-mcp-server'), 'click', () => {
    const list = $('cfg-mcp-servers');
    if (!list) return;
    const row = makeMcpServerRow({}, list.children.length);
    list.append(row);
    row.querySelector('[data-mcp-url]')?.focus();
  });
  listen($('cfg-mcp-servers'), 'click', (event) => {
    const remove = event.target.closest('[data-mcp-remove]');
    if (remove) remove.closest('[data-mcp-row]')?.remove();
  });
  listen($('btn-test-mcp'), 'click', async () => {
    const status = $('mcp-test-result');
    if (!status) return;
    const testId = ++mcpTestId;
    status.textContent = '正在连接…';
    try {
      const result = await mcp.connectAll(collectMcpServers());
      if (testId === mcpTestId && !result.stale) status.textContent = describeMcpResult(result);
    } catch (error) {
      if (testId === mcpTestId) status.textContent = error.message;
    }
  });

  const openSettings = ({ focusModalities = false } = {}) => {
    if (!dialog) return api.manager.open();
    const s = api.settings();
    for (const [id, value] of Object.entries({ provider: s.provider, 'base-url': s.baseUrl, 'api-key': s.apiKey, model: s.model, theme: s.theme })) {
      if ($(`cfg-${id}`)) $(`cfg-${id}`).value = value || '';
    }
    if ($('cfg-api-key')) $('cfg-api-key').type = 'password';
    if ($('cfg-permission-mode')) $('cfg-permission-mode').value = permissionModeOf(s);
    if ($('cfg-max-tool-calls')) $('cfg-max-tool-calls').value = s.maxToolCalls ?? 0;
    if ($('cfg-topbar-visible')) $('cfg-topbar-visible').value = topbarVisibleCount(s);
    if ($('cfg-topbar-threshold')) $('cfg-topbar-threshold').value = topbarArrowThreshold(s);
    if ($('cfg-stream-interval')) $('cfg-stream-interval').value = streamRenderInterval(s);
    if (mcp && $('cfg-mcp-servers')) renderMcpServers(mcp.configured(s));
    if ($('mcp-test-result')) $('mcp-test-result').textContent = '';
    mcpTestId += 1;
    if ($('cfg-provider-preset')) $('cfg-provider-preset').value = '';
    fetchedModels = [];
    fetchedContexts = null;
    fetchedModalities = null;
    draftModalityOverrides = structuredClone(s.modelModalityOverrides && typeof s.modelModalityOverrides === 'object' ? s.modelModalityOverrides : {});
    $('model-select-wrap')?.classList.add('hidden');
    syncModalitySettingsUI();
    if (!dialog.open) dialog.showModal();
    if (focusModalities) $('cfg-modalities-field')?.scrollIntoView({ block: 'center' });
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
    renderModalityBadges();
    renderAttachmentChips();
    void updateContextUsage();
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
    clearAttachments();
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
    clearAttachments();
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
    clearAttachments();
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
      clearAttachments();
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
      clearAttachments();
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

  const toolbar = root.querySelector('[data-toolbar]');
  const toolbarWindow = root.querySelector('[data-toolbar-window]');
  const toolbarLeft = root.querySelector('[data-toolbar-left]');
  const toolbarRight = root.querySelector('[data-toolbar-right]');
  if (toolbar && toolbarWindow && toolbarLeft && toolbarRight) {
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

  api.on('note', note);
  api.on('settings', refresh);
  api.on('turn:end', () => { void updateContextUsage(); updateRetryButtons(); });
  api.on('mounted', () => { refresh(); scroll(true); });
  let mounted = false;
  api.on('mounted', () => { mounted = true; });
  signal.addEventListener('abort', () => { if (mounted) delete document.documentElement.dataset.theme; directRun?.abort(); }, { once: true });
  listen(media, 'change', refresh);
  listen($('btn-theme'), 'click', cycleTheme);
  listen($('btn-settings'), 'click', () => openSettings());
  listen(modalityBadgesBtn, 'click', () => openSettings({ focusModalities: true }));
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
    fetchedModalities = null;
    $('model-select-wrap')?.classList.add('hidden');
    syncModalitySettingsUI();
  });
  for (const id of ['cfg-provider', 'cfg-base-url', 'cfg-api-key']) listen($(id), 'input', () => {
    fetchedModels = [];
    fetchedContexts = null;
    fetchedModalities = null;
    $('model-select-wrap')?.classList.add('hidden');
    syncModalitySettingsUI();
  });
  listen($('cfg-model'), 'input', syncModalitySettingsUI);
  listen($('cfg-modalities-field'), 'change', (event) => {
    const box = event.target.closest('[data-modality-input]');
    if (!box) return;
    const model = get('model');
    if (!model) {
      box.checked = !box.checked;
      return;
    }
    const previous = draftEffectiveModalities();
    const checked = [...$('cfg-modalities-field').querySelectorAll('[data-modality-input]:checked')].map((el) => el.dataset.modalityInput);
    draftModalityOverrides[model] = normalizeModalities({
      input: ['text', ...checked],
      output: previous.output || defaultModalitiesForProvider(get('provider')).output,
    });
    syncModalitySettingsUI();
  });
  listen($('btn-reset-modalities'), 'click', () => {
    const model = get('model');
    if (!model) return;
    delete draftModalityOverrides[model];
    syncModalitySettingsUI();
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
        : { models: await p.fetchModels({ baseUrl, apiKey }), contexts: {}, modalities: {} };
      const models = Array.isArray(info?.models) ? info.models : [];
      if (baseUrl !== get('base-url') || apiKey !== get('api-key') || provider !== get('provider') || !dialog.open) return;
      fetchedModels = models;
      fetchedContexts = info?.contexts && typeof info.contexts === 'object' && !Array.isArray(info.contexts) ? info.contexts : {};
      fetchedModalities = info?.modalities && typeof info.modalities === 'object' && !Array.isArray(info.modalities) ? info.modalities : {};
      const select = $('cfg-model-select');
      select.replaceChildren(...fetchedModels.map((id) => new Option(id, id)));
      $('model-select-wrap').classList.toggle('hidden', !fetchedModels.length);
      if (fetchedModels.length) select.value = $('cfg-model').value = fetchedModels.includes(get('model')) ? get('model') : fetchedModels[0];
      refreshUpstreamModel();
      syncModalitySettingsUI();
      status.textContent = `已获取 ${fetchedModels.length} 个模型`;
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  listen($('cfg-model-select'), 'change', (event) => {
    $('cfg-model').value = event.target.value;
    syncModalitySettingsUI();
  });

  listen($('settings-form'), 'submit', async (event) => {
    event.preventDefault();
    const previous = api.settings();
    const provider = get('provider'), baseUrl = get('base-url');
    const permissionControl = $('cfg-permission-mode');
    const permissionMode = permissionControl ? (permissionControl.value === 'ask' ? 'ask' : 'allow') : permissionModeOf(previous);
    const sameEndpoint = provider === previous.provider && baseUrl === previous.baseUrl;
    const patch = {
      provider, baseUrl, apiKey: get('api-key'), model: get('model'), theme: get('theme'),
      permissionMode, autoApprove: permissionMode === 'allow',
      availableModels: fetchedModels.length ? fetchedModels : (sameEndpoint ? previous.availableModels : []),
      modelContextWindows: fetchedModels.length && fetchedContexts ? fetchedContexts : (sameEndpoint ? (previous.modelContextWindows || {}) : {}),
      modelModalities: fetchedModels.length && fetchedModalities ? fetchedModalities : (sameEndpoint ? (previous.modelModalities || {}) : {}),
      modelModalityOverrides: draftModalityOverrides,
    };
    if ($('cfg-max-tool-calls')) patch.maxToolCalls = Number(get('max-tool-calls'));
    if ($('cfg-topbar-visible')) patch.topbarVisibleCount = topbarVisibleCount({ topbarVisibleCount: get('topbar-visible') });
    if ($('cfg-topbar-threshold')) patch.topbarArrowThreshold = topbarArrowThreshold({ topbarArrowThreshold: get('topbar-threshold') });
    if ($('cfg-stream-interval')) patch.streamRenderIntervalMs = streamRenderInterval({ streamRenderIntervalMs: get('stream-interval') });
    let mcpServers = [];
    if (mcp) {
      try { mcpServers = collectMcpServers(); }
      catch (error) {
        const status = $('mcp-test-result');
        if (status) {
          status.textContent = error.message;
          status.scrollIntoView({ block: 'nearest' });
        }
        return;
      }
      Object.assign(patch, { mcpServers, mcpUrl: '', mcpToken: '' });
    }
    api.updateSettings(patch);
    dialog.close();
    if (mcp) {
      try {
        const result = await mcp.connectAll(mcpServers);
        if (!result.stale) {
          const failed = result.servers.filter((server) => server.error);
          if (failed.length) note(`MCP 连接失败：${failed.map((server) => `${server.name}：${server.error}`).join('；')}`);
        }
      } catch (error) { note(`MCP 连接失败：${error.message}`); }
    }
  });

  listen(transcript, 'click', async (event) => {
    const button = event.target.closest('.copy-code-btn');
    if (!button) return;
    const codeEl = button.closest('.code-block')?.querySelector('code') || button.nextElementSibling;
    try { await navigator.clipboard.writeText(codeEl?.textContent || ''); button.textContent = '已复制'; }
    catch { button.textContent = '复制失败'; }
    setTimeout(() => { button.textContent = '复制'; }, 1500);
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
    const attachments = pendingAttachments;
    if ((!text && !attachments.length) || busy || commandPending) return;

    const isSlash = !attachments.length && text.startsWith('/');
    const isDirect = !attachments.length && text.startsWith('!');
    if (!isSlash && !isDirect && attachments.length) {
      const eff = effectiveModalities();
      const missing = [...new Set(
        attachments
          .filter((item) => item.modality !== 'text' && !eff.input.includes(item.modality))
          .map((item) => MODALITY_FULL_LABELS[item.modality] || item.modality),
      )];
      if (missing.length) {
        note(`当前模型未启用以下输入模态：${missing.join('、')}。请点击工具栏模态徽章或打开「设置」开启对应模态后再发送，或移除相关附件。`);
        return;
      }
    }

    prompt.value = '';
    prompt.style.height = 'auto';
    hidePopup();
    commandPending = true;
    try {
      if (/^\/(config|plugin)(?:\s|$)/.test(text) && !attachments.length) {
        const output = await api.manager.command(text);
        if (signal.aborted) api.manager.announce(output);
        else note(output);
      } else if (text.startsWith('/') && !attachments.length) {
        const [name, ...args] = text.split(/\s+/);
        const command = localCommands.get(name) || new Map(api.commands()).get(name);
        if (!command) throw new Error(`未知命令 ${name}，输入 /help 查看帮助`);
        const run = () => command.run(args, { view: turnView });
        note(await (command.managesSession || command.managesTask ? run() : agent.task(run)));
      } else if (text.startsWith('!') && !attachments.length) {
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
        const parts = attachments.map((item) => item.part);
        clearAttachments();
        if (parts.length) await agent.submit({ text, parts }, turnView);
        else await agent.submit(text, turnView);
      }
    } catch (error) {
      note(error.name === 'AbortError' ? '已中止本次生成' : error.message, { retry: error.name !== 'AbortError' });
    } finally { commandPending = false; }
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
    void updateContextUsage();
  };
  api.on('history:changed', () => { void renderHistory(); });
  await renderHistory();
  await updateSidebar();
}
