// Lightweight synchronous Markdown renderer for assistant messages.

import { escape } from './utils.js';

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

export function markdown(source, extensions = []) {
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
  let withCode = escaped.replace(/```([^\n`]*)\r?\n([\s\S]*?)```/g, (_, rawLang, code) => {
    const lang = rawLang.trim().split(/\s+/)[0] || '';
    const langLabel = lang || 'text';
    const cleanCode = code.replace(/\r?\n$/, '');
    return put(`<div class="code-block"><div class="code-block-head"><span class="code-lang">${langLabel}</span><button type="button" class="copy-code-btn">复制</button></div><pre><code>${cleanCode}</code></pre></div>`, true);
  });

  for (const item of extensions) {
    try {
      const next = item.extension(withCode, { put });
      if (typeof next === 'string') withCode = next;
    } catch (error) {
      console.error(`[base-ui] Markdown extension "${item.name}" failed:`, error);
    }
  }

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
