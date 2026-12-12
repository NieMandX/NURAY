import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sceneLayer,layerVisible,normalizeLayers,massingChoices} from '../prototype/tiles/scene-layers.js';
import {validateVisibility} from '../prototype/tiles/merged-visibility.js';
import {mergedInstances} from '../prototype/tiles/merged-trace.js';
import {traceScene} from '../prototype/tiles/tile-scene.js';
test('semantic switches keep lawns, bridge supports, embankments and other street furniture',()=>{
 for(const name of ['nuray-approved-birch','nuray-approved-bush'])assert.equal(sceneLayer({name}),'vegetation');
 for(const name of ['street-lamppost1','street-lamppost4'])assert.equal(sceneLayer({name}),'lights');
 for(const name of ['street-swing2','street-slide2','street-trampoline'])assert.equal(sceneLayer({name}),'playgrounds');
 assert.equal(sceneLayer({name:'street-fences'}),'fences');
 for(const name of ['land','street-supports','waterfront-bank','street-bench1','street-busstation','street-workout'])assert.equal(layerVisible({name},normalizeLayers({vegetation:false,fences:false,playgrounds:false,lights:false})),true);
 assert.deepEqual(normalizeLayers({vegetation:'false',fences:false}),{vegetation:true,fences:false,playgrounds:true,lights:true});
});
test('filtered shared instances are absent from every ray traversal and return without changing transforms',()=>{
 const draws=[{id:0,name:'city-0',instanceFirst:0,instanceCount:1},{id:1,name:'nuray-approved-birch',instanceFirst:1,instanceCount:2},{id:2,name:'street-lamppost1',instanceFirst:3,instanceCount:1}];
 const transforms=Float32Array.from([1,0,0,0,0,1,0,0,0,0,1,0,1,0,0,10,0,1,0,0,0,0,1,0,1,0,0,20,0,1,0,0,0,0,1,0,1,0,0,30,0,1,0,0,0,0,1,0]);
 const assets=new Map(draws.map(d=>[d.id,{bounds:{min:[0,0,0],max:[1,1,1]}}]));const descriptors=new Map(draws.map(d=>[d.id,{page:0,vertex:d.id*32,index:96,nodes:100,nodeCount:1}]));
 const hidden=mergedInstances(draws.filter(d=>layerVisible(d,{vegetation:false,lights:false})),transforms);
 assert.equal(hidden.length,1);assert.equal(new Uint32Array(traceScene(hidden,assets,descriptors))[2],1);
 assert.equal(mergedInstances(draws,transforms).length,4);assert.equal(transforms[15],10);
});
test('a mismatched GLB or invalid partial fence mask fails closed',()=>{
 const draws=[{id:0,name:'city-0',vertexCount:20}];const data={format:'nuray-merged-visibility-v1',headerSha256:'header',draws:[{id:0,name:'city-0',fenceVertexRanges:[[2,3],[10,2]]}]};
 assert.equal(validateVisibility(data,'header',draws).size,1);
 assert.throws(()=>validateVisibility(data,'other',draws),/GLB/);
 for(const ranges of [[[19,2]],[[2,4],[3,2]],[[0,-1]]])assert.throws(()=>validateVisibility({...data,draws:[{...data.draws[0],fenceVertexRanges:ranges}]},'header',draws),/диапазон/);
});

test('the Greenwich toggle hides only its buildings and retains the pedestrian floor',()=>{
 const state=normalizeLayers({siteBuildings:false});
 assert.equal(layerVisible({name:'greenwich-site-buildings'},state),false);
 assert.equal(layerVisible({layer:'siteBuildings'},state),false);
 assert.equal(layerVisible({name:'greenwich-site-pavement'},state),false);
 for(const name of ['land','pedestrian_path','landmark','building','building_foundation','roadbed_flat'])
   assert.equal(layerVisible({name},state),true);
 assert.equal(layerVisible({name:'greenwich-site-buildings'},normalizeLayers({})),true);
});

test('Ekaterinburg loads all proposals but only B2.2a can be selected or restored',()=>{
  const {massing:site}=JSON.parse(readFileSync(new URL('../ekaterinburg/config.json',import.meta.url),'utf8'));
  const models=site.models;
  const keys=['b2','b21','b22','b22a'];
  const options={site,models};
  assert.equal(massingChoices(options,null,null).active,null);
  assert.equal(massingChoices(options,'unknown',null).active,null);
  for(const key of keys){
    const {choices,active}=massingChoices(options,key,null);
    assert.deepEqual(choices.map(model=>model.key),['b22a']);
    assert.equal(active.key,'b22a');
    assert.equal(massingChoices(options,null,key).active.key,'b22a');
  }
  assert.deepEqual(models.map(model=>model.key),keys);
  const unrestricted=massingChoices({models,site:{}},'b2','b22a');
  assert.equal(unrestricted.active.key,'b2');
  assert.equal(unrestricted.choices.length,4);
});

test('Greenwich proposals exclude existing houses and one another in all rendering passes',()=>{
  const models=[{layer:'siteBuildings'},{massingKey:'b2'},{massingKey:'b21'},{massingKey:'b22'},{massingKey:'b22a'}];
  for(const [state,index] of [
    [{siteBuildings:true,massing:'b2'},0],
    [{siteBuildings:false,massing:'b2'},1],
    [{siteBuildings:false,massing:'b21'},2],
    [{siteBuildings:false,massing:'b22'},3],
    [{siteBuildings:false,massing:'b22a'},4],
    [{siteBuildings:false},-1],
  ]){
    const layers=normalizeLayers(state);
    assert.deepEqual(models.filter(m=>layerVisible(m,layers)),index<0?[]:[models[index]]);
    assert.equal(layerVisible({name:'land'},layers),true);
  }
});

import {projectAxes, translated, placementWriter, readPlacements, validOffset} from '../prototype/tiles/massing-placement.js';

test('Greenwich pivot follows the facades in plan and stays on grade at drag limits', () => {
  const grade = [-.00148743585, .0001937385];
  const {x,z} = projectAxes(-10.088794, grade);
  assert(Math.abs(x[0]*z[0] + x[2]*z[2]) < 1e-12);
  for (const dir of [x,z]) {
    assert.equal(dir[1], grade[0]*dir[0]+grade[1]*dir[2]);
    for (const d of [-100, 100]) {
      const [dx,dz] = translated([0,0], d*dir[0], d*dir[2], false);
      assert(Math.abs(dx*dir[2]-dz*dir[0]) < 1e-10);
      assert.equal(Math.max(Math.abs(dx),Math.abs(dz)),30);
    }
  }
  assert.deepEqual(translated([25,2], 12, 4, true),[30,6]);
  for (const v of [[0,31],[-30.1,2],['0',1],[null,0],[NaN,0],[],null]) assert(!validOffset(v));
});

test('the most recent placement wins per model, and a reset is shared', async t => {
  const url = 'https://test.invalid/', states = {}, calls = [], notices = [];
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (endpoint, opts) => {
    assert.equal(endpoint, url);
    if (opts.method === 'POST') {
      const {key, offset} = JSON.parse(opts.body);
      calls.push([key, offset]);
      if (calls.length === 1) await wait;
      states[key] = offset;
    }
    return Response.json(states);
  });
  const save = placementWriter(url, (key,state) => notices.push([key,state]));
  const move = (key,offset) => save({key,label:key,offset});
  move('b22',[2,3]); move('b22',[1,6]); move('b21',[4,5]); move('b22',[0,0]);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['b22',[2,3]],['b21',[4,5]],['b22',[0,0]]]);
  assert.deepEqual(await readPlacements(url,[{key:'b22'},{key:'b21'}]),{b22:[0,0],b21:[4,5]});
  assert.equal(notices.filter(([,state]) => state==='saved').length,2);
});
