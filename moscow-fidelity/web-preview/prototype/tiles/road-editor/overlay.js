import {influence,locked} from './spline.js';
import {samples,side,closest,isWater,inside,clamp,mix} from './shapes.js';

export function findRoad(rows,point,filter,metres){
  let best=Infinity,hit;
  const [x,y,z]=point;
  for(const s of rows){
    if(filter==='axis'?!s.reference:s.reference)continue;
    if(filter!=='all'&&filter!=='axis'&&(filter==='water'?!isWater(s):isWater(s)||Math.sign(s.level)!==+filter))continue;
    const line=s.type?samples(s):null,ps=line?line.map(v=>v.p):s.points;
    const interior=s.type==='pond'&&inside(x,z,s.points);
    let nearest=Infinity,candidate;
    for(let i=1;i<ps.length;i++){
      const a=ps[i-1],b=ps[i];
      const check=closest(x,z,a,b);
      if(check.d2>=nearest)continue;
      nearest=check.d2;
      const d=Math.sqrt(nearest);
      const radius=s.type==='pond'?0:(a[3]??s.width)/2;
      const dy=Math.abs(y-mix(a[1],b[1],check.t));
      if(!interior&&d>radius+clamp(metres*6,1.5,20)){candidate=null;continue;}
      if(filter==='all'&&dy>Math.max(3,metres*2)&&s.level>=0&&!interior){candidate=null;continue;}
      candidate={row:s,edge:line?line[i-1].i:i-1,bank:check.side>0?1:0,
        score:(interior?0:d/Math.max(radius,1))+(filter==='all'?dy*.55:0)+(s.estimated?.6:0)-(line?.4:0)};
    }
    if(candidate&&candidate.score<best){best=candidate.score;hit=candidate;}
  }
  return hit;
}

export function overlay(canvas,geometry){
  const sheet=document.createElement('canvas'),ctx=sheet.getContext('2d');
  sheet.setAttribute('aria-hidden','true');sheet.className='rd-overlay';
  canvas.after(sheet);
  const project=p=>geometry.project(p);
  let handles=[],segments=[];
  function draw(s,node,edge,bank,points,mouse,drafts,guides=[],radius=0){
    const w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(devicePixelRatio,2);
    if(sheet.width!==Math.round(w*ratio)||sheet.height!==Math.round(h*ratio)){
      sheet.width=Math.round(w*ratio);sheet.height=Math.round(h*ratio);
    }
    ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);
    ctx.lineJoin='round';ctx.lineCap='round';handles=[];segments=[];
    const line=(list,color,width,dash=[])=>{
      ctx.beginPath();let prev;
      for(const q of list){
        if(q){if(prev)ctx.lineTo(...q);else ctx.moveTo(...q);}
        prev=q;
      }
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke();ctx.setLineDash([]);
    };
    const dot=(q,chosen,locked)=>{
      if(!q)return;
      ctx.fillStyle=locked?'#22434a':chosen?'#ffcd72':'#f6ffff';ctx.strokeStyle=locked?'white':'#0a514f';ctx.lineWidth=2;
      ctx.beginPath();if(locked)ctx.rect(q[0]-4,q[1]-4,8,8);else ctx.arc(...q,chosen?6:4.7,0,2*Math.PI);
      ctx.fill();ctx.stroke();
    };
    for(const obj of guides){
      line(obj.points.map(project),obj.reference?'#ffcd72cb':'#70f3d9ac',2,[5,4]);
    }
    for(const obj of drafts){
      if(obj.id===s?.id)continue;
      if(obj.type==='tunnel')line(samples(obj).map(a=>project(a.p)),'#f8d58f',2,[5,6]);
    }
    if(!s){
      const ps=points.map(project);
      line(ps,'#14434a',4);line(ps,'#83ffdf',2);
      if(ps.length&&mouse)line([ps.at(-1),mouse],'#f4fcff',1.8,[4,5]);
      ps.forEach((q,i)=>dot(q,i===0,false));return;
    }
    const path=samples(s),ps=path.map(a=>project(a.p));
    const ring=s.type==='pond',water=isWater(s);
    if(!ring)for(const sign of [-1,1]){
      const shoulder=path.map(a=>project(side(a,sign*a.w*.5)));
      line(shoulder,'#153e48aa',2.4);line(shoulder,'#befff6',1.2,[5,5]);
      if(water&&(sign===1?1:0)===bank)line(shoulder.filter((q,i)=>path[i].i===edge||path[i-1]?.i===edge),'#ffcd72',3.3);
    }
    line(ps,'#0c3f46db',5);line(ps,'#69ecd1',2.5);
    line(ps.filter((q,i)=>path[i].i===edge||path[i-1]?.i===edge),'#ffcd72',3);
    for(let i=0;i<ps.length-1;i++)if(ps[i]&&ps[i+1]){
      const a=path[i],b=path[i+1];
      segments.push([ps[i],ps[i+1],a.i,a.t,a.i===b.i?b.t:1,geometry.depth(a.p),geometry.depth(b.p)]);
    }
    handles=path.filter(v=>v.t===0||(!ring&&v.t===1)).map(v=>({p:v.p,q:project(v.p)}));
    if(radius&&!locked(s,node)){
      const weights=influence(s,node,radius);
      handles.forEach(({q},i)=>{
        if(!q||!weights[i])return;
        ctx.strokeStyle='rgba(255,195,98,'+(.23+.65*weights[i])+')';
        ctx.fillStyle='rgba(255,186,60,'+(.06+.20*weights[i])+')';
        ctx.lineWidth=1.5;
        ctx.beginPath();ctx.arc(...q,6+7*weights[i],0,Math.PI*2);ctx.fill();ctx.stroke();
      });
    }
    handles.forEach(({q},i)=>dot(q,i===node,locked(s,i)));
    const q=handles[node]?.q;
    if(q&&!water){
      const text='№ '+(node+1)+'   ·   '+Number(s.width.toFixed(2)).toLocaleString('ru')+' м';
      ctx.font='550 12px system-ui, sans-serif';
      const width=ctx.measureText(text).width+18,left=q[0]-width*.5,top=q[1]-39;
      ctx.fillStyle='#13222bef';ctx.beginPath();ctx.roundRect(left,top,width,24,6);ctx.fill();
      ctx.fillStyle='#fff';ctx.fillText(text,left+9,top+16);
    }
  }
  function handle([x,y]){
    let best=12,pick;
    handles.forEach(({q,p},i)=>{if(q){const d=Math.hypot(x-q[0],y-q[1]);if(d<best){best=d;pick={i,p};}}});
    return pick;
  }
  function segment([x,y]){
    let best=9**2,hit;
    for(const [a,b,i,start,end,za,zb] of segments){
      const {d2,t}=closest(x,y,[a[0],0,a[1]],[b[0],0,b[1]]);
      if(d2<best){
        best=d2;
        const u=t*za/((1-t)*zb+t*za);
        hit={i,t:mix(start,end,u)};
      }
    }
    return hit;
  }
  return {draw,handle,segment,sheet};
}
