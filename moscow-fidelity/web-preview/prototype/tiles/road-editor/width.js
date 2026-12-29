// Offsets are measured from the alignment. Negative is left in the viewer's X/Z frame.
const ease=t=>t*t*(3-2*t);
export const roadLimits={edit:[2,40],street:[3,42],bridge:[4,42],ramp:[3,14],tunnel:[4,32]};
export const nodesOf=path=>path.filter(v=>v.t===0||v.t===1);
export const laneAt=(s,node,sign)=>s.lanes?.find(l=>l.side===sign&&node>=l.start&&node<=l.end);
export function laneRange(s,node,sign){
  const lanes=(s.lanes||[]).filter(l=>l.side===sign);
  const min=Math.max(0,...lanes.filter(l=>l.end<node).map(l=>l.end+1));
  const max=Math.min(s.points.length-1,...lanes.filter(l=>l.start>node).map(l=>l.start-1));
  if(laneAt(s,node,sign)||max<=min||s.lanes?.length>=64)return null;
  return {side:sign,start:node===max?min:node,end:max,width:3.5,taper:20};
}
export function taperFor(lane,nodes){
  const length=nodes[lane.end].run-nodes[lane.start].run;
  return {length,ramp:Math.min(length/2,lane.taper)};
}
export function dimensions(s,path){
  let run=0,prev;
  for(const a of path){
    if(prev)run+=Math.hypot(a.p[0]-prev.p[0],a.p[2]-prev.p[2]);
    a.run=run;prev=a;
  }
  const nodes=nodesOf(path);
  // A subdivision inserts an interpolating knot. It must not pin the road
  // back to the nominal width in the middle of a transition.
  const stops=nodes.filter((v,j)=>s.widths?.[j]!=='auto'||!j||j===nodes.length-1);
  nodes.forEach((v,j)=>{
    const value=s.widths?.[j];
    v.change=typeof value==='number'?value-v.w:0;
  });
  const lanes=(s.lanes||[]).map(l=>({...l,begin:nodes[l.start].run,finish:nodes[l.end].run,ramp:taperFor(l,nodes).ramp}));
  let i=0;
  const [min,max]=roadLimits[s.type];
  for(const v of path){
    while(i+2<stops.length&&stops[i+1].run<v.run)i++;
    const a=stops[i],b=stops[i+1];
    const t=ease((v.run-a.run)/(b.run-a.run||1));
    const delta=a.change*(1-t)+b.change*t;
    v.nominal=v.w;
    v.core=delta?Math.max(min,Math.min(max,v.w+delta)):v.w;
    v.left=v.right=v.core/2;
    for(const lane of lanes){
      const offset=Math.min(v.run-lane.begin,lane.finish-v.run);
      if(offset<=0||!lane.ramp)continue;
      v[lane.side<0?'left':'right']+=lane.width*ease(Math.min(1,offset/lane.ramp));
    }
    v.w=v.left+v.right;
  }
}
export function setWidth(s,nodes,weights,index,value){
  const [min,max]=roadLimits[s.type];
  const delta=value-nodes[index].core;
  s.widths??=Array(s.points.length).fill(null);
  weights.forEach((weight,i)=>{
    if(!weight)return;
    const target=Math.min(max,Math.max(min,nodes[i].core+weight*delta));
    s.widths[i]=Math.abs(target-nodes[i].nominal)<1e-6?null:target;
  });
  clearUnused(s);
}
export function clearUnused(s){
  if(!s.widths?.some(w=>typeof w==='number'))delete s.widths;
  if(!s.lanes?.length)delete s.lanes;
}
export function onInsert(s,i){
  s.widths?.splice(i,0,'auto');
  for(const l of s.lanes||[]){
    if(l.start>=i)l.start++;
    if(l.end>=i)l.end++;
  }
}
export function onDelete(s,i){
  s.widths?.splice(i,1);
  if(s.lanes){
    for(const l of s.lanes){
      if(l.start>i)l.start--;
      if(l.end>=i)l.end--;
    }
    s.lanes=s.lanes.filter(l=>l.end>l.start);
  }
  clearUnused(s);
}
export function readRoadSettings(s,check){
  const extra={};
  if(s.widths===undefined&&s.lanes===undefined&&s.corner===undefined)return extra;
  check(Object.hasOwn(roadLimits,s.type));
  const [min,max]=roadLimits[s.type],n=s.points.length;
  const valid=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b;
  if(s.widths!==undefined){
    check(Array.isArray(s.widths)&&s.widths.length===n);
    s.widths.forEach((w,i)=>check(w===null||w==='auto'||(valid(w,min,max)&&(!['ramp','edit'].includes(s.type)||i>0&&i<n-1))));
    extra.widths=s.widths;
  }
  if(s.lanes!==undefined){
    check(Array.isArray(s.lanes)&&s.lanes.length<=64);
    extra.lanes=[];
    for(const l of s.lanes){
      check(l&&[1,-1].includes(l.side)&&Number.isInteger(l.start)&&Number.isInteger(l.end)&&
        l.start>=0&&l.end<n&&l.end>l.start&&valid(l.width,2.5,4.5)&&valid(l.taper,3,100));
      check(!extra.lanes.some(a=>a.side===l.side&&a.start<=l.end&&a.end>=l.start));
      const {side,start,end,width,taper}=l;
      extra.lanes.push({side,start,end,width,taper});
    }
  }
  if(s.corner!==undefined){
    check((s.type==='street'||s.type==='edit')&&(s.corner===0||valid(s.corner,1,20)));
    extra.corner=s.corner;
  }
  return extra;
}
