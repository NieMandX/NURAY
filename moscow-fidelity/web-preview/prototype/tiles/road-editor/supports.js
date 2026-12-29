import {box,closest,depthAt,intersects,samples} from './shapes.js';
import {at} from './junction.js';

// Support heights are taken from the loaded ground triangles. Never use a
// picked roof, the host bridge elevation or a fixed ground plane as footing.
export function pierSites(fields,roads){
  const sites=[];
  const edited=new Set(fields.map(f=>f.s.id));
  const obstacles=[...roads.filter(s=>!s.reference&&!edited.has(s.id)),...fields.map(f=>f.s)];
  for(const {s,path} of fields){
    if(s.type!=='ramp')continue;
    const length=path.at(-1).run,count=Math.ceil(length/32);
    if(count<2)continue;
    const area=box(path.map(v=>v.p),38);
    const blockers=obstacles.filter(o=>o.id!==s.id&&o.level>=0&&intersects(area,box(o.points,12)))
      .map(o=>o.type?samples(o):o.points.map(p=>({p,w:p[3]??o.width})));
    const full=(p,line)=>line.some((a,i)=>{
      if(!i)return false;
      const b=line[i-1];
      const width=Math.max(a.left??a.w/2,a.right??a.w/2,b.left??b.w/2,b.right??b.w/2)+2.5;
      return closest(p[0],p[2],a.p,b.p).d2<width*width;
    });
    let last=0;
    for(let i=1;i<count;i++){
      for(const delta of [0,4,-4,8,-8]){
        const d=length*i/count+delta;
        if(d<last+12||d>length-12)continue;
        const v=at(path,d);
        if(blockers.some(line=>full(v.p,line)))continue;
        const [x,y,z]=v.p;
        sites.push({x,z,top:y-depthAt(s,0)+.04,bottom:-Infinity});
        last=d;break;
      }
    }
  }
  return sites;
}
export function inTile(sites,c){
  if(c.instanced||c.name!=='land')return [];
  const {min,max}=c.bounds;
  return sites.filter(({x,z})=>x>=min[0]&&x<=max[0]&&z>=min[2]&&z<=max[2]);
}
export function measureGround(sites,{vertices,indices}){
  const ps=new Float32Array(vertices),index=new Uint32Array(indices);
  for(let i=0;i<index.length;i+=3){
    const j=index[i]*8,k=index[i+1]*8,l=index[i+2]*8;
    const ax=ps[j],az=ps[j+2],bx=ps[k]-ax,bz=ps[k+2]-az,cx=ps[l]-ax,cz=ps[l+2]-az;
    const det=bx*cz-bz*cx;
    if(Math.abs(det)<1e-8)continue;
    for(const p of sites){
      const x=p.x-ax,z=p.z-az;
      const u=(x*cz-z*cx)/det,v=(z*bx-x*bz)/det;
      if(u>=-1e-6&&v>=-1e-6&&u+v<=1.000001)
        p.bottom=Math.max(p.bottom,ps[j+1]*(1-u-v)+ps[k+1]*u+ps[l+1]*v);
    }
  }
}
