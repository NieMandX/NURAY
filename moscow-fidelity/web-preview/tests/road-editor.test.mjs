import test from 'node:test';
import assert from 'node:assert/strict';
import {clearance,depthAt,field,makeEdit,makeNew,samples,sections,split,validRing} from '../prototype/tiles/road-editor/shapes.js';
import {applies,deform,generate} from '../prototype/tiles/road-editor/geometry.js';
import {decode,encode,history} from '../prototype/tiles/road-editor/project.js';
import {findRoad} from '../prototype/tiles/road-editor/overlay.js';

const row={id:'road',level:0,width:8,points:[[-60,0,0,8],[0,0,0,8],[60,0,0,8]],estimated:false};
const city={roads:[row],origin:[0,0,0],bounds:[-100,-100,100,100]};
const crossing=[[0,0,-100],[0,0,100]];
function triangle(points){
  const vertices=new ArrayBuffer(96),f=new Float32Array(vertices);
  points.forEach((p,i)=>f.set(p,i*8));return {vertices,indices:new Uint32Array([0,1,2]).buffer};
}
function xyz(mesh){
  const f=new Float32Array(mesh.vertices);
  return Array.from({length:f.length/8},(_,i)=>Array.from(f.subarray(8*i,8*i+3)));
}
test('source width, vertical change and local movement taper to the original junctions',()=>{
  const s=makeEdit(row);
  s.points[1][2]=2;s.height=2;s.width=12;
  const path=samples(s);
  for(const sample of [path[0],path.at(-1)]){assert.equal(sample.w,8);assert.equal(sample.p[1],0);}
  const mid=path.find(a=>a.t===0&&a.i===1);
  assert.deepEqual(mid.p,[0,2,2,8]);assert.equal(mid.w,12);
  assert.deepEqual(row.points[1],[0,0,0,8]);
  const f=field(s);
  const surface=triangle([[0,0,4],[1,0,4],[0,0,3]]);
  const moved=xyz(deform(surface,[f],'roadbed_flat'));
  assert.ok(moved.some(p=>Math.abs(p[2]-8)<.001&&p[1]===2));
  assert.equal(deform(triangle([[0,7,4],[1,7,4],[0,7,3]]),[f],'paint'),null);
  const bounds={min:[-10,-9,-10],max:[10,9,10]};
  for(const name of ['paint','pedestrian_path','land','curb_top'])assert.ok(applies(f,{name,bounds}));
  for(const name of ['building','roadbed_tunnel','roadbed_overpass'])assert.ok(!applies(f,{name,bounds}));
});
test('a different level crossing is picked by depth and checked using the edited underside',()=>{
  const bridge=makeNew('bridge','new-1',crossing);
  assert.equal(findRoad([bridge,row],[0,8,0],'all',.3).row,bridge);
  assert.equal(findRoad([bridge,row],[0,0,0],'all',.3).row,row);
  assert.equal(findRoad([bridge,row],[0,8,0],'0',.3).row,row);
  assert.equal(clearance(bridge,[row]).gap,7);
  bridge.profile.outline=structuredClone(sections.box.line);
  assert.equal(depthAt(bridge,0),2.1);
  assert.equal(clearance(bridge,[row]).gap,5.9);
  const pts=xyz(generate(field(bridge)));
  assert.ok(pts.some(([x,y,z])=>x===0&&Math.abs(z)<2&&Math.abs(y-5.9)<1e-5));
  const elevated=makeEdit({...row,level:2});elevated.profile.outline=bridge.profile.outline;
  const floor=triangle([[0,-1,0],[.5,-1,0],[0,-1,.5]]);
  assert.ok(Math.abs(xyz(deform(floor,[field(elevated)],'overpass_bottom'))[0][1]+2.1)<1e-5);
});
test('tunnel ramps cut the floor and the buried span preserves the ground',()=>{
  const tunnel=makeNew('tunnel','new-2',crossing);
  tunnel.profile.outline=structuredClone(sections.arch.line);
  const f=field(tunnel);
  assert.equal(deform(triangle([[0,0,0],[0,0,1],[1,0,0]]),[f],'land'),null);
  assert.ok(deform(triangle([[0,0,-80],[0,0,-81],[1,0,-80]]),[f],'land'));
  assert.ok(xyz(generate(f)).some(([x,y,z])=>!x&&Math.abs(z)<2&&Math.abs(y+1.9)<1e-5));
});
test('water has separate banks, inherited on split, and a level Ocean surface',()=>{
  const river=makeNew('river','new-3',crossing);
  river.banks[0]=['rail','quay'];split(river,0);
  assert.deepEqual(river.banks[1],['rail','quay']);river.banks[0][0]='grass';
  assert.equal(field(river).nearest(11,-20).bank,'grass');
  assert.equal(field(river).nearest(11,20).bank,'rail');
  assert.equal(field(river).nearest(-11,20).bank,'quay');
  const pond=makeNew('pond','new-4',[[0,0,0],[20,1,0],[20,2,20],[10,0,10],[0,1,20]]);
  assert.ok(validRing(pond.points));split(pond,4);
  const surface=generate(field(pond)),u=new Uint32Array(surface.vertices);
  xyz(surface).forEach((p,i)=>{assert.ok(Math.abs(p[1]+.6)<1e-5);assert.equal(u[8*i+6]>>>0,0x8000000d);});
  assert.equal(validRing([[0,0,0],[10,0,10],[10,0,0],[0,0,10]]),false);
  assert.deepEqual(decode(encode([pond,river],city),city),[pond,river]);
});
test('versioned overrides survive export, undo, redo and reject a different footprint',()=>{
  const edit=makeEdit(row);split(edit,0);edit.points[1][1]+=2;
  const h=history();h.replace([edit]);h.undo();assert.deepEqual(h.edits,[]);h.redo();
  const raw=encode(h.edits,city);assert.deepEqual(decode(raw,city),[edit]);
  assert.throws(()=>decode(raw,{...city,origin:[3,4,0]}));
  edit.base[1][0]+=70;assert.throws(()=>decode(encode([edit],city),city));
});

test('editor rebuilds from viewer geometry, reuses the original and recovers after a read error',async t=>{
  const replies=[];
  const old=globalThis.self;
  globalThis.self={postMessage:(data,transfer=[])=>replies.push(structuredClone(data,{transfer}))};
  t.after(()=>{if(old===undefined)delete globalThis.self;else globalThis.self=old;});
  await import('../prototype/tiles/road-editor/rebuild.worker.js');
  const send=data=>self.onmessage({data});
  const bounds={min:[-10,-9,-10],max:[10,9,10]};
  send({catalog:[{id:'paved',name:'roadbed_flat',bounds},{id:'office',name:'building',bounds}]});
  const s=makeEdit(row);s.height=1;
  send({edits:[s]});
  assert.deepEqual(replies.shift(),{load:['paved']});
  send({done:true,error:'offline'});
  assert.deepEqual(replies.shift(),{error:'offline'});
  send({edits:[s]});
  assert.deepEqual(replies.shift(),{load:['paved']});
  const orig=triangle([[0,0,4],[1,0,4],[0,0,3]]);
  send({source:{id:'paved',...orig}});
  send({done:true});
  assert.ok(xyz(replies.shift().out[0]).some(p=>p[1]===1));
  s.height=2;
  send({edits:[s]});
  assert.ok(xyz(replies.shift().out[0]).some(p=>p[1]===2));
  assert.ok(xyz(orig).every(p=>p[1]===0));
});
