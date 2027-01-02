"""Browser smoke test for the optional environment-files plugin."""
from contextlib import contextmanager
import functools
import http.server
import json
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


@contextmanager
def serving(server):
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        thread.join()


def main():
    root = Path(__file__).resolve().parents[1]
    handler = functools.partial(QuietHandler, directory=root)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, serving(server), sync_playwright() as pw:
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page()
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(6000)
        page.on('pageerror', lambda error: print('PAGE ERROR:', error, flush=True))
        page.on('dialog', lambda dialog: dialog.accept())

        def respond(route, body, mime='application/json'):
            route.fulfill(status=200, content_type=mime,
                          body=json.dumps(body) if mime == 'application/json' else body,
                          headers={'Access-Control-Allow-Origin': '*'})

        page.goto(base)
        expect(page.locator('#sandbox-badge')).to_contain_text('JavaScript')
        field = page.locator('#prompt-input')

        def run(code):
            field.fill('!' + code)
            field.press('Enter')

        def command(text, wait_for_reload=False):
            previous_root = page.locator('.lapis-doit-layout').element_handle() if wait_for_reload else None
            field.fill(text)
            field.press('Enter')
            if wait_for_reload:
                # Plugin load/unload commits a new UI tree; waiting only for the input
                # to be enabled can land on the old tree just before it is replaced.
                page.wait_for_function('(root) => !root.isConnected', arg=previous_root)
                expect(field).to_be_enabled()

        run('await fs.createDirectory("docs/nested"); await fs.writeFile("docs/README.md", "# Workspace docs\\noriginal text"); await fs.writeFile("docs/nested/note.txt", "nested note"); await fs.writeFile("docs/sample.box", "box data"); await fs.writeBytes("docs/pixel.png", Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X9sAAAAASUVORK5CYII="), c => c.charCodeAt(0))); console.log("files seeded")')
        expect(page.locator('.tool-output').last).to_contain_text('files seeded')
        expect(page.locator('.tool-output').last).to_contain_text('[exit_code: 0]')
        expect(field).to_be_enabled()

        page.route('https://esm.sh/jszip@3.10.1?bundle', lambda route: route.fulfill(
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

        command('/plugin load environment-files')
        toggle = page.locator('.environment-files-toggle')
        expect(toggle).to_be_visible()
        expect(toggle).to_have_count(1)
        command('/plugin load ' + handler_url, wait_for_reload=True)
        toggle.click()
        view = page.locator('[data-files-view]')
        expect(view).to_be_visible()
        expect(page.locator('#transcript')).to_be_hidden()
        expect(page.locator('.composer-dock')).to_be_hidden()
        listing = view.locator('[data-files-list]')
        expect(view.locator('[data-files-status]')).to_contain_text('1 个文件夹')
        listing.locator('.environment-files-entry-main').filter(has_text='docs').click()
        expect(view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')
        expect(view.locator('[data-files-status]')).to_contain_text('3 个文件')
        expect(listing.get_by_role('button', name='..', exact=True)).to_have_count(0)
        view.locator('[data-files-show-hidden]').click()
        expect(listing.get_by_role('button', name='..', exact=True)).to_be_visible()
        expect(listing).to_contain_text('README.md')
        listing.locator('.environment-files-entry-main').filter(has_text='README.md').dispatch_event('click', timeout=2000)
        preview = view.locator('[data-preview-body]')
        expect(view.locator('[data-files-status]')).to_contain_text('已打开 README.md')
        expect(preview).to_contain_text('Workspace docs')
        view.locator('[data-preview-edit]').click()
        editor = view.get_by_role('textbox', name='编辑 README.md')
        expect(editor).to_be_visible()
        expect(view.locator('[data-preview-save]')).to_be_visible()
        editor.fill('# Workspace docs\nchanged text')
        view.locator('[data-preview-save]').click()
        expect(view.locator('[data-files-status]')).to_contain_text('已保存 README.md')
        view.locator('[data-preview-close]').click()
        listing.locator('.environment-files-entry-main').filter(has_text='README.md').click()
        expect(preview).to_contain_text('changed text')
        view.locator('[data-preview-close]').click()
        listing.locator('.environment-files-entry-main').filter(has_text='sample.box').click()
        expect(view.locator('.box-preview')).to_be_visible()
        assert page.evaluate('window.filePreviewExecuted !== true')
        assert not view.locator('.box-preview').get_attribute('onclick')
        view.locator('[data-preview-edit]').click()
        box_editor = view.get_by_role('textbox', name='编辑 sample.box')
        expect(box_editor).to_be_visible()
        box_editor.fill('edited box')
        view.locator('[data-preview-save]').click()
        expect(view.locator('[data-preview-mode]')).to_contain_text('已保存')
        expect(box_editor).to_have_value('edited box')
        view.locator('[data-preview-close]').click()
        listing.locator('.environment-files-entry-main').filter(has_text='pixel.png').click()
        expect(preview.locator('img')).to_be_visible()

        view.locator('[data-files-breadcrumbs]').get_by_role('button', name='workspace').click()
        docs = listing.get_by_role('listitem').filter(has_text='docs')
        docs.locator('.environment-files-menu-trigger').hover(force=True)
        expect(docs.locator('.environment-files-menu-items')).to_be_visible()
        docs.get_by_role('button', name='压缩').click()
        operation = page.locator('[data-files-operation]')
        operation.locator('[data-operation-value]').fill('docs.zip')
        operation.locator('button[type=submit]').click()
        zip_entry = listing.get_by_role('listitem').filter(has_text='docs.zip')
        expect(zip_entry).to_be_visible()
        with page.expect_download() as download:
            zip_entry.locator('.environment-files-entry-main').click()
        assert download.value.suggested_filename == 'docs.zip'
        listing.get_by_role('button', name='docs', exact=True).click()
        expect(view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')

        page.evaluate("Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })")
        box_entry = listing.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('.environment-files-menu-trigger').hover(force=True)
        with page.expect_download() as save_download:
            box_entry.get_by_role('button', name='保存', exact=True).click(force=True)
        assert save_download.value.suggested_filename == 'sample.box'
        box_entry = listing.get_by_role('listitem').filter(has_text='sample.box')
        box_entry.locator('.environment-files-menu-trigger').hover(force=True)
        box_entry.get_by_role('button', name='重命名').evaluate('el => el.click()')
        rename_input = listing.get_by_role('textbox', name='重命名 sample.box')
        expect(rename_input).to_be_visible()
        rename_input.fill('renamed.box')
        rename_input.press('Enter')
        renamed = listing.get_by_role('listitem').filter(has_text='renamed.box')
        expect(renamed).to_be_visible()
        renamed.locator('.environment-files-menu-trigger').hover(force=True)
        renamed.get_by_role('button', name='复制').click(force=True)
        expect(operation.locator('[data-operation-value]')).to_have_value('/workspace/docs/renamed.box.copy')
        operation.locator('button[type=submit]').click()
        renamed_copy = listing.get_by_role('listitem').filter(has_text='renamed.box.copy')
        expect(renamed_copy).to_be_visible()
        renamed_copy.locator('.environment-files-menu-trigger').hover(force=True)
        renamed_copy.get_by_role('button', name='移动').evaluate('el => el.click()')
        operation.locator('[data-operation-value]').fill('/workspace/docs/nested/moved.box')
        operation.locator('button[type=submit]').click()
        listing.locator('.environment-files-entry-main').filter(has_text='nested').click()
        moved = listing.get_by_role('listitem').filter(has_text='moved.box')
        expect(moved).to_be_visible()
        moved.locator('.environment-files-menu-trigger').hover(force=True)
        moved.get_by_role('button', name='删除').evaluate('el => el.click()')
        expect(listing).not_to_contain_text('moved.box')
        view.locator('.environment-files-path-spacer').click()
        path_input = view.locator('[data-files-path]')
        expect(path_input).to_have_attribute('contenteditable', 'true')
        path_input.fill('/workspace/docs/nested')
        path_input.press('Enter')
        expect(view.locator('[data-files-breadcrumbs]')).to_contain_text('nested')
        listing.locator('.environment-files-entry-main').filter(has_text='..').click()
        expect(view.locator('[data-files-breadcrumbs]')).to_contain_text('docs')

        toggle.click()
        expect(page.locator('#transcript')).to_be_visible()
        expect(page.locator('.composer-dock')).to_be_visible()
        command('/plugin unload file-preview-test', wait_for_reload=True)
        command('/plugin unload environment-files', wait_for_reload=True)
        expect(toggle).to_have_count(0)
        browser.close()
    print('Environment files browser smoke check passed')


if __name__ == '__main__':
    main()
