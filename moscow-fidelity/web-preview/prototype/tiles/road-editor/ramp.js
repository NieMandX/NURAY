import {box,clamp,closest,distance,isWater,makeEdit,makeNew,mix,samples,side,smooth,split} from './shapes.js';
import {at} from './junction.js';

export const hostRoad=r=>r&&!r.reference&&r.level>=0&&!isWater(r)&&r.type!=='ramp';
const asRoad=r=>r.type?r:makeEdit(r);
const half=(v,sign)=>sign<0?v.left:v.right;
const sign=x=>x<0?-1:1;
const dot=(a,b,x,z)=>(b[0]-a[0])*x+(b[2]-a[2])*z;
const station=(path,d)=>at(path,clamp(d,0,path.at(-1).run));
const fall=(road,v)=>road.profile.slope*.01*(road.base?v.f:1);

// Store a stable road identity and normalized station, never a triangle or
// node number. A new lane or a subdivision may change both of those.
export function locateRamp(row,point){
  if(!hostRoad(row))throw Error('Выберите наземную дорогу или эстакаду.');
  const path=samples(asRoad(row)),length=path.at(-1).run;
  let best=Infinity,run;
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i],h=closest(point[0],point[2],a.p,b.p);
    const d=h.d2+(point[1]-mix(a.p[1],b.p[1],h.t))**2;
    if(d<best){best=d;run=mix(a.run,b.run,h.t);}
  }
  if(!(length>2))throw Error('Для примыкания нужен более длинный участок.');
  const v=at(path,run);
  return {id:row.id,u:run/length,p:v.p.slice(0,3),level:row.level,nx:v.nx,nz:v.nz};
}

function connection(road,path,link,width){
  const {side:k,dir}=link,L=path.at(-1).run,d=L*link.u;
  const edge=v=>side(v,k*half(v,k),-half(v,k)*fall(road,v));
  const v=at(path,d),p=edge(v);
  const a=edge(station(path,d-1)),b=edge(station(path,d+1));
  const grade=clamp(dir*(b[1]-a[1])/(distance(a,b)||1),-.25,.25);
  const pos=side(v,k*(half(v,k)+width/2-.16));
  return {x:pos[0],z:pos[2],y:p[1],dx:dir*v.nz,dz:-dir*v.nx,grade,level:road.level,run:d,length:L};
}

export function linkRamps(edits,roads,bounds){
  if(!edits.some(s=>s.type==='ramp'))return edits;
  const hosts=new Map([...roads,...edits].map(r=>[r.id,r]));
  const paths=new Map();
  return edits.map(s=>{
    if(s.type!=='ramp')return s;
    const points=s.points.slice();
    const ends=s.links.map((link,i)=>{
      const host=hosts.get(link.id);
      if(!hostRoad(host))throw Error('Сначала удалите съезд, связанный с этой дорогой.');
      const r=asRoad(host);
      if(!paths.has(r.id))paths.set(r.id,samples(r));
      const path=paths.get(r.id);
      if(path.at(-1).run<2)throw Error('Не хватает места для примыкания.');
      const end=connection(r,path,link,s.width);
      const approach=link.dir*(i?-1:1)>0?end.run:end.length-end.run;
      if(approach<.75)throw Error('Для примыкания отступите от конца дороги или добавьте изгиб.');
      if(bounds&&(end.x<bounds[0]||end.z<bounds[1]||end.x>bounds[2]||end.z>bounds[3]))
        throw Error('Примыкание выходит за границы участка.');
      points[i?points.length-1:0]=[end.x,0,end.z];
      return end;
    });
    if(distance(points[0],points.at(-1))<10||points.some((p,i)=>i&&distance(p,points[i-1])<.12))
      throw Error('Разнесите точки съезда дальше друг от друга.');
    return {...s,points,ends};
  });
}

export function makeRamp(id,hits,bends,roads,bounds,reverse=[false,false]){
  if(hits[0].id===hits[1].id)throw Error('Укажите другую дорогу для второго стыка.');
  const via=[hits[0].p,...bends,hits[1].p];
  let s=makeNew('ramp',id,via.map(([x,,z])=>[x,0,z]));
  s.width=4;s.profile.left=s.profile.right=.6;
  s.height=hits.every(h=>!h.level)?7:0;
  s.links=hits.map(({id,u,p,nx,nz},i)=>{
    const to=via[i?via.length-2:1];
    return {id,u,side:sign(dot(p,to,nx,nz)),dir:sign(dot(p,to,nz,-nx))*(i?-1:1)*(reverse[i]?-1:1)};
  });
  s=linkRamps([s],roads,bounds)[0];
  const a=s.points[0],b=s.points.at(-1),length=distance(a,b);
  if(length<16)throw Error('Выберите выезд дальше · минимум 16 м между стыками.');
  if(!bends.length){
    // Split a single tangent cubic exactly. This gives editable interior
    // controls without changing the predicted curve.
    const d=.39*length,[start,end]=s.ends;
    s.arcs=[[[d*start.dx,0,d*start.dz],[-d*end.dx,0,-d*end.dz]]];
    if(!split(s,0))throw Error('Выберите другой угол выезда.');
    split(s,1);split(s,0);
  }
  if(bounds&&s.points.some(p=>p[0]<bounds[0]||p[2]<bounds[1]||p[0]>bounds[2]||p[2]>bounds[3]))
    throw Error('Изгиб выходит за границы участка. Добавьте точку внутри карты.');
  return s;
}

// A widening strip on the host's outside edge becomes the full deck.
// The host keeps its asphalt; its edge marking, kerb and rail open only
// along this one side and at this elevation.
export function rampMerges(fields,roads){
  const merges=[];
  for(const ramp of fields.filter(f=>f.s.type==='ramp')){
    const {s,path:deck}=ramp;
    ramp.mouths=[];
    for(const [index,link] of s.links.entries()){
      const parent=fields.find(f=>f.s.id===link.id);
      const host=parent?.s??makeEdit(roads.find(r=>r.id===link.id));
      const path=parent?.path??samples(host),k=link.side,travel=link.dir*(index?-1:1);
      const run=link.u*path.at(-1).run;
      const available=travel>0?run:path.at(-1).run-run;
      const length=Math.min(Math.max(18,5*s.width),available);
      const rim=offset=>{
        const v=station(path,run+travel*offset);
        const outer=half(v,k),y=-fall(host,v)*outer;
        return {p:side(v,k*outer,y),nx:v.nx*k,nz:v.nz*k};
      };
      const end=deck[index?deck.length-1:0],outer=k*link.dir;
      const pr=s.profile,shoulder=outer<0?pr.left:pr.right;
      const strip=[],n=Math.ceil(length/.85);
      for(let j=0;j<=n;j++){
        const t=n?j/n:1,v=rim((t-1)*length);
        const w=s.width*smooth(t);
        const point=(x,h=0)=>side(v,x,h);
        strip.push({inner:point(-.38,.018),edge:point(w-.16),walk:point(w-.16+shoulder),t});
      }
      const last=strip.at(-1);
      last.edge=side(end,outer*s.width/2);
      last.walk=side(end,outer*(s.width/2+shoulder));
      // A near-parallel exit needs a longer opening than a sharp fork.
      // End it once the two inner edges have room for the shoulders.
      const maxOpen=Math.min(20,deck.at(-1).run*.24,travel>0?path.at(-1).run-run:run);
      let distanceOut=maxOpen;
      for(let d=3;d<maxOpen;d+=.5){
        const h=rim(d),v=station(deck,index?deck.at(-1).run-d:d);
        const separation=(v.p[0]-h.p[0])*h.nx+(v.p[2]-h.p[2])*h.nz-half(v,-outer);
        if(separation>.85||Math.abs(v.p[1]-h.p[1])>.56){distanceOut=d;break;}
      }
      const opening={side:k,lo:run-(travel>0?length:distanceOut),hi:run+(travel>0?distanceOut:length)};
      if(parent)(parent.openings??=[]).push(opening);
      // Close the wedge between diverging carriageways up to the
      // parapet split. Do not leave a triangular hole over a lower deck.
      const wedge=[];
      const nOut=Math.ceil(distanceOut/.7);
      for(let j=0;j<=nOut;j++){
        const d=nOut?distanceOut*j/nOut:0;
        const h=rim(d),v=station(deck,index?deck.at(-1).run-d:d);
        const inside=half(v,-outer),shoulder=outer<0?pr.right:pr.left;
        const y=-inside*fall(s,v)*smooth(d/8);
        const edge=side(v,-outer*(inside+shoulder),y);
        const outside=(edge[0]-h.p[0])*h.nx+(edge[2]-h.p[2])*h.nz;
        wedge.push({a:side(h,-.16,.009),b:outside>0?edge:side(h,.04,.009)});
      }
      const mouth={index,outer,strip,distanceOut,wedge};
      ramp.mouths.push(mouth);
      const tail=Array.from({length:Math.ceil(distanceOut)},(_,i)=>rim(Math.min(distanceOut,i+1)).p);
      const border=[...strip.map(v=>v.inner),...tail];
      const approach=host.level?[]:deck.filter(v=>(index?deck.at(-1).run-v.run:v.run)<Math.min(33,deck.at(-1).run/2));
      const bounds=box([...border,...approach.map(v=>v.p)],s.width+3);
      if(host.base||!host.level)merges.push({
        s:{type:'merge',level:host.level},bounds,
        nearest(x,z){
          if(x<bounds[0]||x>bounds[2]||z<bounds[1]||z>bounds[3])return;
          let best=Infinity,hit;
          for(let i=1;i<border.length;i++){
            const a=border[i-1],b=border[i],h=closest(x,z,a,b);
            if(h.d2>=best)continue;
            best=h.d2;
            const outside=h.side===k*travel;
            const w=i<strip.length?s.width*smooth(strip[i].t):0;
            const reach=outside?Math.max(1.7,w+.7):.28;
            hit={y:mix(a[1],b[1],h.t),weight:1-smooth((Math.sqrt(best)-reach)/.48)};
          }
          // Keep pavement and planting substrate below a shallow takeoff.
          // Only depress existing ground, never lift it under a flyover.
          for(let i=1;i<approach.length;i++){
            const a=approach[i-1],b=approach[i],h=closest(x,z,a.p,b.p);
            const reach=half(a,h.side);
            if(h.d2>(reach+1)**2||h.d2>=best&&hit?.weight)continue;
            const y=mix(a.p[1],b.p[1],h.t)-reach*fall(s,a);
            best=h.d2;hit={y,weight:1-smooth((Math.sqrt(best)-reach)/.95)};
          }
          return hit?.weight?hit:null;
        }
      });
    }
  }
  return merges;
}
