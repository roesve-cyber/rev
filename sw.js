// Service Worker de la app de cobranza (/cobranza/) y de las notificaciones push de la Bóveda del POS.
// 1) Caché de cobranza: que la app abra al instante aunque haya poca señal en ruta (interfaz desde caché),
//    mientras los datos siempre se piden a Firebase. Los DATOS de la cartera NO se guardan aquí:
//    la propia app los guarda en IndexedDB. Nunca intercepta Firebase/Firestore/Google.
// 2) Push (al final del archivo): el POS registra ESTE archivo para recibir los avisos de la Bóveda.
//    La Cloud Function manda mensajes SOLO DE DATOS (title, body, url, pushId); sin un manejador
//    'push' que los convierta en notificación, llegaban a Firebase como "enviados" y el celular no
//    mostraba nada. Los manejadores no tocan la caché ni los fetch de arriba.

const CACHE_NAME = 'cobranza-shell-v5';

const SHELL_URLS = [
  '/cobranza/',
  '/cobranza/index.html',
  '/cobranza/manifest.json',
  '/cobranza/motor.js',
  '/cobranza/icons/favicon-32.png',
  '/cobranza/icons/apple-touch-180.png',
  '/cobranza/icons/icon-192.png',
  '/cobranza/icons/icon-512.png',
  '/cobranza/icons/maskable-192.png',
  '/cobranza/icons/maskable-512.png',
  '/img/Logo.svg',
  '/js/services/calculator.js',
  '/js/services/cobranza-risk-service.js',
  '/js/services/imagen-whatsapp.js',
  '/js/vendor/html2canvas.min.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore-compat.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.all(SHELL_URLS.map((url) => cache.add(url).catch(() => null))))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const esApiDeGoogle = /(^|\.)googleapis\.com$/.test(url.hostname)
    || /(^|\.)google\.com$/.test(url.hostname)
    || /firebaseio\.com$/.test(url.hostname)
    || /firebaseinstallations\.googleapis\.com$/.test(url.hostname);
  if (esApiDeGoogle) return;

  const esArchivoDelCascaron = SHELL_URLS.includes(req.url) || SHELL_URLS.includes(url.pathname);
  if (!esArchivoDelCascaron) return;

  // La app y su motor de cálculo cambian seguido: red primero (cada cambio se ve a la primera);
  // sin conexión se usa la copia guardada.
  const redPrimero = url.pathname === '/cobranza/' || url.pathname === '/cobranza/index.html' || url.pathname === '/cobranza/motor.js' || url.pathname === '/js/services/cobranza-risk-service.js';
  if (redPrimero) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) { const copia = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copia)).catch(() => {}); }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // El resto (íconos, SDK de Firebase, vendors) cambia poco: caché primero y se actualiza en segundo plano.
  event.respondWith(
    caches.match(req).then((cached) => {
      const actualizar = fetch(req).then((res) => {
        if (res && res.ok) { const copia = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copia)).catch(() => {}); }
        return res;
      }).catch(() => cached);
      return cached || actualizar;
    })
  );
});

// ===================== PUSH: Bóveda de autorizaciones =====================
function _urlMismoOrigen(u) {
  const defecto = new URL('/?view=autorizaciones', self.location.origin).href;
  try {
    const abs = new URL(String(u || ''), self.location.origin);
    return abs.origin === self.location.origin ? abs.href : defecto;
  } catch (e) { return defecto; }
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    try { payload = { data: { body: event.data.text() } }; } catch (e2) { payload = {}; }
  }
  // Mensaje de solo datos: { data: { title, body, url, pushId } }. Si algún día trae "notification", también se usa.
  const d = Object.assign({}, payload.notification || {}, payload.data || {});
  // Siempre se muestra algo: el navegador exige que cada push produzca una notificación visible.
  event.waitUntil(self.registration.showNotification(d.title || 'Boveda de autorizaciones', {
    body: d.body || 'Tienes un pendiente por revisar.',
    icon: '/img/icon-192.png',
    badge: '/img/badge-96.png',
    // Aviso "fuerte": se queda en pantalla, vibra y un tag distinto por aviso evita que uno nuevo
    // reemplace en silencio al anterior (igual que la prueba local de push-autorizaciones.js).
    tag: 'boveda-' + (d.pushId || Date.now()),
    renotify: true,
    requireInteraction: true,
    vibrate: [400, 150, 400, 150, 800],
    timestamp: Date.now(),
    actions: [{ action: 'abrir', title: 'Abrir Bóveda' }],
    data: { url: _urlMismoOrigen(d.url) }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = _urlMismoOrigen(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const ventanas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const v of ventanas) {
      let mismoOrigen = false;
      try { mismoOrigen = new URL(v.url).origin === self.location.origin; } catch (e) {}
      if (!mismoOrigen) continue;
      try { await v.focus(); } catch (e) {}
      if (v.url !== url && 'navigate' in v) { try { await v.navigate(url); } catch (e) {} }
      return;
    }
    await self.clients.openWindow(url);
  })());
});
