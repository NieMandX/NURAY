import {onInsert,onDelete} from './width.js';
// The parameter of a control point is its station on the original sequence
// of spans. Deleting a handle never deletes samples of the underlying terrain.
export const distance=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
export const mix=(a,b,t)=>a+(b-a)*t;
export const lerp=(a,b,t)=>a.map((v,i)=>mix(v,b[i],t));
const diff=(a,b)=>a.slice(0,3).map((v,k)=>v-b[k]);
const plus=(p,d)=>p.map((v,k)=>v+(d[k]??0));
const knot=(s,i)=>s.knots?.[i]??i;

export function controls(ps,i,offsets){
  const b=ps[i],c=ps[i+1];
  if(offsets)return [b,plus(b,offsets[0]),plus(c,offsets[1]),c];
  const a=ps[i-1]??b,d=ps[i+2]??c,len=distance(b,c);
  const u=len/(3*(distance(a,b)+len||1)),v=len/(3*(len+distance(c,d)||1));
  return [b,b.map((x,k)=>x+u*(c[k]-a[k])),c.map((x,k)=>x-v*(d[k]-b[k])),c];
}
// The deck meets its parent alignment tangentially. Keep the end arms
// aligned even after splitting, changing an interior handle or moving the host.
export function spanControls(s,i){
  const c=controls(s.points,i,s.arcs?.[i]);
  if(s.type==='ramp'){
    const end=(k,sign,v)=>{
      const p=c[k],d=distance(p,c[k+sign]);
      c[k+sign]=[p[0]+sign*v.dx*d,0,p[2]+sign*v.dz*d];
    };
    if(i===0)end(0,1,s.ends[0]);
    if(i===s.points.length-2)end(3,-1,s.ends[1]);
  }
  return c;
}
export function bezier([a,b,c,d],t){
  const u=1-t;
  return a.map((x,k)=>u*u*u*x+3*u*t*(u*b[k]+t*c[k])+t*t*t*d[k]);
}
export function sourceAt(s,t){
  const j=Math.min(Math.floor(t),s.base.length-2);
  return bezier(controls(s.base,j),t-j);
}
export const anchor=(s,i)=>s.base?sourceAt(s,knot(s,i)):null;
export function locked(s,i){
  return (!!s.base||s.type==='ramp')&&(i===0||i===s.points.length-1);
}
export function removable(s,i){
  return i>=0&&i<s.points.length&&!locked(s,i)&&s.points.length>(s.type==='pond'||s.type==='ramp'?3:2);
}
function topology(s){
  if(s.base&&!s.knots)s.knots=s.points.map((_,i)=>i);
}
function offsets([a,b,c,d]){return [diff(b,a),diff(c,d)];}
export function arms(s,i){
  if(s.type==='pond'||locked(s,i))return [];
  return [-1,1].flatMap(sign=>{
    const j=sign<0?i-1:i,k=sign<0?1:0;
    if(!s.points[i+sign])return [];
    const automatic=offsets(controls(s.points,j));
    const [x,,z]=(s.arcs?.[j]??automatic)[k];
    return [{sign,j,k,x,z,automatic}];
  });
}
// Edit plan curvature only. Keep the opposite arm collinear at its own length.
export function aim(s,i,arm,x,z){
  const len=Math.hypot(x,z);
  if(arm&&len<.001)return;
  for(const a of arms(s,i)){
    if(!arm&&!s.arcs?.[a.j])continue;
    const arcs=s.arcs??=Array(s.points.length-1).fill(null);
    const pair=arcs[a.j]??=a.automatic.map(v=>v.slice());
    if(!arm){
      pair[a.k]=a.automatic[a.k];
      if(JSON.stringify(pair)===JSON.stringify(a.automatic))arcs[a.j]=null;
    }else{
      const length=a.sign===arm.sign?Math.min(len,.75*distance(s.points[i],s.points[i+a.sign])):-Math.hypot(a.x,a.z);
      pair[a.k]=[length*x/len,pair[a.k][1],length*z/len];
    }
  }
}
export function split(s,i,t=.5){
  const ps=s.points,ring=s.type==='pond',k=(i+1)%ps.length;
  if(ps.length>=2048||!ps[i]||(!ring&&!k)||!(t>0&&t<1))return false;
  if(ring){
    const p=lerp(ps[i],ps[k],t);
    if(Math.min(distance(ps[i],p),distance(ps[k],p))<.3)return false;
    ps.splice(i+1,0,p);
  }else{
    // de Casteljau subdivision, including the neighbours whose automatic
    // tangents would otherwise change when a new point is inserted.
    const arcs=s.arcs??Array(ps.length-1).fill(null);
    const [a,b,c,d]=spanControls(s,i);
    const ab=lerp(a,b,t),bc=lerp(b,c,t),cd=lerp(c,d,t);
    const e=lerp(ab,bc,t),f=lerp(bc,cd,t),p=lerp(e,f,t);
    if(Math.min(distance(a,p),distance(p,d))<.15)return false;
    if(s.base){
      const u=mix(knot(s,i),knot(s,i+1),t);
      const ref=sourceAt(s,u);
      if(distance(p,ref)>12.01||Math.abs(p[1]-ref[1])>6.01)return false;
      p[3]=ref[3];topology(s);s.knots.splice(i+1,0,u);
    }
    for(const j of [i-1,i+1])if(j>=0&&j<arcs.length&&!arcs[j])arcs[j]=offsets(spanControls(s,j));
    arcs.splice(i,1,offsets([a,ab,e,p]),offsets([p,f,cd,d]));s.arcs=arcs;
    ps.splice(i+1,0,p);
  }
  onInsert(s,i+1);
  if(s.banks?.length)s.banks.splice(i+1,0,[...s.banks[i]]);
  return true;
}
export function removeNode(s,i){
  if(!removable(s,i))return false;
  const n=s.points.length;
  topology(s);
  s.knots?.splice(i,1);
  onDelete(s,i);
  if(s.banks?.length)s.banks.splice(Math.min(i,s.banks.length-1),1);
  if(s.arcs){
    if(i===0)s.arcs.shift();
    else if(i===n-1)s.arcs.pop();
    else s.arcs.splice(i-1,2,null);
    // Let the joined span and its tangent neighbours run smoothly again.
    s.arcs.fill(null,Math.max(0,i-2),Math.min(s.arcs.length,i+1));
  }
  s.points.splice(i,1);
  return true;
}
export function influence(s,i,radius){
  const n=s.points.length;
  return s.points.map((_,j)=>{
    if(locked(s,j))return 0;
    let d=Math.abs(j-i);
    if(s.type==='pond')d=Math.min(d,n-d);
    if(!d)return 1;
    if(d>radius)return 0;
    const u=d/(radius+1);
    return 1-u*u*(3-2*u);
  });
}
// The viewer is Y-up. X and Z are the two plan coordinates.
export function liftNodes(s,start,weights,index,metres){
  if(locked(s,index)||s.type==='river'||s.type==='pond')return 0;
  const limit=(j,delta)=>{
    if(s.type==='ramp')return Math.max(-12,Math.min(12,start[j][1]+delta))-start[j][1];
    const y=start[j][1],origin=anchor(s,j)?.[1]??s.datum;
    // A new trace may already climb more than six metres above its datum.
    return Math.max(Math.min(y,origin-6),Math.min(Math.max(y,origin+6),y+delta))-y;
  };
  const applied=limit(index,metres);
  for(let i=0;i<start.length;i++){
    if(weights[i]&&!locked(s,i))s.points[i][1]=start[i][1]+limit(i,applied*weights[i]);
  }
  return applied;
}
// Always evaluate from the drag snapshot. The final curve must not depend
// on how many pointermove events the browser delivered on the way.
export function translateNodes(s,start,weights,dx,dz,bounds){
  const [l,t,r,b]=bounds;
  for(let i=0;i<start.length;i++){
    const weight=weights[i];if(!weight)continue;
    const p=s.points[i],src=anchor(s,i);
    let x=Math.max(l,Math.min(r,start[i][0]+dx*weight)),z=Math.max(t,Math.min(b,start[i][2]+dz*weight));
    if(src){
      const k=Math.min(1,12/(Math.hypot(x-src[0],z-src[2])||1));
      x=mix(src[0],x,k);z=mix(src[2],z,k);
    }
    p[0]=x;p[2]=z;
  }
}
