import {openAsset} from '../../src/district/asset-fetch.js?v=asset-delivery-1';
import {sha256} from './merged-trace.js?v=large-region-1';

// Sorted pairs of absolute word index and replacement bits. A mobile upload
// may read only a slice of a buffer. Skipped views never need to be allocated.
export function wordPatch(words,byteLength){
  if(words.length%2)throw Error('Неполное обновление геометрии');
  for(let i=0;i<words.length;i+=2){
    if((i && words[i]<=words[i-2])||words[i]*4+4>byteLength)throw Error('Неверные смещения геометрии');
  }
  return (bytes,offset)=>{
    let lo=0,hi=words.length/2;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      if(words[mid*2]*4+4<=offset)lo=mid+1;else hi=mid;
    }
    for(let i=lo*2;i<words.length;i+=2){
      const pos=words[i]*4-offset;
      if(pos>=bytes.length)break;
      for(let j=Math.max(0,-pos);j<4 && pos+j<bytes.length;j++)bytes[pos+j]=words[i+1]>>>(j*8);
    }
  };
}

async function loadPatch(spec,url,length){
  const raw=await new Response(await openAsset(spec,url)).arrayBuffer();
  if(await sha256(raw)!==spec.decodedSha256)throw Error('Контрольная сумма обновления геометрии не совпала');
  return wordPatch(new Uint32Array(raw),length);
}

export async function installGeometryUpdate(renderer,url,model){
  const response=await fetch(url,{cache:'no-cache'});
  if(!response.ok)throw Error('Не найдено обновление геометрии');
  const {merged,chunks}=await response.json();
  if(model){
    if(model.decodedSha256!==merged.sourceSha256)throw Error('Обновление относится к другой версии модели');
    const apply=await loadPatch(merged,url,model.decodedBytes);
    model.updateHeader=async header=>{
      if(await sha256(header)!==merged.headerSha256)throw Error('Версия GLB не совпадает с обновлением');
      apply(header,20);
      return apply;
    };
    return;
  }
  const patches=new Map(await Promise.all(Object.entries(chunks).map(async([key,spec])=>
    [key,{...spec,apply:await loadPatch(spec,url,spec.rawBytes)}])));
  renderer.updateCatalog=data=>{
    const tiles=new Map(data.tiles.map(tile=>[tile.id,tile]));
    const found=new Set();
    for(const chunk of data.chunks){
      const patch=patches.get(chunk.sha256);
      if(!patch)continue;
      found.add(chunk.sha256);
      chunk.geometryUpdate=patch;
      chunk.bounds.max[1]=patch.maxY;
      const tile=tiles.get(chunk.tileId);
      for(const bounds of [tile.bounds,tile.contentBounds]){
        if(bounds)bounds.max[1]=Math.max(bounds.max[1],patch.maxY);
      }
    }
    if(found.size!==patches.size)throw Error('Обновление не соответствует каталогу тайлов');
  };
}
