// sw.js — deixa o site instalável e abre mais rápido (cache dos arquivos fixos).
const CACHE = 'mineracao-v4';
const FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(()=>{})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // API (Supabase) e outros domínios: sempre rede, sem cache (dados ao vivo).
  // Antes o Supabase caía no cache-first e a página mostrava preços antigos.
  if (url.origin !== self.location.origin) return;
  // dados.json e a página sempre buscam na rede primeiro (preços e layout ao vivo);
  // o cache só vale quando não há internet (antes a página vinha do cache e nunca atualizava)
  if (url.pathname.endsWith('dados.json') || url.pathname.endsWith('index.html') || url.pathname.endsWith('/')) {
    e.respondWith(fetch(e.request).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => {
    const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
    return res;
  }).catch(() => caches.match('./index.html'))));
});
