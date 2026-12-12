import { createDisplay, styledOutput } from './xterm.js';

const HISTORY_LIMIT = 50;
const OUTPUT_LIMIT = 16000;

export async function activate(api) {
  let open;
  api.registerCommand('/terminal', '打开沙盒终端', () => open());
  await api.addStyle('./styles.css');
  await api.addTemplate({ slot: 'header', html: '<button type="button" class="icon-btn" data-terminal-open aria-haspopup="dialog">❯_ 终端</button>' });
  await api.addTemplate({ path: './panel.html' });

  api.afterMount((root) => {
    const panel = root.querySelector('.sandbox-terminal');
    const $ = (selector) => panel.querySelector(selector);
    const input = $('[data-terminal-input]');
    const inputLine = $('[data-terminal-line]');
    const log = $('[data-terminal-output]');
    const screen = $('[data-terminal-screen]');
    const rendererLabel = $('[data-terminal-renderer]');
    const stop = $('[data-terminal-stop]');
    const runButton = $('[data-terminal-run]');
    const example = $('[data-terminal-example]');
    const runtime = api.runtime();
    const prompt = runtime?.language === 'shell' ? '$' : '›';
    const history = [];
    const scrollback = [];
    let display, displayLoading;
    let cursor = 0, draft = '', running;
    let command = [], caret = 0;
    const on = (target, name, fn) => target?.addEventListener(name, fn, { signal: api.signal });
    const add = (text, kind) => {
      text = text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n…（输出已截断）` : text;
      scrollback.push([text, kind]);
      if (scrollback.length > HISTORY_LIMIT * 4) scrollback.shift();
      if (display) { display.write(text, kind); return; }
      const line = document.createElement('pre');
      line.className = `sandbox-terminal-${kind}`;
      line.textContent = styledOutput(text).replace(/\x1b\[[\d;:]*m/g, '');
      log.append(line);
      while (log.childElementCount > HISTORY_LIMIT * 4) log.firstElementChild.remove();
      log.parentElement.scrollTop = log.parentElement.scrollHeight;
    };
    const focus = () => { if (display) display.focus(); else if (!inputLine.hidden) input.focus(); };
    const repaint = () => display?.edit(runtime && !running ? {
      prompt, before: command.slice(0, caret).join(''), after: command.slice(caret).join(''),
    } : null);
    const controls = () => {
      runButton.disabled = !runtime || !!running || (!display && inputLine.hidden);
      example.disabled = !runtime?.example || runButton.disabled;
      input.contentEditable = runtime && !running ? 'plaintext-only' : 'false';
      stop.hidden = !running;
      stop.disabled = !!running?.signal.aborted;
      repaint();
    };
    $('[data-terminal-runtime]').textContent = `${runtime?.label || '无执行环境'} · 工作区 ${api.config.workspace.id}`;
    $('[data-terminal-prompt]').textContent = prompt;
    add(runtime ? '直接输入代码或命令，按 Enter 执行。' : '请先在「配置与插件」中启用执行环境。', 'meta');
    controls();
    const clear = () => { scrollback.length = 0; log.replaceChildren(); display?.clear(); focus(); };
    const abort = () => { running?.abort(); controls(); };
    const readCommand = () => display ? command.join('') : input.innerText;
    const setCommand = (text) => {
      if (display) { command = Array.from(text); caret = command.length; repaint(); }
      else {
        input.textContent = text;
        const selection = document.getSelection();
        selection?.collapse(input, input.childNodes.length);
      }
    };
    const recall = (direction) => {
      const next = cursor + direction;
      if (next < 0 || next > history.length) return;
      if (cursor === history.length) draft = readCommand();
      cursor = next;
      setCommand(history[cursor] ?? draft);
    };
    const insert = (text) => {
      if (!runtime || running) return;
      const chars = Array.from(text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ''));
      command.splice(caret, 0, ...chars.slice(0, Math.max(0, OUTPUT_LIMIT - command.length)));
      caret = Math.min(caret + chars.length, command.length);
      repaint();
    };
    const terminalKey = (event) => {
      if (event.key === 'Escape') { panel.close(); return true; }
      if (event.ctrlKey && !event.altKey && !event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === 'l') { clear(); return true; }
        if (key === 'c' && !display?.hasSelection()) {
          if (running) abort();
          else if (runtime) { setCommand(''); cursor = history.length; draft = ''; add('^C', 'meta'); }
          return true;
        }
      }
      if (event.ctrlKey || event.altKey || event.metaKey) return false;
      if (!runtime || running) return ['Enter', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete'].includes(event.key);
      switch (event.key) {
        case 'Enter': if (event.shiftKey) insert('\n'); else void run(); return true;
        case 'ArrowUp': recall(-1); return true;
        case 'ArrowDown': recall(1); return true;
        case 'ArrowLeft': caret = Math.max(0, caret - 1); break;
        case 'ArrowRight': caret = Math.min(command.length, caret + 1); break;
        case 'Home': caret = 0; break;
        case 'End': caret = command.length; break;
        case 'Backspace': if (caret) command.splice(--caret, 1); break;
        case 'Delete': command.splice(caret, 1); break;
        default: return false;
      }
      repaint();
      return true;
    };
    open = () => {
      if (!panel.open) panel.showModal();
      focus();
      displayLoading ||= createDisplay(screen, api.signal, { onText: insert, onKey: terminalKey }).then((renderer) => {
        if (api.signal.aborted) return;
        display = renderer;
        rendererLabel.textContent = 'xterm.js';
        log.parentElement.hidden = true;
        log.replaceChildren();
        for (const entry of scrollback) display.write(...entry);
        controls();
        if (panel.open) focus();
      }).catch(() => {
        if (api.signal.aborted) return;
        rendererLabel.textContent = '纯文本模式';
        add('xterm.js 加载失败，已切换为纯文本终端。', 'meta');
        inputLine.hidden = !runtime;
        controls();
        if (panel.open) focus();
      });
    };
    on(root.querySelector('[data-terminal-open]'), 'click', open);
    on($('[data-terminal-close]'), 'click', () => panel.close());
    on($('[data-terminal-clear]'), 'click', clear);
    on(stop, 'click', abort);
    on(panel, 'keydown', (event) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'l') { event.preventDefault(); clear(); }
      if (running && event.ctrlKey && event.key.toLowerCase() === 'c' && !display?.hasSelection() && !String(window.getSelection())) {
        event.preventDefault();
        abort();
      }
    });
    on(example, 'click', () => {
      focus();
      setCommand(runtime.example.replace(/^!/, ''));
      cursor = history.length;
    });
    on(input, 'keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void run();
      } else if (['ArrowUp', 'ArrowDown'].includes(event.key) && !event.shiftKey && !event.altKey &&
                 !event.ctrlKey && !event.metaKey && (cursor < history.length || !readCommand().includes('\n'))) {
        event.preventDefault();
        recall(event.key === 'ArrowUp' ? -1 : 1);
      }
    });
    async function run() {
      const code = readCommand().trim();
      if (!code || !runtime || running) return;
      const controller = new AbortController();
      try {
        await api.agent.task(async () => {
          running = controller;
          controls();
          if (history.at(-1) !== code) history.push(code);
          if (history.length > HISTORY_LIMIT) history.shift();
          cursor = history.length;
          draft = '';
          setCommand('');
          add(`${prompt} ${code}`, 'command');
          const { stdout, stderr, exitCode } = await runtime.run(code, { signal: AbortSignal.any([controller.signal, api.signal]) });
          if (stdout) add(stdout, 'stdout');
          if (stderr) add(stderr, 'error');
          add(`[exit_code: ${exitCode}]`, exitCode === 0 ? 'meta' : 'error');
        });
      } catch (error) {
        add(controller.signal.aborted ? '已停止执行' : error.message, 'error');
      } finally {
        running = null;
        controls();
        if (panel.open) focus();
      }
    }
    on(runButton, 'click', run);
  });
}
