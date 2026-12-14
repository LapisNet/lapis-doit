"""Browser integration against a plain static server; no external services required."""
import functools
import http.server
import json
import os
import re
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def end_headers(self):
        if self.path == '/index.html?isolated':
            self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
            self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
            self.send_header('Content-Security-Policy', "script-src 'self'; frame-src 'self'")
        if self.path == '/plugins/js-sandbox/runner.html' and self.headers.get('Referer', '').endswith('?isolated'):
            self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
            self.send_header('Cross-Origin-Resource-Policy', 'cross-origin')
        super().end_headers()


def main():
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(QuietHandler, directory=root)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        channel = os.environ.get('PORTACODE_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.set_default_timeout(6000)
        errors = []
        requests = []
        def capture_error(error):
            errors.append(str(error))
            print(error, flush=True)
        page.on('pageerror', capture_error)
        page.on('request', lambda request: requests.append(request.url))
        page.on('dialog', lambda dialog: dialog.accept())

        def respond(route, body, mime='application/json', status=200):
            route.fulfill(status=status, content_type=mime, body=json.dumps(body) if mime == 'application/json' else body,
                          headers={'Access-Control-Allow-Origin': '*'})

        def send(text):
            field = page.locator('#prompt-input')
            field.fill(text)
            field.press('Enter')

        def note(text):
            expect(page.locator('#transcript')).to_contain_text(text)

        def manager():
            page.locator('#porta-manager').click()

        def advanced():
            details = page.locator('.porta-panel-advanced')
            if details.get_attribute('open') is None:
                details.locator('summary').click()

        def load(kind, source):
            form = page.locator(f'#porta-{kind}')
            form.locator('input').fill(source)
            form.locator('button').click()

        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        sidebar_box = page.locator('#session-sidebar').bounding_box()
        transcript_box = page.locator('#transcript').bounding_box()
        assert sidebar_box['x'] + sidebar_box['width'] <= transcript_box['x']
        expect(page.locator('.topbar #porta-manager')).to_have_class('icon-btn')
        expect(page.locator('#porta-manager')).not_to_have_css('position', 'fixed')
        assert not page.evaluate('crossOriginIsolated')
        assert not page.evaluate('navigator.serviceWorker.controller')
        assert not any('containers/' in request or 'coi-serviceworker' in request for request in requests)
        manager()
        skin = page.get_by_role('switch', name='neolapis-ui', exact=True)
        expect(skin).to_be_checked()
        page.locator('#porta-close').click()
        expect(page).to_have_title('✦ PortaCode / NeoLapis')
        expect(page.locator('.brand-name')).to_have_text('✦ PortaCode / NeoLapis')
        expect(page.locator('.neo-workspace-bar')).to_contain_text('workspace / default')
        expect(page.locator('.neo-shortcuts')).to_be_visible()
        expect(page.locator('.brand-mark')).to_be_hidden()
        for width in (390, 800, 1280):
            page.set_viewport_size({'width': width, 'height': 820})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert page.locator('#welcome-banner').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        page.reload()
        expect(page).to_have_title('✦ PortaCode / NeoLapis')
        manager()
        skin.uncheck()
        page.get_by_role('switch', name='claudecode-like-ui', exact=True).check()
        page.locator('#porta-close').click()
        expect(page).to_have_title('PortaCode')
        expect(page.locator('.brand-mark img')).to_be_visible()
        expect(page.locator('.neo-workspace-bar')).to_have_count(0)
        page.route(base + '/neo/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': ['neolapis-ui', 'js-sandbox'], 'runtime': 'js-sandbox',
        }))
        before = len(requests)
        send('/config load ' + base + '/neo/')
        expect(page).to_have_title('✦ PortaCode / NeoLapis')
        page.wait_for_function("document.querySelector('.neo-workspace-bar') !== null")
        assert not any('/claudecode-like-ui/' in url for url in requests[before:])
        manager()
        expect(page.get_by_role('switch', name='claudecode-like-ui', exact=True)).not_to_be_checked()
        expect(page.get_by_role('switch', name='base-ui', exact=True)).to_be_checked()
        page.locator('#porta-close').click()
        send('!console.log("independent skin")')
        expect(page.locator('.tool-output').last).to_contain_text('independent skin')
        send('/config reset')
        expect(page.locator('.neo-workspace-bar')).to_have_count(1)

        send('!await fs.writeFile("demo.txt", "hello"); console.log(await fs.readFile("demo.txt"))')
        expect(page.locator('.tool-output').last).to_contain_text('hello')
        send('!while (true) {}')
        expect(page.locator('#btn-stop')).to_be_visible()
        page.locator('#btn-stop').dispatch_event('click')
        expect(page.locator('.tool-output').last).to_contain_text('abort', ignore_case=True)
        page.route(base + '/public.txt', lambda route: respond(route, 'network result', 'text/plain'))
        send('!console.log((await fetch("' + base + '/public.txt")).text)')
        expect(page.locator('.tool-output').last).to_contain_text('network result')
        send('!try { await globalThis.fetch("' + base + '/blocked-direct") } catch (e) { console.log("blocked:", e.name) }')
        expect(page.locator('.tool-output').last).to_contain_text('blocked: TypeError')
        assert base + '/blocked-direct' not in requests

        page.route(base + '/bad/config.json', lambda route: respond(route, {}, status=404))
        page.route(base + '/broken/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': ['claudecode-like-ui'], 'layout': {'template': 'missing.html', 'view': 'classic'},
        }))
        page.route(base + '/broken/missing.html', lambda route: respond(route, '<p>No composer</p>', 'text/html'))
        page.route(base + '/mirror/**/plugin.json', lambda route: respond(route, {
            'id': 'demo-plugin', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js', 'capabilities': ['ui'],
        }))
        page.route(base + '/mirror/**/index.js', lambda route: respond(route, '''export async function activate(api) {
            api.registerCommand('/demo', 'Demo command', () => 'hello from plugin');
            api.registerCommand('/probe', 'Runtime probe', async () => {
                const js = api.runtime('js-sandbox'), box = api.runtime('portabox');
                await js.writeFile('shared/probe.txt', 'shared text');
                const text = await box.readFile('shared/probe.txt');
                await box.deleteFile('shared/probe.txt');
                return [api.runtime() === box, ...Array.from(api.runtimes(), ([id]) => id), text].join(':');
            });
            await api.addTemplate({selector:'#composer-form',position:'before',html:'<p id="demo-mount">Plugin mounted</p>'});
        }''', 'text/plain'))
        manager()
        expect(page.get_by_role('switch', name='js-sandbox', exact=True)).to_be_checked()
        expect(page.get_by_role('switch', name='local-files', exact=True)).not_to_be_checked()
        expect(page.locator('#porta-dialog')).to_have_css('border-radius', '2px')
        assert page.locator('#porta-dialog').evaluate("el => getComputedStyle(el).getPropertyValue('--manager-accent').trim()")
        runtime_switch = page.get_by_role('switch', name='js-sandbox', exact=True)
        portabox = page.get_by_role('switch', name='portabox', exact=True)
        before = len(requests)
        runtime_switch.uncheck()
        portabox.check()
        expect(page.locator('#porta-result')).to_contain_text('2 项修改')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        assert not any('plugin.json' in url for url in requests[before:])
        page.keyboard.press('Escape')
        expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
        assert requests[before:].count(base + '/configs/default.json') == 1
        assert not any('/containers/' in url for url in requests[before:])
        manager()
        runtime_switch.check()
        page.locator('#porta-apply').click()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager()
        page.locator('#porta-runtime').select_option('portabox')
        page.locator('#porta-apply').click()
        expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
        page.reload()
        expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
        manager()
        portabox.uncheck()
        page.locator('#porta-close').click()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager()
        portabox.check()
        portabox.uncheck()
        expect(page.locator('#porta-discard')).to_be_hidden()
        expect(page.get_by_role('switch', name='base-ui', exact=True)).to_be_disabled()
        load('config', base + '/bad/')
        expect(page.locator('#porta-result')).to_contain_text('HTTP 404')
        theme = page.locator('html').get_attribute('data-theme')
        load('config', base + '/broken/')
        expect(page.locator('#porta-result')).to_contain_text('需要 transcript')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        expect(page.locator('html')).to_have_attribute('data-theme', theme)
        advanced()
        page.locator('#porta-mirror input').fill(base + '/mirror/{url}')
        page.locator('#porta-mirror button').click()
        expect(page.locator('#porta-result')).to_contain_text('镜像已保存')
        load('plugin', 'owner/repo@v1')
        assert not any('/mirror/' in url for url in requests)
        page.locator('#porta-close').click()
        expect(page.locator('#demo-mount')).to_be_visible()
        assert any('/mirror/https://raw.githubusercontent.com/owner/repo/v1/plugin.json' in url for url in requests)
        assert not any(url.startswith('https://raw.githubusercontent.com') for url in requests)
        send('/demo')
        note('hello from plugin')
        send('/plugin load portabox')
        expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
        send('/probe')
        note('true:js-sandbox:portabox:shared text')
        assert not any('/containers/' in url for url in requests)
        send('/plugin unload portabox')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager()
        demo_switch = page.get_by_role('switch', name='demo-plugin', exact=True)
        expect(demo_switch).to_be_checked()
        demo_switch.uncheck()
        expect(page.locator('#demo-mount')).to_have_count(1)
        page.locator('#porta-close').click()
        expect(page.locator('#demo-mount')).to_have_count(0)
        send('/demo')
        note('未知命令 /demo')

        page.reload()
        manager()
        expect(demo_switch).not_to_be_checked()
        demo_switch.check()
        page.get_by_role('switch', name='local-files', exact=True).check()
        expect(page.locator('#porta-result')).to_contain_text('2 项修改')
        page.locator('#porta-close').click()
        expect(page.locator('#demo-mount')).to_have_count(1)
        expect(page.locator('[data-local-files]')).to_have_count(1)
        page.locator('#btn-settings').click()
        expect(page.locator('[data-local-files]')).to_be_visible()
        page.evaluate("Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true })")
        with page.expect_file_chooser() as chooser:
            page.locator('[data-import]').click()
        chooser.value.set_files(root / 'configs')
        expect(page.locator('[data-folder-status]')).to_contain_text('已导入 2 个文本文件')
        with page.expect_download() as download:
            page.locator('[data-export]').click()
        data = json.loads(Path(download.value.path()).read_text(encoding='utf-8'))
        assert {'default.json', 'alpine.json', 'demo.txt'} <= {entry['path'] for entry in data}
        page.locator('#btn-close-settings').click()
        send('!await fs.deleteFile("default.json"); await fs.deleteFile("alpine.json")')
        expect(page.locator('.tool-output').last).to_contain_text('[exit_code: 0]')

        def chat(route):
            request = route.request.post_data_json
            assert all(message['role'] != 'local_tool' for message in request['messages'])
            user_text = next(message['content'] for message in reversed(request['messages']) if message['role'] == 'user')
            if user_text in ('Unlimited tools', 'Limited tools'):
                last_user = max(i for i, message in enumerate(request['messages']) if message['role'] == 'user')
                call_count = sum(message['role'] == 'tool' for message in request['messages'][last_user + 1:])
                run_js = next(tool['function'] for tool in request['tools'] if tool['function']['name'] == 'run_js')
                assert 'NOT Node.js' in run_js['description'] and 'fs.readFile' in run_js['description']
                assert 'not Node.js' in request['messages'][0]['content']
                if user_text == 'Limited tools':
                    assert call_count == 0, 'Do not restart the model once the configured limit is hit'
                names = ['list_files', 'list_files'] if user_text == 'Limited tools' else ['list_files']
                delta = {'content': '13 calls finished'} if call_count == 13 else {'tool_calls': [
                    {'index': i, 'id': f'limit_{last_user}_{call_count}_{i}', 'function': {'name': name, 'arguments': '{}'}}
                    for i, name in enumerate(names)
                ]}
                respond(route, 'data: ' + json.dumps({'choices': [{'delta': delta}]}) + '\n\n', 'text/event-stream')
                return
            if user_text == 'New session prompt':
                assert [message['role'] for message in request['messages']] == ['system', 'user']
                respond(route, 'data: ' + json.dumps({'choices': [{'delta': {'content': 'Separate conversation'}}]}) + '\n\n', 'text/event-stream')
                return
            if request['messages'][-1]['role'] == 'tool':
                expected = {'Fetch this page': 'HTTP 200\n\nnetwork result', 'Fetch blocked page': '网络白名单不允许访问'}.get(user_text, 'model runner: hello')
                assert expected in request['messages'][-1]['content']
                delta = {'content': user_text + ' complete' if user_text.startswith('Fetch') else 'The workspace contains demo.txt.'}
            else:
                assert {'run_js', 'web_fetch'} <= {tool['function']['name'] for tool in request['tools']}
                name, args = ('web_fetch', {'url': base + '/public.txt'}) if user_text.startswith('Fetch') else (
                    'run_js', {'code': 'console.log("model runner:", await fs.readFile("demo.txt"))'})
                delta = {'tool_calls': [{'index': 0, 'id': 'call_' + str(len(request['messages'])), 'function': {'name': name, 'arguments': json.dumps(args)}}]}
            respond(route, 'data: ' + json.dumps({'choices': [{'delta': delta}]}) + '\n\ndata: [DONE]\n\n', 'text/event-stream')

        page.route(base + '/api/chat/completions', chat)
        page.route(base + '/api/models', lambda route: respond(route, {'data': [{'id': 'stub-model'}, {'id': 'second-model'}]}))
        page.locator('#btn-settings').click()
        page.locator('#cfg-base-url').fill(base + '/api')
        page.locator('#cfg-model').fill('stub-model')
        page.locator('#btn-fetch-models').click()
        cfg_picker = page.get_by_role('button', name='选择上游模型：stub-model')
        cfg_picker.click()
        page.locator('#cfg-model-select-options button').last.press('Enter')
        expect(page.locator('#cfg-model')).to_have_value('second-model')
        page.locator('#settings-form button[type=submit]').click()
        quick_picker = page.get_by_role('button', name='快捷切换模型：second-model')
        quick_picker.press('ArrowDown')
        page.locator('#quick-model-select-options button').filter(has_text='stub-model').click()
        expect(page.get_by_role('button', name='快捷切换模型：stub-model')).to_be_visible()
        expect(page.locator('#permission-bar [data-permission=allow]')).to_have_attribute('aria-checked', 'true')
        send('List the files')
        note('The workspace contains demo.txt.')
        send('Unlimited tools')
        note('13 calls finished')
        page.locator('#btn-settings').click()
        expect(page.locator('#cfg-max-tool-calls')).to_have_value('0')
        page.locator('#cfg-max-tool-calls').fill('1')
        page.locator('#settings-form button[type=submit]').click()
        send('Limited tools')
        note('已达到本轮工具调用上限（1 次）')
        expect(page.locator('.tool-output').last).to_contain_text('未执行')
        page.locator('#btn-settings').click()
        expect(page.locator('#cfg-max-tool-calls')).to_have_value('1')
        page.locator('#cfg-max-tool-calls').fill('0')
        page.locator('#settings-form button[type=submit]').click()
        page.locator('#permission-bar [data-permission=ask]').click()
        expect(page.locator('#permission-bar [data-permission=ask]')).to_have_attribute('aria-checked', 'true')
        send('Fetch this page')
        page.locator('[data-choice=allow]').click()
        note('Fetch this page complete')
        page.locator('#permission-bar [data-permission=allow]').click()

        page.locator('#btn-settings').click()
        allowlist = page.locator('[data-network-enabled]')
        expect(allowlist).not_to_be_checked()
        allowlist.check()
        page.locator('[data-network-save]').click()
        expect(page.locator('[data-network-status]')).to_contain_text('已启用白名单')
        page.locator('#btn-close-settings').click()
        count = requests.count(base + '/public.txt')
        send('Fetch blocked page')
        note('Fetch blocked page complete')
        send('!await fetch("' + base + '/public.txt")')
        expect(page.locator('.tool-output').last).to_contain_text('网络白名单不允许访问')
        assert requests.count(base + '/public.txt') == count

        page.route(base + '/next/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': ['claudecode-like-ui', 'js-sandbox', 'workspace-tools'], 'runtime': 'js-sandbox',
            'workspace': {'id': 'second', 'env': {'MODE': 'demo'}, 'network': {'origins': [base]}},
            'layout': {'template': '../plugins/base-ui/template.html', 'view': 'classic',
                       'inserts': [{'template': 'banner.html', 'selector': '#composer-form', 'position': 'before'}]},
        }))
        page.route(base + '/next/banner.html', lambda route: respond(route, '<p id="banner">Custom layout</p>', 'text/html'))
        send('/config load ' + base + '/next/')
        expect(page.locator('#banner')).to_be_visible()
        send('!console.log(env.MODE, (await fetch("' + base + '/public.txt")).text, await fs.listFiles())')
        expect(page.locator('.tool-output').last).to_contain_text('demo network result []')
        send('/config reset')
        expect(page.locator('#banner')).to_have_count(0)
        note('The workspace contains demo.txt.')
        page.reload()
        note('The workspace contains demo.txt.')
        expect(page.locator('.tool-card').filter(has_text='model runner: hello')).to_have_count(1)
        fetch_cards = page.locator('.tool-card').filter(has=page.get_by_text('web_fetch', exact=True))
        expect(fetch_cards.first.locator('.tool-output')).to_contain_text('network result')
        expect(fetch_cards.last.locator('.tool-bullet')).to_have_class('tool-bullet error')
        expect(page.locator('.tool-card').filter(has_text='blocked: TypeError')).to_have_count(1)
        page.locator('#btn-settings').click()
        expect(allowlist).to_be_checked()
        page.locator('[data-network-origins]').fill(base)
        page.locator('[data-network-save]').click()
        expect(page.locator('[data-network-status]')).to_contain_text('1 个来源')
        page.locator('#btn-close-settings').click()
        send('!console.log((await fetch("' + base + '/public.txt")).text)')
        expect(page.locator('.tool-output').last).to_contain_text('network result')

        page.locator('#btn-new-session').click()
        expect(page.locator('.tool-card')).to_have_count(0)
        send('New session prompt')
        note('Separate conversation')
        page.locator('#btn-sessions').click()
        page.locator('#session-title').fill('My second conversation')
        page.locator('#btn-rename-session').click()
        expect(page.locator('#session-status')).to_contain_text('已重命名')
        page.reload()
        note('Separate conversation')
        expect(page.locator('#transcript')).not_to_contain_text('The workspace contains demo.txt.')
        page.locator('#btn-sessions').click()
        expect(page.locator('#session-title')).to_have_value('My second conversation')
        page.locator('#session-list').select_option('initial')
        page.locator('#btn-open-session').click()
        note('The workspace contains demo.txt.')
        expect(page.locator('#session-navigation [aria-current=true]')).to_contain_text('List the files')
        page.set_viewport_size({'width': 390, 'height': 820})
        expect(page.locator('#session-sidebar')).to_be_hidden()
        page.locator('#btn-show-sidebar').click()
        page.locator('#session-navigation').get_by_role('button', name='My second conversation', exact=True).click()
        note('Separate conversation')
        expect(page.locator('#session-sidebar')).to_be_hidden()
        page.set_viewport_size({'width': 1280, 'height': 720})
        page.locator('#session-navigation').get_by_role('button', name='List the files', exact=True).click()
        note('The workspace contains demo.txt.')
        expect(fetch_cards.first).to_be_visible()
        send('/new')
        expect(page.locator('#welcome-banner')).to_be_visible()
        send('/sessions')
        expect(page.locator('#sessions-dialog')).to_be_visible()
        page.locator('#btn-delete-session').click()
        expect(page.locator('#session-status')).to_contain_text('已删除会话')
        expect(page.locator('#session-list option')).to_have_count(2)
        page.locator('#session-list').select_option('initial')
        page.locator('#btn-open-session').click()
        note('The workspace contains demo.txt.')

        page.route(base + '/style/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': [], 'layout': {'template': 'custom.html', 'styles': ['custom.css']},
        }))
        page.route(base + '/style/custom.html', lambda route: respond(route, '<header data-slot="manager" data-button-class="custom-button"></header>', 'text/html'))
        page.route(base + '/style/custom.css', lambda route: respond(route, '#porta-manager { border-radius: 23px; } #porta-dialog { border-radius: 27px; }', 'text/css'))
        send('/config load ' + base + '/style/')
        expect(page.locator('.porta-layout header #porta-manager')).to_have_class('custom-button')
        expect(page.locator('#porta-manager')).to_have_css('border-radius', '23px')
        manager()
        expect(page.locator('#porta-dialog')).to_have_css('border-radius', '27px')
        advanced()
        page.locator('#porta-default').click()
        expect(page.locator('.topbar #porta-manager')).to_have_class('icon-btn')
        page.locator('#porta-close').click()

        team_base = base.replace('127.0.0.1', 'localhost')
        team_repo = team_base + '/groups/tools/portacode/-/raw/release%2Fv1/'
        page.route(team_repo + 'config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': ['claudecode-like-ui', 'js-sandbox', './plugin.json'], 'runtime': 'js-sandbox',
        }))
        page.route(team_repo + 'plugin.json', lambda route: respond(route, {
            'id': 'team-tools', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js',
        }))
        page.route(team_repo + 'index.js', lambda route: respond(route, '''export function activate(api) {
            api.registerCommand('/team', 'Team plugin', () => 'Hello from team Git');
        }''', 'text/plain'))
        manager()
        advanced()
        git_form = page.locator('#porta-git')
        git_form.locator('[name=alias]').fill('team')
        git_form.locator('[name=template]').fill(team_base + '/{repo}/-/raw/{ref}/{file}')
        git_form.get_by_role('button', name='保存 Git 源').click()
        expect(page.locator('#porta-result')).to_contain_text('Git 源 team 已保存')
        page.locator('#porta-close').click()
        page.reload()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager()
        expect(page.locator('#porta-git-aliases option')).to_have_text('team')
        before = len(requests)
        load('plugin', 'team:groups/tools/portacode@release/v1')
        expect(page.locator('#porta-result')).to_contain_text('1 项修改')
        assert team_repo + 'plugin.json' not in requests[before:]
        page.locator('#porta-apply').click()
        expect(page.locator('#porta-dialog')).to_be_hidden()
        send('/team')
        note('Hello from team Git')
        send('/config load team:groups/tools/portacode@release/v1')
        expect(page.locator('#porta-summary')).to_contain_text(team_repo + 'config.json')
        page.reload()
        expect(page.locator('#porta-summary')).to_contain_text(team_repo + 'config.json')
        send('/config reset')
        expect(page.locator('#porta-summary')).to_contain_text('当前配置：default')

        strict = browser.new_page()
        strict.goto(base + '/index.html?isolated')
        assert strict.evaluate('crossOriginIsolated')
        strict.evaluate('''async () => {
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('portacode_db', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('history');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          await new Promise((resolve, reject) => {
            const tx = db.transaction('history', 'readwrite');
            tx.objectStore('history').put([{role: 'user', content: 'Legacy conversation'}], 'current');
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
          });
          db.close();
        }''')
        strict.reload()
        expect(strict.locator('#transcript')).to_contain_text('Legacy conversation')
        field = strict.locator('#prompt-input')
        field.fill('!console.log("runner ready")')
        field.press('Enter')
        expect(strict.locator('.tool-output').last).to_contain_text('runner ready', timeout=15000)
        field.fill('!while (true) {}')
        field.press('Enter')
        expect(strict.locator('.tool-output').last).to_contain_text('run_js 执行超时（10 秒）', timeout=13000)
        strict.route('**/plugins/js-sandbox/runner.js', lambda route: route.abort())
        field.fill('!console.log("not executed")')
        field.press('Enter')
        expect(strict.locator('.tool-output').last).to_contain_text('run_js 执行器启动超时', timeout=8000)
        strict.close()
        xterm_urls = ('https://esm.sh/@xterm/**', 'https://cdn.jsdelivr.net/npm/@xterm/**')
        use_xterm = bool(os.environ.get('PORTACODE_TEST_XTERM'))
        if not use_xterm:
            for url in xterm_urls:
                page.route(url, lambda route: route.abort())
        terminal_start = len(requests)
        send('/plugin load terminal')
        terminal_button = page.get_by_role('button', name='❯_ 终端')
        expect(terminal_button).to_be_visible()
        assert not any('@xterm/' in url for url in requests[terminal_start:])
        terminal_button.click()
        terminal = page.get_by_role('dialog', name='沙盒终端')
        expect(terminal).to_contain_text('JavaScript')
        terminal_input = terminal.get_by_role('textbox', name='沙盒命令')
        terminal_output = terminal.locator('.xterm-rows') if use_xterm else terminal.get_by_role('log')
        if use_xterm:
            expect(terminal_output).to_be_visible(timeout=10000)
        else:
            expect(terminal_input).to_be_visible()
        expect(terminal).not_to_contain_text('xterm.js')
        expect(terminal_input).to_be_focused()
        expect(terminal.locator('textarea:not(.xterm-helper-textarea)')).to_have_count(0)

        def type_terminal(command):
            if use_xterm:
                page.keyboard.insert_text(command)
            else:
                terminal_input.fill(command)

        terminal_command = r'console.log("\x1b[31mterminal output\x1b[0m", await fs.readFile("demo.txt"))'
        type_terminal(terminal_command)
        terminal_input.press('Enter')
        expect(terminal_output).to_contain_text('terminal output hello')
        expect(terminal_output).to_contain_text('[exit_code: 0]')
        if use_xterm:
            expect(terminal_output.locator('.xterm-fg-1').filter(has_text='terminal output')).to_be_visible()
        terminal_input.press('ArrowUp')
        if use_xterm:
            expect(terminal_output).to_contain_text('› console.log')
        else:
            expect(terminal_input).to_have_text(terminal_command)
        terminal_input.press('ArrowDown')
        if not use_xterm:
            expect(terminal_input).to_be_empty()
        if use_xterm:
            type_terminal('const n = 41;')
            terminal_input.press('Shift+Enter')
            type_terminal('console.log("inline edit", n + 2)')
            terminal_input.press('ArrowLeft')
            terminal_input.press('Backspace')
            type_terminal('1')
            terminal_input.press('Enter')
            expect(terminal_output).to_contain_text('inline edit 42')
        type_terminal('while (true) {}')
        terminal_input.press('Enter')
        stop_terminal = terminal.get_by_role('button', name='停止')
        expect(stop_terminal).to_be_visible()
        if use_xterm:
            terminal_input.press('Control+c')
        else:
            stop_terminal.click()
        expect(terminal_output).to_contain_text('已停止执行')
        terminal_input.press('Escape')
        expect(terminal).to_be_hidden()
        send('/terminal')
        expect(terminal_output).to_contain_text('terminal output hello')
        terminal_input.press('Control+l')
        expect(terminal_output).not_to_contain_text('terminal output hello')
        terminal.get_by_role('button', name='关闭').click()
        expect(page.locator('#transcript')).not_to_contain_text('terminal output hello')

        send('!await fs.createDirectory("docs/nested"); await fs.writeFile("docs/README.md", "# Workspace docs\\noriginal text"); await fs.writeFile("docs/nested/note.txt", "nested note"); await fs.writeFile("docs/sample.box", "box data"); await fs.writeBytes("docs/pixel.png", Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X9sAAAAASUVORK5CYII="), c => c.charCodeAt(0))); console.log("files seeded")')
        expect(page.locator('.tool-output').last).to_contain_text('files seeded')
        expect(page.locator('#prompt-input')).to_be_enabled()
        page.route(re.compile(r'^https://esm\.sh/jszip@3\.10\.1\?bundle$'), lambda route: route.fulfill(
            status=200, content_type='application/javascript', headers={'Access-Control-Allow-Origin': '*'},
            body='''export default class JSZip {
              constructor(){ this.entries=[] }
              file(name){ this.entries.push(name); return this }
              folder(name){ this.entries.push(name + "/"); return this }
              async generateAsync(){ return new Uint8Array([80,75,3,4,...new TextEncoder().encode(this.entries.join("\\n"))]) }
            }'''))
        handler_url = base + '/test-handler/'
        page.route(handler_url + 'plugin.json', lambda route: respond(route, {
            'id': 'file-preview-test', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js',
            'dependencies': ['environment-files'],
        }))
        page.route(handler_url + 'index.js', lambda route: respond(route, '''export function activate(api) {
          api.afterMount(() => {
            const remove = api.service('environment-files/v1').registerHandler('box', {
              preview(file){ return `<strong class="box-preview" onclick="alert(1)">${file.name}</strong><script>window.filePreviewExecuted=true</script>` },
              edit(file){ return `<textarea data-box-editor aria-label="编辑 ${file.name}">${file.name}</textarea>` },
              async save(container,file){ await file.writeText(container.querySelector('[data-box-editor]').value) }
            });
            api.cleanup(remove);
          });
        }''', 'application/javascript'))
        send('/plugin load environment-files')
        expect(page.locator('#btn-send')).to_be_enabled()
        files_toggle = page.get_by_role('button', name='文件')
        expect(files_toggle).to_be_visible()
        send('/plugin load ' + handler_url)
        expect(page.locator('#btn-send')).to_be_enabled()
        files_toggle.click()
        file_view = page.locator('[data-files-view]')
        assert file_view.count() == 1, page.locator('.app-shell').inner_html()
        expect(file_view).to_be_visible()
        expect(page.locator('#transcript')).to_be_hidden()
        expect(page.locator('.composer-dock')).to_be_hidden()
        file_list = file_view.locator('[data-files-list]')
        expect(file_list.get_by_role('listitem').filter(has_text='docs')).to_be_visible()
        file_list.locator('.environment-files-entry-main').filter(has_text='docs').dispatch_event('click')
        expect(file_view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')
        expect(file_view.locator('[data-files-status]')).to_contain_text('3 个文件')
        expect(file_list.get_by_role('button', name='..', exact=True)).to_have_count(0)
        file_view.locator('[data-files-show-hidden]').click()
        expect(file_list.get_by_role('button', name='..', exact=True)).to_be_visible()
        file_list.locator('.environment-files-entry-main').filter(has_text='README.md').dispatch_event('click')
        preview_body = file_view.locator('[data-preview-body]')
        expect(file_view.locator('[data-files-status]')).to_contain_text('已打开 README.md')
        expect(preview_body).to_contain_text('Workspace docs')
        file_view.locator('[data-preview-edit]').dispatch_event('click')
        editor = file_view.get_by_role('textbox', name='编辑 README.md')
        expect(editor).to_be_visible()
        expect(file_view.locator('[data-preview-save]')).to_be_visible()
        page.wait_for_function("document.querySelector('[data-preview-save]').onclick !== null")
        editor.evaluate("(el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }", '# Workspace docs\nchanged text')
        file_view.locator('[data-preview-save]').click()
        expect(file_view.locator('[data-files-status]')).to_contain_text('已保存 README.md')
        expect(editor).to_have_value('# Workspace docs\nchanged text')
        file_view.locator('[data-preview-close]').dispatch_event('click')
        file_list.locator('.environment-files-entry-main').filter(has_text='README.md').dispatch_event('click')
        expect(preview_body).to_contain_text('changed text')
        file_view.locator('[data-preview-close]').dispatch_event('click')
        file_list.locator('.environment-files-entry-main').filter(has_text='sample.box').dispatch_event('click')
        expect(file_view.locator('.box-preview')).to_be_visible()
        assert page.evaluate('window.filePreviewExecuted !== true')
        expect(file_view.locator('.box-preview')).not_to_have_attribute('onclick', re.compile('.+'))
        file_view.locator('[data-preview-edit]').click()
        box_editor = file_view.get_by_role('textbox', name='编辑 sample.box')
        expect(box_editor).to_be_visible()
        page.wait_for_function("document.querySelector('[data-preview-save]').onclick !== null")
        box_editor.evaluate("(el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }", 'edited box')
        file_view.locator('[data-preview-save]').click()
        expect(preview_body).to_contain_text('edited box')
        file_view.locator('[data-preview-close]').dispatch_event('click')
        file_list.locator('.environment-files-entry-main').filter(has_text='pixel.png').dispatch_event('click')
        expect(preview_body.locator('img')).to_be_visible()
        file_view.locator('[data-files-breadcrumbs]').get_by_role('button', name='workspace').dispatch_event('click')
        docs_entry = file_list.get_by_role('listitem').filter(has_text='docs')
        docs_entry.locator('summary').click()
        docs_entry.get_by_role('button', name='压缩').click()
        operation = page.locator('[data-files-operation]')
        operation.locator('[data-operation-value]').fill('docs.zip')
        operation.locator('button[type=submit]').click()
        file_view.locator('[data-files-breadcrumbs]').get_by_role('button', name='workspace').dispatch_event('click')
        zip_entry = file_list.get_by_role('listitem').filter(has_text='docs.zip')
        expect(zip_entry).to_be_visible()
        with page.expect_download() as zip_download:
            zip_entry.get_by_role('button', name='docs.zip').click()
        assert zip_download.value.suggested_filename == 'docs.zip'
        page.evaluate("Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })")
        box_entry = file_list.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('summary').click()
        with page.expect_download() as save_download:
            box_entry.get_by_role('button', name='保存', exact=True).click()
        assert save_download.value.suggested_filename == 'sample.box'
        box_entry = file_list.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('summary').click()
        box_entry.get_by_role('button', name='重命名').click()
        operation.locator('[data-operation-value]').fill('renamed.box')
        operation.locator('button[type=submit]').click()
        expect(file_list.get_by_role('listitem').filter(has_text='renamed.box')).to_be_visible()
        renamed = file_list.get_by_role('listitem').filter(has_text='renamed.box')
        renamed.locator('summary').click()
        renamed.get_by_role('button', name='复制').click()
        expect(operation.locator('[data-operation-value]')).to_have_value('/workspace/docs/renamed.box.copy')
        operation.locator('button[type=submit]').click()
        expect(file_list.get_by_role('listitem').filter(has_text='renamed.box.copy')).to_be_visible()
        renamed_copy = file_list.get_by_role('listitem').filter(has_text='renamed.box.copy')
        renamed_copy.locator('summary').click()
        renamed_copy.get_by_role('button', name='移动').click()
        operation.locator('[data-operation-value]').fill('/workspace/docs/nested/moved.box')
        operation.locator('button[type=submit]').click()
        file_list.locator('.environment-files-entry-main').filter(has_text='nested').dispatch_event('click')
        expect(file_list.get_by_role('listitem').filter(has_text='moved.box')).to_be_visible()
        moved = file_list.get_by_role('listitem').filter(has_text='moved.box')
        moved.locator('summary').click()
        moved.get_by_role('button', name='删除').click()
        expect(file_list.get_by_role('listitem')).not_to_contain_text('moved.box')
        file_view.locator('[data-files-path]').fill('/workspace/docs/nested')
        file_view.locator('[data-files-path]').press('Enter')
        expect(file_view.locator('[data-files-path]')).to_have_value('/workspace/docs/nested')
        file_list.locator('.environment-files-entry-main').filter(has_text='..').dispatch_event('click')
        expect(file_view.locator('[data-files-path]')).to_have_value('/workspace/docs')
        files_toggle.click()
        expect(page.locator('#transcript')).to_be_visible()
        expect(page.locator('.composer-dock')).to_be_visible()
        send('/plugin unload file-preview-test')
        expect(page.locator('#btn-send')).to_be_enabled()
        send('/plugin unload environment-files')
        expect(page.locator('#btn-send')).to_be_enabled()
        expect(page.get_by_role('button', name='文件')).to_have_count(0)
        if os.environ.get('PORTACODE_TEST_ALPINE'):
            page.on('requestfailed', lambda req: print('Alpine request failed:', req.url, req.failure, flush=True))
            send('!await fs.writeFile("nested/source.txt", "updated text"); console.log("ready for Alpine")')
            expect(page.locator('.tool-output').last).to_contain_text('ready for Alpine')
            page.evaluate('''() => {
                const key = 'portacode_settings_v1';
                const settings = JSON.parse(localStorage.getItem(key) || '{}');
                settings.portaboxUrl = 'https://cdn.jsdelivr.net/npm/portabox@0.1.7/+esm';
                localStorage.setItem(key, JSON.stringify(settings));
            }''')
            alpine_start = len(requests)
            send('/plugin load portabox')
            expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
            send('/coi')
            page.wait_for_function('crossOriginIsolated')
            expect(page.locator('#sandbox-badge')).to_contain_text('Alpine Wasm')
            count = page.locator('.tool-output').count()
            send('!uname -a')
            output = page.locator('.tool-output').last
            expect(page.locator('.tool-output')).to_have_count(count + 1)
            expect(output).to_contain_text('[exit_code: 0]', timeout=45000)
            assert 'https://esm.sh/portabox@0.1.7?bundle' in requests[alpine_start:]
            assert not any(url.startswith('https://cdn.jsdelivr.net/') for url in requests[alpine_start:])
            terminal_button.click()
            expect(terminal).to_contain_text('Alpine Wasm')
            if use_xterm:
                expect(terminal_output).to_be_visible(timeout=10000)
            expect(terminal_input).to_be_focused()
            for command, expected in [('ls .', 'demo.txt'), ('ls /', 'usr'), ('echo Hello', 'Hello')]:
                terminal_input.press('Control+l')
                expect(terminal_output).not_to_contain_text('[exit_code: 0]')
                type_terminal(command)
                terminal_input.press('Enter')
                expect(terminal_output).to_contain_text('[exit_code: 0]', timeout=22000)
                lines = terminal_output.locator(':scope > div' if use_xterm else 'pre').all_text_contents()
                assert any(expected in line.split() for line in lines if not line.lstrip().startswith('$')), (command, lines)
                expect(terminal_output).not_to_contain_text('$ sh')
                assert not any(line.strip() == f'$ {command.split()[0]}' for line in lines), (command, lines)
            terminal_input.press('Control+l')
            type_terminal('cat demo.txt')
            terminal_input.press('Enter')
            expect(terminal_output).to_contain_text('hello', timeout=22000)
            expect(terminal_output).to_contain_text('[exit_code: 0]')
            terminal.get_by_role('button', name='关闭').click()
            send('/ls')
            note('/workspace/demo.txt')
            send('/sync')
            note('已同步 2 个文件')
            for command, expected in [('cat demo.txt', 'hello'), ('cp nested/source.txt demo.txt', '[exit_code: 0]'),
                                      ('cat demo.txt', 'updated text'), ('cp demo.txt new.txt', '[exit_code: 0]'),
                                      ('rm demo.txt', '[exit_code: 0]')]:
                count = page.locator('.tool-output').count()
                send('!' + command)
                expect(page.locator('.tool-output')).to_have_count(count + 1)
                expect(output).to_contain_text(expected, timeout=22000)
            manager()
            page.locator('#porta-runtime').select_option('js-sandbox')
            page.locator('#porta-apply').click()
            expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
            send('!console.log(await fs.listFiles()); console.log("back in JS:", await fs.readFile("new.txt"))')
            expect(output).to_contain_text('back in JS: updated text', timeout=12000)
            expect(output).not_to_contain_text('demo.txt')
        send('/plugin unload terminal')
        expect(terminal_button).to_have_count(0)
        assert not errors, errors
        browser.close()
        server.shutdown()
        print('Browser smoke check passed')


if __name__ == '__main__':
    main()
