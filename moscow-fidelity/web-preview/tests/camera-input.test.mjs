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
