import test from 'node:test';
import assert from 'node:assert/strict';
import {bindCameraInput,cameraAtEye,moveKeys,pan} from '../prototype/tiles/camera-input.js';
import {createMeasurementGeometry} from '../prototype/tiles/measurement-pick.js';

const close=(v,w)=>assert.ok(v.every((x,i)=>Math.abs(x-w[i])<1e-6),JSON.stringify({v,w}));
function fixture(w=1200,h=800){
  const canvas={width:w,height:h,clientWidth:w,clientHeight:h,setPointerCapture(){},addEventListener(){}};
  const r={canvas,camera:{target:[120,20,-1700],distance:180,yaw:1.75,pitch:.6}};
  return {r,canvas,geometry:createMeasurementGeometry(()=>r)};
}

test('screen pan follows the drag exactly at orbit depth across pitch and aspect',()=>{
  for(const [w,h] of [[1200,800],[360,740]])for(const pitch of [0,.5,1.56]){
    const {r,canvas,geometry}=fixture(w,h);
    r.camera.pitch=pitch;
    const pivot=[...r.camera.target];
    pan(r.camera,85,-38,canvas);
    close(geometry.project(pivot),[w/2+85,h/2-38]);
  }
});

test('horizontal movement follows yaw, opposing keys cancel and diagonal speed is normalized',()=>{
  const c=cameraAtEye([0,5,0],Math.PI/2),p=[...c.target];
  const move=(...codes)=>moveKeys(c,new Set(codes),1,true);
  move('KeyW');close(c.target,[p[0]-3.5,p[1],p[2]]);
  move('KeyS');move('KeyA');close(c.target,[p[0],p[1],p[2]+3.5]);
  move('KeyD');move('KeyQ');close(c.target,[p[0],p[1]+3.5,p[2]]);
  move('KeyE');close(c.target,p);
  assert.equal(move('KeyW','KeyS'),false);
  move('KeyW','KeyD','KeyQ');
  close([Math.hypot(...p.map((x,i)=>x-c.target[i]))],[3.5]);
});

test('eye height is relative to the selected surface, looking rotates in place and exit restores the orbit',()=>{
  const {r,canvas,geometry}=fixture(),initial=structuredClone(r.camera);
  const nav=bindCameraInput(canvas,()=>r,()=>true,()=>{});
  nav.place([20,34,-500]);
  const origin=()=>geometry.rayAt(600,400).eye;
  close(origin(),[20,35.65,-500]);
  const e={pointerId:1,buttons:1,clientX:500,clientY:500};
  canvas.onpointerdown(e);
  canvas.onpointermove({...e,clientY:270,clientX:800});
  assert(r.camera.pitch< -1.3);
  close(origin(),[20,35.65,-500]);
  const angles=[r.camera.pitch,r.camera.yaw];
  canvas.onpointermove({...e,buttons:4});
  close([r.camera.pitch,r.camera.yaw],angles);
  assert.notDeepEqual(origin(),[20,35.65,-500]);
  nav.leave();
  assert.deepEqual(r.camera,initial);
  nav.dispose();
});

function wheelScene(w=1200,h=800){
  const {r,canvas,geometry}=fixture(w,h);
  r.tileset={extentMetres:3000};
  canvas.getBoundingClientRect=()=>({left:11,top:36});
  canvas.addEventListener=(name,fn)=>{canvas[name]=fn;};
  let moves=0;
  const nav=bindCameraInput(canvas,()=>r,()=>true,()=>moves++,geometry);
  const wheel=(x,y,deltaY,deltaMode=0)=>canvas.wheel({clientX:x+11,clientY:y+36,deltaY,deltaMode,preventDefault(){}});
  const surface=(x,y,depth)=>{
    const {eye,direction}=geometry.rayAt(x,y);
    const unit=geometry.depth(eye.map((v,i)=>v+direction[i]));
    return eye.map((v,i)=>v+depth*direction[i]/unit);
  };
  return {r,canvas,geometry,nav,wheel,surface,moves:()=>moves};
}

test('wheel pins off-center world points at the actual surface depth, including portrait and fractional pixels',async()=>{
  for(const [w,h,x,y] of [[1200,800,1020,220],[390,844,45.5,591.75]]){
    const {geometry,wheel,surface}=wheelScene(w,h);
    const eye=geometry.rayAt(x,y).eye,point=surface(x,y,72);
    const sample=surface(x+.4,y+.3,72);
    geometry.pick=async(u,v)=>{close([u,v],[x,y]);return {point:sample};};
    await wheel(x,y,-25,1);
    close(geometry.project(point),[x,y]);
    close([geometry.depth(point)],[72*Math.exp(-.4)]);
    await wheel(x,y,400);
    close(geometry.rayAt(x,y).eye,eye);
  }
});

test('a burst shares one depth read and re-targets when the cursor moves',async()=>{
  const {geometry,wheel,surface,moves}=wheelScene();
  let reads=0;
  geometry.pick=async(x,y)=>{reads++;return {point:surface(x,y,x<500?15:80)};};
  const a=surface(245,490,15);
  await Promise.all([wheel(245,490,-100),wheel(245,490,-125),wheel(245,490,-75)]);
  await wheel(245,490,-100);
  assert.equal(reads,1);assert.equal(moves(),2);
  close([geometry.depth(a)],[15*Math.exp(-.4)]);
  const b=surface(810,720,80);
  await wheel(810,720,-100);
  assert.equal(reads,2);close(geometry.project(b),[810,720]);
});

test('stale GPU reads cannot undo a pan, preset, eye-level placement or disposal',async()=>{
  for(const action of ['pan','preset','place','dispose']){
    const {r,canvas,geometry,wheel,surface,nav,moves}=wheelScene();
    let resolve;
    geometry.pick=()=>new Promise(done=>{resolve=done;});
    const point=surface(400,200,30),pending=wheel(400,200,-200);
    if(action==='pan'){
      const e={pointerId:1,buttons:4,clientX:400,clientY:100};
      canvas.onpointerdown(e);canvas.onpointermove({...e,clientX:500});
    }else if(action==='preset')r.camera=structuredClone(r.camera);
    else if(action==='place')nav.place([10,5,0]);
    else nav.dispose();
    const current=structuredClone(r.camera),count=moves();
    resolve({point});await pending;
    assert.deepEqual(r.camera,current);assert.equal(moves(),count);
  }
});

test('wheel at eye level stays on the ray, respects the near plane and still allows Esc to restore the orbit',async()=>{
  const {r,geometry,wheel,surface,nav}=wheelScene(),initial=structuredClone(r.camera);
  nav.place([20,12,-500]);
  const point=surface(860,130,4);
  geometry.pick=async()=>({point});
  await wheel(860,130,-5000);
  close(geometry.project(point),[860,130]);
  assert(geometry.depth(point)>geometry.near);
  assert.equal(r.camera.distance,8);
  nav.leave();assert.deepEqual(r.camera,initial);
});

test('sky and failed depth reads use the orbit plane and a very distant hit has a bounded step',async()=>{
  for(const mode of ['sky','failed','distant']){
    const {r,geometry,wheel,surface}=wheelScene();
    const point=surface(250,550,r.camera.distance);
    geometry.pick=async()=>{
      if(mode==='failed')throw Error('depth unavailable');
      return mode==='sky'?null:{point:surface(250,550,20000)};
    };
    await wheel(250,550,-100);
    close(geometry.project(point),[250,550]);
    assert(geometry.depth(point)>140&&geometry.depth(point)<180);
  }
});
