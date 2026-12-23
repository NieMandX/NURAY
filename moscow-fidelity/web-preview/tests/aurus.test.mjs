import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withReplacement,registerSite} from '../prototype/tiles/interchange/site.js';
import {TileRenderer} from '../prototype/tiles/tile-renderer.js';
import {activeChunkIds} from '../prototype/tiles/tile-scene.js';
import {exportSector} from '../prototype/tiles/sector-export.js';

const get=f=>readFile(new URL('../prototype/tiles/'+f,import.meta.url));
const site=JSON.parse(await get('interchange/site.json'));
const oasis=JSON.parse(await get('aurus/oasis.json'));
const bytes=await get('aurus/oasis.bin');

test('Only the matched original shell is retired before registration',()=>{
  const updated=withReplacement(site,oasis);
  assert.equal(updated.chunks.length,site.chunks.length-1);
  assert.equal(updated.chunks.filter(c=>c.name.startsWith('NEW_BUILDS')).length,7);
  assert(!updated.chunks.some(c=>c.id===oasis.replaces.id));
  assert.deepEqual([...updated.chunks],site.chunks.filter(c=>c.id!==oasis.replaces.id));
  assert.throws(()=>withReplacement(updated,oasis));
  assert.throws(()=>withReplacement(site,{...oasis,replaces:{...oasis.replaces,sha256:'bad'}}));
});

test('City loader, both LODs, interiors and portable export retain the new facade only',async()=>{
  const tile={id:oasis.replaces.tileId,bounds:{min:[0,-100,-1700],max:[250,0,-1400]},chunks:[],coarseChunks:[],fullTriangles:0,coarseTriangles:0};
  const materials=[...Array(oasis.materialOffset),...structuredClone(oasis.materials)];
  for(const m of materials)if(m?.texture)m.texture='data:image/png;base64,'+(await get('aurus/'+m.texture)).toString('base64');
  const r={tileset:{origin:site.origin,tiles:[tile],chunks:[],materials},assets:new Map(),meshCache:new Map(),streamStats:{cacheHits:0},
    waterHeights:{add(){}},groundHeights:{add(){}},publish(){},mesh:TileRenderer.prototype.mesh,loadMeshes:TileRenderer.prototype.loadMeshes,
    isChunkVisible:()=>true,tileModes:new Map([[tile.id,'full']]),state:{engine:'trace'}};
  const pack=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  await registerSite(r,oasis,pack);
  for(const mode of ['full','coarse']){
    const ids=activeChunkIds(r.tileset,new Map([[tile.id,mode]]));
    assert.deepEqual(ids,new Set(oasis.chunks.map(c=>c.id)));
    assert(!ids.has(oasis.replaces.id));
  }
  assert.equal(tile.fullTriangles,tile.coarseTriangles);
  assert.equal(tile.fullTriangles,oasis.chunks.reduce((s,c)=>s+c.triangles,0));
  for(const c of oasis.chunks){
    const m=await r.mesh(c.id),v=new Uint32Array(m.vertices),ix=new Uint32Array(m.indices);
    assert.equal(ix.length,3*c.triangles);
    assert(ix.every(x=>x<c.vertexCount));
    for(let i=6;i<v.length;i+=8){
      const mat=materials[v[i]&0x7fffffff];
      assert(mat.name.startsWith('AURUS_'));
      assert.equal(mat.opacity,c.opacity??1);
    }
  }
  r.meshCache.clear();
  const {blob}=await exportSector(r,'glb',()=>{});
  const data=Buffer.from(await blob.arrayBuffer());
  const doc=JSON.parse(data.subarray(20,20+data.readUInt32LE(12)));
  assert.equal(doc.meshes.length,oasis.chunks.length);
  assert(doc.materials.some(m=>m.name==='AURUS_SatinWhite'));
  assert(doc.materials.some(m=>m.name==='AURUS_ReflectiveGlass'&&m.alphaMode==='BLEND'&&m.pbrMetallicRoughness.baseColorFactor[3]===.72));
  assert(doc.nodes.every(c=>c.name!==oasis.replaces.name));
  const fbx=await exportSector(r,'fbx',()=>{});
  const binary=Buffer.from(await fbx.blob.arrayBuffer());
  assert(binary.includes('Kaydara FBX Binary'));
  assert(binary.includes('AURUS_ReflectiveGlass'));
  assert(binary.includes('TransparencyFactor'));
  assert(!binary.includes(oasis.replaces.name));
});
