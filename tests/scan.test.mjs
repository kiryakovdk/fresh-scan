import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {execFileSync} from 'node:child_process'
import {Tracker,rate,measure,hsv} from '../analysis.js'
import {initialize,analyze} from '../vision.js'

test('dark area reduces visual score, neutral surfaces are rejected',()=>{
  const red=Array(100).fill(hsv(222,32,25))
  const control=rate(measure(red),0)
  assert.ok(control.score>85)
  const spotted=rate(measure(red.fill(hsv(42,25,19),0,18)),0)
  assert.equal(spotted.dark,18)
  assert.ok(control.score>spotted.score)
  assert.equal(measure(Array(80).fill(hsv(32,32,32))),null)
})
test('track fruit across adjacent frames, reset a missing selection',()=>{
  const t=new Tracker()
  const o={x:.2,y:.2,w:.17,h:.22,score:80,kind:0}
  const id=t.update([{...o}])
  assert.equal(t.update([{...o,x:.22}]),id)
  assert.equal(t.update([]),undefined)
  assert.notEqual(t.update([{...o}]),id)
})
test('prefer complete fruit of the main type',()=>{
  const t=new Tracker()
  const base={x:.1,y:.1,w:.2,h:.3,kind:0}
  const data=[{...base,score:93,edge:true},{...base,x:.44,score:90},{...base,x:.7,kind:3,score:99}]
  assert.equal(t.update(data),data[1].id)
})
test('run shipped networks on blank frame, market photo and manual override',async()=>{
  const models=await initialize(['vendor/ort-wasm','models/segment','models/classify'].map(f=>new Uint8Array(gunzipSync(readFileSync(f+'.bin')))))
  const w=288,h=352,blank=new Uint8Array(w*h*4)
  assert.deepEqual(await analyze(models,{w,h,rgba:blank}),[])
  const rgba=execFileSync('convert',['example.jpg','-gravity','center','-crop','1080x1330+0+0','+repage','-resize',w+'x'+h+'!','-depth','8','RGBA:-'])
  for(const manual of [-1,0]){
    const r=await analyze(models,{w,h,rgba,manual,live:true})
    assert.ok(r.filter(o=>o.kind===0).length>=5)
    assert.ok(r.every(o=>o.points.length>10&&o.score>=0&&o.score<=100))
    if(manual===0)assert.ok(r.every(o=>o.kind===0))
  }
})
