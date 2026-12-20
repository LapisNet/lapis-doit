/*
 * Third-party runtime modules (loaded from CDN, not modified):
 * - @xterm/xterm 5.5.0 — MIT License
 *   Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
 *   Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
 *   Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
 * - @xterm/addon-fit 0.10.0 — MIT License
 *   Copyright (c) 2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
 * - xterm.css from @xterm/xterm 5.5.0 — MIT License
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
const MODULE = 'https://esm.sh/@xterm/xterm@5.5.0?bundle';
const FIT = 'https://esm.sh/@xterm/addon-fit@0.10.0?bundle';
const STYLE = 'https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css';

// Preserve ANSI styling without interpreting arbitrary cursor, title, or OSC commands.
export function styledOutput(text) {
  return text.replace(/\x1b\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\|$)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,
    (sequence) => /^\x1b\[[\d;:]*m$/.test(sequence) ? sequence : '');
}

export function terminalTheme(container) {
  const style = getComputedStyle(container);
  const color = (name) => style.getPropertyValue(`--terminal-${name}`).trim();
  return {
    background: color('bg'), foreground: color('fg'), cursor: color('fg'), cursorAccent: color('bg'),
    selectionBackground: color('selection'), brightBlack: color('muted'),
    brightGreen: color('command'), brightRed: color('error'),
  };
}

export async function createDisplay(container, signal, { onText, onKey }) {
  signal.throwIfAborted();
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = STYLE;
  const styleReady = new Promise((resolve, reject) => {
    stylesheet.onload = resolve;
    stylesheet.onerror = () => reject(new Error('无法加载终端样式'));
  });
  document.head.append(stylesheet);
  const loading = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let onAbort, terminal, observer;
  const dispose = () => { observer?.disconnect(); terminal?.dispose(); stylesheet.remove(); };
  try {
    const [xterm, addon] = await Promise.race([
      Promise.all([import(MODULE), import(FIT), styleReady]),
      new Promise((_, reject) => {
        onAbort = () => reject(loading.reason);
        loading.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    signal.throwIfAborted();
    terminal = new (xterm.Terminal ?? xterm.default.Terminal)({
      convertEol: true, cursorBlink: true, scrollback: 1000,
      fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 14,
      cursorInactiveStyle: 'none',
      theme: terminalTheme(container), minimumContrastRatio: 4.5,
    });
    const fit = new (addon.FitAddon ?? addon.default.FitAddon)();
    terminal.loadAddon(fit);
    container.hidden = false;
    terminal.open(container);
    const helper = container.querySelector('.xterm-helper-textarea');
    helper.setAttribute('aria-label', '沙盒命令');
    helper.setAttribute('aria-multiline', 'true');
    const resize = () => { if (container.clientWidth && container.clientHeight) fit.fit(); };
    observer = new ResizeObserver(resize);
    observer.observe(container);
    terminal.onData(onText);
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || event.isComposing || event.keyCode === 229 || !onKey(event)) return true;
      event.preventDefault();
      return false;
    });
    signal.addEventListener('abort', dispose, { once: true });
    resize();
    let line, desired, queue = Promise.resolve();
    const enqueue = (fn) => { queue = queue.then(() => { if (!signal.aborted) return fn(); }); };
    const write = (text) => new Promise((resolve) => terminal.write(text, resolve));
    const erasePrompt = async () => {
      if (!line) return;
      const { baseY, cursorY } = terminal.buffer.active;
      const up = Math.max(0, baseY + cursorY - Math.max(baseY, line.line));
      line.dispose();
      line = null;
      await write(`\r${up ? `\x1b[${up}A` : ''}\x1b[J`);
    };
    const paintPrompt = async () => {
      await erasePrompt();
      if (!desired) { await write('\x1b[?25l'); return; }
      const { prompt, before, after } = desired;
      // Keep very long drafts editable without pushing their prompt off screen.
      const rows = Math.max(1, Math.floor((terminal.rows - 2) / 2));
      const limit = Math.max(4, Math.floor((terminal.cols - 4) / 2) * rows);
      const left = Array.from(before.split('\n').slice(-rows).join('\n')).slice(-limit).join('');
      const right = Array.from(after.split('\n').slice(0, rows).join('\n')).slice(0, limit).join('');
      line = terminal.registerMarker();
      await write(`\x1b[?25h\x1b[92m${prompt}\x1b[0m ${left !== before ? '…' : ''}${left}\x1b7${right}${right !== after ? '…' : ''}\x1b8`);
    };
    let redrawPending = false;
    const redraw = () => {
      if (redrawPending) return;
      redrawPending = true;
      enqueue(async () => { redrawPending = false; await paintPrompt(); });
    };
    terminal.onResize(redraw);
    return {
      write(text, kind) {
        const color = { command: '\x1b[92m', error: '\x1b[91m', meta: '\x1b[90m' }[kind] || '';
        const output = styledOutput(text);
        enqueue(async () => {
          await erasePrompt();
          await write(`${color}${kind === 'stdout' || kind === 'error' ? output : output.replace(/\x1b\[[\d;:]*m/g, '')}\x1b[0m\r\n`);
          await paintPrompt();
        });
      },
      edit(value) { desired = value; redraw(); },
      focus() { terminal.focus(); },
      updateTheme() { terminal.options.theme = terminalTheme(container); },
      clear() { enqueue(async () => { await erasePrompt(); await write('\x1b[2J\x1b[3J\x1b[H'); await paintPrompt(); }); },
      hasSelection() { return terminal.hasSelection(); },
    };
  } catch (error) {
    dispose();
    container.hidden = true;
    throw error;
  } finally {
    if (onAbort) loading.removeEventListener('abort', onAbort);
  }
}
