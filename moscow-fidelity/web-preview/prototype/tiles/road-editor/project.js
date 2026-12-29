import {readRoadSettings,roadLimits} from './width.js';
import {linkRamps} from './ramp.js';
import {anchor} from './spline.js';
import {distance,isWater,makeEdit,validRing,profile} from './shapes.js';

export const release='moscow-city-20261108-r1';
export const storageKey='nuray:studio:'+release+':v1';
export const banks={grass:'Травяной откос',quay:'Набережная',rail:'Набережная с перилами',parapet:'Каменный парапет'};
export const limits={
  edit:[...roadLimits.edit,-6,6],street:[...roadLimits.street,-5,5],bridge:[...roadLimits.bridge,3,32],ramp:[...roadLimits.ramp,0,32],tunnel:[...roadLimits.tunnel,-32,-6],
  river:[3,180,-6,2],pond:[8,8,-6,2],
};
export function within(p,[l,t,r,b]){
  return p[0]>=l&&p[0]<=r&&p[2]>=t&&p[2]<=b;
}
export function encode(edits,city){
  return JSON.stringify({schema:1,release,origin:city.origin,bounds:city.bounds,edits:edits.map(s=>{
    if(s.type!=='ramp')return s;
    const {ends,...stored}=s;return stored;
  })});
}
export function decode(raw,city){
  const doc=JSON.parse(raw);
  if(doc.schema!==1||doc.release!==release||JSON.stringify(doc.origin)!==JSON.stringify(city.origin)||
    JSON.stringify(doc.bounds)!==JSON.stringify(city.bounds)||!Array.isArray(doc.edits))throw Error('Нужен проект Москва-Сити 3 × 3 км, версия 1');
  const ids=new Set();
  const rows=doc.edits.map(s=>{
    function check(ok){if(!ok)throw Error('Проверьте параметры и границы объекта');}
    check(Object.hasOwn(limits,s.type)&&typeof s.id==='string'&&!ids.has(s.id));ids.add(s.id);
    const [min,max,low,high]=limits[s.type];
    check(Number.isFinite(s.width)&&s.width>=min&&s.width<=max&&Number.isFinite(s.height)&&s.height>=low&&s.height<=high);
    const edit=s.type==='edit';
    function points(ps){
      check(Array.isArray(ps)&&ps.length>=2&&ps.length<=2048);
      let len=0;
      ps.forEach((p,i)=>{
        check(Array.isArray(p)&&p.length===(edit?4:3)&&p.every(Number.isFinite)&&within(p,city.bounds)&&Math.abs(p[1])<500);
        if(i)len+=distance(ps[i-1],p);
      });
      check(len<12000);
    }
    points(s.points);
    const level=edit?city.roads.find(r=>r.id===s.id)?.level:s.type==='bridge'||s.type==='ramp'?1:s.type==='tunnel'?-1:0;
    const section=s.profile??profile(level);
    const between=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b;
    check(between(section.left,.25,8)&&between(section.right,.25,8)&&between(section.slope,-6,6)&&between(section.curb,0,.4));
    const line=section.outline;
    check(Array.isArray(line)&&line.length>=2&&line.length<=32&&line[0][0]===-1&&line.at(-1)[0]===1);
    line.forEach(([x,y],i)=>check(between(y,level<0?3:.2,level<0?9:6)&&between(x,-1,1)&&(!i||x>line[i-1][0])));
    const curve=readRoadSettings(s,check);
    if(level)check(s.corner===undefined);
    if(s.arcs!==undefined){
      check(s.type!=='pond'&&Array.isArray(s.arcs)&&s.arcs.length===s.points.length-1);
      for(const pair of s.arcs)check(pair===null||(Array.isArray(pair)&&pair.length===2&&
        pair.every(d=>Array.isArray(d)&&d.length===3&&d.every(v=>between(v,-5000,5000)))));
      curve.arcs=s.arcs;
    }
    if(edit){
      const road=city.roads.find(r=>r.id===s.id);check(road);
      const original=makeEdit(road);
      points(s.base);
      if(s.knots!==undefined){
        check(Array.isArray(s.knots)&&s.knots.length===s.points.length&&s.knots[0]===0&&s.knots.at(-1)===s.base.length-1);
        s.knots.forEach((v,i)=>check(Number.isFinite(v)&&(!i||v>s.knots[i-1])));
        curve.knots=s.knots;
      }else check(s.base.length===s.points.length);
      // Extra control points can only subdivide a source segment.
      let j=0,last=0;
      s.base.forEach((p,i)=>{
        const a=original.base[j],b=original.base[j+1];
        const t=distance(p,a)/(distance(a,b)||1);
        check(t>=last-.00001&&t<=1.00001&&p.every((x,k)=>Math.abs(x-a[k]-t*(b[k]-a[k]))<.001));

        last=t;
        if(!i||i===s.base.length-1)check(!i?t===0:t>.99999);
        if(t>.999999&&j<original.base.length-2){j++;last=0;}
      });
      check(j===original.base.length-2);
      s.points.forEach((p,i)=>{
        const src=anchor(s,i);
        check(Math.abs(p[3]-src[3])<.001&&distance(p,src)<=12.01&&Math.abs(p[1]-src[1])<=6.01);
        if(!i||i===s.points.length-1)check(p.every((v,k)=>v===src[k]));
      });
      return {...original,points:s.points,base:s.base,height:s.height,width:s.width,profile:section,...curve};
    }
    check(/^new-[a-zA-Z0-9-]+$/.test(s.id)&&Number.isFinite(s.datum)&&Math.abs(s.datum)<500);
    if(s.type==='ramp'){
      check(s.points.length>=3&&s.points.every(p=>Math.abs(p[1])<=12)&&s.datum===0);
      check(Array.isArray(s.links)&&s.links.length===2);
      curve.links=s.links.map(l=>{
        check(l&&typeof l.id==='string'&&between(l.u,0,1)&&[1,-1].includes(l.side)&&[1,-1].includes(l.dir));
        return {id:l.id,u:l.u,side:l.side,dir:l.dir};
      });
      check(curve.links[0].id!==curve.links[1].id);
    }
    if(isWater(s)){
      check(s.type!=='pond'||validRing(s.points));
      check(Array.isArray(s.banks)&&s.banks.length===s.points.length-(s.type==='pond'?0:1)&&
        s.banks.every(row=>Array.isArray(row)&&row.length===2&&row.every(k=>Object.hasOwn(banks,k))));
    }
    return {type:s.type,id:s.id,points:s.points,level,profile:section,...curve,
      height:s.height,width:s.width,datum:s.datum,banks:isWater(s)?s.banks:[]};
  });
  return linkRamps(rows,city.roads,city.bounds);
}
export function history(initial=[]){
  let rows=initial;
  const past=[],future=[];
  function set(next){
    if(JSON.stringify(rows)===JSON.stringify(next))return;
    past.push(rows);if(past.length>60)past.shift();future.length=0;rows=next;
  }
  return {
    get edits(){return rows;},get undoable(){return !!past.length;},get redoable(){return !!future.length;},
    replace:set,
    undo(){if(past.length){future.push(rows);rows=past.pop();}},
    redo(){if(future.length){past.push(rows);rows=future.pop();}},
  };
}
