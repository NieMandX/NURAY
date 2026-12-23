import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withReplacement,withLot8,registerSite,setupLot8} from '../prototype/tiles/interchange/site.js';
import {TileRenderer} from '../prototype/tiles/tile-renderer.js';
import {activeChunkIds} from '../prototype/tiles/tile-scene.js';
import {exportSector} from '../prototype/tiles/sector-export.js';

const get=f=>readFile(new URL('../prototype/tiles/'+f,import.meta.url));
const site=JSON.parse(await get('interchange/site.json'));
const oasis=JSON.parse(await get('aurus/oasis.json'));
const lot=JSON.parse(await get('lot8/lot8.json'));
const bytes=await get('lot8/lot8.bin');
const pack=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
test('The LOT 8 parcel changes only its own ground, retaining streets and the other towers',()=>{
  const existing=withReplacement(site,oasis),rem=withLot8(existing,lot);
  assert.deepEqual(existing.chunks.filter(c=>!rem.chunks.includes(c)).map(c=>c.id),lot.terrain.map(c=>c.id));
  assert.equal(rem.chunks.filter(c=>c.name.startsWith('NEW_BUILDS')).length,7);
  assert(lot.plotClearance>.45&&lot.clearance>2);
  assert.throws(()=>withLot8(rem,lot));
  assert.throws(()=>withLot8(existing,{...lot,siteSha256:'wrong'}));
});

for(const limit of [512,2048])test('LOT 8 geometry, both detail levels and exports at '+limit+' texture layers',async()=>{
  const release=structuredClone(lot);
  const materials=[...Array(oasis.materialOffset),...structuredClone(oasis.materials)];
  const tiles=lot.terrain.map(c=>({id:c.tileId,bounds:{min:[0,-100,-1700],max:[250,0,-1400]},chunks:[],coarseChunks:[],fullTriangles:0,coarseTriangles:0}));
  const tile=tiles[0];
  const r={tileset:{origin:site.origin,tiles:[tile],chunks:[],materials},assets:new Map(),meshCache:new Map(),streamStats:{cacheHits:0},
    waterHeights:{add(){}},groundHeights:{add(){}},publish(){},mesh:TileRenderer.prototype.mesh,loadMeshes:TileRenderer.prototype.loadMeshes,
    isChunkVisible:()=>true,tileModes:new Map([[tile.id,'full']]),state:{engine:'trace'}};
  r.tileset.tiles=tiles;
  setupLot8(r.tileset,release,limit);
  assert(materials.length<=limit);
  await registerSite(r,release,pack);
  for(const mode of ['full','coarse']){
    const ids=activeChunkIds(r.tileset,new Map(tiles.map(t=>[t.id,mode])));
    assert.deepEqual(ids,new Set(release.chunks.map(c=>c.id)));
  }
  for(const c of release.chunks){
    const m=await r.mesh(c.id),v=new Uint32Array(m.vertices),ix=new Uint32Array(m.indices);
    assert.equal(ix.length,3*c.triangles);
    assert(ix.every(x=>x<c.vertexCount));
    if(c.category!=='landmark')continue;
    for(let i=6;i<v.length;i+=8){
      const mat=materials[v[i]&0x7fffffff];
      assert(mat.name.startsWith(limit===512?'AURUS_':'LOT8_'));
      if(limit>512)assert.equal(mat.opacity,c.opacity??1);
    }
  }
  if(limit===512)return;
  r.meshCache.clear();
  const model=c=>r.assets.get(c).category==='landmark';
  tile.chunks=tile.chunks.filter(model);
  const {blob}=await exportSector(r,'glb',()=>{});
  const data=Buffer.from(await blob.arrayBuffer());
  const doc=JSON.parse(data.subarray(20,20+data.readUInt32LE(12)));
  assert.equal(doc.meshes.length,tile.chunks.length);
  assert(doc.materials.some(m=>m.name==='LOT8_Pearl_Aluminium'));
  assert(doc.materials.some(m=>m.name==='LOT8_Blue_Glass'&&m.alphaMode==='BLEND'));
  assert(!doc.materials.some(m=>m.name==='LOT8_Asphalt'));
  const fbx=await exportSector(r,'fbx',()=>{});
  assert(Buffer.from(await fbx.blob.arrayBuffer()).includes('LOT8_Blue_Glass'));
});
