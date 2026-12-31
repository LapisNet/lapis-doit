"""Browser smoke test for api.registerUserMessageTransformer()."""
import functools
import http.server
import json
import os
import threading
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PLUGIN_URL = '/msg-transform-test/'

PLUGIN_INDEX = r'''export function activate(api) {
  window.__transformLog = [];
  const log = (ctx, hook) => window.__transformLog.push({
    hook,
    text: ctx.text,
    prompt: ctx.prompt,
    kind: ctx.kind,
    historyLength: ctx.messages.length,
    sessionId: ctx.sessionId,
    workspace: ctx.workspace,
    hasSettings: Boolean(ctx.settings),
    hasSignal: Boolean(ctx.signal),
    hasSystemPrompt: Boolean(ctx.systemPrompt),
  });
  api.registerUserMessageTransformer('first', (ctx) => {
    log(ctx, 'first');
    if (ctx.text === 'CHAIN') return { role: 'user', content: ctx.content + ' [one]', extra: 'kept' };
    if (ctx.text === 'PART ARRAY') return [{ type: 'text', text: 'PART A' }, { type: 'text', text: 'PART B' }];
    if (ctx.text === 'PART OBJECT') return { type: 'text', text: 'ONE PART' };
    if (ctx.text === 'IGNORE') return 42;
    if (ctx.text === 'DROP') return null;
    if (ctx.text === 'EMPTY ARRAY') return [];
    return undefined;
  });
  api.registerUserMessageTransformer('second', (ctx) => {
    log(ctx, 'second');
    if (ctx.text === 'CHAIN [one]') return { role: 'user', content: ctx.text + ' [two]', extra: 'kept' };
  });
  api.registerCommand('/transform-log', 'Return transformer call log', () => JSON.stringify(window.__transformLog));
  api.registerCommand('/transform-history', 'Return current session history', async () => JSON.stringify(await api.agent.history()));
}'''


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def sse(delta):
    return 'data: ' + json.dumps({'choices': [{'delta': delta}]}) + '\n\ndata: [DONE]\n\n'


def text_of(message):
    content = message.get('content')
    if isinstance(content, str):
        return content.split('\n\n[前端预览自动工作区文件路由]', 1)[0]
    if isinstance(content, list):
        return '\n'.join(part.get('text', '') for part in content if isinstance(part, dict)).split('\n\n[前端预览自动工作区文件路由]', 1)[0]
    return ''


def wait_for_requests(page, requests, count, timeout=8):
    deadline = time.monotonic() + timeout
    while len(requests) < count and time.monotonic() < deadline:
        page.wait_for_timeout(30)
    assert len(requests) >= count, f'expected at least {count} model requests, got {len(requests)}'


def main():
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(12000)
        errors = []
        requests = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        field = page.locator('#prompt-input')

        def send(text):
            field.fill(text)
            field.press('Enter')

        def send_loaded_command(text):
            previous_root = page.locator('.lapis-doit-layout').element_handle()
            send(text)
            page.wait_for_function('(root) => !root.isConnected', arg=previous_root)
            expect(field).to_be_enabled()

        def model_reply(route):
            body = route.request.post_data_json
            requests.append(body)
            reply = f'MODEL OK {len(requests)}'
            route.fulfill(status=200, content_type='text/event-stream', body=sse({'content': reply}))
            last_user = next(message for message in reversed(body['messages']) if message.get('role') == 'user')
            last_user['__reply_index'] = len(requests)
            requests[-1]['__lastUserText'] = text_of(last_user)

        def ask(text):
            before = len(requests)
            send(text)
            wait_for_requests(page, requests, before + 1)
            expect(page.locator('#transcript')).to_contain_text(f'MODEL OK {before + 1}')
            expect(field).to_be_enabled()
            return requests[-1]

        page.goto(base)
        expect(field).to_be_enabled()
        settings = {'provider': 'openai', 'baseUrl': base + '/oai', 'model': 'transform-stub', 'apiKey': 'test-key'}
        page.evaluate("settings => localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings))", settings)
        page.reload()
        expect(field).to_be_enabled()

        plugin_base = base + PLUGIN_URL
        page.route(plugin_base + 'plugin.json', lambda route: route.fulfill(
            status=200, content_type='application/json',
            body=json.dumps({'id': 'msg-transform-test', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js'}),
        ))
        page.route(plugin_base + 'index.js', lambda route: route.fulfill(
            status=200, content_type='application/javascript', body=PLUGIN_INDEX,
        ))
        send_loaded_command('/plugin load ' + plugin_base)
        page.wait_for_function('Array.isArray(window.__transformLog)')
        page.route(base + '/oai/chat/completions', model_reply)

        first = ask('CHAIN')
        assert first['__lastUserText'] == 'CHAIN [one] [two]', first['__lastUserText']
        assert page.locator('.msg-user .msg-line').last.inner_text() == 'CHAIN [one] [two]'
        log = page.evaluate('window.__transformLog')
        assert [entry['hook'] for entry in log] == ['first', 'second'], log
        assert [entry['text'] for entry in log] == ['CHAIN', 'CHAIN [one]'], log
        assert all(entry['kind'] == 'submit' and entry['prompt'] == entry['text'] for entry in log), log
        assert all(entry['historyLength'] == 0 and entry['sessionId'] and entry['workspace'] == 'default' for entry in log), log
        assert all(entry['hasSettings'] and entry['hasSignal'] and entry['hasSystemPrompt'] for entry in log), log

        # Extra fields on the transformed user message are retained in session history.
        send('/transform-history')
        expect(page.locator('#transcript')).to_contain_text('"extra":"kept"')
        expect(page.locator('#transcript')).to_contain_text('"content":"CHAIN [one] [two]"')
        expect(field).to_be_enabled()

        # retryLast uses the stored transformed message and does not run transformers again.
        page.locator('.msg-assistant').last.locator('.msg-retry-btn').click()
        wait_for_requests(page, requests, 2)
        expect(page.locator('#transcript')).to_contain_text('MODEL OK 2')
        expect(field).to_be_enabled()
        assert requests[1]['__lastUserText'] == 'CHAIN [one] [two]', requests[1]['__lastUserText']
        assert page.evaluate('window.__transformLog.length') == 2
        assert sum(message.get('role') == 'user' for message in requests[1]['messages']) == 1
        send('/transform-log')
        expect(page.locator('#transcript')).to_contain_text('"hook":"second"')
        expect(field).to_be_enabled()

        # All documented return forms update the message; invalid/empty results keep the original.
        part_array = ask('PART ARRAY')
        assert part_array['__lastUserText'] == 'PART A\nPART B', part_array['__lastUserText']
        part_object = ask('PART OBJECT')
        assert part_object['__lastUserText'] == 'ONE PART', part_object['__lastUserText']
        for unchanged in ('IGNORE', 'DROP', 'EMPTY ARRAY'):
            result = ask(unchanged)
            assert result['__lastUserText'] == unchanged, (unchanged, result['__lastUserText'])

        last_log = page.evaluate('window.__transformLog')
        assert len(last_log) == 12, len(last_log)
        assert last_log[-1]['hook'] == 'second' and last_log[-1]['text'] == 'EMPTY ARRAY', last_log[-2:]
        assert not errors, errors
        browser.close()
        server.shutdown()
    print('User message transformers smoke check passed')


if __name__ == '__main__':
    main()
