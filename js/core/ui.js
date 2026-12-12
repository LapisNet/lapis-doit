import { httpUrl } from './sources.js';

export function fragment(html, base) {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll('*')) {
    if (!['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg'].includes(node.namespaceURI) ||
        /^(script|iframe|object|embed|base|meta|link|style|template|foreignobject|use|animate\w*|set)$/i.test(node.localName) ||
        node.localName.includes('-')) {
      node.remove();
      continue;
    }
    for (const { name, value } of [...node.attributes]) {
      if (/^on|^(is|style|srcset|action|formaction|ping|form|srcdoc)$/i.test(name)) node.removeAttribute(name);
      else if (/^(href|src|poster|xlink:href)$/i.test(name) && !value.startsWith('#')) {
        try { node.setAttribute(name, httpUrl(value, base).href); }
        catch { node.removeAttribute(name); }
      }
    }
  }
  return template.content;
}

export function insertTemplate(root, content, { slot, selector, position = 'append' } = {}) {
  const target = selector ? root.querySelector(selector) : slot
    ? [...root.querySelectorAll('[data-slot]')].find((el) => el.dataset.slot === slot) : root;
  if (!target) return false;
  if (!['append', 'prepend', 'before', 'after'].includes(position) ||
      (target === root && ['before', 'after'].includes(position))) throw new Error(`无效的插入位置：${position}`);
  target[position](content);
  return true;
}
