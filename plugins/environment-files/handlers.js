const TEXT_EXTENSIONS = 'txt text md markdown json jsonc js mjs cjs ts tsx jsx css scss html htm xml yaml yml toml ini cfg conf py sh bash c h cpp rs go java sql csv log svg'.split(' ');
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
};

function escape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function markdownInline(value) {
  return escape(value)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
}

function renderMarkdown(source) {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const blocks = [];
  let paragraph = [], list = [], code = null;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push(`<p>${paragraph.map(markdownInline).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list.length) blocks.push(`<ul>${list.map((line) => `<li>${markdownInline(line.replace(/^\s*[-*+]\s+/, ''))}</li>`).join('')}</ul>`);
    list = [];
  };
  for (const line of lines) {
    if (code) {
      if (/^\s*```/.test(line)) { blocks.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flushParagraph(); flushList(); code = []; continue; }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(); flushList();
      const level = heading[1].length;
      blocks.push(`<h${level}>${markdownInline(heading[2])}</h${level}>`);
    } else if (/^\s*[-*+]\s+/.test(line)) { flushParagraph(); list.push(line); }
    else if (/^\s*>\s?/.test(line)) {
      flushParagraph(); flushList();
      blocks.push(`<blockquote><p>${markdownInline(line.replace(/^\s*>\s?/, ''))}</p></blockquote>`);
    }
    else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flushParagraph(); flushList(); blocks.push('<hr>'); }
    else { flushList(); paragraph.push(line); }
  }
  if (code) blocks.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
  flushParagraph(); flushList();
  return `<article class="environment-files-markdown">${blocks.join('')}</article>`;
}

function base64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export function registerBuiltInHandlers(register) {
  const text = {
    async preview(file) {
      const value = await file.readText();
      if (/\.(?:md|markdown)$/i.test(file.name)) return renderMarkdown(value);
      return `<pre class="environment-files-code"><code>${escape(value)}</code></pre>`;
    },
    async edit(file) {
      const value = await file.readText();
      return `<textarea class="environment-files-editor" data-file-editor aria-label="编辑 ${escape(file.name)}" spellcheck="false">${escape(value)}</textarea>`;
    },
    async save(container, file) { await file.writeText(container.querySelector('[data-file-editor]').value); },
  };
  const disposers = TEXT_EXTENSIONS.map((extension) => register(extension, text));
  for (const [extension, mime] of Object.entries(MIME)) {
    disposers.push(register(extension, {
      async preview(file) {
        const bytes = await file.readBytes();
        if (mime.startsWith('image/')) return `<img class="environment-files-image" src="data:${mime};base64,${base64(bytes)}" alt="${escape(file.name)}">`;
        return `<p>此文件格式可以下载；浏览器中没有内置预览。</p>`;
      },
    }));
  }
  return disposers;
}

const ELEMENTS = new Set('a article blockquote br button code dd details div dl dt em fieldset h1 h2 h3 h4 h5 h6 hr i img input label legend li ol option optgroup output p pre s select small span strong sub summary sup table tbody td th thead tr ul textarea'.split(' '));
const ATTRIBUTES = new Set('accept alt aria-label checked class cols contenteditable controls data-file-editor disabled height href inputmode max maxlength min minlength multiple name open placeholder readonly rel required rows selected spellcheck src step title type value width'.split(' '));

export function safeMarkup(markup) {
  const template = document.createElement('template');
  template.innerHTML = String(markup ?? '');
  const clean = (parent) => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === Node.COMMENT_NODE) { node.remove(); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (!ELEMENTS.has(node.localName)) { node.replaceWith(document.createTextNode(node.textContent || '')); continue; }
      for (const attr of [...node.attributes]) {
        if (/^on/i.test(attr.name) || (!ATTRIBUTES.has(attr.name) && !/^(?:data|aria)-[a-z\d_-]+$/i.test(attr.name))) node.removeAttribute(attr.name);
      }
      if (node.localName === 'a') {
        try {
          const url = new URL(node.getAttribute('href'), location.href);
          if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) node.removeAttribute('href');
          else { node.href = url.href; node.target = '_blank'; node.rel = 'noopener noreferrer'; }
        } catch { node.removeAttribute('href'); }
      }
      if (node.localName === 'img') {
        const src = node.getAttribute('src') || '';
        if (!/^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,/i.test(src)) node.removeAttribute('src');
      }
      clean(node);
    }
  };
  clean(template.content);
  return template.content;
}
