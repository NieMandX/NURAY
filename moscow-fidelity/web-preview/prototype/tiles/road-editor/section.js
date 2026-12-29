import {nodesOf} from './width.js';
import {clamp,sections,samples} from './shapes.js';

const fmt=v=>String(Number(v.toFixed(2))).replace('.',',');
export function section(container,s,update,node=0){
  const pr=s.profile,deck=s.level>0,tunnel=s.level<0;
  const editable=deck||s.type==='tunnel';
  let active=Math.floor(pr.outline.length/2),drag;
  const {left,right,w,core}=nodesOf(samples(s))[node],L=tunnel?0:pr.left,R=tunnel?0:pr.right;
  const scale=Math.min(226/(w+L+R),tunnel?9:deck?12:19);
  const x0=128+(left+L-right-R)*scale/2,baseline=tunnel?95:deck?24:40;
  const x=u=>x0+u*(u<0?left+L:right+R)*scale;
  const y=h=>baseline+(tunnel?-1:1)*h*scale;
  const svg=container.querySelector('svg[aria-label]'),edit=container.querySelector('[data-outline]');
  const presets=container.querySelector('.rd-presets');
  if(editable){
    presets.innerHTML=(deck?['slab','box','beam']:['flat','arch']).map(k=>
      '<button data-preset="'+k+'">'+sections[k].title+'</button>').join('');
    presets.onclick=e=>{
      const key=e.target.dataset.preset;
      if(!key)return;
      pr.outline=structuredClone(sections[key].line);active=Math.floor(pr.outline.length/2);
      paint();update(true);
    };
  }
  function paint(){
    const a=pr.outline.map(([u,h])=>[x(u),y(h)]);
    const h=k=>baseline+scale*k*pr.slope/100;
    const walk=k=>h(k)-pr.curb*scale;
    const A=x0-left*scale,B=x0+right*scale;
    const top=[[x(-1),walk(left)],[A,walk(left)],[A,h(left)],[x0,baseline],
      [B,h(right)],[B,walk(right)],[x(1),walk(right)]];
    const contour=editable?a:[[x(-1),baseline+9],[x(1),baseline+9]];
    const path=top.concat([...contour].reverse()).map(p=>p.join(',')).join(' ');
    svg.innerHTML='<defs><pattern id="rd-mm" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M12 0H0V12" fill="none" stroke="#92bbcf" stroke-opacity=".14"/></pattern></defs>'+
      '<rect width="256" height="112" fill="url(#rd-mm)"/><path d="M0 '+baseline+'H256M'+x0+' 0V112" stroke="#759293" stroke-dasharray="3 4"/>'+
      '<polygon points="'+path+'" stroke="#8ae3cd" fill="#326e68" fill-opacity=".72" stroke-width="1.5"/>'+
      '<text x="128" y="'+(deck?13:109)+'" font-size="11" text-anchor="middle" fill="#e1edee">'+fmt(w)+' м</text>'+
      [-1,1].map(sign=>{
        if((sign<0?left:right)-core/2<.05)return '';
        const px=x0+sign*core*.5*scale;
        return '<path d="M'+px+' '+(h(core/2)-1)+'v-10" stroke="#ffcd75" stroke-width="2"/>';
      }).join('')+
      (editable?a.map(([x,y],i)=>'<circle data-node="'+i+'" cx="'+x+'" cy="'+y+'" r="'+(i===active?5:4)+'" fill="'+(i===active?'#ffcd75':'#f6fcff')+'" stroke="#0f2931" stroke-width="1.5"/>').join(''):'');
    if(!editable)return;
    for(const b of presets.children)b.setAttribute('aria-pressed',String(JSON.stringify(pr.outline)===JSON.stringify(sections[b.dataset.preset].line)));
    const value=pr.outline[active][1];
    edit.innerHTML='<span>'+(deck?'Глубина':'Высота')+' '+(active+1)+'</span><input aria-label="Размер вершины, м" type="number" step=".05" min="'+(deck?.2:3)+'" max="'+(deck?6:9)+'" value="'+value+'"> м'+
      '<button data-add title="Добавить вершину" aria-label="Добавить вершину" '+(pr.outline.length>=32?'disabled':'')+'>＋</button>'+
      '<button data-minus title="Удалить вершину" aria-label="Удалить вершину" '+(!active||active===a.length-1?'disabled':'')+'>−</button>';
    edit.querySelector('input').onchange=e=>{
      pr.outline[active][1]=clamp(+e.target.value,deck?.2:3,deck?6:9);paint();update(true);
    };
    edit.querySelector('[data-add]').onclick=()=>{
      const i=Math.min(active,pr.outline.length-2),[u,h]=pr.outline[i],[v,l]=pr.outline[i+1];
      if(v-u<.04)return;
      active=i+1;pr.outline.splice(active,0,[(v+u)/2,(h+l)/2]);paint();update(true);
    };
    edit.querySelector('[data-minus]').onclick=()=>{pr.outline.splice(active--,1);paint();update(true);};
  }
  paint();
  if(!editable)return;
  svg.onpointerdown=e=>{
    if(!e.target.hasAttribute('data-node'))return;
    active=+e.target.dataset.node;drag=e.pointerId;svg.setPointerCapture(drag);paint();
  };
  svg.onpointermove=e=>{
    if(e.pointerId!==drag)return;
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const row=pr.outline[active];
    if(active>0&&active<pr.outline.length-1){
      row[0]=clamp((p.x-x0)/scale/(p.x<x0?left+L:right+R),pr.outline[active-1][0]+.02,pr.outline[active+1][0]-.02);
    }
    row[1]=Math.round(20*clamp((p.y-baseline)/scale*(tunnel?-1:1),deck?.2:3,deck?6:9))/20;
    paint();update(false);
  };
  svg.onpointerup=svg.onpointercancel=e=>{if(e.pointerId===drag){drag=null;update(true);}};
}
