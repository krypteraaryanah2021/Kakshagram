const CACHE_NAME = 'kakshagram-v36';

const SHARE_DB_NAME = 'kakshagram-share-db';
const SHARE_STORE_NAME = 'pending_shares';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './css/sanskrit_gates.css',
  './css/desktop_web.css',
  './css/v2_theme.css',
  './js/config.js',
  './js/auth.js',
  './js/feed.js',
  './js/inbox.js',
  './js/inbox_v2_helpers.js',
  './js/admin.js',
  './js/attendance.js',
  './js/share.js',
  './js/sanskrit_gates.js',
  './js/profile_3tab_notices.js',
  './js/app_ux_helpers.js',
  './js/v2_features.js',
  './js/cr_ai.js',
  './assets/icon-512.png'
];

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function savePendingSharePayload(payload) {
  const db = await openShareDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
    tx.objectStore(SHARE_STORE_NAME).put(payload);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function handleShareTargetPost(request) {
  try {
    const formData = await request.formData();
    const title = String(formData.get('title') || '').trim();
    const text = String(formData.get('text') || '').trim();
    const sharedUrl = String(formData.get('url') || '').trim();
    const rawFiles = formData.getAll('shared_files');

    const serializedFiles = [];
    for (const entry of rawFiles) {
      if (entry && typeof entry === 'object' && typeof entry.size === 'number' && entry.size > 0) {
        serializedFiles.push({
          name: entry.name || 'shared-document',
          type: entry.type || '',
          lastModified: entry.lastModified || Date.now(),
          file: entry
        });
      }
    }

    await savePendingSharePayload({
      id: 'latest',
      title,
      text,
      url: sharedUrl,
      files: serializedFiles,
      receivedAt: Date.now()
    });

    return Response.redirect('./?receiving-file-share=1', 303);
  } catch {
    return Response.redirect('./?receiving-file-share=1&share-error=1', 303);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(APP_SHELL_ASSETS);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (
    request.method === 'POST' &&
    url.origin === self.location.origin &&
    url.searchParams.has('share-target')
  ) {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== 'GET') return;

  // Never intercept Supabase, Google Apps Script, YouTube, or external CDN API calls
  if (url.origin !== self.location.origin) {
    return;
  }

  // Network-first for HTML navigation so GitHub Pages updates propagate quickly,
  // falling back to cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          return networkResponse;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Stale-while-revalidate for static local app shell assets
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});
