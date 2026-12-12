/*!
 * coi-serviceworker.js - Lightweight Cross-Origin Isolation Service Worker
 * Enables SharedArrayBuffer on static hosts (GitHub Pages, local http.server, etc.)
 * by injecting COOP & COEP headers using pure browser Service Worker API.
 */

if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
  });

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') {
      return;
    }

    // Only intercept same-origin navigation/document & local assets;
    // let third-party API calls (LLM/MCP) pass through untouched.
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) {
      return;
    }

    event.respondWith(
      fetch(req)
        .then((response) => {
          if (response.status === 0) return response;

          const headers = new Headers(response.headers);
          headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
          headers.set('Cross-Origin-Opener-Policy', 'same-origin');

          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
        .catch((err) => {
          console.error('[coi-sw] fetch failed:', err);
          throw err;
        })
    );
  });
}
