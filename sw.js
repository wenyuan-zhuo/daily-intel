/* 每日情报站 service worker — 离线应用外壳 */
'use strict';

const CACHE_NAME = 'di-shell-v1';

// 相对外壳清单（不带前导 /），安装时用 scope 解析成绝对 URL，适配子路径部署。
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
];

const absURL = (p) => new URL(p, self.registration.scope).href;
const INDEX_URL = absURL('index.html');

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // 用 Promise.allSettled 式容错：单个资源缺失不阻塞其余外壳入缓存
      Promise.all(
        SHELL.map((p) => {
          const url = absURL(p);
          return fetch(new Request(url, { cache: 'reload' }))
            .then((res) => {
              if (res && res.ok) return cache.put(url, res);
            })
            .catch(() => {});
        })
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

const isCacheable = (req, url) => {
  if (req.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false; // 只处理同源
  if (!/^https?:$/.test(url.protocol)) return false;
  return true;
};

self.addEventListener('fetch', (event) => {
  const req = event.request;
  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }
  if (!isCacheable(req, url)) return; // POST / 跨域 / 非 http 直接放行，不拦截

  // 导航请求：network-first，失败回退缓存的 index.html（离线可打开）
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches
            .match(req)
            .then((hit) => hit || caches.match(INDEX_URL) || caches.match(absURL('./')))
        )
    );
    return;
  }

  // 静态资源：cache-first，命中回填网络结果
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => hit);
    })
  );
});
