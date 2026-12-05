// Only the small, read-only WebGL assets use this transport. Read the body
// inside the retry boundary: WebKit can lose a transfer after the headers.
export class MobileAssetError extends Error {}

export function mobileAssetFetch(primary, mirror, fetcher=fetch){
  const base=new URL(primary);
  return async function read(url, options={}){
    const original=new URL(url,base);
    let lastError;
    for(let attempt=0;attempt<3;attempt++){
      const target=attempt===2 && mirror && original.href.startsWith(base.href)
        ? new URL(original.href.slice(base.href.length),mirror) : original;
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),60000);
      try{
        const response=await fetcher(target,{...options,signal:controller.signal});
        if(!response.ok){
          await response.body?.cancel();
          const error=new Error('HTTP '+response.status);
          if(response.status<500 && ![408,429].includes(response.status)){
            throw new MobileAssetError(original.pathname.split('/').pop()+' · '+error.message);
          }
          throw error;
        }
        const blob=await response.blob();
        const length=response.headers.get('Content-Length');
        if(length!==null && !response.headers.get('Content-Encoding') && blob.size!==Number(length)){
          throw new Error('неполный ответ');
        }
        return new Response(blob,{status:response.status,headers:response.headers});
      }catch(error){
        if(error instanceof MobileAssetError)throw error;
        lastError=error;
      }finally{
        clearTimeout(timeout);
      }
      if(attempt<2)await new Promise(resolve=>setTimeout(resolve,300*(attempt+1)));
    }
    throw new MobileAssetError('Не удалось загрузить '+original.pathname.split('/').pop()+' из '+original.host+' после трёх попыток ('+lastError.message+').');
  };
}
