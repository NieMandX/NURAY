import {box,closest,distance,intersects,isWater,makeEdit,mix,samples,side,smooth} from './shapes.js';

const thickness=s=>s.level>0&&s.profile?Math.max(...s.profile.outline.map(p=>p[1])):1;
const fall=(s,v)=>.01*s.profile.slope*(s.base?v.f:1);

// Preview estimate: sample the paved width every metre or less, then
// project onto the nearest section of any overlapping road corridor.
// Include side lanes, cambers and the thickness of the upper deck.
export function rampClearance(s,roads){
  const path=samples(s),length=path.at(-1).run;
  let gap=Infinity,grade=0,spot=null,tight=false;
  const cells=new Map(),cell=16,bounds=box(path.map(v=>v.p),24);
  for(const row of roads){
    if(row.id===s.id||row.reference||isWater(row)||!intersects(bounds,box(row.points,32)))continue;
    const host=row.type?row:makeEdit(row),line=samples(host);
    const depth=thickness(host);
    const joint=s.links.findIndex(l=>l.id===row.id);
    for(let i=1;i<line.length;i++){
      const a=line[i-1],b=line[i];
      const area=box([a.p,b.p],Math.max(a.left,a.right,b.left,b.right));
      if(!intersects(bounds,area))continue;
      const segment={a,b,depth,joint,host};
      for(let x=Math.floor(area[0]/cell);x<=Math.floor(area[2]/cell);x++)
        for(let z=Math.floor(area[1]/cell);z<=Math.floor(area[3]/cell);z++){
          const key=x*65536+z;
          if(!cells.has(key))cells.set(key,[]);
          cells.get(key).push(segment);
        }
    }
  }
  const slab=thickness(s);
  for(let i=0;i<path.length;i++){
    const a=path[i-1],v=path[i],end=length-v.run;
    if(a){
      const step=distance(a.p,v.p);
      grade=Math.max(grade,Math.abs(a.p[1]-v.p[1])/Math.max(.01,step));
      const bend=Math.hypot(v.nx-a.nx,v.nz-a.nz);
      if(bend*Math.max(v.left+s.profile.left,v.right+s.profile.right)>step*.98)tight=true;
    }
    const n=Math.ceil(v.w),slope=fall(s,v)*smooth(Math.min(v.run,end)/8);
    for(let j=0;j<=n;j++){
      const k=mix(-v.left,v.right,j/n),p=side(v,k,-slope*Math.abs(k));
      const list=cells.get(Math.floor(p[0]/cell)*65536+Math.floor(p[2]/cell));
      if(!list)continue;
      for(const {a,b,depth,joint,host} of list){
        const h=closest(p[0],p[2],a.p,b.p);
        if(h.t===0||h.t===1){
          // Do not extend an end section into a round disk beyond the road.
          const q=h.t===0?a.p:b.p;
          const longitudinal=(p[0]-q[0])*(b.p[0]-a.p[0])+(p[2]-q[2])*(b.p[2]-a.p[2]);
          if(Math.abs(longitudinal)>1e-5)continue;
        }
        const key=h.side<0?'left':'right';
        if(h.d2>mix(a[key],b[key],h.t)**2)continue;
        const y=mix(a.p[1],b.p[1],h.t)-mix(fall(host,a),fall(host,b),h.t)*Math.sqrt(h.d2);
        const dy=p[1]-y,d=Math.abs(dy)-(dy>0?slab:depth);
        // Some divided carriageways have two opposite axes describing
        // the same deck. Suppress only the tangent, coplanar contact at
        // the attached rim, never a transverse crossing or another level.
        const index=v.run<end?0:1,tip=s.ends[index];
        if(Math.min(v.run,end)<22&&Math.abs(dy)<.65&&tip.level===host.level){
          const lateral=Math.abs((a.p[0]-tip.x)*tip.dz-(a.p[2]-tip.z)*tip.dx);
          const tangent=Math.abs(a.nz*tip.dx-a.nx*tip.dz);
          if(tangent>.965&&(joint===index||Math.abs(lateral-a[key]-s.width/2+.16)<1.25))continue;
        }
        if(d<gap){gap=d;spot=p;}
      }
    }
  }
  return {gap,grade,spot,tight};
}
