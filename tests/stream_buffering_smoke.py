"""Browser smoke test for coalesced streaming renders in base-ui."""
import functools
import http.server
import json
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PLUGIN_URL = '/stream-buffer-test/'

PLUGIN_INDEX = r'''export function activate(api) {
  const unregisterMarkdownExtension = api.service('base-ui/v1')?.registerMarkdownExtension?.(
    'stream-buffer-test:math',
    (source, { put }) => source.replace(/\$([^$\n]+)\$/g, (_, value) => put(`<span class="test-math">${value}</span>`)),
    { priority: 10 },
  );
  if (typeof unregisterMarkdownExtension !== 'function') throw new Error('Markdown extension API is unavailable');
  api.cleanup(unregisterMarkdownExtension);

  api.registerCommand('/buffer-check', 'Check streaming render buffering', async (_args, context) => {
    const card = context.view.assistant(true);
    const bodies = api.root.querySelectorAll('.msg-body');
    const body = bodies[bodies.length - 1];
    for (let i = 1; i <= 200; i++) card.delta('a'.repeat(i));
    const immediateText = body.textContent.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    const trailingText = body.textContent.length;
    card.finish();

    const card2 = context.view.assistant(true);
    const bodies2 = api.root.querySelectorAll('.msg-body');
    const body2 = bodies2[bodies2.length - 1];
    for (let i = 1; i <= 50; i++) card2.delta('b'.repeat(i));
    card2.finish();
    const finishedText = body2.textContent.length;

    const card3 = context.view.assistant(true);
    const thinkingTexts = api.root.querySelectorAll('.thinking-text');
    const thinkingText = thinkingTexts[thinkingTexts.length - 1];
    for (let i = 1; i <= 100; i++) card3.thinking('思'.repeat(i));
    const immediateThinking = thinkingText.textContent.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    const trailingThinking = thinkingText.textContent.length;
    card3.finish();

    const card4 = context.view.assistant(true);
    const bodies4 = api.root.querySelectorAll('.msg-body');
    const body4 = bodies4[bodies4.length - 1];
    card4.delta('### ');
    await new Promise((resolve) => setTimeout(resolve, 40));
    card4.delta('### 标题\n\n正文');
    await new Promise((resolve) => setTimeout(resolve, 40));
    card4.finish();
    const partialHeading = body4.querySelector('h3')?.textContent || '';
    const partialText = body4.textContent;
    const partialHtml = body4.innerHTML;

    const card5 = context.view.assistant(true);
    const bodies5 = api.root.querySelectorAll('.msg-body');
    const body5 = bodies5[bodies5.length - 1];
    card5.delta('前 $x+1$ 中 **粗体** 后');
    card5.finish();
    const mathNode = body5.querySelector('.test-math');
    const mathCount = body5.querySelectorAll('.test-math').length;
    const mathText = mathNode?.textContent || '';
    const strongText = body5.querySelector('strong')?.textContent || '';

    window.__bufferResult = { immediateText, trailingText, finishedText, immediateThinking, trailingThinking, partialHeading, partialText, partialHtml, mathCount, mathText, strongText };
    return JSON.stringify(window.__bufferResult);
  }, { managesTask: true });
}'''


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def main():
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        field = page.locator('#prompt-input')

        page.goto(base)
        expect(field).to_be_enabled()
        plugin_base = base + PLUGIN_URL
        page.route(plugin_base + 'plugin.json', lambda route: route.fulfill(
            status=200, content_type='application/json',
            body=json.dumps({'id': 'stream-buffer-test', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js'}),
        ))
        page.route(plugin_base + 'index.js', lambda route: route.fulfill(
            status=200, content_type='application/javascript', body=PLUGIN_INDEX,
        ))
        previous_root = page.locator('.lapis-doit-layout').element_handle()
        field.fill('/plugin load ' + plugin_base)
        field.press('Enter')
        page.wait_for_function('(root) => !root.isConnected', arg=previous_root)
        expect(field).to_be_enabled()

        field.fill('/buffer-check')
        field.press('Enter')
        page.wait_for_function('window.__bufferResult != null')
        result = page.evaluate('window.__bufferResult')
        assert result['immediateText'] == 1, result
        assert result['trailingText'] == 200, result
        assert result['finishedText'] == 50, result
        assert result['immediateThinking'] == 1, result
        assert result['trailingThinking'] == 100, result
        assert result['partialHeading'] == '标题', result
        assert '正文' in result['partialText'], result
        assert result['mathCount'] == 1 and result['mathText'] == 'x+1', result
        assert result['strongText'] == '粗体', result
        expect(field).to_be_enabled()

        page.locator('#btn-settings').click()
        interval = page.locator('#cfg-stream-interval')
        expect(interval).to_have_value('20')
        interval.fill('0')
        page.locator('#settings-form button[type=submit]').click()
        expect(page.locator('#settings-dialog')).to_be_hidden()
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).streamRenderIntervalMs") == 0
        page.evaluate('window.__bufferResult = null')
        field.fill('/buffer-check')
        field.press('Enter')
        page.wait_for_function('window.__bufferResult != null')
        result = page.evaluate('window.__bufferResult')
        assert result['immediateText'] == 200, result
        assert result['trailingText'] == 200, result
        assert result['finishedText'] == 50, result
        assert result['immediateThinking'] == 100, result
        assert result['trailingThinking'] == 100, result
        assert result['partialHeading'] == '标题', result
        assert '正文' in result['partialText'], result
        assert result['mathCount'] == 1 and result['mathText'] == 'x+1', result
        assert result['strongText'] == '粗体', result

        # Buffered multi-line chunks must still keep the transcript pinned to the bottom.
        settings = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1'))")
        settings.update({'provider': 'openai', 'baseUrl': base + '/oai', 'model': 'fast-stub', 'streamRenderIntervalMs': 20})
        page.evaluate("settings => localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings))", settings)
        page.reload()
        expect(field).to_be_enabled()
        data = ''
        for index in range(120):
            data += 'data: ' + json.dumps({'choices': [{'delta': {'content': f'- 第{index}条内容，这是比较长的一行说明文字，用来撑高页面。\n'}}]}) + '\n\n'
        data += 'data: ' + json.dumps({'choices': [{'delta': {'content': '- 结尾标记\n'}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n'
        page.route(base + '/oai/chat/completions', lambda route: route.fulfill(
            status=200, content_type='text/event-stream', body=data,
        ))
        field.fill('scroll check')
        field.press('Enter')
        expect(page.locator('#transcript')).to_contain_text('结尾标记')
        page.wait_for_function("() => { const b = document.querySelector('#btn-send'); return b && !b.disabled; }")
        page.wait_for_timeout(100)
        scroll = page.evaluate("() => { const t = document.querySelector('#transcript'); return { gap: t.scrollHeight - t.scrollTop - t.clientHeight, top: t.scrollTop, height: t.scrollHeight, client: t.clientHeight }; }")
        assert scroll['gap'] < 10, scroll

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Stream buffering smoke check passed')


if __name__ == '__main__':
    main()
