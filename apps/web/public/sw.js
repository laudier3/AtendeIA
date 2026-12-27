/* SmartAtende — service worker do PWA (offline básico e honesto).
 * - Assets estáticos (/_next/static, /icons, manifest): cache-first com
 *   preenchimento em segundo plano.
 * - Navegações: rede primeiro; SEM rede, responde com uma página de aviso
 *   simples (não guardamos HTML de páginas logadas — nada de dado velho
 *   servido offline).
 * - Nada de push aqui: notificações web ficam para uma etapa futura.
 */
const CACHE_NAME = 'smartatende-shell-v1';
const PRECACHE = [
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const OFFLINE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sem internet — SmartAtende</title>
<style>
  body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center; font-family: system-ui, sans-serif; background: #f4f4f1; color: #17181c; }
  .box { max-width: 22rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { font-size: 0.9rem; color: #55575e; margin: 0 0 1.25rem; }
  button { font-size: 0.9rem; padding: 0.7rem 1.4rem; border: 0; border-radius: 0.6rem; background: #25D366; color: #06240f; font-weight: 600; cursor: pointer; }
</style>
</head>
<body>
  <main class="box">
    <h1>Você está sem internet</h1>
    <p>Reconecte-se e toque em tentar de novo. Seus dados continuam salvos com segurança.</p>
    <button onclick="location.reload()">Tentar de novo</button>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navegação: rede primeiro; offline → página de aviso.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      ),
    );
    return;
  }

  // Assets estáticos: cache-first com preenchimento.
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined);
          }
          return response;
        });
      }),
    );
  }
});
