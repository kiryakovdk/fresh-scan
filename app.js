import {products,Tracker} from './analysis.js'
import {canvas,cover,draw,crop,Motion} from './render.js'

const $=id=>document.getElementById(id)
const video=$('camera'),still=$('still'),overlay=$('overlay'),sheet=$('sheet')
const sample=new Image(), motion=new Motion()
const tips=[
  'Для красных помидоров учитываю долю красного и зелёного. Жёлтые и полосатые сорта могут получить меньше баллов.',
  'Яблоки бывают разных цветов. Баллы зависят от ровности оттенка и контраста тёмных участков. Естественный румянец тоже влияет на результат.',
  'Доли рассчитаны по видимой кожуре. Зелёные участки и переходы цвета считаются отдельно. По кожуре нельзя определить состояние мякоти.',
  'Для апельсина смотрю на оранжевый оттенок кожуры. Зелёные участки сами по себе ничего не говорят о вкусе.',
  'Цвет зависит от сорта. По фото можно сравнить оттенок кожуры, а мягкость придётся проверить рукой.',
  'Для лимона ориентируюсь на жёлтый цвет. Проверяй кожуру с разных сторон, особенно при тёплом свете.',
  'У арбуза сравниваю только кожуру. Светлый бок и полосы могут снизить балл. Сладость по ним определить нельзя.'
]
let mode='demo',source=null,stream=null,worker,ready=false,failed=false,busy=false,dirty=true
let token=0,request=0,manual=-1,lastFrame=null,job=null,results=[],best,selected,tracker=new Tracker()
let toastTimer,bootTimer,flowTime=0,next=0,attempt=0,loadingCamera=false
let liveSize=352,misses=0
const isLive=()=>mode==='live'
const current=()=>results.find(o=>o.id===selected)||results.find(o=>o.id===best)||results[0]

function message(text) {
  $('toast').textContent=text;$('toast').hidden=false
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4800)
}
function action() {
  const retry=failed
  $('goText').textContent=retry?'Повторить':loadingCamera?'Открываю…':isLive()?'Стоп-кадр':mode==='pause'?'Продолжить':'Открыть камеру'
  $('goIcon').setAttribute('href',retry?'#i-scan':isLive()?'#i-pause':'#i-camera')
  $('go').disabled=loadingCamera
  $('mode').textContent={demo:'Пример',live:'Камера',pause:'Стоп-кадр',photo:'Фото'}[mode]
  $('badge').classList.toggle('live',isLive())
  $('back').hidden=mode==='demo'
  $('kindText').textContent=manual<0?'Авто':products[manual]
}
function update() {
  const o=current()
  const pending=!failed&&(!ready || (!o && (dirty||busy) && !isLive()))
  $('frame').classList.toggle('loading',pending)
  $('result').disabled=!o
  $('result').classList.toggle('caution',Boolean(o?.caution))
  $('arrow').hidden=$('thumb').hidden=!o
  $('count').hidden=!results.length
  if(results.length) $('count').textContent=results.length+' в кадре'
  let a,b,c
  if(failed){
    a='Распознавание недоступно';b='Не удалось запустить ИИ';c='Проверь интернет и открой сайт в свежей версии Safari.'
  }else if(o){
    const same=results.filter(p=>p.kind===o.kind).length
    a=o.caution?'Сильное потемнение':o.id!==best?'Выбранный плод':same===1?'Внешний вид':'Лучший по виду'
    b=products[o.kind]+' · '+o.score+' из 100'
    c=o.caution?'Потемнело около '+o.brown+'% видимой кожуры':o.note
    if(lastFrame)crop(lastFrame,$('thumb'),o)
  }else if(pending){
    a='Подготовка';b=ready?'Анализирую кадр':'Загружаю модели';c=ready?'Ищу контуры плодов':'При первом запуске около 7 МБ'
  }else{
    a=manual<0?'Автоопределение':products[manual]
    b=isLive()?'Наведи на плоды':'Плоды не найдены'
    c=manual<0?'Подойди ближе или выбери вид вместо «Авто»':'Попробуй другой ракурс и ровное освещение'
  }
  $('eyebrow').textContent=a;$('title').textContent=b;$('note').textContent=c
}
function rect() {
  const W=overlay.clientWidth,H=overlay.clientHeight
  if(isLive()||mode==='demo'||!source)return {x:0,y:0,w:W,h:H}
  const scale=Math.min(W/source.width,H/source.height)
  const w=source.width*scale,h=source.height*scale
  return {x:(W-w)/2,y:(H-h)/2,w,h}
}
function paint(){draw(overlay,results,best,selected,rect())}
function background(){
  if(!source||isLive())return
  still.width=Math.max(1,overlay.clientWidth*2)
  still.height=Math.max(1,overlay.clientHeight*2)
  const b=rect()
  still.getContext('2d').drawImage(source,2*b.x,2*b.y,2*b.w,2*b.h)
}
function invalidate(){
  token++;dirty=true;tracker=new Tracker();selected=best=null;results=[];lastFrame=null
  misses=0;next=0
  paint();update()
}
function demoFrame(){
  const r=overlay.clientWidth/Math.max(1,overlay.clientHeight)
  const image=canvas(Math.round(1200*Math.min(1,r)),Math.round(1200*Math.min(1,1/r)))
  cover(sample,image,1.28)
  return image
}
function switchTo(name,image) {
  mode=name;source=image;loadingCamera=false
  video.hidden=!isLive();still.hidden=isLive()
  if(name==='demo')manual=-1
  action();background();invalidate()
}
function stop(){
  if(stream)for(const t of stream.getTracks())t.stop()
  stream=null;video.srcObject=null
}
function demo(){
  request++;stop();switchTo('demo',sample.naturalWidth?demoFrame():null)
}
function snapshot(){
  if(!video.videoWidth||video.readyState<2)return null
  const r=overlay.clientWidth/overlay.clientHeight
  const image=canvas(Math.round(1280*Math.min(1,r)),Math.round(1280*Math.min(1,1/r)))
  cover(video,image)
  return image
}
function freeze(){
  const image=snapshot()||lastFrame
  if(!image){message('Камера ещё запускается');return}
  request++;stop();switchTo('pause',image)
}
async function start(){
  if(!navigator.mediaDevices?.getUserMedia){message('Камера недоступна. Открой сайт по HTTPS в Safari или выбери фото.');return}
  const id=++request
  loadingCamera=true;action()
  try{
    const acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960},frameRate:{ideal:30}}})
    if(id!==request||document.hidden){
      acquired.getTracks().forEach(t=>t.stop())
      return
    }
    stream=acquired;video.muted=true;video.srcObject=stream;video.hidden=false
    await video.play()
    if(id!==request)return
    if(document.hidden){stop();return}
    stream.getVideoTracks()[0].onended=()=>{if(id===request){demo();message('Камера отключилась. Открой её ещё раз.')}}
    switchTo('live',null)
  }catch(e){
    if(id!==request)return
    stop();video.hidden=true
    message(e.name==='NotAllowedError'?'Нет доступа к камере. Разреши доступ в настройках сайта Safari или выбери фото.':'Не удалось открыть камеру. Закрой другие приложения с камерой или выбери фото.')
  }finally{if(id===request){loadingCamera=false;action()}}
}

function fail(){
  clearTimeout(bootTimer)
  if(isLive()){request++;stop();switchTo('pause',lastFrame||demoFrame())}
  worker?.terminate();failed=true;ready=busy=false;job=null
  results=[];paint();action();update()
}
function boot(){
  worker?.terminate();failed=ready=busy=false;dirty=true;action();update()
  clearTimeout(bootTimer)
  try{
    if(!window.DecompressionStream)throw Error('DecompressionStream unavailable')
    worker=new Worker('./worker.js',{type:'module'})
    worker.onerror=fail
    worker.onmessage=({data})=>{
      if(data.error){fail();return}
      if(data.ready){ready=true;clearTimeout(bootTimer);update();return}
      busy=false
      if(data.token!==token||!job)return
      const {frame,sent}=job
      job=null
      if(isLive()){
        const elapsed=performance.now()-sent
        if(elapsed>390)liveSize=288
        else if(elapsed<125)liveSize=384
        next=Math.max(sent+190,performance.now()+12)
        if(!data.results.length && results.length && ++misses<2)return
        if(data.results.length)misses=0
        motion.anchor(frame)
      }
      results=data.results
      lastFrame=frame
      best=tracker.update(results)
      if(!results.some(o=>o.id===selected))selected=null
      if(isLive() && video.readyState>=2)motion.update(video,results)
      update();paint()
    }
    bootTimer=setTimeout(fail,90000)
    worker.postMessage({init:true})
  }catch(e){fail()}
}
function submit(t){
  const live=isLive()
  if(!ready||busy||t<next||document.hidden||(!live&&!dirty))return
  if(live&&(video.readyState<2||!video.videoWidth||sheet.open))return
  if(!live&&!source)return
  if(live && (overlay.clientWidth<2 || overlay.clientHeight<2))return
  const size=live?liveSize:544
  const r=live?overlay.clientWidth/Math.max(1,overlay.clientHeight):source.width/source.height
  const w=Math.max(1,Math.round(size*Math.min(1,r))),h=Math.max(1,Math.round(size*Math.min(1,1/r)))
  const frame=canvas(w,h),ctx=frame.getContext('2d',{willReadFrequently:true})
  if(live)cover(video,frame)
  else ctx.drawImage(source,0,0,w,h)
  const rgba=ctx.getImageData(0,0,w,h).data
  busy=true;dirty=false;job={frame,sent:t}
  worker.postMessage({w,h,rgba,manual,live,token},[rgba.buffer])
}
function loop(t){
  requestAnimationFrame(loop)
  if(isLive()&&!sheet.open&&results.length&&video.readyState>=2&&t-flowTime>48){
    flowTime=t;motion.update(video,results);paint()
  }
  submit(t)
}
function openSheet(panel,title) {
  for(const k of ['detail','options','help'])$(k).hidden=k!==panel
  $('sheetTitle').textContent=title
  sheet.showModal();sheet.scrollTop=0
}
function choose() {
  $('options').replaceChildren()
  ;['Авто',...products].forEach((name,i)=>{
    const b=document.createElement('button')
    b.textContent=name
    b.setAttribute('aria-pressed',manual===i-1)
    if(manual===i-1)b.insertAdjacentHTML('beforeend','<svg><use href="#i-check"/></svg>')
    b.onclick=()=>{
      sheet.close()
      if(manual===i-1)return
      manual=i-1;action();invalidate()
    }
    $('options').append(b)
  })
  const p=document.createElement('p')
  p.className='muted';p.textContent='Вручную выбирай один вид для всего кадра. Контуры по-прежнему находит нейросеть.'
  $('options').append(p)
  openSheet('options','Что сканируем?')
}
function detail(o) {
  if(!o||!lastFrame)return
  selected=o.id
  if(isLive()){
    const image=lastFrame
    for(const item of results){item.dx=0;item.dy=0;item.lost=false}
    request++;stop();mode='pause';video.hidden=true;still.hidden=false;source=image;token++;dirty=false;action();background()
  }
  update();paint()
  crop(lastFrame,$('zoom'),o)
  $('grade').textContent=o.score
  $('description').textContent=o.note
  const banana=o.kind===2
  $('detail').classList.toggle('caution',Boolean(o.caution))
  $('metricOne').textContent=banana?'Коричневые и чёрные участки':'Ровность оттенка'
  $('metricTwo').textContent=banana?'Жёлтые участки':'Тёмные участки'
  $('even').textContent=banana?'≈ '+o.brown+'%':o.even+' / 100'
  $('dark').textContent=banana?'≈ '+o.yellow+'%':o.dark+'%'
  $('tip').textContent=tips[o.kind]
  $('showBest').hidden=best==null||o.id===best
  openSheet('detail',products[o.kind])
}
$('showBest').onclick=()=>{sheet.close();selected=null;update();paint()}
$('go').onclick=()=>{if(failed){attempt++;if(attempt>1)location.reload();else boot()}else if(isLive())freeze();else start()}
$('gallery').onclick=()=>$('file').click()
$('file').onchange=async e=>{
  const file=e.target.files[0];if(!file)return
  e.target.value=''
  if(isLive())freeze()
  const id=++request
  const image=new Image(),url=URL.createObjectURL(file)
  try{
    image.src=url;await image.decode()
    if(id!==request)return
    const scale=Math.min(1,1920/Math.max(image.naturalWidth,image.naturalHeight))
    const c=canvas(Math.max(1,Math.round(image.naturalWidth*scale)),Math.max(1,Math.round(image.naturalHeight*scale)))
    c.getContext('2d').drawImage(image,0,0,c.width,c.height)
    stop();switchTo('photo',c)
  }catch{message('Не удалось прочитать снимок. Попробуй JPEG или PNG.')}
  finally{URL.revokeObjectURL(url)}
}
$('back').onclick=demo
$('kind').onclick=choose
$('about').onclick=()=>openSheet('help','Как работает Fresh Scan')
$('close').onclick=()=>sheet.close()
sheet.onclick=e=>{if(e.target===sheet)sheet.close()}
$('result').onclick=()=>detail(current())
overlay.onclick=e=>{
  const b=rect(),r=overlay.getBoundingClientRect()
  const u=(e.clientX-r.left-b.x)/b.w,v=(e.clientY-r.top-b.y)/b.h
  // An arched fruit can extend far beyond its mask centroid.
  const hits=results.filter(o=>!o.lost).map(o=>{
    const px=u-(o.dx||0),py=v-(o.dy||0),p=o.points
    let inside=false
    for(let i=0,j=p.length-1;i<p.length;j=i++){
      const [x1,y1]=p[i],[x2,y2]=p[j]
      if((y1>py)!==(y2>py) && px<(x2-x1)*(py-y1)/(y2-y1)+x1)inside=!inside
    }
    if(inside)return {o,d:0}
    const dx=Math.abs(u-o.cx-(o.dx||0)),dy=Math.abs(v-o.cy-(o.dy||0))
    return {o,d:Math.hypot(dx/Math.max(o.w,36/b.w),dy/Math.max(o.h,36/b.h))}
  }).sort((a,b)=>a.d-b.d)
  if(hits.length&&hits[0].d<.67)detail(hits[0].o)
}
function sleep(){
  if(isLive()){request++;stop();switchTo('pause',lastFrame)}else if(loadingCamera){request++;stop();loadingCamera=false;action()}
  if(mode==='pause'&&!source)demo()
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)sleep()})
window.addEventListener('pagehide',sleep)
let lastRatio=0
new ResizeObserver(()=>{
  const ratio=overlay.clientWidth/Math.max(1,overlay.clientHeight)
  if(Math.abs(ratio-lastRatio)>.035 && (mode==='demo'||isLive())){
    lastRatio=ratio
    if(mode==='demo'&&sample.naturalWidth)source=demoFrame()
    invalidate()
  }
  background();paint()
}).observe($('frame'))
sample.onload=()=>{if(mode==='demo'){source=demoFrame();background();invalidate()}}
sample.onerror=()=>message('Пример не загрузился. Открой камеру или выбери фото.')
sample.src='./example.jpg'
boot();requestAnimationFrame(loop)
if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{})
