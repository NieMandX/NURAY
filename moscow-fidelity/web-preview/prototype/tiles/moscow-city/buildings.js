// Replacement blocks use the same metre grid, lineage and BVH format as the city pack.
// Their original content hashes are the release boundary. Never overlay a different city.
export function registerMaterials(scene,release){
  if(scene.materials.length!==release.materialOffset ||
     !release.origin.every((v,i)=>v===scene.origin[i]))throw Error('Москва-Сити · несовместимый каталог');
  for(const m of release.materials)scene.materials.push({...m,texture:m.texture?new URL(m.texture,import.meta.url).href:null});
}

export function registerBuildings(scene,assets,release){
  const tiles=new Map(scene.tiles.map(t=>[t.id,t]));
  const changes=scene.chunks.filter(c=>Object.hasOwn(release.replacements,c.sha256));
  if(changes.length!==Object.keys(release.replacements).length || changes.some(c=>c.geometryUpdate))
    throw Error('Москва-Сити · версия городской застройки изменилась');
  const sites=release.towers.map(c=>{
    const [x,,z]=c.anchor;
    const tile=scene.tiles.find(t=>t.bounds.min[0]<=x&&x<t.bounds.max[0]&&t.bounds.min[2]<=z&&z<t.bounds.max[2]);
    if(!tile||assets.has(c.id))throw Error('Москва-Сити · ошибка размещения '+c.name);
    return tile;
  });
  for(const c of changes){
    const patch=release.replacements[c.sha256],tile=tiles.get(c.tileId);
    const delta=patch.triangles-c.triangles;
    if(tile.chunks.includes(c.id))tile.fullTriangles+=delta;
    if(tile.coarseChunks.includes(c.id))tile.coarseTriangles+=delta;
    Object.assign(c,patch);
  }
  for(const [index,c] of release.towers.entries()){
    const tile=sites[index],model={...c,tileId:tile.id};
    scene.chunks.push(model);assets.set(model.id,model);
    tile.chunks.push(model.id);tile.coarseChunks.push(model.id);
    tile.fullTriangles+=model.triangles;tile.coarseTriangles+=model.triangles;
  }
  // Update the actual content extents, keeping the horizontal cell grid unchanged.
  for(const tile of new Set([...sites,...changes.map(c=>tiles.get(c.tileId))])){
    const box=structuredClone(tile.contentBounds??tile.bounds);
    for(const id of tile.chunks){
      const b=assets.get(id).bounds;
      for(let axis=0;axis<3;axis++){
        box.min[axis]=Math.min(box.min[axis],b.min[axis]);
        box.max[axis]=Math.max(box.max[axis],b.max[axis]);
      }
    }
    tile.contentBounds=box;tile.bounds.min[1]=box.min[1];tile.bounds.max[1]=box.max[1];
  }
}

async function download(file){
  const response=await fetch(new URL(file,import.meta.url));
  if(!response.ok)throw Error('Москва-Сити · не найден '+file);
  return response;
}
export async function prepareBuildings(renderer,catalog){
  const release=await (await download('buildings.json?v=city-1')).json();
  if(release.catalog!==catalog)throw Error('Москва-Сити · неверный выпуск');
  const update=renderer.updateCatalog;
  renderer.updateCatalog=data=>{update?.call(renderer,data);registerMaterials(data,release);};
  return async()=>{
    const blocks=[...Object.values(release.replacements),...release.towers];
    const buffers=await Promise.all(blocks.map(async c=>{
      let bytes=await (await download(c.file)).arrayBuffer();
      renderer.streamStats.requests++;renderer.streamStats.downloadBytes+=bytes.byteLength;
      // Static hosts may transport a .gz file with Content-Encoding: gzip.
      if(new Uint8Array(bytes)[0]!==31)bytes=await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      return [c.sha256,bytes];
    }));
    registerBuildings(renderer.tileset,renderer.assets,release);
    renderer.localMeshBytes=new Map(buffers);
  };
}
