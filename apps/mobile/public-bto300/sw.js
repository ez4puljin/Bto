// «Оргил»'s service worker (ADR-0397): the page opens when the store's server is off. It keeps this
// build's own files (the list is written in by scripts/web-export.mjs) and the product pictures the
// page has shown. Every other call, the api's above all, goes to the server untouched.
const worker = globalThis;
const { caches } = worker;

const BUILD = '__BUILD__';
const FILES = ['__FILES__'];

const SHELL = `orgil-shell-${BUILD}`;
const PICTURES = 'orgil-pictures';
const MAX_PICTURES = 6000;
const PAGE = new URL('./', worker.registration.scope).href;
/** A page the server does not send within this time opens from the browser. */
const PAGE_WAIT_MS = 5000;

worker.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) =>
        cache.addAll([
          new Request(PAGE, { cache: 'reload' }),
          ...FILES.map((file) => new URL(file, PAGE).href),
        ]),
      )
      .then(() => worker.skipWaiting()),
  );
});

async function tidy() {
  for (const name of await caches.keys()) {
    if (name.startsWith('orgil-shell-') && name !== SHELL) await caches.delete(name);
  }
  const pictures = await caches.open(PICTURES);
  const kept = await pictures.keys();
  await Promise.all(
    kept.slice(0, Math.max(0, kept.length - MAX_PICTURES)).map((one) => pictures.delete(one)),
  );
}

worker.addEventListener('activate', (event) => {
  event.waitUntil(tidy().then(() => worker.clients.claim()));
});

/** The server's page; the kept one when it does not answer, or only the tunnel before it does. */
async function page(request) {
  const kept = await (await caches.open(SHELL)).match(PAGE);
  if (!kept) return fetch(request);
  const wait = new Promise((resolve) => setTimeout(() => resolve(null), PAGE_WAIT_MS));
  const answer = await Promise.race([fetch(request).catch(() => null), wait]);
  return answer && answer.status < 500 ? answer : kept;
}

async function file(request) {
  return (await (await caches.open(SHELL)).match(request.url)) ?? fetch(request);
}

async function picture(event) {
  const cache = await caches.open(PICTURES);
  const kept = await cache.match(event.request.url);
  if (kept) return kept;
  const answer = await fetch(event.request);
  if (answer.status === 200 && answer.type === 'basic') {
    const copy = answer.clone();
    event.waitUntil(cache.put(event.request.url, copy).catch(() => undefined));
  }
  return answer;
}

worker.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== worker.location.origin) return;
  if (request.mode === 'navigate') {
    if (url.href.startsWith(PAGE)) event.respondWith(page(request));
  } else if (url.href.startsWith(PAGE)) {
    event.respondWith(file(request));
  } else if (url.pathname.startsWith('/api/v1/files/public/') && !request.headers.has('range')) {
    event.respondWith(picture(event));
  }
});
