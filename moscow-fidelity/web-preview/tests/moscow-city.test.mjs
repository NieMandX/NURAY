import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerMaterials,registerBuildings} from '../prototype/tiles/moscow-city/buildings.js';
import {TileRenderer} from '../prototype/tiles/tile-renderer.js';
import {activeChunkIds} from '../prototype/tiles/tile-scene.js';

const dir=new URL('../prototype/tiles/moscow-city/',import.meta.url);
const release=JSON.parse(await readFile(new URL('buildings.json',dir)));

test('Moscow City uses the native mesh decoder, including after cache eviction',async()=>{
  const blocks=[...Object.values(release.replacements),...release.towers];
  const assets=new Map(),localMeshBytes=new Map();
  for(const [i,c] of blocks.entries()){
    const bytes=await readFile(new URL(c.file,dir));
    assert.equal(bytes.length,c.downloadBytes);
    localMeshBytes.set(c.sha256,bytes);
    const id=c.id??String(i);
    assets.set(id,{format:'nuray-tile-mesh-v1',id,...c});
  }
  const renderer={assets,localMeshBytes,meshCache:new Map(),streamStats:{cacheHits:0},
    mesh:TileRenderer.prototype.mesh,waterHeights:{add(){}},groundHeights:{add(){}},tileset:{materials:[]},publish(){}};
  for(let pass=0;pass<2;pass++){
    renderer.meshCache.clear();
    await TileRenderer.prototype.loadMeshes.call(renderer,[...assets.keys()],(id,m)=>{
      const ix=new Uint32Array(m.indices),v=new Uint32Array(m.vertices),nodes=new Uint32Array(m.nodes);
      assert.equal(ix.length,3*m.triangles);
      assert.equal(v.length,8*m.vertexCount);
      assert.equal(nodes.length,8*m.nodeCount);
      assert(ix.every(k=>k<m.vertexCount));
      let total=0;
      for(let j=0;j<m.nodeCount;j++){
        const start=nodes[j*8+3],n=nodes[j*8+7];
        if(n){assert.equal(start,total);total+=n;}
        else assert(start>j && start<=m.nodeCount);
      }
      assert.equal(total,m.triangles);
      for(let j=6;j<v.length;j+=8){
        const material=v[j]&0x7fffffff;
        if(id.startsWith('city-towers:'))assert(material>=release.materialOffset);
        assert(material<release.materialOffset+release.materials.length);
      }
    });
    assert.equal(renderer.meshCache.size,blocks.length);
  }
});

test('one copy of each tower in both detail levels, with the original neighbours retained',async()=>{
  const ids=Object.keys(release.replacements);
  const chunks=ids.map((sha256,i)=>({sha256,id:String(i),tileId:'core',triangles:release.replacements[sha256].triangles+1}));
  const others=chunks.map(c=>c.id);
  const tile={id:'core',bounds:{min:[250,-17,-1680],max:[750,362,-1180]},
    chunks:others.slice(),coarseChunks:others.slice(),fullTriangles:0,coarseTriangles:0};
  const scene={tiles:[tile],chunks,materials:Array(release.materialOffset),origin:release.origin};
  const assets=new Map(chunks.map(c=>[c.id,c]));
  registerMaterials(scene,release);
  for(const m of release.materials)if(m.texture)assert((await readFile(new URL(m.texture,dir))).length>0);
  assert.throws(()=>registerMaterials(scene,release));
  assert.throws(()=>registerBuildings({...scene,chunks:chunks.slice(1)},assets,release));
  registerBuildings(scene,assets,release);
  for(const mode of ['full','coarse']){
    const active=activeChunkIds(scene,new Map([['core',mode]]));
    assert.deepEqual([...active],[...others,...release.towers.map(c=>c.id)]);
  }
  assert.equal(assets.size,others.length+3);
  assert.equal(tile.fullTriangles,21023-others.length);
  assert.equal(tile.fullTriangles,tile.coarseTriangles);
  assert(tile.bounds.max[1]>366);
  assert(!scene.chunks.some(c=>ids.includes(c.sha256)));
  assert.throws(()=>registerBuildings(scene,assets,release));
});
