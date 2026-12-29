import {box,clamp,closest,crossing,distance,field,intersects,lerp,makeEdit,mix,samples,side,smooth} from './shapes.js';

const surface=s=>!s.reference&&!s.level&&(!s.type||s.type==='street'||s.type==='edit');
const extent=f=>box(f.path.map(v=>v.p),.001);
const blend=(a,b,t)=>{
  if(t===0||t===1)return t===0?a:b;
  const v={p:lerp(a.p,b.p,t),old:lerp(a.old,b.old,t)};
  for(const key of ['left','right','core','w','nx','nz','f','l','run'])v[key]=mix(a[key],b[key],t);
  const d=Math.hypot(v.nx,v.nz)||1;v.nx/=d;v.nz/=d;
  return v;
};
export function at(path,run){
  const i=path.findIndex(v=>v.run>=run);
  if(i<0)return path.at(-1);
  if(!i)return path[0];
  const a=path[i-1],b=path[i];
  return blend(a,b,(run-a.run)/(b.run-a.run||1));
}

// Snap a new, at-grade endpoint only to an axis under the pointer. Reject
// other decks even if their plan projections are identical.
export function snapStreet(p,roads){
  let best=Infinity,point=p;
  const bounds=box([p],24);
  for(const s of roads){
    if(!surface(s)||s.corner===0||!intersects(bounds,box(s.points)))continue;
    const path=samples(s.type?s:makeEdit(s));
    for(let i=1;i<path.length;i++){
      const a=path[i-1],b=path[i],h=closest(p[0],p[2],a.p,b.p);
      if(h.d2>=best)continue;
      const v=blend(a,b,h.t);
      if(Math.abs(v.p[1]-p[1])>.65||Math.sqrt(h.d2)>Math.min(7,(h.side<0?v.left:v.right)+.45))continue;
      point=v.p.slice(0,3);best=h.d2;
    }
  }
  return point;
}
function* hits(a,b){
  for(let i=1;i<a.length;i++){
    const u=a[i-1],v=a[i],bounds=box([u.p,v.p],.0001);
    for(let j=1;j<b.length;j++){
      const x=b[j-1],y=b[j];
      if(Math.max(x.p[0],y.p[0])<bounds[0]||Math.max(x.p[2],y.p[2])<bounds[1]||
        Math.min(x.p[0],y.p[0])>bounds[2]||Math.min(x.p[2],y.p[2])>bounds[3])continue;
      const hit=crossing(u.p,v.p,x.p,y.p);
      if(!hit)continue;
      const av=blend(u,v,hit[0]),bv=blend(x,y,hit[1]);
      if(Math.abs(av.p[1]-bv.p[1])<=.65)yield [av,bv];
    }
  }
}
function arm(f,v,sign){
  const room=sign<0?v.run:f.path.at(-1).run-v.run;
  if(room<.25)return null;
  const angle=Math.atan2(-v.nx*sign,v.nz*sign);
  const key=d=>sign*d<0?'left':'right';
  return {f,v,room,sign,angle,width:d=>v[key(d)],walk:d=>f.s.profile[key(d)],key,cut:1};
}
function solve(pair,radius,pad){
  const arms=pair.flatMap(([f,v])=>[-1,1].map(d=>arm(f,v,d)).filter(Boolean)).sort((a,b)=>a.angle-b.angle);
  if(arms.length<3)return;
  const corners=[];
  for(let i=0;i<arms.length;i++){
    const a=arms[i],b=arms[(i+1)%arms.length];
    const theta=b.angle-a.angle+(i===arms.length-1?Math.PI*2:0);
    if(theta<Math.PI/5||theta>Math.PI*1.1)return;
    const c=Math.cos(theta),s=Math.sin(theta);
    if(theta>Math.PI*.89){
      corners.push({a,b});continue;
    }
    const A=a.width(1)+radius,B=b.width(-1)+radius;
    const ta=(B+c*A)/s,tb=(A+c*B)/s;
    if(ta<0||tb<0)return;
    a.cut=Math.max(a.cut,ta+pad);b.cut=Math.max(b.cut,tb+pad);
    corners.push({a,b,round:true});
  }
  for(const a of arms){
    if(a.room<a.cut)return;
    a.end=at(a.f.path,a.v.run+a.sign*a.cut);
    const heading=Math.atan2(-a.end.nx*a.sign,a.end.nz*a.sign);
    a.heading=heading;
    if(Math.cos(heading-a.angle)<.9)return;
  }
  const spans=pair.map(([f,v])=>{
    const limit=d=>v.run+d*(arms.find(a=>a.f===f&&a.sign===d)?.cut??(d<0?v.run:f.path.at(-1).run-v.run));
    return {f,lo:limit(-1),hi:limit(1)};
  });
  if(spans.some(({f,lo,hi})=>f.cuts?.some(([l,h])=>lo<h+.5&&hi>l-.5)))return;
  return {arms,corners,spans,radius};
}
function patch(plan,pair){
  const {arms,corners,spans,radius}=plan;
  const center=lerp(pair[0][1].p.slice(0,3),pair[1][1].p,.5);
  const ring=[],walks=[];
  function cap(a,d){
    const v=a.end,sign=d*a.sign,k=v[a.key(d)],pr=a.f.s.profile;
    const y=-k*pr.slope/100*(a.f.s.base?v.f:1)+(a.f.s.base ? .035 : 0);
    return {p:side(v,sign*k,y),outer:side(v,sign*(k+a.walk(d)),y+pr.curb),curb:pr.curb};
  }
  for(const {a,b,round} of corners){
    const left=cap(a,-1),right=cap(a,1);
    const mid=a.end.p.slice(0,3);if(a.f.s.base)mid[1]+=.035;
    ring.push(left.p,mid,right.p);
    const walk=[right],next=cap(b,-1);
    if(round){
      // The exact rim at the cut can move by a whole lane on a taper.
      // Intersect offset rays from the actual rims, not the nominal widths.
      const ax=Math.cos(a.heading),az=Math.sin(a.heading),bx=Math.cos(b.heading),bz=Math.sin(b.heading);
      const ox=right.p[0]-az*radius,oz=right.p[2]+ax*radius;
      const dx=next.p[0]+bz*radius-ox,dz=next.p[2]-bx*radius-oz;
      const det=ax*bz-az*bx;
      if(det<.15)return;
      const da=(bx*dz-bz*dx)/det,db=(ax*dz-az*dx)/det;
      if(da<0||db<0)return;
      const pivot=[ox-da*ax,center[1],oz-da*az];
      const turn=Math.atan2(det,ax*bx+az*bz)-Math.PI;
      const n=Math.max(5,Math.ceil(radius*Math.abs(turn)/.85));
      const ya=mix(right.p[1],center[1],clamp(da/a.cut,0,1));
      const yb=mix(next.p[1],center[1],clamp(db/b.cut,0,1));
      for(let j=0;j<=n;j++){
        const t=j/n,r=a.heading-Math.PI/2+t*turn;
        pivot[1]=mix(ya,yb,smooth(t));
        const curb=mix(right.curb,next.curb,t);
        const offset=(d,h)=>[pivot[0]+Math.cos(r)*d,pivot[1]+h,pivot[2]+Math.sin(r)*d];
        const p=offset(radius,0);
        walk.push({p,curb,outer:offset(Math.max(.05,radius-mix(a.walk(1),b.walk(-1),t)),curb)});
        ring.push(p);
      }
    }
    walk.push(next);walks.push(walk);
  }
  // Reject folded fans on tight curves. Leave the prior road untouched.
  const triangles=[];
  for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length];
    const x=p[0]-center[0],z=p[2]-center[2],u=q[0]-center[0],v=q[2]-center[2],det=x*v-z*u;
    if(det<-.001)return;
    if(det>1e-8)triangles.push({x,z,u,v,det,p,q});
  }
  for(const {f,lo,hi} of spans)(f.cuts??=[]).push([lo,hi]);
  const bounds=box(ring,1);
  return {s:{type:'junction'},arms,center,ring,walks,bounds,radius,
    nearest(x,z){
      if(x<bounds[0]||x>bounds[2]||z<bounds[1]||z>bounds[3])return;
      const dx=x-center[0],dz=z-center[2];
      for(const v of triangles){
        const a=(dx*v.v-dz*v.u)/v.det,b=(dz*v.x-dx*v.z)/v.det;
        if(a< -1e-6||b< -1e-6)continue;
        if(a+b>1.08)return;
        return {y:center[1]*(1-a-b)+a*v.p[1]+b*v.q[1],weight:1-smooth((a+b-.97)/.11)};
      }
    }};
}

// Each pair is visited once. Computed cuts are transient and never become
// user edits. Rebuilding the graph removes stale joins after a move or undo.
export function network(edits,roads=[],previewOnly=false){
  const fields=previewOnly?edits.filter(surface).map(s=>({s,path:samples(s)})):edits.map(field);
  const joints=[],skipped=new Set();
  const sources=new Map(),edited=new Set(edits.map(s=>s.id));
  const active=fields.filter(f=>surface(f.s)&&f.s.corner>0);
  const candidates=fields.filter(f=>surface(f.s)&&f.s.corner!==0);
  for(const f of candidates)f.extent=extent(f);
  const catalogue=active.length?roads.filter(r=>surface(r)&&!edited.has(r.id)).map(r=>[r,box(r.points,3)]):[];
  function connect(f,g){
    if(!intersects(f.extent,g.extent))return;
    let previous;
    for(const [a,b] of hits(f.path,g.path)){
      if(previous&&distance(previous,a.p)<.2)continue;
      previous=a.p;
      const endpoint=(v,path)=>v.run<.25||path.at(-1).run-v.run<.25;
      // A simple end-to-end continuation does not need a junction platform.
      if(endpoint(a,f.path)&&endpoint(b,g.path))continue;
      const pair=[[f,a],[g,b]],radius=Math.min(f.s.corner,g.s.corner??Infinity);
      // A widening approach may need a little more room for the same
      // radius. Only a successful fit commits its cuts to both roads.
      let joint;
      for(const pad of [2,3.5,5,8,1]){
        const plan=solve(pair,radius,pad);
        if(plan&&(joint=patch(plan,pair)))break;
      }
      if(joint)joints.push(joint);
      else{skipped.add(f.s.id);skipped.add(g.s.id);}
    }
  }
  const seen=new Set();
  for(const f of active){
    seen.add(f);
    for(const g of candidates)if(!seen.has(g))connect(f,g);
    for(const [r,b] of catalogue){
      if(!intersects(f.extent,b))continue;
      if(!sources.has(r.id)){
        const s=makeEdit(r),path=samples(s);
        sources.set(r.id,{s,path,extent:box(path.map(v=>v.p),.001)});
      }
      connect(f,sources.get(r.id));
    }
  }
  for(const f of fields)if(f.cuts){
    const extra=f.cuts.flat().map(d=>at(f.path,d)).filter(v=>!f.path.includes(v));
    f.path=[...f.path,...extra].sort((a,b)=>a.run-b.run);
  }
  return {fields,joints,skipped};
}
