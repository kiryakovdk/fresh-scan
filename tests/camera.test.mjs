import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const schedule=globalThis.setTimeout;globalThis.setTimeout=(...args)=>globalThis.lastTimer=schedule(...args)
const events={}, elements={}
const mock=()=>({setAttribute(){},classList:{toggle(){}},getContext(){return {drawImage(){},setTransform(){},clearRect(){},getImageData(){return {data:new Uint8ClampedArray(4*320*320)}}}},clientWidth:380,clientHeight:490,videoWidth:1280,videoHeight:720,readyState:4,play:async()=>{}})
for (let match of readFileSync('index.html','utf8').matchAll(/id="([^"]+)"/g))elements[match[1]]=mock()
globalThis.document={getElementById:id=>elements[id],addEventListener:(id,cb)=>events[id]=cb,createElement:mock}
globalThis.window=globalThis
globalThis.addEventListener=(id,cb)=>events[id]=cb
globalThis.Image=class {naturalWidth=640; naturalHeight=480}
globalThis.ResizeObserver=class{observe(){}}
globalThis.Worker=class{postMessage(m){if(m.init)this.onmessage({data:{ready:true}})}}
globalThis.requestAnimationFrame=()=>{}
let stopped=0
const track={stop(){stopped++}}
navigator.mediaDevices={getUserMedia:async args=>{
  assert.equal(args.audio,false);assert.equal(args.video.facingMode.ideal,'environment')
  return {getTracks:()=>[track],getVideoTracks:()=>[track]}
}}
const {go,goText,camera}=elements
await import('../app.js')
const tick=()=>new Promise(r=>setImmediate(r))
go.onclick();await tick()
assert.equal(goText.textContent,'Стоп-кадр')
go.onclick()
assert.equal(stopped,1)
assert.equal(goText.textContent,'Продолжить')
go.onclick();await tick()
document.hidden=true
events.visibilitychange()
assert.equal(stopped,2)
assert.equal(camera.srcObject,null)
document.hidden=false
navigator.mediaDevices.getUserMedia=async()=>{throw {name:'NotAllowedError'}}
go.onclick();await tick()
assert.match(elements.toast.textContent,/Нет доступа/)
assert.equal(go.disabled,false)
console.log('OK camera start, freeze, resume, hidden, access denied')
clearTimeout(globalThis.lastTimer)
