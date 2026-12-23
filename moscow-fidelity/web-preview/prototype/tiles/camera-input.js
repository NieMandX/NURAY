export const MIN_ORBIT_PITCH = -Math.PI / 6;
export const EYE_HEIGHT = 1.65;
const limit = 1.565;
const movement = new Set(['KeyW','KeyS','KeyA','KeyD','KeyQ','KeyE']);

function offset({yaw,pitch,distance}){
  const radius=Math.cos(pitch)*distance;
  return [Math.sin(yaw)*radius,Math.sin(pitch)*distance,Math.cos(yaw)*radius];
}
export function cameraAtEye(point,yaw){
  const camera={yaw,pitch:0,distance:8};
  camera.target=offset(camera).map((v,i)=>point[i]+(i===1?EYE_HEIGHT:0)-v);
  return camera;
}

function rotate(camera,dx,dy,walking){
  const before=walking&&offset(camera);
  camera.yaw-=dx*.006;
  camera.pitch=Math.max(walking?-limit:MIN_ORBIT_PITCH,Math.min(limit,camera.pitch+dy*.006));
  // Orbit around the target normally, around the observer in eye-level mode.
  if(walking)offset(camera).forEach((v,i)=>camera.target[i]+=before[i]-v);
}
export function translate(camera,right,forward,up){
  const cos=Math.cos(camera.yaw),sin=Math.sin(camera.yaw);
  camera.target[0]+=cos*right-sin*forward;
  camera.target[1]+=up;
  camera.target[2]-=sin*right+cos*forward;
}
export function pan(camera,dx,dy,canvas){
  // Use the same vertical FOV as the renderer. Translate in the screen plane
  // so a point at the pivot depth follows the cursor even at street level.
  const h=canvas?.clientHeight,w=canvas?.clientWidth;
  const k=camera.distance*(w&&h?2*Math.tan(44*Math.PI/360)*Math.max(1,1.1*h/w)/h:.0014);
  translate(camera,-dx*k,dy*k*Math.sin(camera.pitch),dy*k*Math.cos(camera.pitch));
}
export function pinch(camera,before,after,maxDistance,canvas,walking=false){
  const span=p=>Math.hypot(p[1].x-p[0].x,p[1].y-p[0].y);
  const a=span(before),b=span(after);
  if(a>2&&b>2){
    if(walking)translate(camera,0,8*Math.log(b/a),0);
    else camera.distance=Math.max(8,Math.min(maxDistance,camera.distance*a/b));
  }
  pan(camera,(after[0].x+after[1].x-before[0].x-before[1].x)/2,(after[0].y+after[1].y-before[0].y-before[1].y)/2,canvas);
}

export function moveKeys(camera,keys,seconds,walking){
  const x=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
  const z=Number(keys.has('KeyW'))-Number(keys.has('KeyS'));
  const y=Number(keys.has('KeyQ'))-Number(keys.has('KeyE'));
  const length=Math.hypot(x,y,z);
  if(!length)return false;
  const speed=walking?3.5:Math.min(160,Math.max(4,camera.distance*.32));
  const k=speed*seconds/length;
  translate(camera,x*k,z*k,y*k);
  return true;
}

export function bindCameraInput(canvas,getRenderer,isReady,onMove){
  const pointers=new Map(),point=e=>({x:e.clientX,y:e.clientY});
  const max=r=>Math.max(1800,r.tileset.extentMetres*2.3);
  const doc=canvas.ownerDocument,win=doc?.defaultView;
  const abort=new AbortController(),listener={signal:abort.signal};
  const keys=new Set();
  let orbit=null,hover=null,frame=0,last=0;
  const editing=t=>t?.isContentEditable||t?.closest?.('input,textarea,select,[role="textbox"],.viewer-panel,[role="dialog"]');
  function stop(){
    if(frame)win.cancelAnimationFrame(frame);
    frame=0;keys.clear();hover=null;
  }
  function advance(){
    const now=performance.now(),dt=Math.min(.1,(now-last)/1000);
    last=now;
    if(dt>0&&keys.size&&isReady()&&moveKeys(getRenderer().camera,keys,dt,!!orbit))onMove();
  }
  function tick(){
    frame=0;
    if(!isReady()||doc.hidden||editing(doc.activeElement)){stop();return;}
    advance();
    if(keys.size)frame=win.requestAnimationFrame(tick);
  }
  doc?.addEventListener('keydown',e=>{
    if(!movement.has(e.code)||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||
       e.defaultPrevented||editing(e.target)||!isReady())return;
    e.preventDefault();
    if(e.repeat||keys.has(e.code))return;
    advance();keys.add(e.code);
    if(!frame)frame=win.requestAnimationFrame(tick);
  },listener);
  doc?.addEventListener('keyup',e=>{
    if(!keys.has(e.code))return;
    advance();keys.delete(e.code);
    if(!keys.size)stop();
  },listener);
  const reset=()=>{stop();pointers.clear();};
  win?.addEventListener('blur',reset,listener);
  doc?.addEventListener('visibilitychange',reset,listener);
  doc?.addEventListener('focusin',e=>{if(editing(e.target))stop();},listener);

  canvas.onpointerdown=e=>{
    if(!isReady())return;
    if(e.button===1)e.preventDefault();
    hover=null;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,point(e));
  };
  const end=e=>{pointers.delete(e.pointerId);hover=null;};
  canvas.onpointerup=end;canvas.onpointercancel=end;canvas.onlostpointercapture=end;
  canvas.onpointerleave=()=>{hover=null;};
  canvas.onpointermove=e=>{
    if(!isReady())return;
    if(!pointers.has(e.pointerId)){
      if(e.pointerType!=='mouse'||e.buttons||pointers.size)return;
      const old=hover;hover=point(e);
      // Shift alone also works, except while constraining a ruler or placing a point.
      if(old&&e.shiftKey&&!canvas.classList.contains('measure-active')&&!editing(doc.activeElement)){
        pan(getRenderer().camera,e.clientX-old.x,e.clientY-old.y,canvas);
        onMove();
      }
      return;
    }
    const before=[...pointers.values()],old=pointers.get(e.pointerId);
    pointers.set(e.pointerId,point(e));
    const r=getRenderer(),c=r.camera;
    if(pointers.size===2)pinch(c,before,[...pointers.values()],max(r),canvas,!!orbit);
    else if(pointers.size===1){
      const dx=e.clientX-old.x,dy=e.clientY-old.y;
      if(e.shiftKey||(e.buttons&6))pan(c,dx,dy,canvas);
      else rotate(c,dx,dy,!!orbit);
    }else return;
    onMove();
  };
  canvas.oncontextmenu=e=>e.preventDefault();
  canvas.addEventListener('auxclick',e=>{if(e.button===1)e.preventDefault();},listener);
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();if(!isReady())return;
    const r=getRenderer(),c=r.camera;
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    if(orbit)translate(c,0,-Math.max(-8,Math.min(8,dy*.012)),0);
    else c.distance=Math.max(8,Math.min(max(r),c.distance*Math.exp(dy*.001)));
    onMove();
  },{...listener,passive:false});

  return {
    get walking(){return !!orbit;},
    place(point){
      stop();
      const r=getRenderer();
      orbit??=r.camera;
      r.camera=cameraAtEye(point,r.camera.yaw);
      onMove();
    },
    leave(restore=true){
      stop();
      if(!orbit)return;
      const previous=orbit;orbit=null;
      if(restore){getRenderer().camera=previous;onMove();}
    },
    dispose(){reset();abort.abort();}
  };
}
