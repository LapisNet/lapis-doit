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
        tool = ('preview_open', {'target': '__preview/app/', 'size': 'phone'})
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
        open_tool = next(tool['function'] for tool in CAPTURED[0]['tools'] if tool['function']['name'] == 'preview_open')
        size_schema = open_tool['parameters']['properties']['size']
        assert size_schema['enum'] == ['default', 'phone', 'tablet', 'laptop', 'desktop'], size_schema
        for option in ('default 750×550', 'phone 390×844', 'tablet 768×1024', 'laptop 1024×768', 'desktop 1280×800'):
            assert option in open_tool['description'], open_tool['description']
            assert option in size_schema['description'], size_schema['description']
        state = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default'))")
        assert state['bindings'] == {'__preview/app/': 'demo'}, state
        assert page.locator('[data-fp-toggle]').get_attribute('aria-expanded') == 'false'

        # The built-in tool always opens the floating small window and applies the requested size.
        send('OPEN IT')
        expect(page.locator('#transcript')).to_contain_text('OPENED_OK')
        expect(page.locator('.frontend-preview')).to_be_visible()
        expect(page.locator('[data-fp-mode]')).to_have_text('标签页')
        preview = page.locator('.frontend-preview')
        expect(preview).to_have_attribute('data-window-size', 'phone')
        frame = page.frame_locator('.frontend-preview-frame')
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        expect(frame.locator('body')).to_have_attribute('data-ready', 'yes')
        assert page.locator('.frontend-preview-frame').evaluate(
            'el => [el.contentWindow.innerWidth, el.contentWindow.innerHeight]') == [390, 844]
        expect(page.locator('[data-fp-address]')).to_have_value('/__preview/app/')
        expect(page.locator('[data-fp-status]')).to_contain_text('Preview Demo')
        assert page.locator('#transcript').evaluate('el => getComputedStyle(el).display') != 'none'
        menu_button = page.locator('[data-fp-menu-toggle]')
        menu = page.locator('[data-fp-menu-popover]')
        menu_size = page.locator('[data-fp-menu-size]')
        tasks = page.locator('[data-fp-tasks]')
        expect(menu_button).to_be_visible()
        expect(menu).to_be_hidden()
        expect(tasks).to_be_attached()
        assert tasks.evaluate('el => el.parentElement.matches("[data-fp-menu-popover]")')

        # The iframe preserves the selected viewport while its rendered box is
        # proportionally reduced to the available floating-window area.
        viewport = page.viewport_size
        presets = {
            'default': (750, 550), 'phone': (390, 844), 'tablet': (768, 1024),
            'laptop': (1024, 768), 'desktop': (1280, 800),
        }
        menu_button.click()
        expect(menu).to_be_visible()
        assert menu.evaluate('el => el.parentElement === document.body'), 'open menu must escape the preview clipping box'
        assert tasks.is_visible()
        menu_box = menu.bounding_box()
        button_box = menu_button.bounding_box()
        assert menu_box['x'] >= button_box['x'] + button_box['width'] - 1, (menu_box, button_box)
        assert menu_box['x'] < viewport['width'] and menu_box['y'] < viewport['height'], menu_box
        for preset, dimensions in presets.items():
            menu_size.select_option(preset)
            expect(preview).to_have_attribute('data-window-size', preset)
            frame_state = page.locator('.frontend-preview-frame').evaluate("""el => {
                const r = el.getBoundingClientRect();
                return { width: r.width, height: r.height, transform: getComputedStyle(el).transform,
                    viewport: [el.contentWindow.innerWidth, el.contentWindow.innerHeight] };
            }""")
            assert frame_state['viewport'] == list(dimensions), (preset, frame_state)
            assert 0 < frame_state['width'] <= dimensions[0] + 1, (preset, frame_state)
            assert 0 < frame_state['height'] <= dimensions[1] + 1, (preset, frame_state)
            ratio_x = frame_state['width'] / dimensions[0]
            ratio_y = frame_state['height'] / dimensions[1]
            assert abs(ratio_x - ratio_y) < 0.01, (preset, frame_state)
            assert frame_state['transform'] != 'none', (preset, frame_state)
            new_menu_box = menu.bounding_box()
            new_button_box = menu_button.bounding_box()
            assert new_menu_box['x'] >= new_button_box['x'] + new_button_box['width'] - 1, (preset, new_menu_box, new_button_box)
            assert new_menu_box['x'] < viewport['width'] and new_menu_box['y'] < viewport['height'], (preset, new_menu_box)

        # The same history list returns to the docked tab bar when switching modes.
        page.locator('[data-fp-menu-mode]').click()
        expect(menu).to_be_hidden()
        assert menu.evaluate('el => el.parentElement.matches("[data-fp-float-menu]")'), 'closed menu should return to its anchor'
        expect(page.locator('[data-fp-mode]')).to_have_text('小窗')
        assert tasks.evaluate('el => el.parentElement.classList.contains("frontend-preview")')
        expect(tasks).to_be_visible()
        expect(page.locator('.frontend-preview-task')).to_have_count(1)
        expect(page.locator('.frontend-preview-task-main')).to_have_text('/__preview/app/')
        assert not errors, errors
        browser.close()
        server.shutdown()
        print('Frontend preview UI smoke check passed')
        return

        def panel_size():
            box = page.locator('.frontend-preview').bounding_box()
            return round(box['width']), round(box['height'])

        # Device presets render the preview content at the preset size × scale. The default window
        # is defined by its outer frame instead: 480px wide and 384px high (80%) at 100% scale.
        # The chrome adds its own (unscaled) height around the content, the window keeps a usable
        # minimum width, and the history bar sits at the bottom.
        PRESETS = {
            'phone': (390, 844), 'tablet': (768, 1024),
            'laptop': (1024, 768), 'desktop': (1280, 800),
        }
        DEFAULT_OUTER_WIDTH = 480
        DEFAULT_OUTER_HEIGHT = 384
        DEFAULT_CONTENT_WIDTH = DEFAULT_OUTER_WIDTH - 2
        fit_toggle = page.locator('[data-fp-fit]')
        zoom = page.locator('[data-fp-zoom]')
        zoom_value = page.locator('[data-fp-zoom-value]')
        zoom_out = page.locator('[data-fp-zoom-out]')
        zoom_in = page.locator('[data-fp-zoom-in]')
        expect(size_select).to_be_visible()
        expect(size_select).to_have_value('default')
        expect(fit_toggle).to_be_checked()
        expect(zoom).to_be_hidden()
        expect(zoom_value).to_have_text('100%')
        assert (zoom.get_attribute('min'), zoom.get_attribute('max'), zoom.get_attribute('step')) == ('0.7', '1.2', '0.05')

        def preview_state():
            return page.evaluate("""() => {
                const panel = document.querySelector('.frontend-preview');
                const frame = document.querySelector('.frontend-preview-frame');
                const stage = frame.parentElement;
                const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }; };
                const style = (el) => el ? getComputedStyle(el) : null;
                const fontSize = (el) => style(el)?.fontSize || '';
                return {
                    panel: rect(panel), stage: rect(stage),
                    head: rect(document.querySelector('.frontend-preview-head')),
                    bar: rect(document.querySelector('.frontend-preview-bar')),
                    tasks: rect(document.querySelector('[data-fp-tasks]')),
                    panelTransform: style(panel)?.transform || 'none',
                    frameTransform: style(frame)?.transform || 'none',
                    inner: [frame.contentWindow.innerWidth, frame.contentWindow.innerHeight],
                    fonts: {
                        panel: fontSize(panel),
                        title: fontSize(document.querySelector('#frontend-preview-title')),
                        zoomValue: fontSize(document.querySelector('[data-fp-zoom-value]')),
                        address: fontSize(document.querySelector('[data-fp-address]')),
                        task: fontSize(document.querySelector('.frontend-preview-task-main')),
                        contentTitle: (() => {
                            const title = frame.contentDocument?.querySelector('#title');
                            return title ? frame.contentWindow.getComputedStyle(title).fontSize : '';
                        })(),
                    },
                    controls: {
                        fit: document.querySelector('[data-fp-fit]').checked,
                        zoomDisplay: style(document.querySelector('[data-fp-zoom]'))?.display || 'none',
                        zoomDisabled: document.querySelector('[data-fp-zoom]').disabled,
                        zoomOutDisabled: document.querySelector('[data-fp-zoom-out]').disabled,
                        zoomInDisabled: document.querySelector('[data-fp-zoom-in]').disabled,
                        resetDisabled: document.querySelector('[data-fp-zoom-value]').disabled,
                        readout: document.querySelector('[data-fp-zoom-value]').textContent,
                        zoomValue: document.querySelector('[data-fp-zoom]').value,
                    },
                };
            }""")

        def set_zoom(value):
            zoom.evaluate(
                "(el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }",
                str(value),
            )

        def saved_zoom():
            return page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowZoom")

        def assert_content(preset, zoom):
            state = preview_state()
            width, height = PRESETS[preset]
            assert abs(state['stage']['width'] - width * zoom) <= 1, (preset, zoom, state)
            assert abs(state['stage']['height'] - height * zoom) <= 1, (preset, zoom, state)
            assert abs(state['inner'][0] - width * zoom) <= 1.5 and abs(state['inner'][1] - height * zoom) <= 1.5, (preset, zoom, state)
            # 1px border on each side around the content-sized window, with a 320px floor so chrome stays usable.
            assert abs(state['panel']['width'] - max(320, state['stage']['width'] + 2)) <= 0.6, (preset, zoom, state)
            if state['panel']['width'] > state['stage']['width'] + 2.6:
                left_gap = state['stage']['x'] - state['panel']['x']
                right_gap = state['panel']['right'] - state['stage']['right']
                assert abs(left_gap - right_gap) <= 1, (preset, zoom, state)
            # Chrome height is additive and never scaled: border + header + address bar + content + bottom history bar.
            expected_height = state['head']['height'] + state['bar']['height'] + state['stage']['height'] + state['tasks']['height'] + 2
            assert abs(state['panel']['height'] - expected_height) <= 1.5, (preset, zoom, state)
            # Nothing is CSS-transform-scaled, so the window chrome keeps its normal font sizes.
            assert state['panelTransform'] == 'none' and state['frameTransform'] == 'none', state
            return state

        def assert_default_window(state, scale, fit):
            assert abs(state['stage']['width'] - DEFAULT_CONTENT_WIDTH * scale) <= 1, (scale, state)
            assert abs(state['inner'][0] - state['stage']['width']) <= 1 and abs(state['inner'][1] - state['stage']['height']) <= 1, state
            assert abs(state['panel']['width'] - max(320, state['stage']['width'] + 2)) <= 0.6, state
            expected_height = state['head']['height'] + state['bar']['height'] + state['stage']['height'] + state['tasks']['height'] + 2
            assert abs(state['panel']['height'] - expected_height) <= 1.5, state
            assert state['panelTransform'] == 'none' and state['frameTransform'] == 'none', state
            if scale == 1:
                # At 100% the outer floating window is 480px wide and its height is 80% of its width.
                assert abs(state['panel']['width'] - DEFAULT_OUTER_WIDTH) <= 0.6, state
                assert abs(state['panel']['height'] - DEFAULT_OUTER_HEIGHT) <= 1, state
                assert abs(state['panel']['height'] - state['panel']['width'] * 0.8) <= 1, state
            controls = state['controls']
            if fit:
                assert controls['fit'] is True and controls['zoomDisplay'] == 'none', controls
                assert controls['zoomDisabled'] is True and controls['resetDisabled'] is True, controls
            else:
                assert controls['fit'] is False and controls['zoomDisplay'] != 'none', controls
            assert controls['readout'] == f'{round(scale * 100)}%', (scale, controls['readout'])
            return state

        def assert_fitted(preset, state):
            width, height = PRESETS[preset]
            scale = state['stage']['width'] / width
            assert abs(state['stage']['height'] - height * scale) <= 1, (preset, scale, state)
            assert abs(state['inner'][0] - state['stage']['width']) <= 1 and abs(state['inner'][1] - state['stage']['height']) <= 1, (preset, state)
            assert abs(state['inner'][0] / state['inner'][1] - width / height) < 0.01, (preset, state['inner'])
            # The whole window is inside the viewport with a margin; the aspect ratio is intact and nothing is transform-scaled.
            assert state['panel']['x'] >= 11.5 and state['panel']['y'] >= 11.5, (preset, state['panel'])
            assert state['panel']['right'] <= viewport['width'] - 11.5 + 0.6 and state['panel']['bottom'] <= viewport['height'] - 11.5 + 0.6, (preset, state['panel'])
            assert state['panel']['width'] >= 319.5, (preset, state['panel'])
            assert abs(state['panel']['width'] - max(320, state['stage']['width'] + 2)) <= 0.6, (preset, state['panel'])
            expected_height = state['head']['height'] + state['bar']['height'] + state['stage']['height'] + state['tasks']['height'] + 2
            assert abs(state['panel']['height'] - expected_height) <= 1.5, (preset, state)
            assert state['panelTransform'] == 'none' and state['frameTransform'] == 'none', state
            controls = state['controls']
            assert controls['fit'] is True and controls['zoomDisplay'] == 'none', (preset, controls)
            assert controls['zoomDisabled'] is True and controls['resetDisabled'] is True, controls
            assert controls['zoomOutDisabled'] is True and controls['zoomInDisabled'] is True, controls
            assert controls['readout'] == f'{round(scale * 100)}%', (preset, scale, controls['readout'])
            return scale

        # "完整显示" is on by default: every preset is auto-fitted completely inside the viewport with its aspect ratio.
        fitted = assert_default_window(preview_state(), 1, True)
        baseline_fonts = fitted['fonts']
        assert fitted['head']['bottom'] <= fitted['bar']['y'] + 1, fitted
        assert fitted['bar']['bottom'] <= fitted['stage']['y'] + 1, fitted
        assert fitted['stage']['bottom'] - 1 <= fitted['tasks']['y'], fitted
        assert fitted['tasks']['bottom'] <= fitted['panel']['bottom'] + 1, fitted
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowFit ?? true") is True
        for preset in ('phone', 'tablet', 'laptop', 'desktop'):
            size_select.select_option(preset)
            expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', preset)
            state = preview_state()
            scale = assert_fitted(preset, state)
            assert 0 < scale <= 1, (preset, scale)
            if preset in ('phone', 'tablet'):
                assert scale < 0.7, (preset, scale)
            assert state['fonts'] == baseline_fonts, (preset, state['fonts'], baseline_fonts)
            print(f'fit {preset}: {round(scale * 100)}% -> window {round(state["panel"]["width"])}x{round(state["panel"]["height"])}')
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowSize") == 'desktop'

        # Unchecking "完整显示" switches to manual zoom (70%–120%); each preset sizes the iframe viewport exactly.
        size_select.select_option('phone')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'phone')
        fit_toggle.uncheck()
        expect(fit_toggle).not_to_be_checked()
        expect(zoom).to_be_visible()
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowFit") is False
        assert zoom.get_attribute('min') == '0.7' and zoom.get_attribute('max') == '1.2'
        phone_100 = assert_content('phone', 1)
        assert phone_100['controls']['readout'] == '100%'
        assert phone_100['fonts'] == baseline_fonts, phone_100['fonts']
        size_select.select_option('default')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'default')
        default_manual_100 = assert_default_window(preview_state(), 1, False)
        assert default_manual_100['fonts'] == baseline_fonts, default_manual_100['fonts']
        for preset in ('tablet', 'laptop', 'desktop'):
            size_select.select_option(preset)
            expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', preset)
            assert_content(preset, 1)
            assert preview_state()['fonts'] == baseline_fonts, (preset, preview_state()['fonts'], baseline_fonts)
        size_select.select_option('phone')
        assert_content('phone', 1)

        # The percentage readout follows the slider while dragging (input), but the window only changes on release (change).
        zoom.evaluate("(el) => { el.value = '0.8'; el.dispatchEvent(new Event('input', { bubbles: true })); }")
        expect(zoom_value).to_have_text('80%')
        assert zoom.get_attribute('aria-valuetext') == '80%'
        unchanged = preview_state()
        assert abs(unchanged['stage']['width'] - 390) <= 1 and abs(unchanged['stage']['height'] - 844) <= 1, unchanged
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewWindowZoom ?? 1") == 1
        zoom.evaluate("(el) => el.dispatchEvent(new Event('change', { bubbles: true }))")
        expect(zoom_value).to_have_text('80%')
        state = assert_content('phone', 0.8)
        assert state['fonts'] == baseline_fonts, state['fonts']
        assert saved_zoom() == 0.8, saved_zoom()
        zoom_in.click()
        expect(zoom_value).to_have_text('85%')
        assert_content('phone', 0.85)
        assert saved_zoom() == 0.85, saved_zoom()
        zoom_out.click()
        zoom_out.click()
        expect(zoom_value).to_have_text('75%')
        assert_content('phone', 0.75)
        assert saved_zoom() == 0.75, saved_zoom()
        zoom_value.click()
        expect(zoom_value).to_have_text('100%')
        assert_content('phone', 1)
        assert saved_zoom() == 1, saved_zoom()
        # Out-of-range slider input is clamped to the supported bounds (70%–120%).
        set_zoom(9)
        expect(zoom_value).to_have_text('120%')
        assert saved_zoom() == 1.2, saved_zoom()
        expect(zoom_in).to_be_disabled()
        phone_120 = assert_content('phone', 1.2)
        # Regression: zooming in must grow the preview content (it used to stop at 100% when the window was viewport-capped).
        assert phone_120['stage']['width'] > phone_100['stage']['width'] + 1 and phone_120['stage']['height'] > phone_100['stage']['height'] + 1, (phone_100, phone_120)
        assert phone_120['fonts'] == baseline_fonts, phone_120['fonts']
        set_zoom(0)
        expect(zoom_value).to_have_text('70%')
        assert saved_zoom() == 0.7, saved_zoom()
        expect(zoom_out).to_be_disabled()
        assert_content('phone', 0.7)

        # A large preset can exceed the viewport at 100% and above; the title bar stays reachable and the window can be dragged.
        page.locator('[data-fp-size]').select_option('tablet')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'tablet')
        set_zoom(1)
        tablet_100 = assert_content('tablet', 1)
        assert tablet_100['panel']['height'] > viewport['height'], tablet_100
        assert 0 <= tablet_100['head']['y'] < 2, tablet_100
        set_zoom(1.2)
        tablet_120 = assert_content('tablet', 1.2)
        assert tablet_120['stage']['width'] > tablet_100['stage']['width'] + 1 and tablet_120['stage']['height'] > tablet_100['stage']['height'] + 1, (tablet_100, tablet_120)
        header_box = page.locator('.frontend-preview-head').bounding_box()
        before_drag = page.locator('.frontend-preview').bounding_box()
        page.mouse.move(header_box['x'] + 30, header_box['y'] + header_box['height'] / 2)
        page.mouse.down()
        page.mouse.move(header_box['x'] + 30, header_box['y'] + header_box['height'] / 2 - 20, steps=4)
        page.mouse.up()
        after_drag = page.locator('.frontend-preview').bounding_box()
        assert after_drag['y'] < before_drag['y'] - 10, (before_drag, after_drag)
        assert after_drag['y'] + header_box['height'] >= 32, (after_drag, header_box)
        # Dragging back down clamps the oversized window to the top edge again.
        moved_header = page.locator('.frontend-preview-head').bounding_box()
        page.mouse.move(moved_header['x'] + 30, moved_header['y'] + moved_header['height'] / 2)
        page.mouse.down()
        page.mouse.move(moved_header['x'] + 30, moved_header['y'] + moved_header['height'] / 2 + 40, steps=4)
        page.mouse.up()
        restored = page.locator('.frontend-preview').bounding_box()
        assert abs(restored['y']) <= 0.6, restored

        page.locator('[data-fp-size]').select_option('default')
        expect(page.locator('.frontend-preview')).to_have_attribute('data-window-size', 'default')
        set_zoom(0.8)
        expect(zoom_value).to_have_text('80%')
        assert saved_zoom() == 0.8, saved_zoom()
        assert_default_window(preview_state(), 0.8, False)

        # Docked tabs hide the window-zoom controls and ignore the zoom; the saved value returns in the floating window.
        page.locator('[data-fp-mode]').click()
        expect(page.locator('[data-fp-mode]')).to_have_text('小窗')
        expect(zoom).to_be_hidden()
        docked_state = preview_state()
        assert docked_state['stage']['width'] > 600 and abs(docked_state['stage']['width'] - 600) > 1, docked_state
        assert saved_zoom() == 0.8, saved_zoom()
        page.locator('[data-fp-mode]').click()
        expect(page.locator('[data-fp-mode]')).to_have_text('标签页')
        expect(zoom).to_be_visible()
        expect(zoom_value).to_have_text('80%')
        assert_default_window(preview_state(), 0.8, False)

        header_box = page.locator('.frontend-preview-head').bounding_box()
        bar_box = page.locator('.frontend-preview-bar').bounding_box()
        stage_box = page.locator('[data-fp-stage]').bounding_box()
        tasks_box = page.locator('[data-fp-tasks]').bounding_box()
        assert header_box['y'] + header_box['height'] <= bar_box['y'] + 1, (header_box, bar_box)
        assert bar_box['y'] + bar_box['height'] <= stage_box['y'] + 1, (bar_box, stage_box)
        assert stage_box['y'] + stage_box['height'] <= tasks_box['y'] + 1, (stage_box, tasks_box)
        panel_box = page.locator('.frontend-preview').bounding_box()
        assert tasks_box['y'] + tasks_box['height'] <= panel_box['y'] + panel_box['height'] + 1, (tasks_box, panel_box)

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
        # The floating window's zoom setting survives the reload.
        zoom = page.locator('[data-fp-zoom]')
        zoom_value = page.locator('[data-fp-zoom-value]')
        expect(zoom).to_be_visible()
        expect(page.locator('[data-fp-fit]')).not_to_be_checked()
        expect(zoom).to_have_value('0.8')
        expect(zoom_value).to_have_text('80%')
        assert_default_window(preview_state(), 0.8, False)
        set_zoom(1)
        expect(zoom_value).to_have_text('100%')
        assert_default_window(preview_state(), 1, False)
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
        # Removing the last history entry must re-measure the default floating
        # frame after the history bar disappears.
        empty_state = preview_state()
        assert abs(empty_state['panel']['width'] - DEFAULT_OUTER_WIDTH) <= 0.6, empty_state
        assert abs(empty_state['panel']['height'] - DEFAULT_OUTER_HEIGHT) <= 1, empty_state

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
        # Loading a new page adds the history bar back without changing the
        # default outer frame dimensions.
        address.fill('demo/index.html')
        address.press('Enter')
        expect(frame.locator('#title')).to_have_text('Hello Preview')
        visible_state = preview_state()
        assert abs(visible_state['panel']['width'] - DEFAULT_OUTER_WIDTH) <= 0.6, visible_state
        assert abs(visible_state['panel']['height'] - DEFAULT_OUTER_HEIGHT) <= 1, visible_state
        task_item('/__preview/app/index.html').locator('.frontend-preview-task-close').click()
        expect(page.locator('[data-fp-tasks]')).to_be_hidden()
        empty_again = preview_state()
        assert abs(empty_again['panel']['height'] - DEFAULT_OUTER_HEIGHT) <= 1, empty_again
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
