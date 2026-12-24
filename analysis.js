// Order of the first seven entries is also the output order of the crop classifier.
export const products = ['Помидор','Яблоко','Банан','Апельсин','Авокадо','Лимон','Арбуз']
export const clamp = (x, lo=0, hi=1) => Math.min(hi,Math.max(lo,x))
const distance = (a,b) => Math.abs((a-b+540)%360-180)
const bell = (x,center,radius) => Math.exp(-.5*((x-center)/radius)**2)
const hueFit = (h,c,r) => bell(distance(h,c),0,r)

export function hsv(r,g,b) {
  const v=Math.max(r,g,b), d=v-Math.min(r,g,b)
  let h=0
  if (d) h=60*(v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d)
  return [h<0?h+360:h,v?d/v:0,v]
}

// Sample only the inside of a neural mask. Exclude hard highlights and very dark
// pixels from hue measurements, but keep shadows in the dark-area measurement.
export function measure(samples,light=235) {
  if (samples.length<16) return null
  const values=samples.map(p=>p[2]).sort((a,b)=>a-b)
  const v=values[Math.floor(.62*values.length)]
  const colors=samples.filter(p=>p[2]>v*.5 && p[1]>.19 && !(p[2]>249 && p[1]<.32))
  if (v<46 || colors.length<.32*samples.length) return null
  const angles=colors.map(p=>p[0]>280?p[0]-360:p[0]).sort((a,b)=>a-b)
  const hue=angles[angles.length>>1]
  const dark=samples.filter(p=>p[2]<v*.54).length/samples.length
  const sat=colors.reduce((s,p)=>s+p[1],0)/colors.length
  const variation=angles.reduce((a,h)=>a+Math.min(1,distance(h,hue)/32),0)/angles.length
  const green=angles.filter(h=>h>=61 && h<155).length/angles.length
  const yellow=angles.filter(h=>h>=35 && h<=62).length/angles.length
  return {hue,dark,sat,variation,green,yellow,v,peel:bananaColor(samples,light)}
}

// Use scene light to avoid treating uniformly brown skin as its own bright reference.
export function bananaColor(samples,light=235) {
  const gain=clamp(235/Math.max(1,light),.94,1.24)
  let brown=0,yellow=0,green=0,usable=0
  for(const [h,s,value] of samples) {
    const v=value*gain
    if(s<.16 && v>195)continue // white background or glare
    const warm=clamp((40-h)/10)*clamp((h-3)/9)*clamp((s-.10)/.23)
    const faded=clamp((214-v)/63)
    // Dim, saturated yellow in shadow is different from tan or black peel.
    const black=clamp((82-v)/46)*(1-clamp((h-30)/13)*clamp((s-.25)/.35))
    const darkPeel=Math.max(warm*faded,black)
    brown+=darkPeel
    if(h>=32&&h<64&&s>.25)yellow+=1-darkPeel
    if(h>=64&&h<140&&s>.25)green+=1-darkPeel
    usable++
  }
  const n=usable||1
  return {brown:brown/n,yellow:yellow/n,green:green/n,usable}
}

function rateBanana(stats) {
  const peel=stats.peel
  const {brown,yellow,green}=peel
  const score=Math.round((55+36*yellow+9*(1-stats.variation))*(1-brown)**1.15)
  const caution=Math.round(brown*100)>=30
  const note=brown>=.5?'Большая часть кожуры потемнела':
    caution?'Заметное потемнение кожуры':brown>=.10?'Есть коричневые участки':
    green>.35?'Кожура ещё зелёная':yellow>.55?'Кожура в основном жёлтая':'Неоднородный цвет кожуры'
  return {score,note,brown:Math.round(brown*100),yellow:Math.round(yellow*100),caution}
}

// Soft priors disambiguate common lookalikes. Unsupported objects may be rejected.
export function identify(o,scene,crop) {
  const {hue:h,sat:s,v}=o.stats, p=o.probs
  if(o.curvedBanana)return 2
  if(p[1]>.52 && p[1]>p[0]*2 && (h<24||h>=60) && o.fill>.58 && !o.edge)return 1
  const ratio=Math.max(o.w/o.h,o.h/o.w)
  const red=hueFit(h,6,16), orange=hueFit(h,31,10), yellow=hueFit(h,53,12)
  const green=hueFit(h,97,38), light=v/255
  const fits=[
    Math.max(red,.26*green),
    Math.max(hueFit(h,0,15),.92*green,.5*yellow),
    Math.max(yellow,.7*green)*clamp((ratio-.8)*1.65,.12,1),
    orange*clamp((h-14)/12,.03,1),
    green*(1-.63*light),
    yellow*clamp((h-30)/11,.04,1),
    green
  ]
  const y=[p[0],p[1],p[2],p[3],p[4],p[5],p[8]]
  const confidence=fits.map((fit,i)=>{
    const q=crop ? crop[i]*.7+scene[i]*.3 : scene[i]
    // A cut fruit can have an entirely different colour inside. Strong agreement
    // between the patch and the scene should outweigh the skin-colour prior.
    const agree=Math.min(scene[i],crop?.[i]??0)
    let out=(.13+.87*fit)*(.06+.74*q+.22*Math.min(1,y[i]*3))
    if(agree>.5 && (i!==3||h>=23||p[3]>p[0]*2.5))out+=.46*agree
    if (i===0 && h<24 && h>=-9 && s>.56 && p[0]>.04 && p[3]<p[0]*2.5) out+=.18
    if (i===3 && h<23 && p[0]>.04 && p[3]<p[0]*2.5) out*=.42
    if (i===5 && h>=42 && h<=60 && ratio<1.7 && p[5]>.035) out+=.17
    if (i===2 && p[2]>.35 && ratio>1.5 && h>=33 && h<95) out+=.18
    if (i===6 && p[8]>.04 && green>.58 && q>.1) out+=.12
    return out
  })
  const best=Math.max(...confidence), index=confidence.indexOf(best)
  if (best<.105 || (scene[7]>.65 && (!crop||crop[7]>.55) && best<.25)) return -1
  return index
}

// A transparent colour/contrast index, never a probability of freshness or edibility.
export function rate(stats,kind) {
  if(kind===2)return rateBanana(stats)
  const {hue:h,dark,variation,green,sat}=stats
  let color,reason
  if (kind===0) {
    color=.75*hueFit(h,5,22)+.25*(1-green)
    reason=green>.2?'Есть зелёные участки':h>17?'Оттенок ближе к оранжевому':'Преобладает красный цвет'
  } else if (kind===3 || kind===5) {
    color=.78*hueFit(h,kind===3?31:52,19)+.22*(1-green)
    reason=green>.2?'Есть зелёные участки':color<.65?'Нетипичный оттенок':kind===3?'Выраженный оранжевый цвет':'Выраженный жёлтый цвет'
  } else {
    // For apples, avocados and melons no one hue implies ripeness.
    color=clamp(1-variation*.55)
    reason=kind===6?(h<30?'Виден красный участок':'Оцениваю только кожуру'):kind===4?'Мягкость проверь рукой':variation>.27?'Видны переходы цвета':'Ровный основной оттенок'
  }
  const evenness=1-clamp(variation*(kind===6?.68:1.45))
  const clear=1-clamp(dark*4)
  const score=Math.round(100*(.37*color+.28*evenness+.29*clear+.06*clamp(sat*1.45)))
  const note=dark>.10?'Есть тёмные участки, проверь при другом свете':reason
  return {score,note,even:Math.round(evenness*100),dark:Math.round(dark*100)}
}

export function overlap(a,b) {
  const iw=Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)
  const ih=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)
  const inter=Math.max(0,iw)*Math.max(0,ih)
  return inter/(a.w*a.h+b.w*b.h-inter||1)
}

// IDs link only neighbouring, overlapping observations, never different scans.
export class Tracker {
  constructor(){this.last=[];this.id=0;this.best=null}
  update(items){
    const prior=new Set(this.last)
    for (const o of items) {
      let match, iou=.26
      for (const old of prior) {
        const v=overlap(o,old)
        if(v>iou){match=old;iou=v}
      }
      if(match) {
        prior.delete(match)
        o.id=match.id
        if(match.kind===o.kind && match.caution===o.caution && Math.abs(o.score-match.score)<14)
          o.score=Math.round(.45*o.score+.55*match.score)
      } else o.id=++this.id
    }
    this.last=items
    const counts=Array(products.length).fill(0)
    for(const o of items)if(!o.caution)counts[o.kind]++
    const primary=counts.indexOf(Math.max(...counts))
    const group=items.filter(o=>!o.caution && o.kind===primary)
    const old=group.find(o=>o.id===this.best)
    const rank=o=>o.score-(o.edge?12:0)+Math.min(1,o.w*o.h*20)
    const top=group.reduce((b,o)=>!b||rank(o)>rank(b)?o:b,null)
    this.best=old && rank(top)-rank(old)<=2 ? old.id : top?.id
    return this.best
  }
}
