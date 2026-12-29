import {dimensions} from './width.js';
// Metres in the viewer's local X (east), Y (up), Z (south) frame.
export const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
import {mix,lerp,distance,bezier,controls,spanControls} from './spline.js';
export {mix,lerp,distance,split} from './spline.js';
export const isWater=s=>s.type==='river'||s.type==='pond';
export const sections={
  slab:{title:'Плита',line:[[-1,1],[-.68,1],[0,1],[.68,1],[1,1]]},
  box:{title:'Короб',line:[[-1,.32],[-.72,.32],[-.54,2.1],[0,2.1],[.54,2.1],[.72,.32],[1,.32]]},
  beam:{title:'Балки',line:[[-1,.3],[-.78,.3],[-.73,1.8],[-.48,1.8],[-.43,.3],[.43,.3],[.48,1.8],[.73,1.8],[.78,.3],[1,.3]]},
  flat:{title:'Плоский',line:[[-1,5.25],[-.65,5.25],[0,5.25],[.65,5.25],[1,5.25]]},
  arch:{title:'Свод',line:[[-1,3.8],[-.86,4.7],[-.6,5.6],[0,6.1],[.6,5.6],[.86,4.7],[1,3.8]]}
};
export function profile(level){
  const edge=level?1:2;
  return {left:edge,right:edge,curb:.1,slope:0,
    outline:structuredClone(sections[level<0?'flat':'slab'].line)};
}
export function depthAt(s,u){
  const points=s.profile.outline;
  for(let i=1;i<points.length;i++){
    const [x,y]=points[i],[px,py]=points[i-1];
    if(u<=x)return mix(py,y,clamp((u-px)/(x-px),0,1));
  }
  return points.at(-1)[1];
}
export function smooth(t){t=clamp(t,0,1);return t*t*(3-2*t);}
export function makeEdit(row){
  const base=row.points.map(p=>p.slice());
  if(base.length===2)base.splice(1,0,lerp(base[0],base[1],.5));
  return {type:'edit',id:row.id,level:row.level,base,points:base.map(p=>p.slice()),
    width:row.width,originalWidth:row.width,height:0,estimated:row.estimated,profile:profile(row.level)};
}
export function makeNew(type,id,points){
  const water=isWater({type});
  const height=type==='bridge'?8:type==='tunnel'?-8:water?-.6:0;
  const level=type==='bridge'||type==='ramp'?1:type==='tunnel'?-1:0;
  const width=type==='river'?22:8;
  const edges=type==='pond'?points.length:points.length-1;
  return {type,id,points:points.map(p=>p.slice(0,3)),width,level,height,profile:profile(level),
    datum:Math.min(...points.map(p=>p[1])),banks:water?Array.from({length:edges},()=>['grass','grass']):[]};
}
export function ringArea(poly){
  return poly.reduce((sum,p,i)=>{const q=poly[(i+1)%poly.length];return sum+p[0]*q[2]-p[2]*q[0];},0)/2;
}
export function crossing(a,b,c,d){
  const dx=b[0]-a[0],dz=b[2]-a[2],ex=d[0]-c[0],ez=d[2]-c[2];
  const det=dx*ez-ex*dz;
  if(Math.abs(det)<1e-8)return;
  const x=c[0]-a[0],z=c[2]-a[2],u=(x*ez-z*ex)/det,v=(x*dz-z*dx)/det;
  if(u>=-1e-8&&u<=1+1e-8&&v>=-1e-8&&v<=1+1e-8)return [clamp(u,0,1),clamp(v,0,1)];
}
export function validRing(ps){
  if(ps.length<3||Math.abs(ringArea(ps))<3)return false;
  const n=ps.length;
  for(let i=0;i<n;i++){
    if(distance(ps[i],ps[(i+1)%n])<.3)return false;
    for(let j=i+2;j<n;j++){
      if(i===0&&j===n-1)continue;
      if(crossing(ps[i],ps[(i+1)%n],ps[j],ps[(j+1)%n]))return false;
    }
  }
  return true;
}
export function inside(x,z,points){
  let odd=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if((a[2]>z)!==(b[2]>z)&&x<(b[0]-a[0])*(z-a[2])/(b[2]-a[2])+a[0])odd=!odd;
  }
  return odd;
}
export function samples(s){
  const pond=s.type==='pond',src=s.base||s.points;
  const len=src.length,stations=[0],out=[];
  for(let i=1;i<(pond?len+1:len);i++)stations.push(stations[i-1]+distance(src[i-1],src[i%len]));
  const total=Math.max(.01,stations.at(-1)),taper=Math.min(total*.48,Math.max(10,s.width*1.6));
  let i=0;
  // Include all original spans, even across a deleted control point. A
  // separate sequence of stations maps these onto the new control polygon.
  for(let j=0;j<stations.length-1;j++){
    const a=src[j],b=src[(j+1)%len],orig=pond?null:controls(src,j);
    let start=j;
    while(start<j+1){
      const lo=s.knots?.[i]??i,hi=s.knots?.[i+1]??i+1;
      const end=Math.min(j+1,hi),last=end===stations.length-1;
      const arc=pond?null:spanControls(s,i);
      const span=distance(a,b)*(end-start);
      const n=Math.max(isWater(s)?2:6,Math.ceil(span/(isWater(s)?1.75:1)),!pond&&s.arcs?.[i]?8:0);
      for(let m=0;m<n+Number(last);m++){
        const u=mix(start,end,m/n),t=(u-lo)/(hi-lo),l=mix(stations[j],stations[j+1],u-j);
        const p=pond?lerp(a,b,t):bezier(arc,t);
        const old=s.base?bezier(orig,u-j):p.slice();
        const tail=Math.min(l,total-l);
        const f=s.base?smooth(tail/taper):s.level?smooth(tail/(total*.33)):1;
        p[1]=isWater(s)?s.datum+s.height:p[1]+f*s.height;
        const w=s.base?old[3]+(s.width-s.originalWidth)*f:s.width;
        out.push({old,p,i,t,l,total,f,w:Math.max(2,w)});
      }
      if(end===hi)i++;
      start=end;
    }
  }
  for(let i=0;i<out.length;i++){
    const a=out[Math.max(0,i-1)].p,b=out[Math.min(out.length-1,i+1)].p;
    const d=distance(a,b)||1;
    out[i].nx=(a[2]-b[2])/d;out[i].nz=(b[0]-a[0])/d;
  }
  if(!isWater(s))dimensions(s,out);
  // The ramp's editable ordinates are residuals in metres. Its grade
  // follows plan arc length, independent of how the user divides the curve.
  if(s.type==='ramp'){
    const [a,b]=s.ends,L=out.at(-1).run||1;
    for(const v of out){
      const t=v.run/L,u=1-t;
      v.f=16*t*t*u*u;
      v.p[1]=mix(a.y,b.y,smooth(t))+L*t*u*(a.grade*u-b.grade*t)+
        s.height*v.f+v.old[1];
    }
    out[0].nx=-a.dz;out[0].nz=a.dx;
    out.at(-1).nx=-b.dz;out.at(-1).nz=b.dx;
  }
  return out;
}
export const side=(v,k,y=0)=>[v.p[0]+k*v.nx,v.p[1]+y,v.p[2]+k*v.nz];
export function closest(x,z,a,b){
  const dx=b[0]-a[0],dz=b[2]-a[2];
  const t=clamp(((x-a[0])*dx+(z-a[2])*dz)/(dx*dx+dz*dz||1),0,1);
  const u=x-a[0]-t*dx,v=z-a[2]-t*dz;
  return {t,d2:u*u+v*v,side:dx*v-dz*u>0?1:-1};
}
export const intersects=(a,b)=>a[2]>=b[0]&&a[0]<=b[2]&&a[3]>=b[1]&&a[1]<=b[3];
export function box(points,k=0){
  let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
  for(const p of points){l=Math.min(l,p[0]);r=Math.max(r,p[0]);b=Math.min(b,p[2]);t=Math.max(t,p[2]);}
  return [l-k,b-k,r+k,t+k];
}
export function field(s){
  const path=samples(s),pond=s.type==='pond',water=isWater(s);
  const radius=pond?9:path.reduce((r,e)=>Math.max(r,e.old[3]||0,2*(e.left||0),2*(e.right||0)),s.width)*.5+16;
  const bounds=box(path.map(v=>v.old),radius);
  const cells=new Map(),cell=24;
  for(let i=0;i<path.length-1;i++){
    const v=path[i],w=path[i+1];
    const [l,b,r,t]=box([v.old,w.old],radius);
    for(let x=Math.floor(l/cell);x<=Math.floor(r/cell);x++)
      for(let z=Math.floor(b/cell);z<=Math.floor(t/cell);z++){
        const key=x*65536+z;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(i);
      }
  }
  function nearest(x,z){
    let best=Infinity,index=-1,hit;
    const items=cells.get(Math.floor(x/cell)*65536+Math.floor(z/cell));
    if(items)for(const i of items){
      const h=closest(x,z,path[i].old,path[i+1].old);
      if(h.d2<best){best=h.d2;index=i;hit=h;}
    }
    const inner=pond&&inside(x,z,s.points);
    if(best>radius*radius)return inner?{bank:'grass',d:-radius,y:s.datum+s.height}:null;
    const a=path[index],b=path[index+1],t=hit.t;
    const old=lerp(a.old,b.old,t),p=lerp(a.p,b.p,t);
    const dist=Math.sqrt(best),w=mix(a.w,b.w,t),key=hit.side<0?'left':'right';
    const half=water?w*.5:mix(a[key],b[key],t);
    const d=pond?(inner?-dist:dist):dist-(s.base?old[3]*.5:half);
    return {old,p,d,y:p[1],w,half,dist,side:hit.side,f:mix(a.f,b.f,t),nx:mix(a.nx,b.nx,t),nz:mix(a.nz,b.nz,t),
      bank:water?s.banks[a.i][pond||hit.side<0?0:1]:null};
  }
  return {s,path,bounds,nearest};
}
export function clearance(s,others){
  const line=samples(s);let gap=Infinity,grade=0,count=0;
  const limit=box(line.map(v=>v.p));
  for(let i=1;i<line.length;i++){
    const a=line[i-1].p,b=line[i].p;
    grade=Math.max(grade,Math.abs(a[1]-b[1])/Math.max(.01,distance(a,b)));
  }
  for(const other of others){
    if(other.id===s.id||isWater(other)||!intersects(limit,box(other.points)))continue;
    const ps=other.type?samples(other).map(v=>v.p):other.points;
    for(let i=1;i<ps.length;i++)for(let j=1;j<line.length;j++){
      const a=line[j-1],b=line[j],v=ps[i-1],w=ps[i];
      const hit=crossing(a.p,b.p,v,w);
      if(!hit)continue;
      const l=mix(a.l,b.l,hit[0]);if(l<1||l>a.total-1)continue;
      const dy=Math.abs(mix(a.p[1],b.p[1],hit[0])-mix(v[1],w[1],hit[1]));
      if(other.level===s.level&&s.type!=='ramp'&&other.type!=='ramp'&&dy<=.65)continue;
      const upper=mix(a.p[1],b.p[1],hit[0])>mix(v[1],w[1],hit[1])?s:other;
      const thickness=upper.level>0&&upper.profile?Math.max(...upper.profile.outline.map(p=>p[1])):1;
      gap=Math.min(gap,dy-thickness);count++;
    }
  }
  return {gap,grade,count};
}
