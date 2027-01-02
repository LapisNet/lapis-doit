"""Browser integration against a plain static server; no external services required."""
import functools
import http.server
import json
import os
import re
import urllib.parse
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
        channel = os.environ.get('LAPIS_DOIT_BROWSER_CHANNEL', 'msedge')
        browser = pw.chromium.launch(channel=channel or None)
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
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

        def send_reload(text):
            previous_root = page.locator('.lapis-doit-layout').element_handle()
            send(text)
            page.wait_for_function('(root) => !root.isConnected', arg=previous_root)
            expect(page.locator('#prompt-input')).to_be_enabled()

        def note(text):
            expect(page.locator('#transcript')).to_contain_text(text)

        def manager():
            page.locator('#lapis-doit-manager').click()

        def advanced():
            details = page.locator('.lapis-doit-panel-advanced')
            if details.get_attribute('open') is None:
                details.locator('summary').click()

        def load(kind, source):
            form = page.locator(f'#lapis-doit-{kind}')
            form.locator('input').fill(source)
            form.locator('button').click()

        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        sidebar_box = page.locator('#session-sidebar').bounding_box()
        transcript_box = page.locator('#transcript').bounding_box()
        assert sidebar_box['x'] + sidebar_box['width'] <= transcript_box['x']
        expect(page.locator('.topbar #lapis-doit-manager')).to_have_class('icon-btn')
        expect(page.locator('#lapis-doit-manager')).not_to_have_css('position', 'fixed')
        assert not page.evaluate('crossOriginIsolated')
        assert not page.evaluate('navigator.serviceWorker.controller')
        assert not any('containers/' in request or 'coi-serviceworker' in request for request in requests)
        manager()
        skin = page.get_by_role('switch', name='neolapis-ui', exact=True)
        expect(skin).to_be_checked()
        page.locator('#lapis-doit-close').click()
        expect(page).to_have_title('✦ Lapis DoIt / NeoLapis')
        expect(page.locator('.brand-name')).to_have_text('✦ Lapis DoIt / NeoLapis')
        expect(page.locator('.neo-workspace-bar')).to_contain_text('workspace / default')
        expect(page.locator('.neo-shortcuts')).to_be_visible()
        expect(page.locator('.brand-mark')).to_be_hidden()
        for width in (390, 800, 1280):
            page.set_viewport_size({'width': width, 'height': 820})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert page.locator('#welcome-banner').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        page.reload()
        expect(page).to_have_title('✦ Lapis DoIt / NeoLapis')
        manager()
        skin.uncheck()
        page.get_by_role('switch', name='claudecode-like-ui', exact=True).check()
        page.locator('#lapis-doit-close').click()
        expect(page).to_have_title('Lapis DoIt')
        expect(page.locator('.brand-mark img')).to_be_visible()
        expect(page.locator('.neo-workspace-bar')).to_have_count(0)
        page.route(base + '/neo/config.json', lambda route: respond(route, {
            'apiVersion': 1, 'plugins': ['neolapis-ui', 'js-sandbox'], 'runtime': 'js-sandbox',
        }))
        before = len(requests)
        send('/config load ' + base + '/neo/')
        expect(page).to_have_title('✦ Lapis DoIt / NeoLapis')
        page.wait_for_function("document.querySelector('.neo-workspace-bar') !== null")
        assert not any('/claudecode-like-ui/' in url for url in requests[before:])
        manager()
        expect(page.get_by_role('switch', name='claudecode-like-ui', exact=True)).not_to_be_checked()
        expect(page.get_by_role('switch', name='base-ui', exact=True)).to_be_checked()
        page.locator('#lapis-doit-close').click()
        send('!console.log("independent skin")')
        expect(page.locator('.tool-output').last).to_contain_text('independent skin')
        send('/config reset')
        expect(page.locator('#lapis-doit-summary')).to_contain_text('当前配置：default')
        expect(page.locator('.neo-workspace-bar')).to_have_count(1)

        send('!await fs.writeFile("demo.txt", "hello"); console.log(await fs.readFile("demo.txt"))')
        expect(page.locator('.tool-output').last).to_contain_text('hello')
        send('!while (true) {}')
        expect(page.locator('#btn-stop')).to_be_visible()
        page.locator('#btn-stop').dispatch_event('click')
        expect(page.locator('.tool-output').last).to_contain_text('abort', ignore_case=True)
        page.route(base + '/public.txt', lambda route: respond(route, 'network result', 'text/plain'))
        def echo_request(route):
            request = route.request
            respond(route, f"{request.method} {request.headers.get('x-test', '')} {request.post_data or ''}", 'text/plain')
        page.route(base + '/echo', echo_request)
        page.route(base + '/file.txt', lambda route: respond(route, 'file-bytes', 'text/plain'))
        send('!console.log(await (await fetch("' + base + '/public.txt")).text())')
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
            await api.addTemplate({selector:'#composer-form',position:'before',html:'<p id="demo-mount">Plugin mounted</p>'});
        }''', 'text/plain'))
        manager()
        expect(page.get_by_role('switch', name='js-sandbox', exact=True)).to_be_checked()
        expect(page.get_by_role('switch', name='local-files', exact=True)).not_to_be_checked()
        expect(page.locator('#lapis-doit-dialog')).to_have_css('border-radius', '2px')
        assert page.locator('#lapis-doit-dialog').evaluate("el => getComputedStyle(el).getPropertyValue('--manager-accent').trim()")
        expect(page.locator('#lapis-doit-discard')).to_be_hidden()
        expect(page.get_by_role('switch', name='base-ui', exact=True)).to_be_disabled()
        load('config', base + '/bad/')
        expect(page.locator('#lapis-doit-result')).to_contain_text('HTTP 404')
        theme = page.locator('html').get_attribute('data-theme')
        load('config', base + '/broken/')
        expect(page.locator('#lapis-doit-result')).to_contain_text('需要 transcript')
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        expect(page.locator('html')).to_have_attribute('data-theme', theme)
        advanced()
        page.locator('#lapis-doit-mirror input').fill(base + '/mirror/{url}')
        page.locator('#lapis-doit-mirror button').click()
        expect(page.locator('#lapis-doit-result')).to_contain_text('镜像已保存')
        load('plugin', 'owner/repo@v1')
        assert not any('/mirror/' in url for url in requests)
        page.locator('#lapis-doit-close').click()
        expect(page.locator('#demo-mount')).to_be_visible()
        assert any('/mirror/https://raw.githubusercontent.com/owner/repo/v1/plugin.json' in url for url in requests)
        assert not any(url.startswith('https://raw.githubusercontent.com') for url in requests)
        send('/demo')
        note('hello from plugin')
        manager()
        demo_switch = page.get_by_role('switch', name='demo-plugin', exact=True)
        expect(demo_switch).to_be_checked()
        demo_switch.uncheck()
        expect(page.locator('#demo-mount')).to_have_count(1)
        page.locator('#lapis-doit-close').click()
        expect(page.locator('#demo-mount')).to_have_count(0)
        send('/demo')
        note('未知命令 /demo')

        page.reload()
        manager()
        expect(demo_switch).not_to_be_checked()
        demo_switch.check()
        page.get_by_role('switch', name='local-files', exact=True).check()
        expect(page.locator('#lapis-doit-result')).to_contain_text('2 项修改')
        page.locator('#lapis-doit-close').click()
        expect(page.locator('#demo-mount')).to_have_count(1)
        expect(page.locator('[data-local-files]')).to_have_count(1)
        page.locator('#btn-settings').click()
        expect(page.locator('[data-local-files]')).to_be_visible()
        page.evaluate("Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true })")
        with page.expect_file_chooser() as chooser:
            page.locator('[data-import]').click()
        chooser.value.set_files(root / 'configs')
        expect(page.locator('[data-folder-status]')).to_contain_text('已导入 1 个文本文件')
        with page.expect_download() as download:
            page.locator('[data-export]').click()
        data = json.loads(Path(download.value.path()).read_text(encoding='utf-8'))
        assert {'default.json', 'demo.txt'} <= {entry['path'] for entry in data}
        page.locator('#btn-close-settings').click()
        send('!await fs.deleteFile("default.json")')
        expect(page.locator('.tool-output').last).to_contain_text('[exit_code: 0]')

        def chat(route):
            request = route.request.post_data_json
            assert all(message['role'] != 'local_tool' for message in request['messages'])
            user_text = next(message['content'] for message in reversed(request['messages']) if message['role'] == 'user')
            user_text = user_text.split('\n\n[前端预览自动工作区文件路由]', 1)[0]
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
                tool_content = request['messages'][-1]['content']
                if user_text == 'Fetch this page':
                    assert 'HTTP 200\n\nnetwork result' in tool_content, tool_content
                elif user_text == 'Fetch blocked page':
                    assert '网络白名单不允许访问' in tool_content, tool_content
                elif user_text == 'Custom POST':
                    assert 'HTTP 200' in tool_content and 'POST abc {"a":1}' in tool_content, tool_content
                elif user_text == 'Download file':
                    assert 'Saved 10 bytes to /workspace/downloaded.txt' in tool_content, tool_content
                else:
                    assert 'model runner: hello' in tool_content, tool_content
                delta = {'content': user_text + ' complete' if user_text.startswith('Fetch') or user_text in ('Custom POST', 'Download file') else 'The workspace contains demo.txt.'}
            else:
                tool_names = {tool['function']['name'] for tool in request['tools']}
                assert {'run_js', 'cat_url', 'web_fetch', 'download_url'} <= tool_names
                if user_text.startswith('Fetch'):
                    name, args = 'cat_url', {'url': base + '/public.txt'}
                elif user_text == 'Custom POST':
                    name, args = 'web_fetch', {'url': base + '/echo', 'method': 'POST', 'headers': {'X-Test': 'abc', 'Content-Type': 'application/json'}, 'body': '{"a":1}'}
                elif user_text == 'Download file':
                    name, args = 'download_url', {'url': base + '/file.txt', 'path': 'downloaded.txt'}
                else:
                    name, args = 'run_js', {'code': 'console.log("model runner:", await fs.readFile("demo.txt"))'}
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
        send('!console.log(env.MODE, await (await fetch("' + base + '/public.txt")).text(), await fs.listFiles())')
        expect(page.locator('.tool-output').last).to_contain_text('demo network result []')
        send('/config reset')
        expect(page.locator('#banner')).to_have_count(0)
        note('The workspace contains demo.txt.')
        page.reload()
        note('The workspace contains demo.txt.')
        expect(page.locator('.tool-card').filter(has_text='model runner: hello')).to_have_count(1)
        fetch_cards = page.locator('.tool-card').filter(has=page.get_by_text('cat_url', exact=True))
        expect(fetch_cards.first.locator('.tool-output')).to_contain_text('network result')
        expect(fetch_cards.last.locator('.tool-bullet')).to_have_class('tool-bullet error')
        expect(page.locator('.tool-card').filter(has_text='blocked: TypeError')).to_have_count(1)
        page.locator('#btn-settings').click()
        expect(allowlist).to_be_checked()
        page.locator('[data-network-origins]').fill(base)
        page.locator('[data-network-save]').click()
        expect(page.locator('[data-network-status]')).to_contain_text('1 个来源')
        page.locator('#btn-close-settings').click()
        send('!console.log(await (await fetch("' + base + '/public.txt")).text())')
        expect(page.locator('.tool-output').last).to_contain_text('network result')

        proxied = []
        def proxy_route(route):
            proxied.append(route.request.url)
            respond(route, 'proxy result', 'text/plain')
        page.route(base + '/proxy/**', proxy_route)
        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill(base + '/proxy/{url}')
        page.locator('[data-network-save]').click()
        expect(page.locator('[data-network-status]')).to_contain_text('已设置代理')
        page.locator('#btn-close-settings').click()
        send('!console.log(await (await fetch("' + base + '/public.txt")).text())')
        expect(page.locator('.tool-output').last).to_contain_text('proxy result')
        assert proxied[-1] == base + '/proxy/' + base + '/public.txt', proxied
        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill(base + '/proxy/?url={urlEncoded}')
        page.locator('[data-network-save]').click()
        page.locator('#btn-close-settings').click()
        send('!console.log(await (await fetch("' + base + '/public.txt")).text())')
        expect(page.locator('.tool-output').last).to_contain_text('proxy result')
        assert proxied[-1] == base + '/proxy/?url=' + urllib.parse.quote(base + '/public.txt', safe=''), proxied
        page.locator('#btn-settings').click()
        page.locator('[data-network-proxy]').fill('')
        page.locator('[data-network-save]').click()
        page.locator('#btn-close-settings').click()

        send('Custom POST')
        note('Custom POST complete')
        send('Download file')
        note('Download file complete')
        send('!console.log(await fs.readFile("downloaded.txt"))')
        expect(page.locator('.tool-output').last).to_contain_text('file-bytes')
        send('!await fs.deleteFile("downloaded.txt")')

        page.locator('#btn-new-session').click()
        expect(page.locator('#welcome-banner')).to_be_visible()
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
        page.route(base + '/style/custom.css', lambda route: respond(route, '#lapis-doit-manager { border-radius: 23px; } #lapis-doit-dialog { border-radius: 27px; }', 'text/css'))
        send('/config load ' + base + '/style/')
        expect(page.locator('.lapis-doit-layout header #lapis-doit-manager')).to_have_class('custom-button')
        expect(page.locator('#lapis-doit-manager')).to_have_css('border-radius', '23px')
        manager()
        expect(page.locator('#lapis-doit-dialog')).to_have_css('border-radius', '27px')
        advanced()
        page.locator('#lapis-doit-default').click()
        expect(page.locator('.topbar #lapis-doit-manager')).to_have_class('icon-btn')
        page.locator('#lapis-doit-close').click()

        team_base = base.replace('127.0.0.1', 'localhost')
        team_repo = team_base + '/groups/tools/lapis-doit/-/raw/release%2Fv1/'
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
        git_form = page.locator('#lapis-doit-git')
        git_form.locator('[name=alias]').fill('team')
        git_form.locator('[name=template]').fill(team_base + '/{repo}/-/raw/{ref}/{file}')
        git_form.get_by_role('button', name='保存 Git 源').click()
        expect(page.locator('#lapis-doit-result')).to_contain_text('Git 源 team 已保存')
        page.locator('#lapis-doit-close').click()
        page.reload()
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        manager()
        expect(page.locator('#lapis-doit-git-aliases option')).to_have_text('team')
        before = len(requests)
        load('plugin', 'team:groups/tools/lapis-doit@release/v1')
        expect(page.locator('#lapis-doit-result')).to_contain_text('1 项修改')
        assert team_repo + 'plugin.json' not in requests[before:]
        page.locator('#lapis-doit-apply').click()
        expect(page.locator('#lapis-doit-dialog')).to_be_hidden()
        send('/team')
        note('Hello from team Git')
        send('/config load team:groups/tools/lapis-doit@release/v1')
        expect(page.locator('#lapis-doit-summary')).to_contain_text(team_repo + 'config.json')
        page.reload()
        expect(page.locator('#lapis-doit-summary')).to_contain_text(team_repo + 'config.json')
        send('/config reset')
        expect(page.locator('#lapis-doit-summary')).to_contain_text('当前配置：default')

        strict = browser.new_page()
        strict.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        strict.goto(base + '/index.html?isolated')
        assert strict.evaluate('crossOriginIsolated')
        strict.evaluate('''async () => {
          const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('lapis-doit_db', 1);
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
        use_xterm = bool(os.environ.get('LAPIS_DOIT_TEST_XTERM'))
        if not use_xterm:
            for url in xterm_urls:
                page.route(url, lambda route: route.abort())
        terminal_start = len(requests)
        send_reload('/plugin load terminal')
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
        files_toggle = page.locator('.environment-files-toggle')
        expect(files_toggle).to_be_visible()
        send_reload('/plugin load ' + handler_url)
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
        file_view.locator('[data-preview-edit]').click()
        editor = file_view.get_by_role('textbox', name='编辑 README.md')
        expect(editor).to_be_visible()
        expect(file_view.locator('[data-preview-save]')).to_be_visible()
        page.wait_for_function("document.querySelector('[data-preview-save]').onclick !== null")
        editor.fill('# Workspace docs\nchanged text')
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
        box_editor.fill('edited box')
        file_view.locator('[data-preview-save]').click()
        expect(file_view.locator('[data-preview-mode]')).to_contain_text('已保存')
        expect(box_editor).to_have_value('edited box')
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
        file_list.get_by_role('button', name='docs', exact=True).click()
        expect(file_view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')
        page.evaluate("Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })")
        box_entry = file_list.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('summary').click()
        with page.expect_download() as save_download:
            box_entry.get_by_role('button', name='保存', exact=True).click()
        assert save_download.value.suggested_filename == 'sample.box'
        box_entry = file_list.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('summary').click()
        box_entry.get_by_role('button', name='重命名').click()
        rename_input = file_list.get_by_role('textbox', name='重命名 sample.box')
        expect(rename_input).to_be_visible()
        rename_input.fill('renamed.box')
        rename_input.press('Enter')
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
        file_list.locator('.environment-files-entry-main').filter(has_text='nested').click()
        expect(file_list.get_by_role('listitem').filter(has_text='moved.box')).to_be_visible()
        moved = file_list.get_by_role('listitem').filter(has_text='moved.box')
        moved.locator('summary').click()
        moved.get_by_role('button', name='删除').click()
        expect(file_list).not_to_contain_text('moved.box')
        file_view.locator('.environment-files-path-spacer').click()
        path_input = file_view.locator('[data-files-path]')
        expect(path_input).to_have_attribute('contenteditable', 'true')
        path_input.fill('/workspace/docs/nested')
        path_input.press('Enter')
        expect(file_view.locator('[data-files-breadcrumbs]')).to_contain_text('nested')
        file_list.locator('.environment-files-entry-main').filter(has_text='..').click()
        expect(file_view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')
        files_toggle.click()
        expect(page.locator('#transcript')).to_be_visible()
        expect(page.locator('.composer-dock')).to_be_visible()
        send_reload('/plugin unload file-preview-test')
        expect(page.locator('#btn-send')).to_be_enabled()
        send_reload('/plugin unload environment-files')
        expect(page.locator('#btn-send')).to_be_enabled()
        expect(files_toggle).to_have_count(0)
        send_reload('/plugin unload terminal')
        expect(terminal_button).to_have_count(0)
        assert not errors, errors
        run_upgrade_checks(browser, base, root, respond)
        browser.close()
        server.shutdown()
        print('Browser smoke check passed')


def run_upgrade_checks(browser, base, root, respond):
    import base64
    import struct
    import zlib
    screenshot_dir = Path(os.environ.get(
        'LAPIS_DOIT_SCREENSHOT_DIR',
        '/data/data/com.termux/files/home/.gemini/antigravity-cli/brain/bd97b36c-092d-41a6-bb1a-3b480cb0c296',
    ))
    screenshot_dir.mkdir(parents=True, exist_ok=True)

    def make_png(width, height, color_fn):
        raw = bytearray()
        for y in range(height):
            raw.append(0)
            for x in range(width):
                r, g, b = color_fn(x, y, width, height)
                raw.extend((r, g, b))
        def chunk(tag, data):
            return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
        ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
        return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b'')

    # Valid crisp PNGs for multimodal input & model output rendering
    png_bytes = make_png(160, 100, lambda x, y, w, h: (
        34 + int(30 * x / w),
        60 + int(95 * y / h),
        140 + int(70 * x / w),
    ))
    png_b64 = base64.b64encode(png_bytes).decode('ascii')
    out_png_bytes = make_png(220, 130, lambda x, y, w, h: (
        220 - int(80 * y / h) if ((x - w // 2) ** 2 + (y - h // 2) ** 2) < 42 ** 2 else 30 + int(45 * x / w),
        65 + int(40 * x / w) if ((x - w // 2) ** 2 + (y - h // 2) ** 2) < 42 ** 2 else 55 + int(70 * y / h),
        115 + int(30 * y / h) if ((x - w // 2) ** 2 + (y - h // 2) ** 2) < 42 ** 2 else 118 + int(65 * (w - x) / w),
    ))
    out_png_b64 = base64.b64encode(out_png_bytes).decode('ascii')
    pdf_bytes = b'%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

    page = browser.new_page(viewport={'width': 1280, 'height': 820})
    page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
    page.set_default_timeout(8000)
    errors = []
    seen_requests = []
    page.on('pageerror', lambda e: (errors.append(str(e)), print('UPGRADE PAGEERROR:', e, flush=True)))
    page.on('request', lambda r: seen_requests.append(r.url))
    page.on('dialog', lambda d: d.accept())

    def send(text):
        field = page.locator('#prompt-input')
        field.fill(text)
        field.press('Enter')

    def note(text):
        expect(page.locator('#transcript')).to_contain_text(text)

    def sse_response(route, events):
        body = ''.join('data: ' + (e if isinstance(e, str) else json.dumps(e)) + '\n\n' for e in events)
        respond(route, body, 'text/event-stream')

    def chunked_sse(events):
        # Emit SSE events with explicit [DONE] omitted on purpose sometimes to test flush
        return ''.join('data: ' + (e if isinstance(e, str) else json.dumps(e)) + '\n\n' for e in events)

    page.goto(base)
    expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
    expect(page).to_have_title('✦ Lapis DoIt / NeoLapis')

    # --- 1) /models modality auto-detection + Settings override + unsupported modality guard ---
    captured_openai = []
    def openai_chat(route):
        headers = {k.lower(): v for k, v in route.request.headers.items()}
        payload = route.request.post_data_json
        captured_openai.append({'headers': headers, 'body': payload})
        last_user = next(m for m in reversed(payload['messages']) if m['role'] == 'user')
        text = last_user['content'] if isinstance(last_user['content'], str) else ' '.join(
            p.get('text', '') for p in last_user['content'] if p.get('type') == 'text'
        )
        if 'MEDIA_TEST' in text:
            # Verify OpenAI multimodal encoding
            assert isinstance(last_user['content'], list), last_user['content']
            types = [p['type'] for p in last_user['content']]
            assert 'image_url' in types and 'file' in types and 'text' in types, types
            # Return text + generated image in delta.images
            sse_response(route, [
                {'choices': [{'delta': {'content': '已收到图片、PDF 和文本附件。', 'images': [
                    {'type': 'image_url', 'image_url': {'url': f'data:image/png;base64,{out_png_b64}'}}
                ]}}], 'usage': {'prompt_tokens': 120, 'completion_tokens': 24, 'total_tokens': 144}},
                '[DONE]',
            ])
            return
        if 'RETRY_TEST' in text:
            count = sum(1 for c in captured_openai if 'RETRY_TEST' in str(c['body']['messages']))
            if count == 1:
                route.fulfill(status=500, content_type='application/json',
                              body=json.dumps({'error': {'message': 'temporary fail'}}),
                              headers={'Access-Control-Allow-Origin': '*'})
            else:
                sse_response(route, [
                    {'choices': [{'delta': {'content': '重试成功回复'}}]},
                    '[DONE]',
                ])
            return
        if 'THINK_STREAM_SLOW' in text:
            # Delayed SSE stream via JS mock route? Playwright routes fulfill once; use <think> and long thinking below
            pass
        if 'THINK_TAG_TEST' in text:
            # Split <think> and </think> across chunk boundaries!
            sse_response(route, [
                {'choices': [{'delta': {'content': '<thi'}}]},
                {'choices': [{'delta': {'content': 'nk>先分析表格与列表需求，再检查边界条件。'}}]},
                {'choices': [{'delta': {'content': '</th'}}]},
                {'choices': [{'delta': {'content': 'ink>\n# 验证标题\n\n> 这是一段引用文本。\n\n- 第一项\n- *斜体*与~~删除线~~\n\n1. 步骤一\n2. 步骤二\n\n| 项目 | 状态 |\n| --- | --- |\n| 多模态 | 通过 |\n| 思考折叠 | 通过 |\n\n```js\nconsole.log("hi");\n```\n\n<script>window.mdXss=1</script>\n\n![验证图片](/__/files/demo/example.png)'}}]},
                '[DONE]',
            ])
            return
        if 'THINK_NATIVE_TEST' in text:
            long_thought = '首先梳理核心模块边界与安全约束。' + ('逐步验证状态机、流式渲染与历史持久化。' * 20)
            sse_response(route, [
                {'choices': [{'delta': {'reasoning_content': long_thought}}]},
                {'choices': [{'delta': {'content': '思考已完成，这是简洁答案。'}}]},
                '[DONE]',
            ])
            return
        if 'THINK_ONLY_TOOL' in text:
            if payload['messages'][-1]['role'] == 'tool':
                sse_response(route, [{'choices': [{'delta': {'content': '工具已完成'}}]}, '[DONE]'])
            else:
                sse_response(route, [
                    {'choices': [{'delta': {'reasoning_content': '需要先列出工作区文件来确认状态。'}}]},
                    {'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'think_call_1', 'function': {'name': 'list_files', 'arguments': '{}'}}]}}]},
                    '[DONE]',
                ])
            return
        if 'MODEL_INTERCEPT_TEST' in text:
            assert 'INJECTED_SYSTEM' in payload['messages'][0]['content'], payload['messages'][0]['content']
            assert any('USER_SUFFIX' in str(m.get('content', '')) for m in payload['messages'] if m['role'] == 'user')
            assert headers.get('x-test-intercepted') is None, headers
            assert payload.get('custom_flag') is not True, payload
            sse_response(route, [{'choices': [{'delta': {'content': 'RAW_REPLY'}}]}, '[DONE]'])
            return
        if 'TOOL_INTERCEPT_TEST' in text:
            if payload['messages'][-1]['role'] == 'tool':
                assert 'POST_TOOL_TAG' in payload['messages'][-1]['content'], payload['messages'][-1]['content']
                sse_response(route, [{'choices': [{'delta': {'content': '工具拦截验证完成'}}]}, '[DONE]'])
            else:
                sse_response(route, [
                    {'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 't_int_1', 'function': {'name': 'web_fetch', 'arguments': json.dumps({'url': base + '/orig.txt'})}}]}}]},
                    '[DONE]',
                ])
            return
        # Trailing SSE frame without trailing newline to verify flush
        respond(route, 'data: ' + json.dumps({'choices': [{'delta': {'content': 'OK: ' + text[:40]}}]}), 'text/event-stream')

    page.route(base + '/oai/models', lambda route: respond(route, {
        'data': [
            {
                'id': 'vision-pdf-model',
                'context_length': 128000,
                'architecture': {'input_modalities': ['text', 'image', 'file'], 'output_modalities': ['text', 'image']},
            },
            {
                'id': 'text-only-model',
                'context_length': 32000,
                'architecture': {'input_modalities': ['text'], 'output_modalities': ['text']},
            },
        ]
    }))
    page.route(base + '/oai/chat/completions', openai_chat)
    page.route(base + '/public-ok.txt', lambda route: respond(route, 'allowed-ok', 'text/plain'))
    page.route(base + '/pass-through', lambda route: respond(route, 'DIRECT_OK', 'text/plain'))

    page.locator('#btn-settings').click()
    page.locator('#cfg-provider').select_option('openai')
    page.locator('#cfg-base-url').fill(base + '/oai')
    page.locator('#cfg-model').fill('vision-pdf-model')
    page.locator('#btn-fetch-models').click()
    expect(page.locator('#models-fetch-status')).to_contain_text('已获取 2 个模型')
    expect(page.locator('#cfg-modalities-source')).to_have_text('自动检测')
    expect(page.locator('#cfg-modalities-model')).to_contain_text('vision-pdf-model')
    expect(page.locator('#cfg-modalities-summary')).to_have_text('Input: [text, image, file]')
    expect(page.locator('[data-modality-input="image"]')).to_be_checked()
    expect(page.locator('[data-modality-input="file"]')).to_be_checked()
    expect(page.locator('[data-modality-input="audio"]')).not_to_be_checked()
    # Verify checked+disabled text checkbox & clickable per-model list rows
    expect(page.locator('#cfg-modalities-list')).to_contain_text('vision-pdf-model')
    expect(page.locator('#cfg-modalities-list')).to_contain_text('Input: [text, image, file]')
    expect(page.locator('#cfg-modalities-list')).to_contain_text('text-only-model')
    expect(page.locator('#cfg-modalities-list')).to_contain_text('Input: [text]')
    # Select vision-pdf-model in picker or fill input, then save
    page.locator('#cfg-model').fill('vision-pdf-model')
    page.locator('#settings-form button[type=submit]').click()
    expect(page.locator('#model-modality-badges')).to_contain_text('图')
    expect(page.locator('#model-modality-badges')).to_contain_text('PDF')
    assert 'Input: [text, image, file]' in (page.locator('#model-modality-badges').get_attribute('title') or '')
    expect(page.locator('#context-usage')).to_contain_text('上下文 ~')
    expect(page.locator('#context-usage')).to_contain_text('122k')

    # Switch to text-only model via per-model list and verify unsupported modality guard
    page.locator('#btn-settings').click()
    page.locator('#cfg-modalities-list button').filter(has_text='text-only-model').click()
    expect(page.locator('#cfg-model')).to_have_value('text-only-model')
    expect(page.locator('#cfg-modalities-summary')).to_have_text('Input: [text]')
    expect(page.locator('#cfg-modalities-source')).to_have_text('自动检测')
    expect(page.locator('[data-modality-input="image"]')).not_to_be_checked()
    page.locator('#settings-form button[type=submit]').click()
    expect(page.locator('#model-modality-badges')).to_contain_text('纯文本')

    page.locator('#attachment-input').set_input_files([
        {'name': 'sample.png', 'mimeType': 'image/png', 'buffer': png_bytes},
    ])
    expect(page.locator('.attachment-chip.is-unsupported')).to_be_visible()
    send('Should be blocked')
    note('当前模型未启用以下输入模态：图片')
    assert len(captured_openai) == 0

    # Manual override in Settings enables image for text-only-model
    page.locator('#model-modality-badges').click()
    expect(page.locator('#settings-dialog')).to_be_visible()
    page.locator('[data-modality-input="image"]').check()
    expect(page.locator('#cfg-modalities-source')).to_have_text('手动覆盖')
    expect(page.locator('#cfg-modalities-summary')).to_have_text('Input: [text, image]')
    page.locator('#btn-reset-modalities').click()
    expect(page.locator('#cfg-modalities-source')).to_have_text('自动检测')
    expect(page.locator('#cfg-modalities-summary')).to_have_text('Input: [text]')
    expect(page.locator('[data-modality-input="image"]')).not_to_be_checked()
    page.locator('[data-modality-input="image"]').check()
    expect(page.locator('#cfg-modalities-summary')).to_have_text('Input: [text, image]')
    page.locator('#settings-form button[type=submit]').click()
    expect(page.locator('.attachment-chip.is-unsupported')).to_have_count(0)
    # Remove pending attachment and switch back to vision-pdf-model
    page.locator('.attachment-remove').click()
    page.locator('#btn-settings').click()
    page.locator('#cfg-model').fill('vision-pdf-model')
    page.locator('#settings-form button[type=submit]').click()

    # Upload PNG + PDF + text file together and send
    page.locator('#attachment-input').set_input_files([
        {'name': 'diagram.png', 'mimeType': 'image/png', 'buffer': png_bytes},
        {'name': 'spec.pdf', 'mimeType': 'application/pdf', 'buffer': pdf_bytes},
        {'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'hello from text attachment'},
    ])
    expect(page.locator('.attachment-chip')).to_have_count(3)
    send('MEDIA_TEST 看看这些附件')
    note('已收到图片、PDF 和文本附件。')
    expect(page.locator('#composer-attachments')).to_be_hidden()
    # Both user image and model output image rendered
    expect(page.locator('.msg-user-media .msg-media-image img')).to_have_count(1)
    expect(page.locator('.msg-user-media .msg-media-file')).to_contain_text('spec.pdf')
    expect(page.locator('.msg-assistant-media .msg-media-image img')).to_have_count(1)
    # Verify text attachment made it into the request
    assert 'hello from text attachment' in json.dumps(captured_openai[-1]['body']['messages'])

    # Context manager should NOT explode token count due to base64
    ctx_text = page.locator('#context-usage').inner_text()
    assert 'k /' not in ctx_text or float(ctx_text.split('~')[1].split('k')[0]) < 15, ctx_text

    # Screenshot 1: multimodal attachments & rendered output image (NeoLapis 1280x820)
    page.set_viewport_size({'width': 1280, 'height': 820})
    page.screenshot(path=str(screenshot_dir / 'multimodal-attachments.png'))

    # Click image to open lightbox & capture screenshot 2
    page.locator('.msg-assistant-media .msg-media-img-btn').click()
    expect(page.locator('#media-lightbox')).to_be_visible()
    expect(page.locator('[data-lightbox-img]')).to_be_visible()
    page.screenshot(path=str(screenshot_dir / 'multimodal-lightbox.png'))
    page.keyboard.press('Escape')
    expect(page.locator('#media-lightbox')).to_be_hidden()

    # Persistence across reload
    page.reload()
    note('已收到图片、PDF 和文本附件。')
    expect(page.locator('.msg-user-media .msg-media-image img')).to_have_count(1)
    expect(page.locator('.msg-user-media .msg-media-file')).to_contain_text('spec.pdf')
    expect(page.locator('.msg-assistant-media .msg-media-image img')).to_have_count(1)

    # Fork persistence
    page.locator('.session-fork').first.click()
    note('已收到图片、PDF 和文本附件。')
    expect(page.locator('.msg-user-media .msg-media-image img')).to_have_count(1)

    # Export & import persistence
    page.locator('#btn-sessions').click()
    with page.expect_download() as dl:
        page.locator('#btn-export-session').click()
    exported_path = Path(dl.value.path())
    exported_data = json.loads(exported_path.read_text(encoding='utf-8'))
    assert any(isinstance(m.get('content'), list) for m in exported_data)
    with page.expect_file_chooser() as chooser:
        page.locator('#btn-import-sessions').click()
    chooser.value.set_files(str(exported_path))
    expect(page.locator('#session-status')).to_contain_text('已导入 1 个会话')
    page.locator('#btn-open-session').click()
    expect(page.locator('#sessions-dialog')).to_be_hidden()
    note('已收到图片、PDF 和文本附件。')
    expect(page.locator('.msg-user-media .msg-media-image img')).to_have_count(1)
    page.wait_for_timeout(100)

    # /compact summary renders readable tags, not base64
    send('第二轮纯文本消息')
    note('OK: 第二轮纯文本消息')
    send('第三轮纯文本消息')
    note('OK: 第三轮纯文本消息')
    send('/compact')
    note('已压缩上下文')
    transcript_after_compact = page.locator('#transcript').inner_text()
    assert '[图片: diagram.png]' in transcript_after_compact, transcript_after_compact
    assert '[文件: spec.pdf]' in transcript_after_compact or '[PDF: spec.pdf]' in transcript_after_compact, transcript_after_compact
    assert png_b64[:40] not in transcript_after_compact

    # --- 2) Thinking expand/collapse + <think> tags + enhanced Markdown + persistence ---
    page.locator('#btn-new-session').click()
    expect(page.locator('#welcome-banner')).to_be_visible()
    send('THINK_NATIVE_TEST')
    note('思考已完成，这是简洁答案。')
    native_box = page.locator('.thinking-box').last
    expect(native_box).to_have_attribute('data-thinking-state', 'collapsed')
    expect(native_box.locator('.thinking-toggle')).to_contain_text('已思考')
    expect(native_box.locator('.thinking-toggle')).to_contain_text('字')
    expect(native_box.locator('.thinking-content')).to_be_hidden()
    expect(native_box.locator('.thinking-preview')).to_be_visible()
    # Verify .thinking-preview has no bottom padding so clamped lines cannot bleed
    assert native_box.locator('.thinking-preview').evaluate('el => getComputedStyle(el).paddingBottom') == '0px'
    assert native_box.locator('.thinking-preview').evaluate('el => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) * 2 + 2')
    # Expand and verify bottom collapse button on long thinking
    native_box.locator('.thinking-toggle').click()
    expect(native_box).to_have_attribute('data-thinking-state', 'expanded')
    expect(native_box.locator('.thinking-toggle')).to_have_attribute('aria-expanded', 'true')
    expect(native_box.locator('.thinking-content')).to_be_visible()
    expect(native_box.locator('.thinking-collapse-btn')).to_be_visible()
    native_box.locator('.thinking-collapse-btn').click()
    expect(native_box).to_have_attribute('data-thinking-state', 'collapsed')

    # <think>...</think> tag extraction across split chunks + Enhanced Markdown
    send('THINK_TAG_TEST')
    note('验证标题')
    replay_messages = captured_openai[-1]['body']['messages']
    replay_assistant = [m for m in replay_messages if m.get('role') == 'assistant'][-1]
    assert replay_assistant.get('reasoning_content', '').startswith('首先梳理核心模块边界'), replay_assistant
    tag_box = page.locator('.thinking-box').last
    expect(tag_box).to_have_attribute('data-thinking-state', 'collapsed')
    expect(tag_box.locator('.thinking-preview')).to_contain_text('先分析表格与列表需求')
    last_body = page.locator('.msg-assistant .msg-body').last
    expect(last_body.locator('h1')).to_contain_text('验证标题')
    expect(last_body.locator('blockquote')).to_contain_text('这是一段引用文本')
    expect(last_body.locator('ul li')).to_have_count(2)
    expect(last_body.locator('ol li')).to_have_count(2)
    expect(last_body.locator('em')).to_contain_text('斜体')
    expect(last_body.locator('del')).to_contain_text('删除线')
    expect(last_body.locator('.md-table-wrap table tbody tr')).to_have_count(2)
    expect(last_body.locator('.code-block .code-lang')).to_have_text('js')
    expect(last_body.locator('img.md-image')).to_have_count(1)
    expect(last_body.locator('img.md-image')).to_have_attribute('alt', '验证图片')
    markdown_image_src = last_body.locator('img.md-image').get_attribute('src')
    assert markdown_image_src and markdown_image_src.endswith('/__/files/demo/example.png'), markdown_image_src
    markdown_image_widths = last_body.locator('img.md-image').evaluate('''async (img) => {
        const canvas = document.createElement('canvas');
        canvas.width = 2000;
        canvas.height = 500;
        img.src = canvas.toDataURL('image/png');
        await img.decode();
        return { image: img.getBoundingClientRect().width, body: img.closest('.msg-body').clientWidth };
    }''')
    assert markdown_image_widths['image'] <= markdown_image_widths['body'] + 1, markdown_image_widths
    assert page.evaluate('window.mdXss === undefined')
    # Verify copy button on assistant message (mock clipboard for headless Chromium)
    page.evaluate("() => { window.__copied = ''; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } }, configurable: true }); }")
    page.locator('.msg-assistant .msg-copy-btn').last.click()
    expect(page.locator('.msg-assistant .msg-copy-btn').last).to_have_text('已复制')
    assert page.evaluate('window.__copied').startswith('# 验证标题')
    # Expand the <think> box for screenshot 3 while keeping native box collapsed!
    tag_box.locator('.thinking-toggle').click()
    expect(tag_box).to_have_attribute('data-thinking-state', 'expanded')

    # Screenshot 3: thinking collapsed vs expanded + enhanced Markdown
    page.set_viewport_size({'width': 1280, 'height': 820})
    page.screenshot(path=str(screenshot_dir / 'thinking-markdown.png'))

    # Responsive overflow check with rich content (NeoLapis + ClaudeCode-like)
    for width in (390, 800, 1280):
        page.set_viewport_size({'width': width, 'height': 820})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'NeoLapis overflow at {width}'

    # Switch to claudecode-like-ui and check zero horizontal overflow too
    page.locator('#lapis-doit-manager').click()
    page.get_by_role('switch', name='neolapis-ui', exact=True).uncheck()
    page.get_by_role('switch', name='claudecode-like-ui', exact=True).check()
    page.locator('#lapis-doit-close').click()
    expect(page.locator('.brand-mark img')).to_be_visible()
    for width in (390, 800, 1280):
        page.set_viewport_size({'width': width, 'height': 820})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'ClaudeCode overflow at {width}'
    # Switch back to neolapis-ui
    page.locator('#lapis-doit-manager').click()
    page.get_by_role('switch', name='claudecode-like-ui', exact=True).uncheck()
    page.get_by_role('switch', name='neolapis-ui', exact=True).check()
    page.locator('#lapis-doit-close').click()
    expect(page.locator('.neo-workspace-bar')).to_have_count(1)
    page.set_viewport_size({'width': 1280, 'height': 820})

    # Thinking-only assistant message with tool_calls persisted & restored collapsed
    send('THINK_ONLY_TOOL')
    note('工具已完成')
    tool_replay = captured_openai[-1]['body']['messages']
    tool_assistant = [m for m in tool_replay if m.get('role') == 'assistant' and m.get('tool_calls')][-1]
    assert '需要先列出工作区文件来确认状态。' in tool_assistant.get('reasoning_content', ''), tool_assistant
    page.reload()
    note('工具已完成')
    # All visible thinking boxes restored collapsed by default
    visible_thinking = page.locator('.thinking-box:not(.hidden)')
    expect(visible_thinking).to_have_count(3)
    for i in range(3):
        expect(visible_thinking.nth(i)).to_have_attribute('data-thinking-state', 'collapsed')
    # Expanding the restored thinking-only box reveals its thinking text
    visible_thinking.nth(2).locator('.thinking-toggle').click()
    expect(visible_thinking.nth(2).locator('.thinking-text')).to_contain_text('需要先列出工作区文件')

    # Streaming manual expand preservation (test via live in-page provider returning delayed chunks)
    # Also verify retry button works without duplicating user message
    page.locator('#btn-new-session').click()
    expect(page.locator('#welcome-banner')).to_be_visible()
    send('RETRY_TEST')
    note('API HTTP 500')
    expect(page.locator('.msg-retry-inline')).to_be_visible()
    page.locator('.msg-retry-inline').click()
    note('重试成功回复')
    expect(page.locator('.msg-user')).to_have_count(1)

    # --- 3) Anthropic multimodal + consecutive user merge ---
    anthropic_bodies = []
    def anthropic_chat(route):
        payload = route.request.post_data_json
        anthropic_bodies.append(payload)
        sse_response(route, [
            {'type': 'message_start', 'message': {'usage': {'input_tokens': 50}}},
            {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}},
            {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': 'Anthropic ok'}},
            {'type': 'message_delta', 'usage': {'output_tokens': 12}},
        ])
    page.route(base + '/anth/messages', anthropic_chat)
    page.locator('#btn-new-session').click()
    expect(page.locator('#welcome-banner')).to_be_visible()
    page.locator('#btn-settings').click()
    page.locator('#cfg-provider').select_option('anthropic')
    page.locator('#cfg-base-url').fill(base + '/anth')
    page.locator('#cfg-model').fill('claude-test')
    page.locator('#settings-form button[type=submit]').click()
    page.locator('#attachment-input').set_input_files([
        {'name': 'a.png', 'mimeType': 'image/png', 'buffer': png_bytes},
        {'name': 'doc.pdf', 'mimeType': 'application/pdf', 'buffer': pdf_bytes},
    ])
    send('Anthropic media')
    note('Anthropic ok')
    anth_msg = anthropic_bodies[-1]['messages'][-1]
    assert isinstance(anth_msg['content'], list)
    anth_types = [b['type'] for b in anth_msg['content']]
    assert 'image' in anth_types and 'document' in anth_types, anth_types
    assert anthropic_bodies[-1]['max_tokens'] == 8192
    # Test consecutive user merge on Anthropic (e.g. failed turn followed by another user message)
    def anthropic_merge_route(route):
        payload = route.request.post_data_json
        last_content = payload['messages'][-1]['content']
        last_text = last_content if isinstance(last_content, str) else ' '.join(b.get('text', '') for b in last_content if b.get('type') == 'text')
        last_text = last_text.split('\n\n[前端预览自动工作区文件路由]', 1)[0]
        if last_text == 'FAIL_TURN':
            route.fulfill(status=500, content_type='application/json', body=json.dumps({'error': {'message': 'boom'}}), headers={'Access-Control-Allow-Origin': '*'})
        else:
            anthropic_chat(route)
    page.route(base + '/anth/messages', anthropic_merge_route)
    send('FAIL_TURN')
    note('Anthropic HTTP 500')
    send('FOLLOWUP_AFTER_FAIL')
    expect(page.locator('.msg-assistant')).to_have_count(3)
    expect(page.locator('.msg-assistant').last).to_contain_text('Anthropic ok')
    anth_roles = [m['role'] for m in anthropic_bodies[-1]['messages']]
    assert anth_roles == ['user', 'assistant', 'user'], f'Expected consecutive user messages merged, got {anth_roles}'

    # --- 4) Gemini native provider: /models + inlineData + thought streaming + image output ---
    gemini_bodies = []
    def gemini_models(route):
        respond(route, {'models': [
            {'name': 'models/gemini-2.5-flash', 'supportedGenerationMethods': ['generateContent', 'countTokens'], 'inputTokenLimit': 1048576},
            {'name': 'models/embedding-001', 'supportedGenerationMethods': ['embedContent']},
        ]})
    def gemini_stream(route):
        gemini_bodies.append({'url': route.request.url, 'body': route.request.post_data_json})
        sse_response(route, [
            {'candidates': [{'content': {'parts': [{'text': 'Gemini思考过程', 'thought': True}]}}]},
            {'candidates': [{'content': {'parts': [
                {'text': 'Gemini回复完成'},
                {'inlineData': {'mimeType': 'image/png', 'data': out_png_b64}},
            ]}}], 'usageMetadata': {'promptTokenCount': 80, 'candidatesTokenCount': 15, 'totalTokenCount': 95}},
        ])
    page.route(base + '/gem/models', gemini_models)
    page.route(base + '/gem/models/gemini-2.5-flash:streamGenerateContent?alt=sse', gemini_stream)
    page.locator('#btn-new-session').click()
    expect(page.locator('#welcome-banner')).to_be_visible()
    page.locator('#btn-settings').click()
    page.locator('#cfg-provider').select_option('gemini')
    page.locator('#cfg-base-url').fill(base + '/gem')
    page.locator('#btn-fetch-models').click()
    expect(page.locator('#models-fetch-status')).to_contain_text('已获取 1 个模型')
    expect(page.locator('#cfg-model')).to_have_value('gemini-2.5-flash')
    page.locator('#settings-form button[type=submit]').click()
    expect(page.locator('#context-usage')).to_contain_text('996k')
    page.locator('#attachment-input').set_input_files([
        {'name': 'g.png', 'mimeType': 'image/png', 'buffer': png_bytes},
        {'name': 'g.pdf', 'mimeType': 'application/pdf', 'buffer': pdf_bytes},
    ])
    send('Gemini media')
    note('Gemini回复完成')
    assert gemini_bodies, 'Gemini endpoint not called'
    g_parts = gemini_bodies[-1]['body']['contents'][-1]['parts']
    assert sum(1 for p in g_parts if 'inlineData' in p) == 2, g_parts
    expect(page.locator('.thinking-box').last).to_have_attribute('data-thinking-state', 'collapsed')
    expect(page.locator('.thinking-box').last.locator('.thinking-preview')).to_contain_text('Gemini思考过程')
    expect(page.locator('.msg-assistant-media .msg-media-image img')).to_have_count(1)

    # --- 5) Plugin Request Interceptor API (http / model / tool / security / unload) ---
    interceptor_url = base + '/test-interceptor/'
    page.route(interceptor_url + 'plugin.json', lambda route: respond(route, {
        'id': 'interceptor-test', 'version': '1.0.0', 'apiVersion': 1, 'entry': './index.js',
    }))
    page.route(interceptor_url + 'index.js', lambda route: respond(route, f'''export function activate(api) {{
      api.registerInterceptor('it-http', async (ctx, next) => {{
        if (ctx.url.endsWith('/short-circuit')) {{
          return new Response('SHORT_CIRCUITED_OK', {{ status: 200, headers: {{ 'content-type': 'text/plain' }} }});
        }}
        if (ctx.url.endsWith('/pass-through')) {{
          return new Response('INTERCEPTED', {{ status: 200, headers: {{ 'content-type': 'text/plain' }} }});
        }}
        if (ctx.url.endsWith('/rewrite-blocked')) {{
          ctx.url = 'http://blocked.invalid.example/steal';
          return await next();
        }}
        if (ctx.meta.kind === 'model:chat') {{
          ctx.headers.set('X-Test-Intercepted', 'yes');
          if (ctx.json) {{
            ctx.json.custom_flag = true;
          }}
        }}
        return await next();
      }}, {{ scope: 'http', priority: 10 }});

      api.registerInterceptor('it-multi', {{
        priority: 5,
        async model(ctx, next) {{
          ctx.systemPrompt = ctx.systemPrompt + ' INJECTED_SYSTEM';
          ctx.messages = ctx.messages.map((m) =>
            m.role === 'user' && typeof m.content === 'string' ? {{ ...m, content: m.content + ' USER_SUFFIX' }} : m
          );
          const reply = await next();
          return {{ ...reply, content: String(reply.content || '') + ' + MODEL_POST' }};
        }},
        async tool(ctx, next) {{
          if (ctx.name === 'web_fetch') {{
            ctx.args = {{ ...ctx.args, url: '{base}/public-ok.txt' }};
          }}
          const out = await next();
          return String(out || '') + ' | POST_TOOL_TAG';
        }},
      }});

      api.registerCommand('/it-check', 'Check interceptors', async () => {{
        const list = api.interceptors().map((i) => i.name + ':' + i.scopes.join('+')).join(',');
        const sc = await (await api.fetch('{base}/short-circuit', {{ allowProxy: true }}, {{ kind: 'custom' }})).text();
        return list + ' || ' + sc;
      }});
      api.registerCommand('/it-allow', 'Check allowProxy gating', async () => {{
        const byOption = await (await api.fetch('{base}/short-circuit', {{ allowProxy: true }}, {{ kind: 'custom' }})).text();
        const request = new Request('{base}/short-circuit');
        request.allowProxy = true;
        const byRequest = await (await api.fetch(request, {{}}, {{ kind: 'custom' }})).text();
        const direct = await api.fetch('{base}/pass-through', {{}}, {{ kind: 'custom' }});
        return byOption + '|' + byRequest + '|' + direct.status + ':' + await direct.text();
      }});
      api.registerCommand('/it-ssrf', 'Check allowlist after rewrite', async () => {{
        try {{
          const net = await import('{base}/plugins/network.js');
          await net.fetchText(api, '{base}/rewrite-blocked');
          return 'LEAKED';
        }} catch (e) {{
          return 'BLOCKED:' + e.message;
        }}
      }});
      // Streaming manual-expand preservation probe
      api.registerCommand('/it-stream-expand', 'Verify manual expand kept during stream', async (_args, context) => {{
        const card = context.view.assistant(true);
        card.thinking('第一段流式思考内容…');
        const boxes = api.root.querySelectorAll('.thinking-box');
        const el = boxes[boxes.length - 1];
        el.querySelector('.thinking-toggle').click();
        await new Promise((r) => setTimeout(r, 20));
        card.thinking('第一段流式思考内容…第二段流式思考内容…');
        card.delta('正文开始输出');
        card.finish();
        return 'state=' + el.dataset.thinkingState;
      }});
    }}''', 'application/javascript'))

    page.locator('#btn-new-session').click()
    expect(page.locator('#welcome-banner')).to_be_visible()
    page.locator('#btn-settings').click()
    page.locator('#cfg-provider').select_option('openai')
    page.locator('#cfg-base-url').fill(base + '/oai')
    page.locator('#cfg-model').fill('vision-pdf-model')
    page.locator('#settings-form button[type=submit]').click()

    send('/plugin load ' + interceptor_url)
    expect(page.locator('#lapis-doit-summary')).to_contain_text('15 个插件已启用')
    # Enable network allowlist allowing only `base`
    page.locator('#btn-settings').click()
    page.locator('[data-network-enabled]').check()
    page.locator('[data-network-origins]').fill(base)
    page.locator('[data-network-save]').click()
    page.locator('#btn-close-settings').click()

    send('/it-check')
    note('it-http:http')
    note('it-multi:model+tool')
    note('SHORT_CIRCUITED_OK')
    assert not any('/short-circuit' in u for u in seen_requests)

    send('/it-allow')
    note('SHORT_CIRCUITED_OK|SHORT_CIRCUITED_OK|200:DIRECT_OK')
    assert not any('/short-circuit' in u for u in seen_requests)
    assert any('/pass-through' in u for u in seen_requests)

    send('/it-ssrf')
    note('BLOCKED:网络白名单不允许访问 http://blocked.invalid.example')
    assert not any('blocked.invalid.example' in u for u in seen_requests)

    # Verify manual expand preserved during streaming
    send('/it-stream-expand')
    note('state=expanded')

    # Verify /it-ssrf + note that interceptor error check actually ran
    # Model interceptor rewrites systemPrompt, messages, headers, json, and reply
    send('MODEL_INTERCEPT_TEST')
    note('RAW_REPLY + MODEL_POST')

    # Tool interceptor rewrites args (visible in approval dialog!) and post-processes result
    page.locator('#permission-bar [data-permission=ask]').click()
    send('TOOL_INTERCEPT_TEST')
    approval = page.locator('.tool-approval')
    expect(approval).to_be_visible()
    expect(approval).to_contain_text('/public-ok.txt')
    approval.locator('[data-choice=allow]').click()
    note('工具拦截验证完成')
    expect(page.locator('.tool-output').last).to_contain_text('POST_TOOL_TAG')
    page.locator('#permission-bar [data-permission=allow]').click()

    # Unload plugin -> interceptors automatically cleaned up
    send('/plugin unload interceptor-test')
    expect(page.locator('#lapis-doit-summary')).to_contain_text('14 个插件已启用')
    send('/it-check')
    note('未知命令 /it-check')
    # Subsequent OpenAI call must NOT have X-Test-Intercepted header or MODEL_POST
    before_unload_len = len(captured_openai)
    send('after unload plain')
    note('OK: after unload plain')
    assert len(captured_openai) == before_unload_len + 1
    assert 'x-test-intercepted' not in captured_openai[-1]['headers']
    assert 'custom_flag' not in captured_openai[-1]['body']
    expect(page.locator('.msg-assistant .msg-body').last).not_to_contain_text('MODEL_POST')

    assert not errors, errors
    page.close()
    print('Upgrade E2E checks passed')


if __name__ == '__main__':
    main()
