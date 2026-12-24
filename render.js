import {clamp} from './analysis.js'

export function canvas(w,h){
  const c=document.createElement('canvas')
  c.width=w;c.height=h
  return c
}

export function cover(src,target,zoom=1) {
  const sw=src.videoWidth||src.naturalWidth||src.width
  const sh=src.videoHeight||src.naturalHeight||src.height
  if(!sw||!sh)return
  const scale=Math.max(target.width/sw,target.height/sh)*zoom
  const w=target.width/scale,h=target.height/scale
  target.getContext('2d').drawImage(src,(sw-w)/2,(sh-h)/2,w,h,0,0,target.width,target.height)
}

export function crop(src,target,o) {
  const w=src.width,h=src.height
  const side=Math.min(w,h,Math.max(o.w*w,o.h*h)*1.18)
  const x=clamp(o.cx*w-side/2,0,w-side),y=clamp(o.cy*h-side/2,0,h-side)
  target.getContext('2d').drawImage(src,x,y,side,side,0,0,target.width,target.height)
}

// Between slower neural frames match small luminance patches against the analysed
// image. Keep displacement bounded and drop the overlay when the view changes.
export class Motion {
  constructor(){this.surface=canvas(112,128);this.ctx=this.surface.getContext('2d',{willReadFrequently:true})}
  read(src){
    cover(src,this.surface)
    const {width:w,height:h}=this.surface
    const pixels=this.ctx.getImageData(0,0,w,h).data
    const gray=new Uint8Array(w*h)
    for(let i=0;i<gray.length;i++)gray[i]=(pixels[4*i]+2*pixels[4*i+1]+pixels[4*i+2])>>2
    return gray
  }
  anchor(sample){
    this.surface.width=128
    this.surface.height=Math.round(128*sample.height/sample.width)
    this.base=this.read(sample)
  }
  update(src,objects){
    if(!this.base||!objects.length||!src.videoWidth)return
    const gray=this.read(src),{width:w,height:h}=this.surface,base=this.base
    const cost=(x,y,r,dx,dy)=>{
      let sum=0,n=0
      for(let j=y-r;j<=y+r;j+=2){
        if(j<0||j+dy<0||j>=h||j+dy>=h)continue
        for(let i=x-r;i<=x+r;i+=2){
          if(i<0||i+dx<0||i>=w||i+dx>=w)continue
          const k=j*w+i
          sum+=Math.abs(gray[k+dx+dy*w]-base[k]);n++
        }
      }
      return sum/(n||1)+.14*(Math.abs(dx)+Math.abs(dy))
    }
    for(const o of objects){
      const x=Math.round(o.cx*w),y=Math.round(o.cy*h),r=clamp(Math.round(o.w*w*.55),5,11)
      let dx=Math.round((o.dx||0)*w),dy=Math.round((o.dy||0)*h)
      let error=cost(x,y,r,dx,dy)
      if(error>5){
        for(const step of [3,1]){
          const x0=dx,y0=dy
          for(let j=y0-2*step;j<=y0+2*step;j+=step) for(let i=x0-2*step;i<=x0+2*step;i+=step){
            if(Math.abs(i)>16||Math.abs(j)>16)continue
            const d=cost(x,y,r,i,j)
            if(d<error){error=d;dx=i;dy=j}
          }
        }
      }
      o.lost=error>34
      o.dx=dx/w;o.dy=dy/h
    }
  }
}

export function draw(overlay,objects,best,selected,box) {
  const g=overlay.getContext('2d')
  const width=overlay.clientWidth,height=overlay.clientHeight
  if(!width||!height)return
  const ratio=Math.min(2,window.devicePixelRatio||1)
  if(overlay.width!==Math.round(width*ratio)||overlay.height!==Math.round(height*ratio)){
    overlay.width=Math.round(width*ratio);overlay.height=Math.round(height*ratio)
  }
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,width,height)
  if(!objects.length || !box) return
  const {x,y,w,h}=box
  const visible=objects.filter(o=>!o.lost)
  const order=o=>o.id===selected?4:o.id===best?3:o.caution?2:o.edge?0:1
  visible.sort((a,b)=>order(a)-order(b)||a.w*a.h-b.w*b.h)
  g.save()
  g.beginPath();g.rect(x,y,w,h);g.clip()
  for(const o of visible){
    const active=o.id===selected,top=o.id===best
    const X=x+(o.dx||0)*w,Y=y+(o.dy||0)*h
    g.beginPath()
    const p=o.points, n=p.length
    g.moveTo(X+w*(p[n-1][0]+p[0][0])/2,Y+h*(p[n-1][1]+p[0][1])/2)
    for(let j=0;j<n;j++){
      const a=p[j],b=p[(j+1)%n]
      g.quadraticCurveTo(X+w*a[0],Y+h*a[1],X+w*(a[0]+b[0])/2,Y+h*(a[1]+b[1])/2)
    }
    g.closePath()
    g.lineWidth=top||active||o.caution?3:1.45
    g.strokeStyle=o.caution?'#ff905e':active&&!top?'#fff':top?'#b9ff77':o.score<68?'#ffcb74':'#fff9dcbd'
    g.shadowColor=top?'#adff67':'#0005'
    g.shadowBlur=top?13:4
    if(top||active){g.fillStyle=top?'#c2ff701c':'#ffffff17';g.fill()}
    g.stroke()
    g.shadowBlur=0
  }
  const labels=[]
  for(const o of visible.reverse()){
    const top=o.id===best, active=o.id===selected
    const cx=x+(o.cx+(o.dx||0))*w,cy=y+(o.cy+(o.dy||0))*h
    if(!top&&!active && (o.w*w<34||o.h*h<30||cy<57||cy>height-43))continue
    const wide=top?65:active?44:38,high=top?32:25
    const lx=clamp(cx,wide/2+5,width-wide/2-5),ly=clamp(cy,top?66:14,height-(top?55:15))
    if(!top&&!active&&labels.some(b=>Math.abs(lx-b.x)<(wide+b.w)/2+4&&Math.abs(ly-b.y)<(high+b.h)/2+3))continue
    labels.push({x:lx,y:ly,w:wide,h:high})
    g.beginPath();g.roundRect(lx-wide/2,ly-high/2,wide,high,high/2)
    g.shadowColor='#0004';g.shadowBlur=6
    g.fillStyle=o.caution?'#ff9a67':top?'#b9fb77':active?'white':'#111712ce'
    g.fill();g.shadowBlur=0
    if(!top){g.lineWidth=1;g.strokeStyle='#ffffff45';g.stroke()}
    g.fillStyle=top||active||o.caution?'#12200c':'#fff'
    g.textAlign='center';g.textBaseline='middle';g.font='bold '+(top?17:14)+'px -apple-system,system-ui,sans-serif'
    if(top){
      g.beginPath()
      for(let j=0;j<10;j++){
        const a=j*Math.PI/5-Math.PI/2,r=j%2?4:8
        g.lineTo(lx-14+Math.cos(a)*r,ly+Math.sin(a)*r)
      }
      g.closePath();g.fill()
    }
    g.fillText(String(o.score),lx+(top?9:0),ly+1)
  }
  g.restore()
}
