// Offline support.
//
// The rule: try the network first for the app's own files, so new content pushed to the repository
// shows up the next time the app opens; if the network fails or is too slow (a train between stations),
// answer from the copy saved here. Every file is saved here on install, so the app opens with no signal
// at all after the first visit.
//
// VERSION is rewritten by tools/stamp.js; do not edit it by hand.
// A changed VERSION makes the phone install this worker again, which refreshes the saved copies and
// deletes the old ones, so there is never a need to clear caches by hand.

const VERSION = '20261223-075545';
// Other apps share this address, so only caches starting with 'fc-' are ever touched. The cards are saved
// by app.js in a cache called 'fcdata', which this file must leave alone.
const CACHE = 'fc-' + VERSION;
const PRECACHE = ['./', 'index.html', 'app.css', 'ui.js', 'app.js', 'manifest.webmanifest', 'icon.png', 'icon-192.png', 'apple-touch-icon.png'];

// How long to wait for the network before answering from the saved copy. Long enough for a normal
// connection, short enough that weak signal never leaves a blank screen.
const TIMEOUT_MS = 3500;

self.addEventListener('install', (event) => {
  // Each file is saved on its own (not addAll), so one missing file can never stop the whole install.
  // cache: 'reload' skips the browser's own cache so the new version stores the new files.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) =>
        Promise.all(
          PRECACHE.map((url) =>
            fetch(new Request(url, { cache: 'reload' }))
              .then((res) => (res.ok ? c.put(url, res) : null))
              .catch(() => null),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  // Delete copies saved by older versions, then take charge of open pages straight away.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fc-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The saved copy is stored under the address without its ?v= part, so one entry per file is kept
// whichever version number the page asked for.
function keyFor(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href;
}

function fromCache(req) {
  const key = keyFor(req.url);
  return caches.open(CACHE).then((c) =>
    c.match(key).then((hit) => {
      if (hit) return hit;
      // A navigation to any page of the app falls back to the saved index.html.
      if (req.mode === 'navigate') return c.match(new URL('index.html', self.registration.scope).href);
      return undefined;
    }),
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only this app's own files. Calls to GitHub and the chat go straight to the network.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (!settled && res) {
          settled = true;
          resolve(res);
        }
      };

      // 'no-cache' makes the browser ask the server whether the file changed instead of trusting its
      // own short-term cache, so an update is never half applied.
      const network = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(keyFor(req.url), copy));
        }
        return res;
      });

      // Slow network: answer from the saved copy after TIMEOUT_MS (the download carries on and refreshes
      // the copy for next time).
      const timer = setTimeout(() => fromCache(req).then(finish), TIMEOUT_MS);

      network
        .then((res) => {
          clearTimeout(timer);
          // A server error with a saved copy available: prefer the copy.
          if (!res.ok) return fromCache(req).then((hit) => finish(hit || res));
          finish(res);
        })
        .catch(() => {
          clearTimeout(timer);
          return fromCache(req).then((hit) => {
            if (hit) finish(hit);
            else if (!settled) {
              settled = true;
              resolve(new Response('Offline and this file was never saved.', { status: 503, headers: { 'Content-Type': 'text/plain' } }));
            }
          });
        });
    }),
  );
});
