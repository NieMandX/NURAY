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

// The two parcels previously left open in the interchange have no massing
// nodes. Replace only the matching terrain meshes with their excavated versions.
export function withLot8(site,lot){
  if(lot.siteSha256!==site.packSha256 || !lot.terrain.length)
    throw Error('LOT 8 · неверная версия рельефа');
  const removed=new Set();
  for(const src of lot.terrain){
    const c=site.chunks.find(x=>x.id===src.id);
    const patch=lot.chunks.filter(x=>x.id===src.id);
    if(!c||removed.has(src.id)||c.category!=='land'||c.name!=='land'||
       ['name','tileId','triangles','sha256'].some(k=>src[k]!==c[k])||
       patch.length!==1||patch[0].tileId!==c.tileId||patch[0].category!=='land')
      throw Error('LOT 8 · грунт не совпадает с исходным участком');
    removed.add(c.id);
  }
  return {...site,chunks:site.chunks.filter(c=>!removed.has(c.id))};
}

// On GPUs with a small texture array the full Moscow palette is already
// resident. Reuse its finishes with individual tint, retaining chunk opacity.
export function setupLot8(data,lot,limit){
  if(data.materials.length!==lot.materialOffset||!lot.origin.every((v,i)=>v===data.origin[i]))
    throw Error('LOT 8 · несовместимая привязка');
  if(lot.materialOffset+lot.materials.length<=limit){
    registerMaterials(data,lot);
    return;
  }
  for(const c of lot.chunks)if(c.compactSha256){
    c.geometryUpdate={resultSha256:c.compactSha256,apply(bytes,offset){
      if(offset!==0||bytes.byteLength<c.vertexBytes)throw Error('LOT 8 · неполный блок');
      const words=new Uint32Array(bytes.buffer,bytes.byteOffset,c.vertexBytes/4);
      const floats=new Float32Array(words.buffer,words.byteOffset,words.length);
      for(let j=6;j<words.length;j+=8){
        const [index,tint]=lot.compact[(words[j]&0x7fffffff)-lot.materialOffset];
        words[j]=index|0x80000000;
        floats[j+1]=tint;
      }
    }};
  }
}
export async function prepareSite(renderer,catalog){
  const [release,lot]=await Promise.all(['../aurus/oasis.json','../lot8/lot8.json'].map(async path=>(await fetchSite(path)).json()));
  if(lot.catalog!==catalog)throw Error('LOT 8 · несовместимый каталог');
  if(release.catalog!==catalog)throw Error('AURUS · несовместимый каталог');
  await renderer.prepareGlazing?.();
  for(const m of release.materials)if(m.texture)m.texture=new URL('../aurus/'+m.texture,import.meta.url).href;
  const previous=renderer.updateCatalog;
  renderer.updateCatalog=data=>{
    previous?.call(renderer,data);
    registerMaterials(data,release);
    setupLot8(data,lot,renderer.device?.limits.maxTextureArrayLayers??Infinity);
  };
  return ()=>loadSite(renderer,catalog,release,lot);
}

export async function loadSite(renderer,catalog,release,lot){
  const [doc,pack]=await Promise.all([fetchSite('site.json').then(r=>r.json()),fetchSite('site.bin').then(r=>r.arrayBuffer())]);
  if(doc.catalog!==catalog)throw Error('Развязка · выпуск города не совпадает');
  if(release){
    const base=withReplacement(doc,release);
    const updated=lot?withLot8(base,lot):base;
    const [addition,lotPack]=await Promise.all([
      fetchSite('../aurus/oasis.bin').then(r=>r.arrayBuffer()),
      lot&&fetchSite('../lot8/lot8.bin').then(r=>r.arrayBuffer())
    ]);
    await registerSite(renderer,updated,pack);
    await registerSite(renderer,release,addition);
    if(lot){
      await registerSite(renderer,lot,lotPack);
      renderer.streamStats.requests+=2;
      renderer.streamStats.downloadBytes+=lotPack.byteLength;
    }
    renderer.streamStats.requests+=2;
    renderer.streamStats.downloadBytes+=addition.byteLength;
  }else await registerSite(renderer,doc,pack);
  renderer.streamStats.requests+=2;renderer.streamStats.downloadBytes+=pack.byteLength;
}
