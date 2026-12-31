"""Browser smoke test for the built-in frontend preview plugin and tool flow."""
import functools
import http.server
import json
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CAPTURED = []
LOCK = threading.Lock()

INDEX_HTML = '''<!doctype html><html><head><title>Preview Demo</title><link rel="stylesheet" href="./style.css"></head>
<body><h1 id="title">Hello Preview</h1><button id="btn">Click</button><p id="out">none</p>
<script type="module" src="./app.js"></script></body></html>'''
APP_JS = '''document.querySelector('#btn').addEventListener('click', () => {
  document.querySelector('#out').textContent = 'clicked';
});
document.body.dataset.ready = 'yes';'''
STYLE_CSS = '#title { color: rgb(220, 20, 60); } body { background: rgb(255, 255, 255); }'
ABOUT_HTML = '''<!doctype html><html><head><title>About Preview</title></head><body><h1 id="title">About Preview</h1></body></html>'''


def sse_delta(delta):
    return 'data: ' + json.dumps({'choices': [{'delta': delta}]}) + '\n\ndata: [DONE]\n\n'


def last_plain_user_text(messages):
    for message in reversed(messages):
        if message.get('role') == 'user' and isinstance(message.get('content'), str):
            return message['content'].split('\n\n[前端预览自动工作区文件路由]', 1)[0]
    return ''


def model_reply(request_body, sequence):
    messages = request_body.get('messages', [])
    last = messages[-1] if messages else {}
    trigger = last_plain_user_text(messages)
    finals = {
        'BIND IT': 'BOUND_OK',
        'OPEN IT': 'OPENED_OK',
        'EVAL IT': 'EVAL_OK',
        'UNBIND IT': 'UNBOUND_OK',
    }
    if last.get('role') == 'tool':
        return sse_delta({'content': finals.get(trigger, 'TOOL_OK')})
    content = last.get('content')
    if isinstance(content, list) and any(
            isinstance(part, dict) and part.get('type') == 'image_url' for part in content):
        return sse_delta({'content': 'IMAGE_SEEN'})
    tool = None
    if trigger == 'BIND IT':
        tool = ('preview_bind', {'route': '__preview/app/', 'directory': 'demo'})
    elif trigger == 'OPEN IT':
        tool = ('preview_open', {'target': '__preview/app/'})
    elif trigger == 'EVAL IT':
        tool = ('preview_eval', {'code': "document.querySelector('#btn').click(); console.log('eval-log'); return document.title;"})
    elif trigger == 'SHOT IT':
        tool = ('preview_screenshot', {})
    elif trigger == 'SHOT SAVE':
        tool = ('preview_screenshot', {'path': 'artifacts/shots/preview.png'})
    elif trigger == 'UNBIND IT':
        tool = ('preview_unbind', {'route': '__preview/app/'})
    if tool:
        name, arguments = tool
        delta = {'tool_calls': [{
            'index': 0,
            'id': f'preview_call_{sequence}',
            'type': 'function',
            'function': {'name': name, 'arguments': json.dumps(arguments)},
        }]}
        return sse_delta(delta)
    return sse_delta({'content': 'UNEXPECTED' if trigger else 'EMPTY'})


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_text(self, text, content_type='text/plain; charset=utf-8', status=200):
        body = text.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != '/oai/chat/completions':
            self.send_text('not found', status=404)
            return
        length = int(self.headers.get('Content-Length') or 0)
        body = json.loads(self.rfile.read(length).decode('utf-8'))
        with LOCK:
            CAPTURED.append(body)
            sequence = len(CAPTURED)
        self.send_text(model_reply(body, sequence), 'text/event-stream; charset=utf-8')


def main():
    handler = functools.partial(Handler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(12000)
        page.on('dialog', lambda dialog: dialog.accept())
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        def send(text):
            field = page.locator('#prompt-input')
            field.fill(text)
            field.press('Enter')

        page.goto(base)
        expect(page.locator('[data-fp-toggle]')).to_be_visible()
        expect(page.locator('#prompt-input')).to_be_enabled()
        assert page.evaluate('navigator.serviceWorker.controller === null')

        seed = (
            '!await fs.createDirectory("demo");'
            f'await fs.writeFile("demo/index.html", {json.dumps(INDEX_HTML)});'
            f'await fs.writeFile("demo/app.js", {json.dumps(APP_JS)});'
            f'await fs.writeFile("demo/style.css", {json.dumps(STYLE_CSS)});'
            f'await fs.writeFile("demo/about.html", {json.dumps(ABOUT_HTML)});'
            'console.log("preview files seeded")'
        )
        send(seed)
        expect(page.locator('.tool-output').last).to_contain_text('preview files seeded')

        settings = {
            'provider': 'openai', 'baseUrl': base + '/oai', 'model': 'preview-stub', 'apiKey': 'test-key',
            'modelModalities': {'preview-stub': {'input': ['text', 'image'], 'output': ['text']}},
        }
        page.evaluate("settings => localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings))", settings)
        page.reload()
        expect(page.locator('#prompt-input')).to_be_enabled()
        assert page.evaluate('navigator.serviceWorker.controller === null')

        # Bind a route to a workspace directory through the model tool call.
        send('BIND IT')
        expect(page.locator('#transcript')).to_contain_text('BOUND_OK')
        page.wait_for_function('navigator.serviceWorker.controller !== null')
        assert any(tool['function']['name'] == 'preview_bind' for tool in CAPTURED[0]['tools'])
        state = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default'))")
        assert state['bindings'] == {'__preview/app/': 'demo'}, state
        assert page.locator('[data-fp-toggle]').get_attribute('aria-expanded') == 'false'

        # Open it (docked tab mode), then switch to the floating window.
        send('OPEN IT')
        expect(page.locator('#transcript')).to_contain_text('OPENED_OK')
        expect(page.locator('.frontend-preview')).to_be_visible()
        expect(page.locator('[data-fp-mode]')).to_have_text('小窗')
        frame = page.frame_locator('.frontend-preview-frame')
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        expect(frame.locator('body')).to_have_attribute('data-ready', 'yes')
        expect(page.locator('[data-fp-address]')).to_have_value('/__preview/app/')
        expect(page.locator('[data-fp-status]')).to_contain_text('Preview Demo')
        assert page.locator('#transcript').evaluate('el => getComputedStyle(el).display') == 'none'
        expect(page.locator('[data-fp-tasks]')).to_be_visible()
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/')
        detail = page.locator('[data-fp-task-detail]')
        expect(detail).to_be_visible()
        expect(detail).to_contain_text('Preview Demo')
        expect(detail).to_contain_text(f'{base}/__preview/app/')
        mask = page.locator('.frontend-preview-task-label').first.evaluate(
            "el => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage")
        assert 'gradient' in mask, mask
        size_select = page.locator('[data-fp-size]')
        expect(size_select).to_be_hidden()
        stage_box = page.locator('[data-fp-stage]').bounding_box()
        tasks_box = page.locator('[data-fp-tasks]').bounding_box()
        assert tasks_box['y'] >= stage_box['y'] + stage_box['height'] - 1, (stage_box, tasks_box)
        page.locator('[data-fp-mode]').click()
        expect(page.locator('[data-fp-mode]')).to_have_text('标签页')
        expect(page.locator('#transcript')).to_be_visible()
        assert page.locator('.frontend-preview').evaluate('el => getComputedStyle(el).position') == 'fixed'
        viewport = page.viewport_size

        def panel_size():
            box = page.locator('.frontend-preview').bounding_box()
            return round(box['width']), round(box['height'])

        expect(size_select).to_be_visible()
        expect(size_select).to_have_value('default')
        assert panel_size() == (min(750, viewport['width'] - 24), min(550, viewport['height'] - 24)), panel_size()
        size_select.select_option('phone')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'phone')
        assert panel_size() == (min(390, viewport['width'] - 24), min(844, viewport['height'] - 24)), panel_size()
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowSize") == 'phone'
        size_select.select_option('default')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'default')
        assert panel_size() == (min(750, viewport['width'] - 24), min(550, viewport['height'] - 24)), panel_size()
        header_box = page.locator('.frontend-preview-head').bounding_box()
        tasks_box = page.locator('[data-fp-tasks]').bounding_box()
        bar_box = page.locator('.frontend-preview-bar').bounding_box()
        stage_box = page.locator('[data-fp-stage]').bounding_box()
        assert header_box['y'] + header_box['height'] <= tasks_box['y'] + 1, (header_box, tasks_box)
        assert tasks_box['y'] + tasks_box['height'] <= bar_box['y'] + 1, (tasks_box, bar_box)
        assert bar_box['y'] + bar_box['height'] <= stage_box['y'] + 1, (bar_box, stage_box)

        # Execute a script in the iframe (clicks the button and reads the title).
        send('EVAL IT')
        expect(page.locator('#transcript')).to_contain_text('EVAL_OK')
        expect(frame.locator('#out')).to_have_text('clicked')
        assert any('eval-log' in json.dumps(body) and 'Preview Demo' in json.dumps(body) for body in CAPTURED)

        # Take a screenshot: the tool card shows the image and the model receives it.
        send('SHOT IT')
        expect(page.locator('#transcript')).to_contain_text('IMAGE_SEEN')
        image = page.locator('.tool-card').filter(has_text='preview_screenshot').locator('.tool-output img').last
        expect(image).to_be_visible()
        source = image.get_attribute('src')
        assert source.startswith('data:image/png;base64,'), source[:60]
        page.wait_for_function("() => [...document.querySelectorAll('.tool-output img')].some(img => img.complete && img.naturalWidth > 0)")
        assert image.evaluate('img => img.naturalWidth') > 0
        assert any(
            isinstance(message.get('content'), list) and any(
                part.get('type') == 'image_url' and part['image_url']['url'].startswith('data:image/png;base64,')
                for part in message['content'])
            for body in CAPTURED for message in body['messages'] if message.get('role') == 'user'
        ), 'screenshot was not sent back to the model as an image part'

        # A screenshot with a workspace path saves the PNG bytes into the virtual file system.
        send('SHOT SAVE')
        saved_card = page.locator('.tool-card').filter(has_text='preview_screenshot').last
        expect(saved_card).to_contain_text('/workspace/artifacts/shots/preview.png')
        saved_png = page.evaluate('''async () => {
            const root = await navigator.storage.getDirectory();
            let dir = await root.getDirectoryHandle('workspace');
            dir = await dir.getDirectoryHandle('artifacts');
            dir = await dir.getDirectoryHandle('shots');
            const file = await (await dir.getFileHandle('preview.png')).getFile();
            const bytes = new Uint8Array(await file.arrayBuffer());
            const view = new DataView(bytes.buffer);
            return { size: file.size, magic: Array.from(bytes.slice(0, 8)), width: view.getUint32(16), height: view.getUint32(20) };
        }''')
        assert saved_png['magic'] == [137, 80, 78, 71, 13, 10, 26, 10], saved_png
        assert saved_png['size'] > 100 and saved_png['width'] > 0 and saved_png['height'] > 0, saved_png

        # Reload: the binding and preview mode survive, and the route still works.
        page.reload()
        expect(page.locator('[data-fp-toggle]')).to_be_visible()
        expect(page.locator('#prompt-input')).to_be_enabled()
        page.wait_for_function('navigator.serviceWorker.controller !== null')
        expect(page.locator('.tool-card').filter(has_text='preview_screenshot').locator('.tool-output img').last).to_be_visible()
        page.locator('[data-fp-toggle]').click()
        expect(page.locator('.frontend-preview')).to_be_visible()
        expect(page.locator('[data-fp-mode]')).to_have_text('标签页')
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/')
        frame = page.frame_locator('.frontend-preview-frame')
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        # The settings dialog can hide the whole history area.
        page.locator('#btn-settings').click()
        hide_history = page.locator('[data-fp-hide-history]')
        expect(hide_history).to_be_visible()
        hide_history.check()
        expect(page.locator('[data-fp-tasks]')).to_be_hidden()
        expect(page.locator('[data-fp-task-detail]')).to_be_hidden()
        page.locator('#btn-close-settings').click()
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        page.locator('#btn-settings').click()
        hide_history.uncheck()
        expect(page.locator('[data-fp-tasks]')).to_be_visible()
        page.locator('#btn-close-settings').click()
        expect(detail).to_be_visible()
        address = page.locator('[data-fp-address]')
        address.fill('demo/index.html')
        address.press('Enter')
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        expect(address).to_have_value('/__preview/app/index.html')
        expect(page.locator('.frontend-preview-task')).to_have_count(2)
        address.fill('demo/about.html')
        address.press('Enter')
        expect(frame.locator('#title')).to_have_text('About Preview')
        expect(page.locator('.frontend-preview-task')).to_have_count(3)
        assert page.locator('.frontend-preview-task-main').all_text_contents() == [
            '/__preview/app/', '/__preview/app/index.html', '/__preview/app/about.html',
        ]
        widths = page.locator('.frontend-preview-task-main').evaluate_all(
            'els => els.map(el => Math.round(el.getBoundingClientRect().width * 10) / 10)')
        assert len(widths) == 3 and len(set(widths)) == 1 and widths[0] > 0, widths
        separator = page.locator('.frontend-preview-task').nth(1).evaluate(
            "el => { const s = getComputedStyle(el, '::before'); return { content: s.content, width: s.width, height: s.height }; }")
        assert separator['width'] == '1px', separator
        assert separator['content'] != '"|"', separator
        expect(detail).to_contain_text('About Preview')
        expect(detail).to_contain_text(f'{base}/__preview/app/about.html')

        # Click a taskbar entry to switch back to its URL; history order is stable and unique.
        page.get_by_role('button', name='切换到 /__preview/app/', exact=True).click()
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        expect(page.locator('.frontend-preview-task')).to_have_count(3)
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/')
        page.get_by_role('button', name='切换到 /__preview/app/about.html', exact=True).click()
        expect(frame.locator('#title')).to_have_text('About Preview')
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/about.html')
        expect(detail).to_contain_text('About Preview')
        expect(detail).to_contain_text(f'{base}/__preview/app/about.html')

        def task_item(url_text):
            return page.locator('.frontend-preview-task').filter(
                has=page.get_by_role('button', name=f'切换到 {url_text}', exact=True))

        # Close the active entry: it is removed and the previous entry becomes active.
        task_item('/__preview/app/about.html').locator('.frontend-preview-task-close').click()
        expect(page.locator('.frontend-preview-task')).to_have_count(2)
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/index.html')
        expect(detail).to_contain_text('Preview Demo')
        expect(detail).to_contain_text(f'{base}/__preview/app/index.html')
        # Close an inactive entry: the active page stays as it is.
        task_item('/__preview/app/').locator('.frontend-preview-task-close').click()
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        expect(page.locator('.frontend-preview-task[data-active="true"] .frontend-preview-task-main')).to_have_text('/__preview/app/index.html')
        # Close the last entry: the taskbar hides and the preview returns to the empty state.
        task_item('/__preview/app/index.html').locator('.frontend-preview-task-close').click()
        expect(page.locator('[data-fp-tasks]')).to_be_hidden()
        expect(page.locator('[data-fp-empty]')).to_be_visible()
        expect(page.locator('.frontend-preview-frame')).to_be_hidden()
        expect(address).to_have_value('')

        # A missing preview file shows the error page with the reason, instead of the loader response.
        address.fill('demo/missing.html')
        address.press('Enter')
        error = page.locator('[data-fp-error]')
        expect(error).to_be_visible()
        expect(error.locator('.frontend-preview-error-title')).to_have_text('Error')
        expect(error.locator('.frontend-preview-error-message')).to_have_text(
            '无法加载该站点，可能是由于浏览器安全策略，域名不存在，路径错误等')
        expect(error.locator('[data-fp-error-reason]')).to_contain_text('未找到预览文件')
        expect(error.locator('[data-fp-error-reason]')).to_contain_text('missing.html')
        expect(page.locator('.frontend-preview-frame')).to_be_hidden()
        expect(page.locator('[data-fp-empty]')).to_be_hidden()
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        task_item('/__preview/app/missing.html').locator('.frontend-preview-task-close').click()
        expect(error).to_be_hidden()
        expect(page.locator('[data-fp-tasks]')).to_be_hidden()
        expect(page.locator('[data-fp-empty]')).to_be_visible()
        # Unknown routes also land on the error page; a later valid navigation recovers.
        address.fill('not-bound/whatever')
        address.press('Enter')
        expect(error).to_be_visible()
        expect(error.locator('[data-fp-error-reason]')).to_contain_text('没有匹配的预览绑定')
        address.fill('demo/index.html')
        address.press('Enter')
        expect(error).to_be_hidden()
        expect(page.locator('.frontend-preview-frame')).to_be_visible()
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        task_item('/__preview/app/index.html').locator('.frontend-preview-task-close').click()
        expect(page.locator('[data-fp-tasks]')).to_be_hidden()
        expect(page.locator('[data-fp-empty]')).to_be_visible()

        # Unbind through tool call. Further requests fall back to the network (404).
        send('UNBIND IT')
        expect(page.locator('#transcript')).to_contain_text('UNBOUND_OK')
        assert page.evaluate("(async () => (await fetch('./__preview/app/')).status)()") == 404
        state = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default'))")
        assert state['bindings'] == {}, state
        assert state['history'] == [], state

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Frontend preview smoke check passed')


if __name__ == '__main__':
    main()
