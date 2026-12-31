"""Browser smoke test for the frontend-preview automatic workspace file route."""
import functools
import http.server
import json
import os
import time
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def wait_fetch_status(page, path, expected, timeout=10000):
    deadline = time.monotonic() + timeout / 1000
    status = None
    while time.monotonic() < deadline:
        status = page.evaluate(
            "async (path) => { try { return (await fetch(path, { cache: 'no-store' })).status; } catch { return 0; } }",
            path,
        )
        if status == expected:
            return
        time.sleep(0.05)
    raise AssertionError(f'{path}: expected HTTP {expected}, got {status}')


def main():
    handler = functools.partial(QuietHandler, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        field = page.locator('#prompt-input')
        settings_button = page.locator('#btn-settings')
        close_settings = page.locator('#btn-close-settings')
        toggle = page.locator('[data-fp-auto-route]')
        path_input = page.locator('[data-fp-auto-route-path]')
        status = page.locator('[data-fp-auto-route-status]')
        captured = []

        def model_chat(route):
            captured.append(route.request.post_data_json)
            body = 'data: ' + json.dumps({'choices': [{'delta': {'content': '收到'}}]}) + '\n\ndata: [DONE]\n\n'
            route.fulfill(status=200, content_type='text/event-stream', body=body)

        page.route(base + '/oai/chat/completions', model_chat)

        def last_user_text(payload):
            message = next(item for item in reversed(payload['messages']) if item['role'] == 'user')
            content = message['content']
            if isinstance(content, str):
                return content
            return '\n'.join(part.get('text', '') for part in content if isinstance(part, dict) and part.get('type') == 'text')

        def send_model(text):
            before = len(captured)
            assistants_before = page.locator('.msg-assistant').count()
            field.fill(text)
            field.press('Enter')
            for _ in range(100):
                if len(captured) > before:
                    break
                page.wait_for_timeout(50)
            assert len(captured) == before + 1, len(captured)
            expect(page.locator('.msg-assistant')).to_have_count(assistants_before + 1)
            expect(page.locator('.msg-assistant .msg-body').last).to_contain_text('收到')
            expect(field).to_be_enabled()
            return captured[-1]

        page.goto(base)
        expect(field).to_be_enabled()
        page.evaluate('''({base}) => {
            const settings = JSON.parse(localStorage.getItem('lapis-doit_settings_v1') || '{}');
            Object.assign(settings, { provider: 'openai', baseUrl: base + '/oai', model: 'auto-route-prompt-stub', apiKey: 'test' });
            localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings));
        }''', {'base': base})
        page.reload()
        expect(field).to_be_enabled()
        field.fill(
            '!await fs.createDirectory("demo");'
            'await fs.writeFile("hello.txt", "hello auto route");'
            'await fs.writeFile("demo/index.html", "<!doctype html><title>Auto Workspace</title><h1>auto workspace</h1>");'
            'console.log("auto route files seeded")'
        )
        field.press('Enter')
        expect(page.locator('.tool-output').last).to_contain_text('auto route files seeded')
        expect(field).to_be_enabled()

        settings_button.click()
        expect(toggle).to_be_visible()
        expect(toggle).not_to_be_checked()
        expect(path_input).to_have_value('__/files')
        expect(path_input).to_be_disabled()
        expect(status).to_have_text('')

        # Enabling uses /__/files/ for the workspace root without persisting it as a manual binding.
        toggle.check()
        expect(status).to_contain_text('已启用：/__/files/ → /workspace')
        expect(path_input).to_be_enabled()
        assert status.evaluate('el => el.getBoundingClientRect().height') < 40
        wait_fetch_status(page, '/__/files/hello.txt', 200)
        files = page.evaluate('''async () => {
            const text = await (await fetch('/__/files/hello.txt', { cache: 'no-store' })).text();
            const page = await (await fetch('/__/files/demo/index.html', { cache: 'no-store' })).text();
            return { text, page };
        }''')
        assert files['text'] == 'hello auto route', files
        assert 'auto workspace' in files['page'], files
        saved = page.evaluate('''() => ({
            preview: JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default') || 'null'),
            settings: JSON.parse(localStorage.getItem('lapis-doit_settings_v1') || '{}'),
        })''')
        assert (saved['preview'] or {}).get('bindings', {}) == {}, saved
        assert saved['settings'].get('previewAutoRoute') is True, saved['settings']

        # Every submitted user message gets the current auto-route state appended.
        close_settings.click()
        first_user = last_user_text(send_model('AUTO_ROUTE_FIRST'))
        assert first_user.startswith('AUTO_ROUTE_FIRST')
        assert first_user.rfind('AUTO_ROUTE_FIRST') < first_user.index('[前端预览自动工作区文件路由]')
        assert '当前状态：已开启' in first_user
        assert '/__/files/' in first_user and '/workspace' in first_user
        assert base + '/__/files/' in first_user
        second_user = last_user_text(send_model('AUTO_ROUTE_SECOND'))
        assert '当前状态：已开启' in second_user and '/__/files/' in second_user

        # The setting survives reload; change its prefix and the old route stops serving.
        page.reload()
        expect(field).to_be_enabled()
        wait_fetch_status(page, '/__/files/hello.txt', 200)
        saved = page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default') || 'null')")
        assert (saved or {}).get('bindings', {}) == {}, saved
        reloaded_user = last_user_text(send_model('AUTO_ROUTE_AFTER_RELOAD'))
        assert '[前端预览自动工作区文件路由]' in reloaded_user and '/__/files/' in reloaded_user

        settings_button.click()
        expect(toggle).to_be_checked()
        expect(path_input).to_have_value('__/files')
        expect(status).to_contain_text('已启用：/__/files/ → /workspace')
        path_input.fill('workspace-files')
        path_input.press('Tab')
        expect(status).to_contain_text('已启用：/workspace-files/ → /workspace')
        wait_fetch_status(page, '/__/files/hello.txt', 404)
        wait_fetch_status(page, '/workspace-files/hello.txt', 200)
        assert page.evaluate("async () => await (await fetch('/workspace-files/hello.txt', { cache: 'no-store' })).text()") == 'hello auto route'
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewAutoRoutePath") == 'workspace-files'

        close_settings.click()
        changed_user = last_user_text(send_model('AUTO_ROUTE_PATH_CHANGED'))
        assert '当前状态：已开启' in changed_user and '/workspace-files/' in changed_user, changed_user
        assert '/__/files/' not in changed_user, changed_user
        settings_button.click()
        expect(toggle).to_be_checked()

        # Disabling removes the automatic route.
        toggle.uncheck()
        expect(status).to_have_text('')
        expect(status).to_be_hidden()
        wait_fetch_status(page, '/workspace-files/hello.txt', 404)
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_settings_v1')).previewAutoRoute") is False
        close_settings.click()
        off_user = last_user_text(send_model('AUTO_ROUTE_OFF'))
        assert '[前端预览自动工作区文件路由]' in off_user and '当前状态：已关闭' in off_user
        assert '/workspace-files/' not in off_user
        off_again_user = last_user_text(send_model('AUTO_ROUTE_OFF_2'))
        assert '当前状态：已关闭' in off_again_user

        # A manually persisted binding with the same prefix wins; the automatic route reports the conflict.
        page.evaluate('''() => {
            const settings = JSON.parse(localStorage.getItem('lapis-doit_settings_v1') || '{}');
            settings.previewAutoRoute = true;
            settings.previewAutoRoutePath = '__/files';
            localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings));
            localStorage.setItem('lapis-doit_preview_v1:default', JSON.stringify({
                bindings: { '__/files/': 'demo' }, history: [], lastTarget: '',
            }));
        }''')
        page.reload()
        expect(field).to_be_enabled()
        wait_fetch_status(page, '/__/files/index.html', 200)
        manual = page.evaluate('''async () => {
            const page = await (await fetch('/__/files/index.html', { cache: 'no-store' })).text();
            const other = await fetch('/__/files/hello.txt', { cache: 'no-store' });
            return { page, other: other.status };
        }''')
        assert 'auto workspace' in manual['page'] and manual['other'] == 404, manual
        settings_button.click()
        expect(toggle).to_be_checked()
        expect(status).to_contain_text('路由 /__/files/ 已被其他预览绑定占用')
        assert page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_preview_v1:default')).bindings") == {'__/files/': 'demo'}
        close_settings.click()
        unavailable_user = last_user_text(send_model('AUTO_ROUTE_UNAVAILABLE'))
        assert '设置已开启，但自动路由当前不可用' in unavailable_user, unavailable_user
        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Frontend preview auto route smoke check passed')


if __name__ == '__main__':
    main()
