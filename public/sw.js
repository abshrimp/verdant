/* Production cache entries are injected by tools/pwa-build.mjs. */
const VERSION = 'dev';
const PRECACHE = [];
const BASE = new URL(self.registration.scope);
const PREFIX = 'verdant:' + BASE.pathname + ':';
const CACHE = PREFIX + VERSION;
const urls = new Set(PRECACHE.map(path=>new URL(path,BASE).href));
// Hosts that redirect index.html (to ./, or to add a slash) give a response with
// redirected=true. Browsers refuse such a response for a page load ("Response
// served by service worker has redirections"), so keep a plain copy instead.
const plain=res=>!res||!res.redirected?res:res.blob().then(body=>new Response(body,{status:res.status,statusText:res.statusText,headers:res.headers}));
const store=async(cache,href)=>{const res=await fetch(href,{cache:'reload'});if(!res.ok)throw Error('PWA precache '+href+': '+res.status);await cache.put(href,await plain(res));};
self.addEventListener('install',event=>{if(PRECACHE.length)event.waitUntil(caches.open(CACHE).then(cache=>Promise.all([...urls].map(href=>store(cache,href)))));});
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const name of await caches.keys())if(name.startsWith(PREFIX)&&name!==CACHE)await caches.delete(name);await self.clients.claim();})()));
self.addEventListener('message',event=>{if(event.data==='activate-update')self.skipWaiting();});
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);if(!PRECACHE.length||req.method!=='GET'||url.origin!==BASE.origin||!url.pathname.startsWith(BASE.pathname)||req.headers.has('range'))return;
 if(req.mode==='navigate'&&(url.pathname===BASE.pathname||url.pathname===new URL('index.html',BASE).pathname)){
  event.respondWith(caches.open(CACHE).then(cache=>cache.match(new URL('index.html',BASE).href)).then(plain).then(res=>res||fetch(req)));return;
 }
 if(urls.has(url.href))event.respondWith(caches.open(CACHE).then(cache=>cache.match(req)).then(res=>res||fetch(req)));
});
