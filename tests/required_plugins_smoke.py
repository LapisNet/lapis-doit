"""Browser smoke test for configuration-defined required plugins."""
import functools
import http.server
import json
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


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
        manager_button = page.locator('#lapis-doit-manager')

        def send(text):
            field.fill(text)
            field.press('Enter')

        def send_reload(text, wait_input=True):
            previous_root = page.locator('.lapis-doit-layout').element_handle()
            send(text)
            page.wait_for_function('(root) => !root.isConnected', arg=previous_root)
            if wait_input:
                expect(page.locator('#prompt-input')).to_be_enabled()

        def respond(route, body):
            route.fulfill(status=200, content_type='application/json', body=json.dumps(body))

        page.goto(base)
        expect(field).to_be_enabled()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')

        # The default config declares base-ui as required.
        manager_button.click()
        base_switch = page.get_by_role('switch', name='base-ui', exact=True)
        expect(base_switch).to_be_checked()
        expect(base_switch).to_be_disabled()
        page.locator('#lapis-doit-close').click()
        send('/plugin unload base-ui')
        expect(page.locator('#transcript')).to_contain_text('base-ui 为当前配置的必需插件，不能停用')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')

        # A legacy disabled entry is ignored and cleaned up when the config requires that plugin.
        page.evaluate('''() => {
            const state = JSON.parse(localStorage.getItem('lapis-doit_host_v1') || '{}');
            state.config = 'default';
            state.extras = state.extras || [];
            state.disabled = ['base-ui'];
            localStorage.setItem('lapis-doit_host_v1', JSON.stringify(state));
        }''')
        page.reload()
        expect(field).to_be_enabled()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager_button.click()
        expect(base_switch).to_be_checked()
        expect(base_switch).to_be_disabled()
        page.locator('#lapis-doit-close').click()
        assert 'base-ui' not in page.evaluate("JSON.parse(localStorage.getItem('lapis-doit_host_v1')).disabled")

        # Any plugin can be made required by a config, not only base-ui.
        page.route(base + '/required/config.json', lambda route: respond(route, {
            'apiVersion': 1,
            'requiredPlugins': ['base-ui', 'js-sandbox'],
            'plugins': ['neolapis-ui', 'workspace-tools', 'web-fetch'],
            'runtime': 'js-sandbox',
        }))
        send_reload('/config load ' + base + '/required/')
        expect(field).to_be_enabled()
        manager_button.click()
        js_switch = page.get_by_role('switch', name='js-sandbox', exact=True)
        expect(js_switch).to_be_checked()
        expect(js_switch).to_be_disabled()
        expect(base_switch).to_be_checked()
        expect(base_switch).to_be_disabled()
        page.locator('#lapis-doit-close').click()
        send('/plugin unload js-sandbox')
        expect(page.locator('#transcript')).to_contain_text('js-sandbox 为当前配置的必需插件，不能停用')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')

        # A config that declares no required plugins does not load or lock base-ui.
        page.route(base + '/bare/config.json', lambda route: respond(route, {'apiVersion': 1, 'plugins': []}))
        send_reload('/config load ' + base + '/bare/', wait_input=False)
        expect(page.locator('#prompt-input')).to_have_count(0)
        manager_button.click()
        expect(page.locator('#lapis-doit-summary')).to_contain_text('0 个插件已启用')
        expect(base_switch).not_to_be_checked()
        expect(base_switch).to_be_enabled()
        page.locator('.lapis-doit-panel-advanced summary').click()
        page.locator('#lapis-doit-default').click()
        expect(base_switch).to_be_checked()
        expect(base_switch).to_be_disabled()
        page.locator('#lapis-doit-close').click()
        expect(page.locator('#prompt-input')).to_be_enabled()

        # Config validation rejects an invalid requiredPlugins field without changing the active config.
        page.route(base + '/bad-required/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'requiredPlugins': 'base-ui', 'plugins': [],
        }))
        send('/config load ' + base + '/bad-required/')
        expect(page.locator('#transcript')).to_contain_text('requiredPlugins 必须是数组')
        expect(page.locator('#btn-send')).to_be_enabled()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Required plugins smoke check passed')


if __name__ == '__main__':
    main()
