import * as ort from './vendor/ort.wasm.min.mjs'
import {bananaColor,clamp,overlap,hsv,measure,identify,rate} from './analysis.js'

export async function initialize([wasm,detector,recognizer]) {
  ort.env.wasm.numThreads=1
  ort.env.wasm.wasmBinary=wasm
  ort.env.logLevel='error'
  const options={executionProviders:['wasm'],graphOptimizationLevel:'all'}
  const segment=await ort.InferenceSession.create(detector,options)
  const classify=await ort.InferenceSession.create(recognizer,options)
  return {segment,classify}
}

function input(image,w,h) {
  const W=Math.ceil(w/32)*32,H=Math.ceil(h/32)*32, plane=W*H
  const left=(W-w)>>1, top=(H-h)>>1, data=new Float32Array(3*plane).fill(114/255)
  for(let y=0;y<h;y++) {
    for(let x=0,i=4*y*w,j=(top+y)*W+left;x<w;x++,i+=4,j++){
      data[j]=image[i]/255
      data[j+plane]=image[i+1]/255
      data[j+2*plane]=image[i+2]/255
    }
  }
  return {images:new ort.Tensor('float32',data,[1,3,H,W]),left,top}
}

function candidates(t,offset,w,h,manual) {
  const a=t.data, n=t.dims[2], proposals=[]
  for(let i=0;i<n;i++){
    let confidence=0
    for(let k=4;k<22;k++) confidence=Math.max(confidence,a[i+k*n])
    const weak=confidence<(manual?.065:.115)
    if(weak && confidence<.024)continue
    const bw=a[i+2*n],bh=a[i+3*n]
    if(Math.min(bw,bh)<Math.min(w,h)*.057 || Math.max(bw/bh,bh/bw)>5.8) continue
    if(weak && (bw*bh<w*h*.035 || Math.min(bw,bh)<Math.min(w,h)*.12))continue
    const x=a[i]-offset.left-bw/2, y=a[i+n]-offset.top-bh/2
    const x1=clamp(x,0,w), y1=clamp(y,0,h)
    const width=clamp(x+bw,0,w)-x1, height=clamp(y+bh,0,h)-y1
    if(width*height<.61*bw*bh || width*height>.94*w*h) continue
    const edge=x1<2||y1<2||x1+width>w-2||y1+height>h-2
    proposals.push({x:x1,y:y1,w:width,h:height,confidence,i,edge,weak})
  }
  proposals.sort((a,b)=>b.confidence-a.confidence)
  const filtered=[]
  for(const o of proposals){
    if(filtered.some(p=>overlap(o,p)>.44)) continue
    o.probs=Array.from({length:18},(_,k)=>a[(k+4)*n+o.i])
    o.coef=Float32Array.from({length:32},(_,k)=>a[(k+22)*n+o.i])
    filtered.push(o)
    if(filtered.length===36) break
  }
  return filtered
}

// Turn mask pixels into closed loops. A diagonal junction can have TWO outgoing
// edges. Consume each edge once so a broken path cannot cut across the fruit.
function trace(bits,stride) {
  const edges=new Map()
  function add(a,b) {
    if(edges.has(a)) edges.get(a).push(b)
    else edges.set(a,[b])
  }
  for(let i=stride;i<bits.length-stride;i++) {
    if(!bits[i]) continue
    if(!bits[i-stride]) add(i,i+1)
    if(!bits[i+1]) add(i+1,i+1+stride)
    if(!bits[i+stride]) add(i+1+stride,i+stride)
    if(!bits[i-1]) add(i+stride,i)
  }
  let best=[]
  while(edges.size) {
    const start=edges.keys().next().value, loop=[]
    let i=start
    do {
      const next=edges.get(i)
      if(!next)break
      loop.push([i%stride,Math.floor(i/stride)])
      const j=next.pop()
      if(!next.length)edges.delete(i)
      i=j
    }while(i!==start)
    if(i===start&&loop.length>best.length)best=loop
  }
  return best
}

// Resolve overlap before measuring colour. Where two masks cover one pixel,
// prefer stronger mask evidence and the interior of the predicted object.
function separate(objects,proto,offset) {
  const pw=proto.dims[3],ph=proto.dims[2],p=proto.data
  const owner=new Int16Array(pw*ph).fill(-1)
  const strength=new Float32Array(pw*ph).fill(-Infinity)
  objects.forEach((o,idx)=>{
    const x0=Math.max(0,Math.round((o.x+offset.left)/4))
    const y0=Math.max(0,Math.round((o.y+offset.top)/4))
    const x1=Math.min(pw,Math.round((o.x+o.w+offset.left)/4))
    const y1=Math.min(ph,Math.round((o.y+o.h+offset.top)/4))
    o.roi={x0,y0,x1,y1}
    const round=!o.edge && !o.weak && o.probs[2]<.15 && Math.max(o.w/o.h,o.h/o.w)<1.7
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
      const r2=((2*x+1-x0-x1)/(x1-x0))**2+((2*y+1-y0-y1)/(y1-y0))**2
      let sum=0
      for(let k=0,j=y*pw+x;k<32;k++,j+=pw*ph)sum+=o.coef[k]*p[j]
      if(round && o.confidence>.25)sum-=Math.max(0,r2-1.05)*7
      if(sum<=0)continue
      const value=Math.min(4,sum)-r2*1.6+o.confidence
      const pos=y*pw+x
      if(o.weak && owner[pos]>=0 && !objects[owner[pos]].weak)continue
      if(value>strength[pos]){
        owner[pos]=idx
        strength[pos]=value
      }
    }
  })
  return {owner,pw}
}

// Retain a single 4-connected component per proposal after a majority filter.
function connected(bits,stride) {
  let best=[]
  for(let start=stride;start<bits.length-stride;start++){
    if(!bits[start])continue
    const queue=[start]
    bits[start]=0
    for(let j=0;j<queue.length;j++){
      const k=queue[j]
      for(const a of [k-1,k+1,k-stride,k+stride]){
        if(bits[a]){bits[a]=0;queue.push(a)}
      }
    }
    if(queue.length>best.length)best=queue
  }
  for(const pos of best)bits[pos]=1
  return best
}

// Use a high percentile of the whole frame for mild exposure compensation.
function sceneLight(rgba){
  const counts=new Uint32Array(256)
  let n=0
  for(let j=0;j<rgba.length;j+=64){
    counts[Math.max(rgba[j],rgba[j+1],rgba[j+2])]++
    n++
  }
  let left=n*.055
  for(let i=255;i>=0;i--)if((left-=counts[i])<=0)return i
  return 235
}

// The axis ratio of a mask is independent of the orientation of the phone.
function elongation(component,stride) {
  let x=0,y=0,xx=0,xy=0,yy=0
  for(const k of component) {
    const u=k%stride,v=Math.floor(k/stride)
    x+=u;y+=v;xx+=u*u;xy+=u*v;yy+=v*v
  }
  const n=component.length
  xx-=x*x/n;xy-=x*y/n;yy-=y*y/n
  const gap=Math.hypot(xx-yy,2*xy)
  return Math.sqrt((xx+yy+gap)/Math.max(1,xx+yy-gap))
}

// Sample the thin rim as well as the middle. A neural mask can omit the
// lighter edge on a dark banana. Extend only into adjacent peel-like colours,
// stop at other masks and never traverse a white plate to reach another fruit.
function peelSamples(o,component,stride,owners,idx,offset,rgba,w,h,light){
  const {x0,y0}=o.roi,{owner,pw}=owners
  const seen=new Set(), samples=[]
  let front=[]
  for(const i of component) {
    const j=(y0+Math.floor(i/stride)-1)*pw+x0+i%stride-1
    seen.add(j);front.push(j)
  }
  const radius=clamp(Math.round(Math.min(o.w,o.h)*.02),1,5)
  for(let step=0;step<=radius;step++){
    const next=[]
    for(const pos of front){
      const x=(pos%pw)*4+2-offset.left,y=Math.floor(pos/pw)*4+2-offset.top
      if(x<1||x+1>=w||y<1||y+1>=h)continue
      const j=4*(y*w+x)
      const [hue,s,v]=hsv(rgba[j],rgba[j+1],rgba[j+2])
      if(step && !(hue>=13 && hue<=65 && s>.37 && v>47))continue
      for(const k of [j-4*w-4,j-4*w+4,j+4*w-4,j+4*w+4]){
        const px=hsv(rgba[k],rgba[k+1],rgba[k+2])
        if(step && (px[1]<.30||px[0]>70))continue
        samples.push(px)
      }
      if(step===radius)continue
      for(const k of [pos-1,pos+1,pos-pw,pos+pw]){
        if(Math.abs(k%pw-pos%pw)>1)continue
        if(k<0||k>=owner.length||seen.has(k)||(owner[k]>=0&&owner[k]!==idx))continue
        seen.add(k);next.push(k)
      }
    }
    front=next
  }
  return bananaColor(samples,light)
}

function mask(o,idx,owners,offset,rgba,w,h,light,manual) {
  const {owner,pw}=owners
  const {x0,y0,x1,y1}=o.roi
  const stride=x1-x0+2,bits=new Uint8Array(stride*(y1-y0+2))
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    let n=0
    for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
      if(x+i>=x0&&x+i<x1&&y+j>=y0&&y+j<y1&&owner[(y+j)*pw+x+i]===idx)n++
    }
    if(n>=5)bits[(y-y0+1)*stride+x-x0+1]=1
  }
  const component=connected(bits,stride),count=component.length
  o.fill=count*16/(o.w*o.h)
  if(count<22 || o.fill<.20)return false
  const axis=elongation(component,stride)
  const bent=axis>=1.62 && o.fill<.58 && count>=42
  if(o.weak&&!bent)return false
  if(o.fill<.31 && !bent && o.probs[2]<.18)return false
  const aspect=Math.min(o.w/o.h,o.h/o.w)
  if(!bent && o.probs[2]<.15 && aspect<(o.edge?.39:.36))return false
  let cx=0,cy=0
  for(const i of component){cx+=i%stride+x0-1;cy+=Math.floor(i/stride)+y0-1}
  const samples=[]
  for(let i=stride;i<bits.length-stride;i++) {
    if(!bits[i] || !bits[i-1] || !bits[i+1] || !bits[i-stride] || !bits[i+stride])continue
    const x=(x0+i%stride-1)*4+2-offset.left
    const y=(y0+Math.floor(i/stride)-1)*4+2-offset.top
    if(x<0||x>=w||y<0||y>=h) continue
    const j=4*(y*w+x)
    samples.push(hsv(rgba[j],rgba[j+1],rgba[j+2]))
  }
  o.stats=measure(samples,light)
  if(!o.stats)return false
  const warm=o.stats.hue>=10 && o.stats.hue<=43
  const bananaLike=o.probs[2]>.14 || (bent&&warm) || manual===2
  if(bananaLike)o.stats.peel=peelSamples(o,component,stride,owners,idx,offset,rgba,w,h,light)
  const {brown,yellow,green}=o.stats.peel
  o.curvedBanana=bent && warm && o.stats.hue>=17 && brown>.34 && (yellow>.022 || o.probs[2]>.10)
  if(o.weak && !o.curvedBanana)return false
  if(manual===2 && !o.curvedBanana && o.probs[2]<.12 &&
      !(axis>1.9 && o.fill<.60 && yellow+green>.43 && !o.edge && (o.probs[2]>.025 || axis>2.4)))return false
  if(o.fill<.31 && !o.curvedBanana && o.probs[2]<.18)return false
  const border=trace(bits,stride),len=border.length
  if(len<12)return false
  const radius=clamp(Math.round(len/22),2,7)
  o.points=[]
  for(let i=0;i<len;i+=Math.max(1,Math.floor(len/80))){
    let x=0,y=0
    for(let j=-radius;j<=radius;j++){
      const pt=border[(len+i+j)%len]
      x+=pt[0];y+=pt[1]
    }
    o.points.push([((x0-1+x/(2*radius+1))*4-offset.left)/w,((y0-1+y/(2*radius+1))*4-offset.top)/h])
  }
  o.cx=((cx/count+.5)*4-offset.left)/w
  o.cy=((cy/count+.5)*4-offset.top)/h
  return true
}

async function classifyPatches(model,rgba,w,h,objects) {
  const size=160, plane=size*size, n=objects.length+1
  const data=new Float32Array(n*3*plane)
  for(let z=0;z<n;z++){
    const o=objects[z-1]
    const l=o?Math.max(0,o.x-o.w*.23):0, t=o?Math.max(0,o.y-o.h*.23):0
    const dw=(o?Math.min(w,o.x+o.w*1.23)-l:w)/size
    const dh=(o?Math.min(h,o.y+o.h*1.23)-t:h)/size
    for(let y=0;y<size;y++){
      const iy=clamp(t+(y+.5)*dh-.5,0,h-1.001), y0=Math.floor(iy), v=iy-y0
      for(let x=0;x<size;x++){
        const ix=clamp(l+(x+.5)*dw-.5,0,w-1.001), x0=Math.floor(ix), u=ix-x0
        const j=4*(y0*w+x0), k=j+4*w
        for(let c=0;c<3;c++) data[(z*3+c)*plane+y*size+x]=(
          ((1-u)*rgba[j+c]+u*rgba[j+c+4])*(1-v)+((1-u)*rgba[k+c]+u*rgba[k+c+4])*v)/255
      }
    }
  }
  const {logits}=await model.run({images:new ort.Tensor('float32',data,[n,3,size,size])})
  const probs=[]
  for(let i=0;i<n;i++){
    const row=logits.data.subarray(i*8,(i+1)*8)
    const max=Math.max(...row), exp=Array.from(row,x=>Math.exp((x-max)*.65))
    const sum=exp.reduce((a,b)=>a+b,0)
    probs.push(exp.map(x=>x/sum))
  }
  logits.dispose()
  return probs
}

export async function analyze(models,{rgba,w,h,manual=-1,live=false}) {
  const offset=input(rgba,w,h)
  const {output0,output1}=await models.segment.run({images:offset.images})
  const boxes=candidates(output0,offset,w,h,manual>=0)
  const owners=separate(boxes,output1,offset)
  const light=sceneLight(rgba)
  const found=boxes.filter((o,i)=>mask(o,i,owners,offset,rgba,w,h,light,manual))
  output0.dispose();output1.dispose()
  if(!found.length)return []
  const limit=live?3:14
  let scene,crops
  if(manual<0) {
    ;[scene,...crops]=await classifyPatches(models.classify,rgba,w,h,found.slice(0,limit))
  }
  const output=[]
  // Small, uncertain items on a mixed plate are easily mislabelled, especially
  // when the detector sees berries but the classifier has no berry class.
  const referenceArea=Math.max(...found.filter(o=>!o.weak&&o.confidence>.45).map(o=>o.w*o.h*o.fill),0)
  for(let i=0;i<found.length;i++){
    const o=found[i]
    let crop=crops?.[i]
    if(manual<0 && !crop) {
      // Share evidence from similar-looking fruit in dense crates.
      let dist=16
      for(let j=0;j<crops.length;j++){
        const d=Math.abs(found[j].stats.hue-o.stats.hue)
        if(d<dist){dist=d;crop=crops[j]}
      }
    }
    const kind=manual<0?identify(o,scene,crop):manual
    if(kind<0)continue
    if(manual<0 && !o.curvedBanana){
      if(o.edge && o.confidence<.20 && (crop?.[kind]??0)<.25)continue
      if(o.w*o.h*o.fill<referenceArea*.28 && o.confidence<.52 &&
          (crop?.[kind]??0)<.32 && scene[kind]<.45)continue
    }
    const {x,y,cx,cy,edge,points}=o
    output.push({x:x/w,y:y/h,w:o.w/w,h:o.h/h,cx,cy,edge,points,kind,...rate(o.stats,kind)})
  }
  return output
}
