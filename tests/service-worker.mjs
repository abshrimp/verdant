// Service worker: a host that redirects index.html must not break page loads.
// Browsers reject a redirected response for a navigation ("Response served by
// service worker has redirections"), so the worker stores and serves plain copies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const BASE = 'https://example.test/verdant/';
const source = fs
  .readFileSync('public/sw.js', 'utf8')
  .replace("const VERSION = 'dev';", "const VERSION = 'test';")
  .replace('const PRECACHE = [];', 'const PRECACHE = ["index.html","assets/main.js"];');

function redirected(body) {
  // Like a fetch() that followed a 301/308: final URL, redirected flag set.
  const r = new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  Object.defineProperty(r, 'redirected', { value: true });
  return r;
}
const stored = new Map(),
  cache = {
    put: async (href, res) => stored.set(href, res),
    match: async req => {
      const r = stored.get(typeof req === 'string' ? req : req.url);
      return r?.clone();
    }
  };
const handlers = {},
  fetched = [];
const self = {
  registration: { scope: BASE },
  addEventListener: (n, f) => (handlers[n] = f),
  skipWaiting() {},
  clients: { claim: async () => {} }
};
const context = vm.createContext({
  self,
  URL,
  Response,
  Error,
  Promise,
  Set,
  caches: { open: async () => cache, keys: async () => [], delete: async () => true },
  fetch: async (href, init) => {
    fetched.push([href, init?.cache]);
    return href.endsWith('index.html')
      ? redirected('<!doctype html><title>VERDANT</title>')
      : new Response('js');
  }
});
vm.runInContext(source, context);

let installing;
handlers.install({ waitUntil: p => (installing = p) });
await installing;
assert.deepEqual(
  fetched.map(f => f[1]),
  ['reload', 'reload'],
  'precache bypasses the HTTP cache'
);
assert.equal(stored.get(BASE + 'index.html').redirected, false, 'stored without the redirect flag');

let served;
handlers.fetch({
  request: { url: BASE, method: 'GET', mode: 'navigate', headers: new Headers() },
  respondWith: p => (served = p)
});
const page = await served;
assert.equal(page.redirected, false);
assert.equal(await page.text(), '<!doctype html><title>VERDANT</title>');

// A cache filled by an older worker (redirected copy inside) is cleaned when served.
stored.set(BASE + 'index.html', redirected('<!doctype html><title>old</title>'));
handlers.fetch({
  request: { url: BASE + 'index.html', method: 'GET', mode: 'navigate', headers: new Headers() },
  respondWith: p => (served = p)
});
const old = await served;
assert.equal(old.redirected, false);
assert.equal(await old.text(), '<!doctype html><title>old</title>');
console.log('Service worker: redirected index.html stored and served as a plain response: PASS');
