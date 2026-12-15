// ==========================================
// 서비스 워커 (Service Worker) - 오프라인 캐시 및 웹 푸시 지원
// ==========================================

const CACHE_NAME = 'universal-praise-sticker-v1';
const PRECACHE_ASSETS = [
    './',
    './index.html',
    './style.css',
    './app.js',
    './manifest.json',
    './vendor/supabase.js',
    './vendor/fonts/local-fonts.css',
    './vendor/fonts/material-icons.woff2',
    './assets/icons/icon-192.png',
    './assets/icons/icon-512.png',
    './assets/icons/ic-stat-sticker-96.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS).catch(() => {}))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME && key.startsWith('universal-praise-sticker-'))
                    .map((key) => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('push', (event) => {
    const title = '새로운 스티커가 붙었습니다.';
    const body = '새로운 스티커가 붙었습니다.';
    event.waitUntil(
        self.registration.showNotification(title, {
            body,
            icon: './assets/icons/icon-192.png',
            badge: './assets/icons/ic-stat-sticker-96.png',
            vibrate: [200, 100, 200, 100, 200],
            tag: 'praise-sticker-notification',
            renotify: true,
            data: { url: self.registration.scope }
        })
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
            for (const client of clientList) {
                if ('focus' in client) return client.focus();
            }
            if (self.clients.openWindow) return self.clients.openWindow('./index.html');
        })
    );
});
