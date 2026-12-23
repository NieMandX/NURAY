import {sha256} from '../merged-trace.js?v=large-region-1';
import {registerMaterials} from '../moscow-city/buildings.js?v=city-1';

async function fetchSite(path){
  const res=await fetch(new URL(path,import.meta.url),{cache:'no-cache'});
  if(!res.ok)throw Error('Развязка · не удалось загрузить '+path);
  return res;
}
async function decodeMask(spec){
  const bytes=Uint8Array.from(atob(spec.bits),c=>c.charCodeAt(0));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const bits=new Uint8Array(await new Response(stream).arrayBuffer());
  if(bits.length!==Math.ceil(spec.triangles/8))throw Error('Развязка · неверный размер маски');
  return bits;
}

// Preserve source triangle numbering and all unaffected indices. Each retired
// face degenerates in its own leaf so the existing bounds remain conservative.
function retireFaces(chunk,bits,resultSha256){
  return {resultSha256, apply(bytes,offset){
    if(offset!==0 || bytes.byteLength<chunk.vertexBytes+chunk.indexBytes)
      throw Error('Развязка · ожидался полный блок геометрии');
    const indices=new Uint32Array(bytes.buffer,bytes.byteOffset+chunk.vertexBytes,chunk.indexBytes/4);
    for(let i=0;i<chunk.triangles;i++){
      if(bits[i>>3]&(1<<(i&7)))indices[3*i+2]=indices[3*i+1]=indices[3*i];
    }
  }};
}

export async function registerSite(renderer,doc,pack){
  const {tileset:scene,assets}=renderer;
  const tiles=new Map(scene.tiles.map(t=>[t.id,t]));
  if(!doc.origin.every((x,k)=>x===scene.origin[k]) || await sha256(pack)!==doc.packSha256)
    throw Error('Развязка · несовместимая привязка или повреждение пакета');
  const changes=await Promise.all(Object.entries(doc.retire).map(async([id,s])=>{
    const c=assets.get(id);
    if(!c||c.geometryUpdate||c.sha256!==s.source||c.triangles!==s.triangles||c.indexBytes!==12*s.triangles)
      throw Error('Развязка · исходная геометрия изменилась в '+id);
    return [c,retireFaces(c,await decodeMask(s),s.result)];
  }));
  const remove=new Set(doc.instances);
  const levels=new Map(Object.entries(doc.instanceHeights??{}));
  for(const [id,y] of levels){
    if(!id.startsWith('plant:')||!Number.isFinite(y)||remove.has(id))
      throw Error('Развязка · неверная высота посадки '+id);
  }
  const added=new Set();
  for(const c of doc.chunks){
    if(!tiles.has(c.tileId)||assets.has(c.id)||added.has(c.id)||c.offset<0||c.offset+c.downloadBytes>pack.byteLength)
      throw Error('Развязка · неверный блок '+c.id);
    added.add(c.id);
  }
  // Apply only after the release, previous Moscow City changes and all tiles match.
  for(const [chunk,patch] of changes)chunk.geometryUpdate=patch;
  for(const t of scene.tiles)if(t.instances?.length){
    t.instances=t.instances.filter(i=>!remove.has(i.id));
    if(!levels.size)continue;
    // Keep XY placement in plan, scale and orientation. Only the terrain
    // height changes. These instances may load again with a streamed tile.
    for(let n=0;n<t.instances.length;n++){
      const instance=t.instances[n],y=levels.get(instance.id);
      if(y===undefined)continue;
      const matrix=instance.matrix.slice();
      matrix[7]=y;
      t.instances[n]={...instance,matrix};
    }
  }
  renderer.localMeshBytes??=new Map();
  for(const c of doc.chunks){
    const t=tiles.get(c.tileId);
    renderer.localMeshBytes.set(c.sha256,pack.slice(c.offset,c.offset+c.downloadBytes));
    scene.chunks.push(c);assets.set(c.id,c);
    t.chunks.push(c.id);t.coarseChunks.push(c.id);
    t.fullTriangles+=c.triangles;t.coarseTriangles+=c.triangles;
    const b=t.contentBounds??=structuredClone(t.bounds);
    for(let j=0;j<3;j++){
      b.min[j]=Math.min(b.min[j],c.bounds.min[j]);
      b.max[j]=Math.max(b.max[j],c.bounds.max[j]);
    }
    t.bounds.min[1]=Math.min(t.bounds.min[1],b.min[1]);
    t.bounds.max[1]=Math.max(t.bounds.max[1],b.max[1]);
  }
}
// Retire the matched source mesh before it can enter any tile, LOD, shadow or export.
export function withReplacement(site,release){
  const original=release.replaces;
  const matches=site.chunks.filter(c=>c.id===original.id);
  if(matches.length!==1 || ['name','sha256','tileId','triangles'].some(k=>matches[0][k]!==original[k]) ||
     !release.chunks.length || release.chunks.some(c=>c.tileId!==original.tileId || c.id===original.id))
    throw Error('AURUS · не совпадает исходный объём');
  return {...site,chunks:site.chunks.filter(c=>c!==matches[0])};
}

export async function prepareSite(renderer,catalog){
  const release=await (await fetchSite('../aurus/oasis.json')).json();
  if(release.catalog!==catalog)throw Error('AURUS · несовместимый каталог');
  await renderer.prepareGlazing?.();
  for(const m of release.materials)if(m.texture)m.texture=new URL('../aurus/'+m.texture,import.meta.url).href;
  const previous=renderer.updateCatalog;
  renderer.updateCatalog=data=>{
    previous?.call(renderer,data);
    registerMaterials(data,release);
  };
  return ()=>loadSite(renderer,catalog,release);
}

export async function loadSite(renderer,catalog,release){
  const [doc,pack]=await Promise.all([fetchSite('site.json').then(r=>r.json()),fetchSite('site.bin').then(r=>r.arrayBuffer())]);
  if(doc.catalog!==catalog)throw Error('Развязка · выпуск города не совпадает');
  if(release){
    const updated=withReplacement(doc,release);
    const addition=await (await fetchSite('../aurus/oasis.bin')).arrayBuffer();
    await registerSite(renderer,updated,pack);
    await registerSite(renderer,release,addition);
    renderer.streamStats.requests+=2;
    renderer.streamStats.downloadBytes+=addition.byteLength;
  }else await registerSite(renderer,doc,pack);
  renderer.streamStats.requests+=2;renderer.streamStats.downloadBytes+=pack.byteLength;
}
