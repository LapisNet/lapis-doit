"""Browser smoke test for the topbar tool-group arrows and their settings."""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    handler = functools.partial(Handler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page(viewport={'width': 1600, 'height': 900})
        page.add_init_script("try { localStorage.setItem('lapis-doit_notice_seen_v1', '1') } catch {}")
        page.set_default_timeout(10000)
        page.emulate_media(reduced_motion='reduce')
        page.on('dialog', lambda dialog: dialog.accept())
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))

        page.goto(base)
        expect(page.locator('#prompt-input')).to_be_enabled()
        expect(page.locator('[data-files-toggle]')).to_be_visible()
        expect(page.locator('[data-fp-toggle]')).to_be_visible()

        left = page.locator('[data-toolbar-left]')
        right = page.locator('[data-toolbar-right]')
        window = page.locator('[data-toolbar-window]')

        def visible_names():
            return page.evaluate('''() => {
                const w = document.querySelector('[data-toolbar-window]');
                const box = w.getBoundingClientRect();
                return [...w.querySelectorAll('[data-slot="header"] > *')].filter((el) => {
                    const r = el.getBoundingClientRect();
                    return r.left >= box.left - 0.05 && r.right <= box.right + 0.05;
                }).map((el) => el.textContent.trim());
            }''')

        def set_toolbar_settings(visible, threshold):
            page.locator('#btn-settings').click()
            expect(page.locator('#cfg-topbar-visible')).to_be_visible()
            page.locator('#cfg-topbar-visible').fill(str(visible))
            page.locator('#cfg-topbar-threshold').fill(str(threshold))
            page.locator('#settings-form button[type=submit]').click()
            expect(page.locator('#settings-dialog')).to_be_hidden()

        # Two header buttons: at or below the default threshold of three, so no arrows and everything is shown.
        expect(left).to_be_hidden()
        expect(right).to_be_hidden()
        assert page.locator('[data-toolbar-window]').evaluate("el => getComputedStyle(el).maxWidth") == 'none'
        assert len(visible_names()) == 2

        field = page.locator('#prompt-input')
        field.fill('/plugin load terminal')
        field.press('Enter')
        expect(page.locator('[data-terminal-open]')).to_be_visible()

        slot = window.locator('[data-slot="header"]')
        names = slot.locator(':scope > *').evaluate_all(
            'els => els.map(el => el.getAttribute("data-files-toggle") !== null ? "files" : el.hasAttribute("data-fp-toggle") ? "preview" : el.hasAttribute("data-terminal-open") ? "terminal" : el.tagName)')
        assert names == ['files', 'preview', 'terminal'], names

        # Three header buttons: still no arrows, and all three are visible without scrolling.
        expect(left).to_be_hidden()
        expect(right).to_be_hidden()
        assert len(visible_names()) == 3, visible_names()
        assert page.evaluate("(() => { const w = document.querySelector('[data-toolbar-window]'); return w.scrollWidth <= w.clientWidth; })()")

        # Exactly three buttons with a threshold of two: navigate all the way to the last button (终端).
        # The right edge must remain fully visible even when scrollLeft clamps at the end.
        set_toolbar_settings(1, 2)
        expect(left).to_be_visible()
        expect(right).to_be_visible()
        expect(left).to_be_disabled()
        assert len(visible_names()) == 1, visible_names()
        right.click()
        page.wait_for_function("document.querySelector('[data-toolbar-window]').scrollLeft > 1")
        assert len(visible_names()) == 1, visible_names()
        right.click()
        page.wait_for_function("document.querySelector('[data-toolbar-right]').disabled === true")
        assert len(visible_names()) == 1, visible_names()
        assert '终端' in visible_names()[0], visible_names()
        left.click()
        left.click()
        page.wait_for_function("document.querySelector('[data-toolbar-window]').scrollLeft <= 1")
        expect(left).to_be_disabled()
        set_toolbar_settings(1, 3)
        expect(left).to_be_hidden()
        expect(right).to_be_hidden()

        # Simulate more header buttons being added. Above the threshold, the arrows appear and show one button by default.
        page.evaluate('''() => {
            const slot = document.querySelector('[data-toolbar-window] [data-slot="header"]');
            const originals = [...slot.children];
            for (let round = 0; round < 5; round++) {
                for (const item of originals) {
                    const clone = item.cloneNode(true);
                    clone.disabled = true;
                    slot.append(clone);
                }
            }
        }''')
        page.wait_for_function("(() => { const w = document.querySelector('[data-toolbar-window]'); return w.scrollWidth > w.clientWidth; })()")
        expect(left).to_be_visible()
        expect(right).to_be_visible()
        expect(left).to_be_disabled()
        expect(right).to_be_enabled()
        assert len(visible_names()) == 1, visible_names()

        # The arrows use the same icon-button styling as the panel buttons and sit on either side of the window.
        page.wait_for_timeout(300)  # let the theme's color transition settle
        styles = page.evaluate('''() => {
            const pick = (el) => {
                const s = getComputedStyle(el);
                return { height: s.height, borderTopColor: s.borderTopColor, borderTopWidth: s.borderTopWidth,
                         backgroundColor: s.backgroundColor, color: s.color, borderRadius: s.borderRadius };
            };
            return {
                arrow: pick(document.querySelector('[data-toolbar-left]')),
                file: pick(document.querySelector('[data-files-toggle]')),
            };
        }''')
        assert styles['arrow'] == styles['file'], styles
        assert left.inner_text().strip() == '' and right.inner_text().strip() == ''
        assert left.locator('svg').count() == 1 and right.locator('svg').count() == 1
        assert 'icon-btn' in (left.get_attribute('class') or '')
        assert 'icon-btn' in (right.get_attribute('class') or '')

        boxes = page.evaluate('''() => {
            const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.right]; };
            const slot = document.querySelector('[data-toolbar-window] [data-slot="header"]');
            return {
                left: box(document.querySelector('[data-toolbar-left]')),
                window: box(document.querySelector('[data-toolbar-window]')),
                items: [...slot.children].map(box),
                right: box(document.querySelector('[data-toolbar-right]')),
            };
        }''')
        assert boxes['left'][1] <= boxes['window'][0] <= boxes['items'][0][0], boxes
        assert boxes['window'][1] <= boxes['right'][0], boxes

        # Toggling a label while the clicked button is in its :active scale must not leave a stale max-width
        # that clips a few pixels off the button's right edge.
        files_button = page.locator('[data-files-toggle]').first

        def visible_item_right_gap():
            return page.evaluate('''() => {
                const w = document.querySelector('[data-toolbar-window]');
                const box = w.getBoundingClientRect();
                const item = [...w.querySelectorAll('[data-slot="header"] > *')].find((el) => {
                    const r = el.getBoundingClientRect();
                    return r.left >= box.left - 1 && r.right > box.left;
                });
                return { right: item.getBoundingClientRect().right, windowRight: box.right, text: item.textContent.trim() };
            }''')

        page.wait_for_timeout(300)
        files_button.click(delay=200)
        expect(files_button).to_contain_text('返回聊天')
        page.wait_for_timeout(250)
        gap = visible_item_right_gap()
        assert gap['windowRight'] - gap['right'] >= -0.5, gap
        files_button.click(delay=200)
        expect(files_button).to_contain_text('文件')
        page.wait_for_timeout(250)
        gap = visible_item_right_gap()
        assert gap['windowRight'] - gap['right'] >= -0.5, gap

        right.click()
        page.wait_for_function("document.querySelector('[data-toolbar-window]').scrollLeft > 1")
        expect(left).to_be_enabled()
        assert len(visible_names()) == 1, visible_names()

        # Settings expose both numbers. First set two visible buttons with a threshold of four.
        page.locator('#btn-settings').click()
        expect(page.locator('#cfg-topbar-visible')).to_have_value('1')
        expect(page.locator('#cfg-topbar-threshold')).to_have_value('3')
        page.locator('#settings-form button[type=submit]').click()
        expect(page.locator('#settings-dialog')).to_be_hidden()
        set_toolbar_settings(2, 4)
        page.wait_for_function("(() => { const w = document.querySelector('[data-toolbar-window]'); const box = w.getBoundingClientRect(); return [...w.querySelectorAll('[data-slot=\"header\"] > *')].filter((el) => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }).length === 2; })()")
        expect(left).to_be_visible()
        expect(right).to_be_visible()

        # Raising the threshold above the button count hides the arrows and expands the whole group again.
        set_toolbar_settings(2, 20)
        expect(left).to_be_hidden()
        expect(right).to_be_hidden()
        assert page.locator('[data-toolbar-window]').evaluate("el => getComputedStyle(el).maxWidth") == 'none'
        assert len(visible_names()) == 18, len(visible_names())

        # Clicking the arrow repeatedly reaches the end, then disables the right arrow.
        set_toolbar_settings(1, 3)
        expect(left).to_be_visible()
        expect(right).to_be_visible()
        for _ in range(40):
            if right.is_disabled():
                break
            right.click()
            page.wait_for_timeout(30)
        expect(right).to_be_disabled()
        expect(left).to_be_enabled()
        assert len(visible_names()) == 1, visible_names()

        assert not errors, errors
        browser.close()
        server.shutdown()
    print('Topbar tools smoke check passed')


if __name__ == '__main__':
    main()
