// Feed a single immutable gzip object to the GLB decoder. If a link drops,
// continue at the compressed byte offset without rebuilding uploaded meshes.
export function mobileModelResponse(url,size,mirror,fetcher=fetch){
  if(!Number.isSafeInteger(size)||size<=0)throw Error('Не указан размер мобильной модели');
  let received=0,attempt=0,reader,controller,skip=0,finished=false;
  async function close(){
    controller?.abort();
    if(reader)await reader.cancel().catch(()=>{});
    reader=null;
  }
  return new Response(new ReadableStream({
    async pull(stream){
      while(!finished){
        controller??=new AbortController();
        const timer=setTimeout(()=>controller?.abort(),60000);
        try{
          if(!reader){
            const r=await fetcher(attempt===2 && mirror?mirror:url,{
              headers:received?{Range:'bytes='+received+'-'}:{},signal:controller.signal,
            });
            if(r.status===206 && r.headers.get('Content-Range')===`bytes ${received}-${size-1}/${size}`)skip=0;
            else if(r.status===200)skip=received;
            else throw Error('HTTP '+r.status+' · неверный ответ хранилища');
            reader=r.body.getReader();
          }
          const {value,done}=await reader.read();
          if(finished)return;
          if(done){
            if(received!==size)throw Error('Передача прервалась');
            finished=true;stream.close();return;
          }
          const offset=Math.min(skip,value.length);skip-=offset;
          if(offset===value.length)continue;
          if(received+value.length-offset>size)throw Error('Размер GLB не совпал');
          received+=value.length-offset;stream.enqueue(value.subarray(offset));return;
        }catch(error){
          await close();controller=null;
          if(finished)return;
          if(++attempt>=3){finished=true;stream.error(Error('Мобильный GLB · '+received+' из '+size+' байт. '+error.message));return;}
          await new Promise(resolve=>setTimeout(resolve,300*attempt));
        }finally{clearTimeout(timer);}
      }
    },
    async cancel(){finished=true;await close();},
  }),{headers:{'Content-Length':String(size)}});
}
