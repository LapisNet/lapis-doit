"""Browser smoke test for workspace search and editing tools."""
import functools
import http.server
import json
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]

APP_JS = 'const a = 1;\n// TARGET LINE\nconst b = "Needle1";\nTODO one TODO two TODO\n'
UTIL_JS = 'export const x = 1;\n'
NOTES_MD = 'first line\nNeedle2 appears here\nlast line\n'
DATA_TXT = 'Needle3 hidden\n'

CALLS = {
    'LIST ROOT': ('list_files', {}),
    'LIST SRC': ('list_files', {'dir': 'src'}),
    'READ FULL': ('read_file', {'path': 'src/app.js'}),
    'READ RANGE': ('read_file', {'path': 'src/app.js', 'start_line': '2', 'end_line': '3'}),
    'READ FROM': ('read_file', {'path': 'src/app.js', 'start_line': '3'}),
    'READ TO': ('read_file', {'path': 'src/app.js', 'end_line': '2'}),
    'READ CLAMP': ('read_file', {'path': 'src/app.js', 'end_line': '99'}),
    'READ BAD': ('read_file', {'path': 'src/app.js', 'start_line': '99'}),
    'GLOB BRACE': ('glob', {'pattern': 'src/**/*.{js,md}'}),
    'GLOB DIR': ('glob', {'pattern': '*.js', 'dir': 'src/lib'}),
    'GREP REGEX': ('grep', {'pattern': r'needle\d', 'path': 'src', 'glob': '**/*.{js,md}', 'ignore_case': 'true'}),
    'GREP LITERAL': ('grep', {'pattern': 'TODO one', 'path': 'src/app.js', 'literal': 'true'}),
    'GREP NONE': ('grep', {'pattern': 'not there', 'path': 'src'}),
    'GREP LIMIT': ('grep', {'pattern': 'hit', 'path': 'src/many.txt'}),
    'EDIT LINE': ('edit_file', {'path': 'src/app.js', 'line': '2', 'content': '// EDITED A\n// EDITED B'}),
    'REPLACE NTH': ('replace_file', {'path': 'src/app.js', 'target': 'TODO', 'replacement': 'DONE', 'n': '2'}),
    'REPLACE ALL': ('replace_file', {'path': 'src/app.js', 'target': 'TODO', 'replacement': 'DONE'}),
}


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
        captured = []
        tool_outputs = {}
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('dialog', lambda dialog: dialog.accept())
        field = page.locator('#prompt-input')

        def fill_and_send(text):
            field.fill(text)
            field.press('Enter')

        page.goto(base)
        expect(field).to_be_enabled()
        seed = (
            '!await fs.createDirectory("src/lib"); await fs.createDirectory("src/empty");'
            f'await fs.writeFile("src/app.js", {json.dumps(APP_JS)});'
            f'await fs.writeFile("src/lib/util.js", {json.dumps(UTIL_JS)});'
            f'await fs.writeFile("src/notes.md", {json.dumps(NOTES_MD)});'
            f'await fs.writeFile("src/data.txt", {json.dumps(DATA_TXT)});'
            'await fs.writeFile("src/many.txt", Array.from({ length: 205 }, (_, i) => "hit " + i).join("\\n"));'
            'await fs.writeBytes("src/pixel.png", Uint8Array.of(137, 80, 78, 71, 0, 255));'
            'await fs.writeFile("root.txt", "root\\n");'
            'console.log("workspace tool files seeded")'
        )
        fill_and_send(seed)
        expect(page.locator('.tool-output').last).to_contain_text('workspace tool files seeded')
        expect(field).to_be_enabled()

        settings = {'provider': 'openai', 'baseUrl': base + '/oai', 'model': 'workspace-stub', 'apiKey': 'test-key'}
        page.evaluate("settings => localStorage.setItem('lapis-doit_settings_v1', JSON.stringify(settings))", settings)
        page.reload()
        expect(field).to_be_enabled()

        def chat(route):
            body = route.request.post_data_json
            captured.append(body)
            messages = body['messages']
            last = messages[-1]
            if last.get('role') == 'tool':
                trigger = next((text_of(m) for m in reversed(messages) if m.get('role') == 'user'), '')
                tool_outputs[trigger] = text_of(last)
                route.fulfill(status=200, content_type='text/event-stream',
                              body=sse({'content': trigger + ' DONE'}))
                return
            trigger = text_of(last)
            call = CALLS.get(trigger)
            if not call:
                route.fulfill(status=200, content_type='text/event-stream', body=sse({'content': 'UNEXPECTED'}))
                return
            name, arguments = call
            delta = {'tool_calls': [{
                'index': 0,
                'id': f'call_{len(captured)}',
                'type': 'function',
                'function': {'name': name, 'arguments': json.dumps(arguments)},
            }]}
            route.fulfill(status=200, content_type='text/event-stream', body=sse(delta))

        page.route(base + '/oai/chat/completions', chat)

        for trigger in CALLS:
            fill_and_send(trigger)
            expect(page.locator('#transcript')).to_contain_text(trigger + ' DONE')
            expect(field).to_be_enabled()

        assert captured, 'no model requests captured'
        tools = {tool['function']['name']: tool['function'] for tool in captured[0]['tools']}
        assert {'read_file', 'list_files', 'glob', 'grep', 'edit_file', 'replace_file'} <= set(tools), tools.keys()
        read_params = tools['read_file']['parameters']
        assert read_params['required'] == ['path'], read_params
        assert {'start_line', 'end_line'} <= set(read_params['properties']), read_params
        edit_params = tools['edit_file']['parameters']
        assert 'line' in edit_params['required'] and 'content' in edit_params['required'], edit_params
        assert 'target' not in edit_params['properties'], edit_params

        root_entries = {entry['path']: entry for entry in json.loads(tool_outputs['LIST ROOT'])}
        assert root_entries['/workspace/src/empty'] == {'path': '/workspace/src/empty', 'type': 'directory'}, root_entries
        assert root_entries['/workspace/src/app.js'] == {
            'path': '/workspace/src/app.js', 'type': 'file',
            'size': len(APP_JS.encode('utf-8')), 'lines': 4,
        }, root_entries['/workspace/src/app.js']
        assert root_entries['/workspace/src/pixel.png'] == {
            'path': '/workspace/src/pixel.png', 'type': 'file', 'size': 6, 'lines': None,
        }, root_entries['/workspace/src/pixel.png']
        assert root_entries['/workspace/src/many.txt']['lines'] == 205, root_entries['/workspace/src/many.txt']
        assert root_entries['/workspace/root.txt']['lines'] == 1, root_entries['/workspace/root.txt']
        src_entries = {entry['path'] for entry in json.loads(tool_outputs['LIST SRC'])}
        assert '/workspace/src/app.js' in src_entries and '/workspace/src/empty' in src_entries, src_entries
        assert '/workspace/root.txt' not in src_entries, src_entries

        assert tool_outputs['READ FULL'] == APP_JS, repr(tool_outputs['READ FULL'])
        assert tool_outputs['READ RANGE'] == '// TARGET LINE\nconst b = "Needle1";', repr(tool_outputs['READ RANGE'])
        assert tool_outputs['READ FROM'] == 'const b = "Needle1";\nTODO one TODO two TODO\n', repr(tool_outputs['READ FROM'])
        assert tool_outputs['READ TO'] == 'const a = 1;\n// TARGET LINE', repr(tool_outputs['READ TO'])
        assert tool_outputs['READ CLAMP'] == APP_JS, repr(tool_outputs['READ CLAMP'])
        assert 'start_line 超出范围' in tool_outputs['READ BAD'], tool_outputs['READ BAD']

        brace = tool_outputs['GLOB BRACE']
        assert '/workspace/src/app.js' in brace and '/workspace/src/lib/util.js' in brace and '/workspace/src/notes.md' in brace, brace
        assert 'data.txt' not in brace, brace
        assert tool_outputs['GLOB DIR'].strip() == '/workspace/src/lib/util.js', tool_outputs['GLOB DIR']

        regex = tool_outputs['GREP REGEX']
        assert '/workspace/src/app.js:3: const b = "Needle1";' in regex, regex
        assert '/workspace/src/notes.md:2: Needle2 appears here' in regex, regex
        assert 'data.txt' not in regex and 'Needle3' not in regex, regex
        assert '/workspace/src/app.js:4: TODO one TODO two TODO' in tool_outputs['GREP LITERAL']
        assert tool_outputs['GREP NONE'] == '(no matches)', tool_outputs['GREP NONE']
        limited = tool_outputs['GREP LIMIT']
        assert '/workspace/src/many.txt:200: hit 199' in limited and 'results truncated to 200 matches' in limited, limited
        assert 'hit 200' not in limited, limited

        assert 'Edited src/app.js at line 2' in tool_outputs['EDIT LINE']
        fill_and_send('!console.log(await fs.readFile("src/app.js"))')
        expect(page.locator('.tool-output').last).to_contain_text('// EDITED A')
        expect(page.locator('.tool-output').last).to_contain_text('// EDITED B')
        expect(page.locator('.tool-output').last).not_to_contain_text('TARGET LINE')
        expect(field).to_be_enabled()

        assert 'Replaced occurrence 2 in src/app.js' in tool_outputs['REPLACE NTH']
        assert 'Replaced 2 occurrences in src/app.js' in tool_outputs['REPLACE ALL']
        fill_and_send('!console.log(await fs.readFile("src/app.js"))')
        final_output = page.locator('.tool-output').last
        expect(final_output).to_contain_text('DONE one DONE two DONE')
        expect(final_output).not_to_contain_text('TODO')
        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Workspace tools smoke check passed')


if __name__ == '__main__':
    main()
