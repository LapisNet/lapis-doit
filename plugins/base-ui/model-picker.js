export function createModelPicker(select, label, signal) {
  if (!select) return () => {};
  const wrapper = document.createElement('div');
  wrapper.className = `model-picker ${select.id === 'quick-model-select' ? 'model-picker-quick' : ''}`;
  const trigger = document.createElement('button');
  trigger.className = 'model-picker-trigger';
  trigger.type = 'button';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', `${select.id}-options`);
  const options = document.createElement('div');
  options.id = `${select.id}-options`;
  options.className = 'model-picker-options';
  options.hidden = true;
  options.setAttribute('role', 'group');
  options.setAttribute('aria-label', label);
  select.hidden = true;
  select.after(wrapper);
  wrapper.append(trigger, options);

  const listen = (element, name, handler) => element.addEventListener(name, handler, { signal });
  const close = (focus = false) => {
    options.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus();
  };
  const refresh = () => {
    const text = select.selectedOptions[0]?.textContent || '未配置模型';
    trigger.textContent = text;
    trigger.title = text;
    trigger.setAttribute('aria-label', `${label}：${text}`);
    trigger.disabled = ![...select.options].some((option) => option.value && !option.disabled);
    if (trigger.disabled) close();
  };
  const open = (last = false) => {
    const buttons = [...select.options].filter((option) => option.value && !option.disabled).map((option) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = option.textContent;
      button.dataset.value = option.value;
      button.setAttribute('aria-pressed', String(select.value === option.value));
      return button;
    });
    if (!buttons.length) return;
    options.replaceChildren(...buttons);
    options.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    (last ? buttons.at(-1) : buttons.find((button) => button.dataset.value === select.value) || buttons[0]).focus();
  };
  listen(trigger, 'click', () => { if (options.hidden) open(); else close(); });
  listen(wrapper, 'keydown', (event) => {
    if (event.key === 'Escape' && !options.hidden) { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (options.hidden) { open(event.key === 'ArrowUp' || event.key === 'End'); return; }
    const buttons = [...options.children];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + buttons.length + (event.key === 'ArrowUp' ? -1 : 1)) % buttons.length;
    buttons[next]?.focus();
  });
  listen(options, 'click', (event) => {
    const button = event.target.closest('button[data-value]');
    if (!button) return;
    select.value = button.dataset.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    close(true);
  });
  listen(document, 'pointerdown', (event) => { if (!wrapper.contains(event.target)) close(); });
  listen(wrapper, 'focusout', (event) => { if (!wrapper.contains(event.relatedTarget)) close(); });
  listen(select, 'change', refresh);
  refresh();
  return refresh;
}
