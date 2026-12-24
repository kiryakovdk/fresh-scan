import {initialize,analyze} from './vision.js'

async function unpack(path) {
  const r=await fetch(path)
  if(!r.ok) throw Error(path+' '+r.status)
  const unpacked=r.body.pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(unpacked).arrayBuffer())
}

let models
self.onmessage=async ({data})=>{
  try{
    if(data.init){
      const files=await Promise.all(['./vendor/ort-wasm.bin','./models/segment.bin','./models/classify.bin'].map(unpack))
      models=await initialize(files)
      postMessage({ready:true})
    } else {
      const results=await analyze(models,data)
      postMessage({results,token:data.token})
    }
  }catch(err) {
    console.error(err)
    postMessage({error:String(err.message)})
  }
}
