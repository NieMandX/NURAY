import {registerSite} from './interchange/site.js?v=4';
import {registerMaterials} from './moscow-city/buildings.js?v=city-1';

async function read(file){
  const res=await fetch(new URL(file,import.meta.url),{cache:'no-cache'});
  if(!res.ok)throw Error('Набережные · ошибка загрузки '+file);
  return res;
}

export async function prepareRiverfront(renderer,catalog){
  const doc=await (await read('riverfront.json')).json();
  if(doc.catalog!==catalog)throw Error('Набережные · несовместимый каталог');
  for(const m of doc.materials)if(m.texture)m.texture=new URL(m.texture,import.meta.url).href;
  const previous=renderer.updateCatalog;
  renderer.updateCatalog=data=>{
    previous?.call(renderer,data);
    registerMaterials(data,doc);
  };
  return async()=>{
    const pack=await (await read('riverfront.bin')).arrayBuffer();
    // The west edge of the park shares source blocks with the City interchange.
    // Stage their union on copies so an incompatible mask cannot drop earlier edits.
    const assets=new Map(renderer.assets),staged=[];
    for(const [id,union] of Object.entries(doc.withInterchange)){
      const original=assets.get(id);
      if(!original?.geometryUpdate)continue;
      if(original.geometryUpdate.resultSha256!==union.previous)
        throw Error('Набережные · другая редакция развязки в '+id);
      doc.retire[id]=union;
      const copy={...original,geometryUpdate:null};
      assets.set(id,copy);
      staged.push([original,copy]);
    }
    const context={assets,tileset:renderer.tileset,localMeshBytes:renderer.localMeshBytes};
    await registerSite(context,doc,pack);
    for(const [original,copy] of staged)original.geometryUpdate=copy.geometryUpdate;
    for(const c of doc.chunks)renderer.assets.set(c.id,c);
    renderer.localMeshBytes=context.localMeshBytes;
    renderer.streamStats.requests+=2;
    renderer.streamStats.downloadBytes+=pack.byteLength;
  };
}
