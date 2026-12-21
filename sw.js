// サービスワーカー：アプリのファイルを端末に保存して、電波がなくても開けるようにする（完済ナビ App\sw.js と同じ作り）。
// ファイルを変えたら VERSION を上げること（上げないと、スマホに古いファイルが残る）。js/app.js の APP_VERSION も一緒に上げる。
// 問題パック・解いた記録は IndexedDB にあるので、ここ（キャッシュ）とは関係ない。
// 同期（設計書 21）・今夜のパック（設計書 26）の Google への通信（ログイン・ドライブ）は、横取りもキャッシュもしない（下の fetch で、ほかのサイトへの通信はそのまま通す）。

const VERSION = '0.18.0';
const CACHE = `study-navi-${VERSION}`;
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/analysis.js',
  './js/app.js',
  './js/backup.js',
  './js/calc.js',
  './js/chart.js',
  './js/csv-import.js',
  './js/dates.js',
  './js/db.js',
  './js/drive.js',
  './js/format.js',
  './js/mock.js',
  './js/mock-sync.js',
  './js/mock-config.js',
  './js/keys.js',
  './js/memo.js',
  './js/mock-exam.js',
  './js/grade.js',
  './js/icons.js',
  './js/pack-sync.js',
  './js/packs.js',
  './js/practice.js',
  './js/q-view.js',
  './js/queue.js',
  './js/result-export.js',
  './js/result-share.js',
  './js/quiz.js',
  './js/settings.js',
  './js/srs.js',
  './js/stats.js',
  './js/sync.js',
  './js/tonight.js',
  './js/tonight-control.js',
  './js/sync-config.js',
  './js/sync-control.js',
  './js/sync-run.js',
  './js/theme-boot.js',
  './js/tools-panel.js',
  './js/today.js',
  './js/ui.js',
  './js/views/mock.js',
  './js/views/questions.js',
  './js/views/settings.js',
  './js/views/stats.js',
  './js/views/today.js',
  './samples/sample-pack.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('study-navi-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Google（同期）など、ほかのサイトへの通信には触らない（キャッシュしない）

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        return await fetch(req);
      } catch (err) {
        if (req.mode === 'navigate') {
          const index = await cache.match('./index.html');
          if (index) return index;
        }
        throw err;
      }
    })(),
  );
});
