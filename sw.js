/* 每日情报站 v2 — service worker
 * 外壳（HTML/图标/manifest）：cache-first + 后台再验证
 * data.json：network-first（cache: 'no-store'），离线回退上次缓存
 * 部署在子路径 /daily-intel/ 下，所有路径均为相对路径。
 */
const CACHE_VERSION = 'di-v2-1';
const CACHE_PREFIX = 'di-v2-';
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png'
];
const OFFLINE_JSON = JSON.stringify({ error: 'offline', items: [], meta: { sources: [] } });

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function offlineResponse() {
  return new Response(OFFLINE_JSON, {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

// data.json：先网络（绕过 HTTP 缓存），成功写缓存；失败退回缓存，再失败返回 503 JSON
function networkFirstData(event, cache) {
  return fetch(event.request, { cache: 'no-store' })
    .then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        cache.put(event.request, copy).catch(() => {});
      }
      return response;
    })
    .catch(() => cache.match(event.request).then((cached) => cached || offlineResponse()));
}

// 外壳：缓存优先，后台再验证更新缓存；缓存缺失时走网络；导航请求最后回退到缓存的外壳
function cacheFirstShell(event, cache) {
  return cache.match(event.request, { ignoreSearch: true }).then((cached) => {
    const network = fetch(event.request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          cache.put(event.request, copy).catch(() => {});
        }
        return response;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(network.catch(() => {}));
      return cached;
    }
    return network.then((response) => {
      if (response) return response;
      if (event.request.mode === 'navigate') {
        return cache.match('./index.html').then((shell) => shell || offlineResponse());
      }
      return offlineResponse();
    });
  });
}

function isDataRequest(url) {
  return url.pathname.endsWith('/data.json') || url.pathname.endsWith('/data.json/');
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 只处理同源请求
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_VERSION).then((cache) => {
      if (isDataRequest(url)) {
        return networkFirstData(event, cache);
      }
      return cacheFirstShell(event, cache);
    })
  );
});
