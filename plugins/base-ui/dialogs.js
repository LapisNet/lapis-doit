// Shared modal dialogs: generic confirm/prompt, image lightbox, and the prompt
// form builder reused by both the dialog service and inline tool prompts.

import { safeUrl } from './utils.js';

const createChoice = (text, type, name, value) => {
  const label = document.createElement('label');
  label.className = 'checkbox-row prompt-choice';
  const control = document.createElement('input');
  control.type = type;
  if (name) control.name = name;
  control.value = value;
  const span = document.createElement('span');
  span.textContent = text;
  label.append(control, span);
  return label;
};

export function createDialogs({ api, root, signal }) {
  const sharedService = api.service('base-ui/v1');

  const sharedDialog = document.createElement('dialog');
  sharedDialog.className = 'settings-dialog shared-dialog';
  sharedDialog.setAttribute('aria-labelledby', 'shared-dialog-title');
  sharedDialog.innerHTML = '<form method="dialog" class="settings-form"><div class="dialog-header"><h2 id="shared-dialog-title"></h2></div><div class="dialog-body"><p data-shared-dialog-message></p></div><div class="dialog-footer" data-shared-dialog-actions></div></form>';
  root.append(sharedDialog);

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
            group.append(createChoice(choice, item.multiple ? 'checkbox' : 'radio', `prompt-question-${index}`, choice));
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
        optionBox.replaceChildren(...choices.map((choice) => createChoice(choice, 'checkbox')));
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

  return { openLightbox, setupPromptFields };
}
