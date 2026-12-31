/*
 * Third-party runtime module (loaded from CDN, not modified):
 * - JSZip 3.10.1 — dual-licensed under MIT OR GPL-3.0-or-later; used here under MIT.
 *   Copyright (c) 2009-2016 Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

export const JSZIP_URL = 'https://esm.sh/jszip@3.10.1?bundle';

let modulePromise;
let sourcePromise;

export async function loadJSZip() {
  if (!modulePromise) {
    modulePromise = import(JSZIP_URL).then((module) => module.default || module).catch((error) => {
      modulePromise = null;
      throw error;
    });
  }
  return modulePromise;
}

export async function loadJSZipSource(fetcher = globalThis.fetch) {
  if (!sourcePromise) {
    sourcePromise = (async () => {
      if (typeof fetcher !== 'function') throw new Error('无法加载 JSZip：缺少 fetch');
      const response = await fetcher(JSZIP_URL, { credentials: 'omit', redirect: 'error' });
      if (!response.ok) throw new Error(`无法加载 JSZip：HTTP ${response.status}`);
      return await response.text();
    })().catch((error) => {
      sourcePromise = null;
      throw error;
    });
  }
  return sourcePromise;
}
