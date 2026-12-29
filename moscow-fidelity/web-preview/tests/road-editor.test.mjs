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

import {anchor,bezier,controls,influence,removeNode,translateNodes} from '../prototype/tiles/road-editor/spline.js';
test('exact subdivision keeps the curved alignment and its neighbours, including elevations',()=>{
  const arc={...row,points:[[-48,1,-12,8],[-14,0,9,8],[9,1,16,8],[44,1,-30,8]]};
  const s=makeEdit(arc),base=structuredClone(s.base);
  const local={...city,roads:[arc]};
  const at=(s,i,t)=>bezier(controls(s.points,i,s.arcs?.[i]),t);
  assert.ok(split(s,1,.32));
  for(let i=0;i<3;i++)for(let j=0;j<=20;j++){
    const t=j/20;
    const p=i===0?at(s,0,t):i===2?at(s,3,t):t<.32?at(s,1,t/.32):at(s,2,(t-.32)/.68);
    assert.ok(p.every((v,k)=>Math.abs(v-bezier(controls(base,i),t)[k])<1e-8));
  }
  assert.equal(s.points.length,5);assert.deepEqual(s.base,base);
  assert.ok(samples(s).every(({old,p})=>p.every((v,k)=>Math.abs(v-old[k])<1e-8)));
  assert.deepEqual(decode(encode([s],local),local),[s]);
  assert.ok(removeNode(s,1));
  assert.deepEqual(decode(encode([s],local),local),[s]);
  assert.deepEqual(s.base,base);
  assert.equal(samples(s).filter(a=>a.t===0||a.t===1).length,4);
  assert.ok(split(s,0,.47));assert.ok(removeNode(s,2));
  assert.deepEqual(decode(encode([s],local),local),[s]);
  assert.ok(!removeNode(s,0));assert.ok(!removeNode(s,s.points.length-1));
  s.knots[1]=0;
  assert.throws(()=>decode(encode([s],local),local));
});
test('soft selection falls off symmetrically and recomputes from the same drag start',()=>{
  const road=makeEdit({...row,points:Array.from({length:13},(_,i)=>[i*5,0,0,8])});
  const base=structuredClone(road.points);
  const weights=influence(road,6,4);
  assert.deepEqual(weights,weights.slice().reverse());
  assert.equal(weights.filter(Boolean).length,9);
  assert.equal(weights[6],1);
  for(let i=1;i<=5;i++)assert.ok(weights[6+i]<weights[5+i]);
  translateNodes(road,base,weights,0,7,city.bounds);
  translateNodes(road,base,weights,0,3,city.bounds);
  assert.deepEqual(road.points.map(p=>p[2]),weights.map(w=>w*3));
  assert.equal(influence(road,2,5)[0],0);
  assert.equal(influence(road,6,0).filter(Boolean).length,1);
  assert.equal(influence(road,11,4).at(-1),0);
  assert.equal(removeNode(road,1),true);
  assert.deepEqual(anchor(road,1),base[2]);
  const pond=makeNew('pond','new-9',[[0,0,0],[20,0,0],[20,0,20],[0,0,20]]);
  assert.deepEqual(influence(pond,0,1),[1,.5,0,.5]);
  assert.ok(removeNode(pond,0));assert.equal(pond.banks.length,3);assert.ok(!removeNode(pond,1));
});

import {projectSync} from '../prototype/tiles/road-editor/sync.js';

function fakeEditor(send){
  const files=new Map(),store={getItem:k=>files.get(k),setItem:(k,v)=>files.set(k,v)};
  let pair,status;
  const keys=async v=>{if(v!==undefined)pair=v;return pair;};
  return {open:()=>projectSync({send,keys,store,city,notify:s=>status=s}),state:()=>status};
}
const draft=width=>({...JSON.parse(encode([{...makeEdit(row),width}],city)),view:{node:1,distance:width*10}});
test('automatic resume, conflicts and local backup across two devices',async()=>{
  let project=null,revision=null;
  const send=async(_,rev,p)=>{
    if(!p)return {revision,project};
    if(rev!==revision)throw Object.assign(Error(),{status:409});
    project=p;revision=String(+revision+1);
    return {revision};
  };
  const a=fakeEditor(send),b=fakeEditor(send),key={id:'mock'};
  const one=a.open(),two=b.open();
  await one.start();one.save(draft(7));await one.connect(key);
  await two.start();assert.deepEqual((await two.connect(key)).view,draft(7).view);
  one.save(draft(8));await one.flush();
  two.save(draft(9));await two.flush();
  assert.ok(b.state().blocked);assert.equal(project.edits[0].width,8);
  const reopened=b.open();
  assert.equal((await reopened.start()).edits[0].width,9);assert.ok(b.state().blocked);
  assert.equal((await reopened.connect(undefined,'cloud')).edits[0].width,8);
  assert.equal(JSON.parse(reopened.backup).edits[0].width,9);
  await reopened.disconnect();reopened.save(draft(11));await reopened.flush();
  assert.equal((await b.open().start()).edits[0].width,11);
  assert.equal((await a.open().start()).edits[0].width,8);
});
test('coalesces edits in flight, restores unsent changes after network loss',async()=>{
  let apply,online=true,revision=null,project=null;
  const a=fakeEditor(async(_,rev,p)=>{
    if(!online)throw Error();
    if(!p)return {revision,project};
    if(!revision)await new Promise(r=>apply=r);
    assert.equal(rev,revision);project=p;revision=String(+revision+1);return {revision};
  });
  const first=a.open();await first.start();await first.connect({id:'a'});
  first.save(draft(6));const sending=first.flush();
  first.save(draft(8));apply();await sending;assert.deepEqual(project.view,draft(8).view);
  online=false;first.save(draft(10));await first.flush();assert.ok(a.state().dirty);
  online=true;await first.flush();assert.equal((await a.open().start()).edits[0].width,10);
});

import {liftNodes} from '../prototype/tiles/road-editor/spline.js';
test('vertical drag preserves the plan and falls off from a fixed height snapshot',()=>{
  const s=makeEdit({...row,points:Array.from({length:11},(_,i)=>[-50+i*10,i/2,1,8])});
  const start=structuredClone(s.points),w=influence(s,5,4);
  assert.equal(liftNodes(s,start,w,5,2),2);
  assert.equal(s.points[5][1],4.5);
  for(let i=0;i<11;i++){
    for(const k of [0,2,3])assert.equal(s.points[i][k],start[i][k]);
    assert.ok(Math.abs(s.points[i][1]-start[i][1]-w[i]*2)<1e-8);
  }
  assert.equal(liftNodes(s,start,w,5,8),6);
  assert.equal(liftNodes(s,start,w,5,-12),-6);
  liftNodes(s,start,w,5,0);
  assert.deepEqual(s.points,start);
  assert.equal(liftNodes(s,start,w,0,3),0);
  const bridge=makeNew('bridge','new-1',crossing);
  liftNodes(bridge,structuredClone(bridge.points),influence(bridge,1,0),1,1.3);
  assert.equal(bridge.points[1][1],1.3);
  const river=makeNew('river','new-2',crossing);
  assert.equal(liftNodes(river,structuredClone(river.points),influence(river,1,0),1,2),0);
});

import {arms,aim} from '../prototype/tiles/road-editor/spline.js';
test('the two planar tangent handles share direction, not length, and preserve height',()=>{
  const s=makeEdit(row),start=structuredClone(s.points);
  const automatic=arms(s,1);
  aim(s,1,automatic[1],5,4);
  const [a,b]=arms(s,1);
  assert.ok(Math.abs(a.x*b.z-a.z*b.x)<1e-8);
  assert.ok(a.x*b.x+a.z*b.z<0);
  assert.deepEqual(s.points,start);
  assert.equal(arms(s,0).length,0);
  assert.deepEqual(decode(encode([s],city),city)[0].arcs,s.arcs);
  aim(s,1,null);
  assert.deepEqual(arms(s,1),automatic);
});
test('a project on the first device seeds the empty cloud without replacing an edited version',async()=>{
  let project=JSON.parse(encode([],city)),revision='seed';
  const client=fakeEditor(async(_,rev,p)=>{
    if(!p)return {revision,project};
    assert.equal(rev,'seed');revision='new';project=p;return {revision};
  });
  const a=client.open();await a.start();a.save(draft(12));await a.connect({id:'m'});
  assert.equal(project.edits[0].width,12);
});
