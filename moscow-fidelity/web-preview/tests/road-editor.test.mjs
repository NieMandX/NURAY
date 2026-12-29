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

import {nodesOf,setWidth,laneRange,taperFor} from '../prototype/tiles/road-editor/width.js';
import {generateJoint} from '../prototype/tiles/road-editor/geometry.js';
import {network,snapStreet} from '../prototype/tiles/road-editor/junction.js';

const closeTo=(a,b,tol=1e-5)=>assert.ok(Math.abs(a-b)<tol,`${a} vs ${b}`);
const street=(id,ps)=>({...makeNew('street','new-'+id,ps),corner:5});
const straight=()=>street('a',[[-60,0,0],[0,0,0],[60,0,0]]);
const lane={side:1,start:0,end:2,width:3.5,taper:20};
test('local width respects the sampled source, weighted nodes and pinned ends',()=>{
  const varying={...row,points:[[-60,0,0,8],[-30,0,0,9],[0,0,0,10],[30,0,0,9],[60,0,0,8]]};
  const s=makeEdit(varying),before=structuredClone(s.points);
  const initial=nodesOf(samples(s));
  setWidth(s,initial,influence(s,2,1),2,17);
  setWidth(s,initial,influence(s,2,1),2,14);
  assert.deepEqual(nodesOf(samples(s)).map(p=>p.w),[8,11,14,11,8]);
  assert.deepEqual(before,s.points);
  const moved=xyz(deform(triangle([[0,0,5],[1,0,5],[0,0,4]]),[field(s)],'roadbed_flat'));
  closeTo(moved[0][2],7);
  assert.ok(split(s,1,.5));
  closeTo(nodesOf(samples(s))[2].w,12.625);
  assert.ok(removeNode(s,2));closeTo(nodesOf(samples(s))[2].w,14);
});
test('one-sided lane expands the correct shoulder, paint, pick area and sidewalk, then tapers out',()=>{
  for(const s of [makeEdit(row),straight()]){
    const f0=field(s);s.lanes=[{...lane}];
    const f=field(s);
    for(const v of f.path){
      const offset=Math.min(v.run,120-v.run);
      closeTo(v.left,4);closeTo(v.w,4+v.right);
      if(offset>=20)closeTo(v.right,7.5);
      if(offset<1e-6)closeTo(v.w,8);
    }
    closeTo(f.nearest(-50,4).half,5.75,.01);
    assert.ok(findRoad([s],[0,0,7.3],'all',.05));
    assert.equal(findRoad([s],[0,0,-7.3],'all',.05),undefined);
    assert.ok(generate(f).indices.byteLength);
    if(s.base){
      const tri=z=>triangle([[0,0,z],[.1,0,z],[0,0,z+.1]]);
      closeTo(xyz(deform(tri(4),[f],'curb_top'))[0][2],7.5);
      assert.equal(deform(tri(-4),[f],'curb_top'),null);
      assert.equal(deform(tri(4),[f0],'curb_top'),null);
    }else{
      const data=generate(f);closeTo(data.bounds.min[2],-6);closeTo(data.bounds.max[2],9.5);
    }
  }
});
test('lane ranges survive subdivision, point deletion and export, short transitions meet at midpoint',()=>{
  const s=straight();s.lanes=[{...lane,start:1,taper:60}];
  const initial=taperFor(s.lanes[0],nodesOf(samples(s)));
  closeTo(initial.ramp,30);
  assert.equal(laneRange(s,1,1),null);
  assert.ok(laneRange(s,1,-1));
  assert.ok(split(s,0));assert.deepEqual(s.lanes[0],{...lane,start:2,end:3,taper:60});
  assert.ok(split(s,2));closeTo(nodesOf(samples(s))[3].right,7.5);
  assert.deepEqual(decode(encode([s],city),city),[s]);
  assert.ok(removeNode(s,3));assert.ok(removeNode(s,3));assert.equal(s.lanes,undefined);
});
test('deck, parapet and tunnel lining use asymmetric sections without joining a ground road',()=>{
  const road=straight();
  for(const type of ['bridge','tunnel']){
    const s=makeNew(type,'new-'+type,[[0,0,-70],[0,0,0],[0,0,70]]);
    s.widths=[null,12,null];s.lanes=[{...lane}];
    const {fields,joints}=network([s,road]);
    assert.equal(joints.length,0);
    const vs=xyz(generate(fields[0])).filter(p=>Math.abs(p[2])<.001);
    const k=type==='bridge'?1:0;
    closeTo(Math.max(...vs.map(p=>p[0])),6+k);
    closeTo(Math.min(...vs.map(p=>p[0])),-9.5-k);
    assert.ok(vs.some(p=>Math.abs(p[0]+9.5+k)<.001&&Math.abs(p[1]-(k?7:-2.75))<.001));
  }
});
test('T and X junctions share approach seams, interrupt paint, trim curbs and preserve upper levels',()=>{
  for(const end of [0,70]){
    const a=straight(),b=street('b',[[0,0,-70],[0,0,end]]);
    const {fields,joints}=network([a,b]);
    assert.equal(joints.length,1);
    const j=joints[0];
    assert.equal(j.arms.length,end?4:3);
    const vs=xyz(generateJoint(j));
    assert.ok(vs.every(p=>p.every(Number.isFinite)));
    for(const arm of j.arms){
      assert.ok(vs.some(p=>Math.hypot(p[0]-arm.end.p[0],p[2]-arm.end.p[2])<1e-5));
    }
    for(const f of fields){
      assert.equal(f.cuts.length,1);
      const points=xyz(generate(f));
      assert.ok(points.every(p=>Math.hypot(p[0],p[2])>9.9));
    }
    const tri=y=>triangle([[0,y,0],[.1,y,0],[0,y,.1]]);
    assert.ok(xyz(deform(tri(.1),[j],'curb_top')).every(p=>p[1]<0));
    assert.equal(deform(tri(7),[j],'paint'),null);
    for(const name of ['roadbed_tunnel','roadbed_overpass','building'])assert.equal(applies(j,{name,bounds:{min:[-10,-9,-10],max:[10,9,10]}}),false);
  }
});
test('a snapped approach meets a changing edge within the taper and re-solves on moving away',()=>{
  const a=straight();a.lanes=[{...lane,end:1,taper:20}];
  const p=snapStreet([-10,.15,3],[a]);
  closeTo(p[1],0);closeTo(p[2],0);
  const b=street('b',[[-10,0,55],p]);
  for(const r of [3,5,6]){
    b.corner=r;
    const {joints}=network([a,b]);
    assert.equal(joints.length,1);assert.equal(joints[0].arms.length,3);
  }
  // The added lane widens by more than the default 2 m approach
  // allowance before the cut. The solve must increase the setback.
  a.lanes[0].taper=25;a.corner=b.corner=6;
  assert.equal(network([a,b]).joints.length,1);
  b.points[1][2]=15;assert.equal(network([a,b]).joints.length,0);
  assert.equal(network([street('c',crossing)],[row]).joints.length,1);
  assert.deepEqual(snapStreet([-10,7,3],[a]),[-10,7,3]);
});
test('ignore incompatible elevation, disabled junction, and insufficient room without cutting the road',()=>{
  const a=straight(),b=street('b',crossing);
  b.height=1;
  assert.equal(network([a,b]).joints.length,0);
  b.height=0;b.corner=0;assert.equal(network([a,b]).joints.length,0);
  b.corner=4;b.points[1][2]=2;
  const {joints,fields,skipped}=network([a,b]);
  assert.equal(joints.length,0);assert.ok(skipped.has(a.id));
  assert.ok(fields.every(f=>!f.cuts));
});
test('reject invalid width, lane and junction data while retaining older projects',()=>{
  const s=makeEdit(row);
  assert.deepEqual(decode(encode([s],city),city),[s]);
  for(const entry of [{widths:[null,3]},{widths:[3,3,null]},{widths:[null,50,null]},
    {lanes:[lane,lane]},{lanes:[{...lane,side:0}]},{lanes:[{...lane,end:4}]},
    {lanes:[{...lane,taper:-4}]},{corner:35}]){
    assert.throws(()=>decode(encode([{...s,...entry}],city),city));
  }
  const river=makeNew('river','new-river',crossing);
  assert.throws(()=>decode(encode([{...river,lanes:[lane]}],city),city));
});
test('widths, lanes, junctions and view survive automatic cloud resume on another client',async()=>{
  let project=null;
  const send=async(_,rev,p)=>{if(p)project=p;return {revision:project?'v1':null,project};};
  const one=fakeEditor(send).open(),two=fakeEditor(send).open();
  const a=straight();a.widths=[null,13,null];a.lanes=[lane];
  await one.start();await one.connect({id:'m'});
  const data={...JSON.parse(encode([a],city)),view:{node:1,localWidth:true,laneOpen:true,jointOpen:true}};
  one.save(data);await one.flush();await two.start();
  assert.deepEqual(await two.connect({id:'m'}),data);
});

import {linkRamps,locateRamp,makeRamp,rampMerges} from '../prototype/tiles/road-editor/ramp.js';
import {rampClearance} from '../prototype/tiles/road-editor/ramp-clearance.js';
import {inTile,pierSites,measureGround} from '../prototype/tiles/road-editor/supports.js';
import {generatePiers} from '../prototype/tiles/road-editor/geometry.js';

function rampCase(){
  const host={id:'viaduct',level:2,width:10,points:[[-95,9,65,10],[0,9,65,10],[95,9,65,10]]};
  const roads=[{...row,points:[[-95,0,0,8],[0,0,0,8],[95,0,0,8]]},host];
  const hits=[locateRamp(roads[0],[-65,0,1]),locateRamp(host,[65,9,64])];
  return {roads,hits,site:{...city,roads},s:makeRamp('new-ramp',hits,[],roads,city.bounds)};
}
test('ramp departs along the tangent, rises to the selected deck and retains fixed approaches through shape edits',()=>{
  const {s}=rampCase();
  const path=samples(s);
  assert.equal(s.points.length,5);
  assert.equal(path[0].p[1],0);assert.equal(path.at(-1).p[1],9);
  assert.ok(path.every((v,i)=>!i||path[i-1].p[1]<=v.p[1]));
  for(const v of [path[0],path.at(-1)]){
    assert.ok(Math.abs(v.nx)<1e-8);assert.ok(v.nz>.99999);
  }
  assert.ok(Math.abs(path[1].p[1]-path[0].p[1])<.003);
  const mid=nodesOf(path)[2];
  assert.ok(Math.abs(mid.p[1]-4.5)<.001);
  s.height=6;
  assert.ok(Math.abs(nodesOf(samples(s))[2].p[1]-10.5)<.001);
  const before=structuredClone(s.points),weights=influence(s,2,4);
  liftNodes(s,before,weights,2,1.5);
  assert.ok(Math.abs(nodesOf(samples(s))[2].p[1]-12)<.001);
  assert.deepEqual(s.points[0],before[0]);assert.deepEqual(s.points.at(-1),before.at(-1));
  assert.equal(removeNode(s,0),false);
  assert.ok(split(s,0,.4));assert.equal(samples(s).at(-1).p[1],9);
});
test('both joins follow the live host and its added lane, without mutating undo snapshots',()=>{
  const {site,s,roads}=rampCase();
  const h=makeEdit(roads[1]);
  h.height=2;h.width=14;
  h.lanes=[{start:0,end:2,width:3.5,taper:8,side:-1}];
  const poses=history([s]);poses.replace(linkRamps([s,h],roads,site.bounds));
  const next=poses.edits[0];
  assert.equal(next.ends[1].y,11);
  assert.ok(Math.abs(next.ends[1].z-(s.ends[1].z-5.5))<1e-5);
  const raw=encode(poses.edits,site);
  assert.ok(!raw.includes('"ends":'));
  assert.deepEqual(decode(raw,site),poses.edits);
  poses.undo();assert.equal(poses.edits[0].ends[1].y,9);
  poses.redo();assert.equal(poses.edits[0].ends[1].y,11);
  const street=makeNew('street','new-side',[[-95,0,0],[95,0,0]]);
  const link={...s,links:[{...s.links[0],id:street.id},s.links[1]]};
  assert.ok(linkRamps([link,street],roads,site.bounds));
  assert.throws(()=>linkRamps([link],roads,site.bounds));
});
test('do not treat overpasses as street intersections, merge only the connected curb and elevation',()=>{
  const {s,roads}=rampCase();
  const {fields,joints}=network([s],roads);
  assert.equal(joints.length,0);
  const merges=rampMerges(fields,roads);
  assert.equal(merges.length,2);
  const upper=merges[1],testSurface=y=>triangle([[70,y,60],[70,y,59.7],[70.3,y,60]]);
  assert.ok(deform(testSurface(9.8),[upper],'parapet_top'));
  assert.equal(deform(testSurface(0),[upper],'paint'),null);
  assert.equal(deform(triangle([[70,9.8,70],[71,9.8,70],[70,9.8,71]]),[upper],'parapet_top'),null);
  const [f]=fields;
  assert.equal(f.mouths.length,2);
  assert.ok(f.mouths.every(m=>m.strip.length>15));
  assert.ok(xyz(generate(f)).every(p=>p.every(Number.isFinite)));
  assert.equal(applies(f,{name:'land',bounds:{min:[-100,-100,-100],max:[100,100,100]}}),false);
});
test('check across the width of ramps, including decks near a rim that never cross the axis',()=>{
  const {s,roads}=rampCase(),p=nodesOf(samples(s))[2].p;
  const near=makeNew('street','new-near',[[p[0],p[1]-3,p[2]+.8],[p[0],p[1]-3,p[2]+15]]);
  assert.equal(clearance(s,[near]).gap,Infinity);
  const c=rampClearance(s,[...roads,near]);
  assert.ok(c.spot&&c.gap<2.5&&c.gap>1.3);
  assert.equal(rampClearance(s,roads).gap,Infinity);
  const twin={...roads[0],id:'reverse',points:roads[0].points.slice().reverse()};
  assert.equal(rampClearance(s,[...roads,twin]).gap,Infinity);
  const crossing=makeNew('street','new-crossing',[[-62,0,-12],[-62,0,20]]);
  assert.ok(rampClearance(s,[...roads,crossing]).gap<0);
});
test('a ramp between surface streets arches automatically and supports terminate on actual ground, clear of the crossing',()=>{
  const {roads,hits}=rampCase();
  const ground={...roads[1],level:0,points:roads[1].points.map(([x,,z,w])=>[x,0,z,w])};
  const cross=makeNew('street','new-cross',[[0,0,-80],[0,0,90]]);
  const s=makeRamp('new-rise',[hits[0],locateRamp(ground,[65,0,65])],[],[roads[0],ground]);
  assert.equal(s.height,7);
  const {fields}=network([s,cross],[roads[0],ground]);
  const sites=pierSites(fields,[roads[0],ground]);
  assert.ok(sites.length>0&&sites.every(v=>Math.abs(v.x)>6.49));
  assert.equal(generatePiers(sites).indices.byteLength,0);
  const b={min:[-120,-10,-120],max:[120,10,120]};
  assert.deepEqual(inTile(sites,{name:'land',bounds:b}),sites);
  assert.deepEqual(inTile(sites,{name:'building',bounds:b}),[]);
  measureGround(sites,triangle([[-200,-2,-100],[200,-2,-100],[0,-2,200]]));
  assert.ok(sites.every(v=>Math.abs(v.bottom+2)<1e-6));
  assert.ok(Math.abs(generatePiers(sites).bounds.min[1]+2.25)<1e-6);
});
test('invalid host identities, unsupported layers and untrusted link offsets are rejected',()=>{
  const {s,site,hits,roads}=rampCase();
  assert.throws(()=>locateRamp({...roads[0],level:-1},[0,0,0]));
  assert.throws(()=>locateRamp({...roads[0],reference:true},[0,0,0]));
  assert.throws(()=>makeRamp('new-self',[hits[0],hits[0]],[],roads));
  for(const patch of [{side:0},{dir:42},{u:-1},{u:1.5},{id:s.id},{id:'missing'}]){
    const next=structuredClone(s);Object.assign(next.links[0],patch);
    assert.throws(()=>decode(encode([next],site),site));
  }
});
test('ramp and vertical adjustments survive cloud sync across two browser profiles',async()=>{
  let project=null,revision=null;
  const send=async(_,rev,p)=>{
    if(!p)return {revision,project};
    assert.equal(rev,revision);project=p;revision=String(+revision+1);
    return {revision};
  };
  const host=makeNew('bridge','new-upper',[[-94,0,65],[94,0,65]]);
  const s=makeRamp('new-turn',[locateRamp(row,[-40,0,0]),locateRamp(host,[10,8,65])],[[0,40,25]],[row,host]);
  s.height=3;s.points[1][1]=2;
  const key={id:'mock'},one=fakeEditor(send).open(),two=fakeEditor(send).open();
  await one.start();one.save({...JSON.parse(encode([host,s],city)),view:{selected:s.id}});await one.connect(key);
  await two.start();
  const doc=await two.connect(key);
  assert.equal(doc.view.selected,s.id);
  assert.deepEqual(doc.edits[1],s);
  assert.equal(samples(doc.edits[1]).at(-1).p[1],8);
});
