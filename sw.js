const prefix='fresh-scan-cache-'
const name=prefix+'0.1.2'
const shell=['./','./index.html','./app.js','./analysis.js','./vision.js','./worker.js','./render.js','./style.css',
 './manifest.webmanifest','./example.jpg','./icon.svg','./icon-512.png','./touch.png',
 './vendor/ort.wasm.min.mjs','./vendor/ort-wasm-simd-threaded.mjs','./vendor/ort-wasm.bin',
 './models/segment.bin','./models/classify.bin']
const urls=new Set(shell.map(s=>new URL(s,self.location.href).href))
self.addEventListener('install',event=>{
 event.waitUntil(caches.open(name).then(cache=>cache.addAll(shell.map(s=>new Request(s,{cache:/^\.\/(vendor|models)\//.test(s)?'default':'reload'})))).then(()=>self.skipWaiting()))
})
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  const keys=await caches.keys()
  await Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==name).map(k=>caches.delete(k)))
  await self.clients.claim()
 })())
})
self.addEventListener('fetch',event=>{
 const req=event.request
 if(req.method!=='GET')return
 const url=new URL(req.url)
 if(req.mode==='navigate')url.search=''
 if(!urls.has(url.href))return
 event.respondWith(caches.open(name).then(cache=>cache.match(url.href)).then(r=>r||fetch(req)))
})
