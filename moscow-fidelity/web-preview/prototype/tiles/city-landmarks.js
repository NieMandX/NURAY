import {registerSite} from './interchange/site.js?v=4';
import {registerMaterials} from './moscow-city/buildings.js?v=city-1';

async function read(file){
  const res=await fetch(new URL(file,import.meta.url),{cache:'no-cache'});
  if(!res.ok)throw Error('iCITY и TOP TOWER · ошибка загрузки '+file);
  return res;
}

// The buildings share a source block. Apply its combined retirement mask
// only once, after the Moscow City and interchange geometry is registered.
export async function prepareLandmarks(renderer,catalog){
  const doc=await (await read('city-landmarks.json')).json();
  if(doc.catalog!==catalog)throw Error('iCITY и TOP TOWER · несовместимый каталог');
  for(const m of doc.materials)if(m.texture)m.texture=new URL(m.texture,import.meta.url).href;
  const previous=renderer.updateCatalog;
  renderer.updateCatalog=data=>{
    previous?.call(renderer,data);
    registerMaterials(data,doc);
  };
  return async()=>{
    const pack=await (await read('city-landmarks.bin')).arrayBuffer();
    await registerSite(renderer,doc,pack);
    renderer.streamStats.requests+=2;
    renderer.streamStats.downloadBytes+=pack.byteLength;
  };
}
