import {clamp,depthAt,distance,intersects,isWater,lerp,mix,ringArea,side,smooth} from './shapes.js';

const ground=new Set(['land','roadbed_flat','pedestrian_path','green_curb_side','green_curb_top','curb_back','curb_bottom','curb_front','curb_top']);
function relevant(s,name){
  if(s.type==='ramp')return false;
  if(s.type==='merge')return name==='paint'||(s.level? /^(parapet_|overpass_(shoulder|riser))/.test(name):ground.has(name)&&name!=='roadbed_flat');
  if(name==='paint')return true;
  if(s.type!=='edit'||!s.level)return ground.has(name);
  if(s.level>0)return /^(roadbed_overpass|overpass_|parapet_)/.test(name);
  return /^(roadbed_tunnel|tunnel_wall|portal_guard)/.test(name);
}
export function applies(f,c){
  const b=c.bounds;
  return !c.instanced&&relevant(f.s,c.name)&&intersects(f.bounds,[b.min[0],b.min[2],b.max[0],b.max[2]]);
}
const unit=n=>Math.hypot(...n);
function normal(a,b,c){
  const x=b[0]-a[0],y=b[1]-a[1],z=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2];
  return [y*w-z*v,z*u-x*w,x*v-y*u];
}
function packNormal([x,y,z]){
  const n=Math.abs(x)+Math.abs(y)+Math.abs(z)||1;
  x/=n;y/=n;
  if(z<0)[x,y]=[(1-Math.abs(y))*(x<0?-1:1),(1-Math.abs(x))*(y<0?-1:1)];
  return (Math.round(x*32767)&65535)|(Math.round(y*32767)<<16);
}
const bits=new Float32Array(1),words=new Uint32Array(bits.buffer);
function word(x){bits[0]=x;return words[0];}
function mesh(){
  const data=[],idx=[],bounds={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]};
  function vertex(p,n,m,u=p[0],v=p[2],t=0){
    for(let i=0;i<3;i++){bounds.min[i]=Math.min(bounds.min[i],p[i]);bounds.max[i]=Math.max(bounds.max[i],p[i]);}
    data.push(word(p[0]),word(p[1]),word(p[2]),n,word(u),word(v),m|0x80000000,word(t));
    return data.length/8-1;
  }
  function triangle(a,b,c,m,both=false){
    const norm=normal(a,b,c);
    if(unit(norm)<1e-8)return;
    const flip=norm[1]<0;
    for(let i=0;i<=(both?1:0);i++){
      const n=packNormal((flip!==!!i)?norm.map(x=>-x):norm);
      const ix=vertex(a,n,m),iy=vertex(b,n,m),iz=vertex(c,n,m);
      if(flip!==!!i)idx.push(ix,iz,iy);else idx.push(ix,iy,iz);
    }
  }
  function quad(a,b,c,d,m,both=false){triangle(a,b,c,m,both);triangle(a,c,d,m,both);}
  return {vertex,triangle,quad,idx,finish(){
    return {vertices:Uint32Array.from(data).buffer,indices:Uint32Array.from(idx).buffer,bounds};
  }};
}
function sweep(out,a,b,l,r,y,m,both=false){
  out.quad(side(a,l,y),side(b,l,y),side(b,r,y),side(a,r,y),m,both);
}
function wall(out,a,b,x,low,high,m){
  out.quad(side(a,x,low),side(b,x,low),side(b,x,high),side(a,x,high),m,true);
}
function column(out,p,r,h,m){
  if(h<.2)return;
  for(let i=0;i<12;i++){
    const q=(j,y)=>[p[0]+r*Math.cos(j*Math.PI/6),p[1]+y,p[2]+r*Math.sin(j*Math.PI/6)];
    out.quad(q(i,0),q(i+1,0),q(i+1,-h),q(i,-h),m,true);
  }
}
export function generatePiers(sites){
  const out=mesh();
  for(const {x,z,top,bottom} of sites){
    if(Number.isFinite(bottom)&&top-bottom>.85)column(out,[x,top,z],.68,top-bottom+.25,10);
  }
  return out.finish();
}
function bank(out,a,b,sign,k,style){
  const x=k*sign;
  if(style==='grass')return;
  const edge=(k+2)*sign;
  wall(out,a,b,x,-1,.6,10);
  sweep(out,a,b,x,edge,.6,7);
  wall(out,a,b,edge,-1,.6,10);
  if(style==='parapet'){
    wall(out,a,b,x,.6,1.48,10);
    wall(out,a,b,x+sign*.24,.6,1.48,10);
    sweep(out,a,b,x,x+sign*.24,1.48,10);
  }
  if(style==='rail'){
    wall(out,a,b,x,.96,1.02,10);wall(out,a,b,x,1.52,1.59,10);
    column(out,side(a,x,1.55),.055,1,10);
  }
}
// Ear clipping for simple, potentially concave closed shorelines.
function pondTop(out,points,y){
  const ps=points.map(p=>[p[0],y,p[2]]);
  if(ringArea(ps)<0)ps.reverse();
  const turn=(a,b,c)=>(b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]);
  while(ps.length>2){
    let ok=false;
    for(let i=0;i<ps.length;i++){
      const a=ps[(i+ps.length-1)%ps.length],b=ps[i],c=ps[(i+1)%ps.length];
      const cross=turn(a,b,c);
      if(cross< -1e-7)continue;
      if(cross>1e-7){
        if(ps.some(p=>p!==a&&p!==b&&p!==c&&turn(a,b,p)>=0&&turn(b,c,p)>=0&&turn(c,a,p)>=0))continue;
        out.triangle(a,b,c,13);
      }
      ps.splice(i,1);ok=true;break;
    }
    if(!ok)throw Error('Проверьте контур пруда');
  }
}
function laneStripe(out,a,b,sign,deck){
  const k=sign<0?'left':'right';
  if(Math.min(a[k]-a.core/2,b[k]-b.core/2)<.55||Math.floor((a.run+b.run)/7)%2)return;
  const edge=(v,d)=>side(v,sign*(v.core/2+d),deck(v,v.core/2)+.028);
  out.quad(edge(a,-.07),edge(b,-.07),edge(b,.07),edge(a,.07),3);
}
function mouthMesh(out,s,{strip,outer,wedge}){
  for(let i=1;i<wedge.length;i++){
    const a=wedge[i-1],b=wedge[i];
    out.quad(a.a,a.b,b.b,b.a,0,true);
  }
  const pr=s.profile,depth=depthAt(s,outer);
  for(let i=1;i<strip.length;i++){
    const a=strip[i-1],b=strip[i];
    const raise=([x,y,z],h)=>[x,y+h,z];
    const kerb=v=>raise(v.edge,pr.curb),top=v=>raise(v.walk,pr.curb);
    const low=v=>raise(v.walk,-depth),base=v=>raise(v.inner,-depth);
    const cap=(v,d=0)=>raise(lerp(v.walk,v.edge,d),pr.curb+.6);
    out.quad(a.inner,b.inner,b.edge,a.edge,0);
    out.quad(a.edge,b.edge,kerb(b),kerb(a),9,true);
    out.quad(kerb(a),kerb(b),top(b),top(a),10);
    out.quad(top(a),top(b),low(b),low(a),9,true);
    out.quad(low(a),low(b),base(b),base(a),10,true);
    out.quad(top(a),top(b),cap(b),cap(a),10,true);
    out.quad(cap(a),cap(b),cap(b,.23),cap(a,.23),10);
    const stripe=(v,d)=>raise(lerp(v.inner,v.edge,d/s.width),.025);
    if(a.t>.35&&i%7<4)out.quad(stripe(a,.21),stripe(b,.21),stripe(b,.35),stripe(a,.35),3);
  }
}
export function generate({s,path,cuts=[],openings=[],mouths=[]}){

  const out=mesh(),k=s.width*.5;
  if(s.type==='pond')pondTop(out,s.points,s.datum+s.height);
  for(const mouth of mouths)mouthMesh(out,s,mouth);
  let pier=0;
  for(let i=1;i<path.length;i++){
    let a=path[i-1],b=path[i];
    if(isWater(s)){
      if(s.type==='river'){
        sweep(out,a,b,-k,k,0,13);
        bank(out,a,b,-1,k,s.banks[a.i][0]);
        bank(out,a,b,1,k,s.banks[a.i][1]);
      }else{
        const len=distance(a.p,b.p)||1,nx=(a.p[2]-b.p[2])/len,nz=(b.p[0]-a.p[0])/len;
        bank(out,{...a,nx,nz},{...b,nx,nz},-Math.sign(ringArea(s.points)),0,s.banks[a.i][0]);
      }
      continue;
    }
    if(cuts.some(([lo,hi])=>a.run>=lo-1e-6&&b.run<=hi+1e-6))continue;
    const ramp=s.type==='ramp',deck=s.type==='bridge'||ramp,tunnel=s.type==='tunnel',pr=s.profile;
    const cross=(v,x)=>-Math.abs(x)*pr.slope/100*(s.base?v.f:ramp?smooth(Math.min(v.run,path.at(-1).run-v.run)/8):1);
    const roof=tunnel?Math.max(...pr.outline.map(p=>p[1])):0;
    if(!s.base&&(!ramp||s.width>=6)&&Math.floor((a.run+b.run)/7)%2===0)sweep(out,a,b,-.07,.07,.022,3);
    for(const sign of [-1,1]){
      if(s.lanes)laneStripe(out,a,b,sign,cross);
      if(s.base)continue;
      // Use both cross-sections, including the underside, rather than a
      // constant-width extrusion along each span.
      const rim=(v,offset=0,h=0)=>{
        const half=sign<0?v.left:v.right;
        return side(v,sign*(half+offset),cross(v,half)+h);
      };
      out.quad(a.p,b.p,rim(b),rim(a),0);
      const run=(a.run+b.run)/2;
      const open=openings.some(o=>sign===o.side&&run>=o.lo&&run<=o.hi)||
        mouths.some(o=>sign!==o.outer&&(o.index?path.at(-1).run-run:run)<o.distanceOut);
      if(open){
        const width=sign<0?pr.left:pr.right;
        out.quad(rim(a),rim(b),rim(b,width),rim(a,width),0);
        continue;
      }
      const paint=(v,d)=>rim(v,d,.021-d*pr.slope/100);
      out.quad(paint(a,-.28),paint(b,-.28),paint(b,-.14),paint(a,-.14),3);
      if(tunnel){
        const top=v=>side(v,sign<0?-v.left:v.right,Math.min(depthAt(s,sign)+.05,Math.max(.15,v.old[1]-v.p[1]+.3)));
        out.quad(rim(a,0,-.1),rim(b,0,-.1),top(b),top(a),6,true);
      }else{
        const outer=sign<0?pr.left:pr.right;
        const walk=(v,d,h=0)=>rim(v,d,h+pr.curb);
        const bottom=v=>deck?side(v,sign*(outer+(sign<0?v.left:v.right)),-depthAt(s,sign)):walk(v,outer,-.4);
        out.quad(rim(a),rim(b),walk(b,0),walk(a,0),9,true);
        out.quad(walk(a,0),walk(b,0),walk(b,outer),walk(a,outer),deck?10:7);
        out.quad(bottom(a),bottom(b),walk(b,outer),walk(a,outer),9,true);
        if(deck){
          for(const d of [outer,outer-.2])out.quad(walk(a,d),walk(b,d),walk(b,d,.6),walk(a,d,.6),10,true);
          out.quad(walk(a,outer,.6),walk(b,outer,.6),walk(b,outer-.2,.6),walk(a,outer-.2,.6),10);
        }
      }
    }
    if(deck||(tunnel&&Math.min(a.old[1]-a.p[1],b.old[1]-b.p[1])>=roof+.05)){
      const xy=(v,[u,h])=>side(v,u*((u<0?v.left:v.right)+(deck?(u<0?pr.left:pr.right):0)),deck?-h:h);
      for(let j=1;j<pr.outline.length;j++){
        const c=pr.outline[j-1],d=pr.outline[j];
        out.quad(xy(a,c),xy(b,c),xy(b,d),xy(a,d),deck?10:6,true);
      }
      if(deck&&!ramp&&a.l-pier>26&&a.p[1]-a.old[1]>depthAt(s,0)+1){
        column(out,side(a,0,-depthAt(s,0)+.05),.78,a.p[1]-a.old[1]+.5,10);pier=a.l;
      }
    }
  }
  return out.finish();
}

export function generateJoint({center,ring,walks}){
  const out=mesh();
  ring.forEach((v,i)=>out.triangle(center,v,ring[(i+1)%ring.length],0));
  const top=({p,curb})=>[p[0],p[1]+curb,p[2]];
  for(const arc of walks)for(let i=1;i<arc.length;i++){
    const a=arc[i-1],b=arc[i];
    out.quad(a.p,b.p,top(b),top(a),9,true);
    out.quad(top(a),top(b),b.outer,a.outer,7);
  }
  return out.finish();
}

function displace(v,fields,name){
  const [x,y,z]=v;
  let px=x,py=y,pz=z,material=null;
  for(const field of fields){
    const s=field.s,h=s.type==='junction'||s.type==='merge'?field.nearest(px,pz):field.nearest(x,z);
    if(!h)continue;
    if(s.type==='merge'){
      const gate=1-smooth((Math.abs(py-h.y)-1.22)/.48);
      py=mix(py,Math.min(py,h.y-.10),gate*h.weight);
    }else if(s.type==='junction'){
      // Lay the original curb, paint and terrain under the shared platform.
      // Keep other elevations and the existing approach beyond the seam.
      const gate=1-smooth((Math.abs(y-h.y)-.8)/.8);
      py=mix(py,Math.min(py,h.y-.08),gate*h.weight);
    }else if(s.type==='edit'){
      const delta=Math.abs(y-h.old[1]);
      const gate=1-smooth((delta-(s.level?1.8:1.3))/1.5);
      if(!gate)continue;
      const pr=s.profile,edge=s.level?1:2;
      const weight=gate*(1-smooth((h.d-edge)/12));
      const walk=s.level<0?0:((h.side<0?pr.left:pr.right)-edge)*clamp(h.d/edge,0,1)*h.f;
      const d=((h.half-h.old[3]*.5)*clamp(h.dist/(.5*h.old[3]),0,1)+walk)*h.side;
      px+=weight*(h.p[0]-h.old[0]+h.nx*d);
      pz+=weight*(h.p[2]-h.old[2]+h.nz*d);
      let rise=-pr.slope*.01*Math.min(h.dist/(h.old[3]*.5||1),1)*h.half;
      if(h.d>=0&&s.level>=0)rise+=(pr.curb-.10)*clamp(h.d/.17,0,1);
      if(s.level>0&&/^overpass_(bottom|side|riser)/.test(name)){
        const u=h.side*h.dist/(h.old[3]*.5+edge);
        rise+=(1-depthAt(s,u))*(name==='overpass_bottom'?1:clamp(h.old[1]-y,0,1));
      }
      py+=weight*(h.p[1]-h.old[1]+h.f*rise);
    }else if(isWater(s)){
      if(name==='paint'&&Math.abs(y-s.datum)>3)continue;
      const grass=h.bank==='grass',edge=h.d;
      if(edge>7)continue;
      const y0=grass?h.y+clamp(.24*edge,-1.7,.32):h.y+mix(-.5,.57,smooth((edge+.25)/1.9));
      py=mix(y0,py,smooth((edge-(grass?0:2))/(grass?7:5)));
      if(edge<(grass?4.5:2.1))material=grass?2:10;
    }else{
      const dz=h.p[1]-h.old[1];
      if(name==='paint'&&Math.abs(y-h.old[1])>2.7)continue;
      if(s.type==='bridge'&&dz>1.3)continue;
      if(s.type==='tunnel'){
        if(-dz>=Math.max(...s.profile.outline.map(p=>p[1]))+.3)continue;
        py=mix(h.y-.065,py,smooth((h.d+.12)/.65));
      }else{
        const extent=h.side<0?s.profile.left:s.profile.right;
        const target=h.y-.055-Math.min(h.dist,h.half)*s.profile.slope*.01+smooth((h.d+.12)/.36)*s.profile.curb;
        py=mix(target,py,smooth((h.d-extent)/4));
      }
    }
  }
  return [px,py,pz,material];
}

// Re-triangulate near the corridor only. The edge test is symmetric, so the
// two triangles meeting at a tile border insert the same midpoint.
export function deform(block,fields,name){
  const floats=new Float32Array(block.vertices),bits=new Uint32Array(block.vertices),indices=new Uint32Array(block.indices);
  const out=mesh(),points=new Map();
  const get=i=>{
    if(!points.has(i)){
      const j=i*8;points.set(i,[floats[j],floats[j+1],floats[j+2],floats[j+4],floats[j+5],floats[j+7],bits[j+3]]);
    }
    return points.get(i);
  };
  const transform=p=>p.shifted??=displace(p,fields,name);
  const midpoint=(a,b)=>[...lerp(a.slice(0,6),b,.5),a[6]];
  const regions=fields.map(f=>({box:f.bounds,step:f.s.type==='merge'?.55:f.s.type==='junction' ? .6 : f.s.type==='tunnel'?1.1:isWater(f.s)?1.8:
    name==='overpass_bottom'&&f.s.profile.outline.some(p=>p[1]!==1)?.8:3}));
  let changed=false;
  function split(a,b,c,m,depth){
    if(out.idx.length>2600000)throw Error('Слишком много деталей в одном тайле. Сократите контур.');
    const extent=[Math.min(a[0],b[0],c[0]),Math.min(a[2],b[2],c[2]),Math.max(a[0],b[0],c[0]),Math.max(a[2],b[2],c[2])];
    let step=Infinity;
    for(const r of regions)if(intersects(r.box,extent))step=Math.min(step,r.step);
    if(step!==Infinity&&depth<19){
      const ab=distance(a,b),bc=distance(b,c),ca=distance(c,a);
      if(Math.max(ab,bc,ca)>step){
        let u=a,v=b,w=c;
        if(bc>=ab&&bc>=ca)[u,v,w]=[b,c,a];else if(ca>=ab)[u,v,w]=[c,a,b];
        const p=midpoint(u,v);
        split(u,p,w,m,depth+1);split(p,v,w,m,depth+1);return;
      }
    }
    const A=transform(a),B=transform(b),C=transform(c);
    const moved=(p,q)=>Math.abs(p[0]-q[0])+Math.abs(p[1]-q[1])+Math.abs(p[2]-q[2])>1e-6;
    const movedFace=moved(a,A)||moved(b,B)||moved(c,C);
    if(movedFace||A[3]!=null||B[3]!=null||C[3]!=null)changed=true;
    const n=movedFace?packNormal(normal(A,B,C)):null;
    const mat=A[3]??B[3]??C[3]??m;
    for(const p of [a,b,c]){
      if(!movedFace&&p.id!=null)out.idx.push(p.id);
      else{
        const id=out.vertex(transform(p),n??p[6],mat,p[3],p[4],p[5]);
        if(!movedFace)p.id=id;
        out.idx.push(id);
      }
    }
  }
  for(let i=0;i<indices.length;i+=3)split(get(indices[i]),get(indices[i+1]),get(indices[i+2]),bits[indices[i]*8+6],0);
  return changed?out.finish():null;
}
