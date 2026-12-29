import {clamp,clearance,distance,isWater,makeEdit,makeNew,samples,split,validRing,box} from './shapes.js';
import {storageKey,history,decode,encode,within} from './project.js';
import {preview} from './preview.js';
import {overlay,findRoad} from './overlay.js';
import {section} from './section.js';
import {names,icon,shell,inspector} from './panel.js';

export function install({r,canvas,geometry,moved,overview,auto}){
  const $=id=>document.getElementById(id);
  const otherTools=['distance-tool','area-tool','eye-level'];
  const css=document.createElement('link');
  css.rel='stylesheet';css.href=new URL('./editor.css',import.meta.url);document.head.append(css);
  const toggle=document.createElement('button');
  toggle.type='button';toggle.innerHTML=icon('editor');toggle.title='Редактор участка';
  toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-pressed','false');
  $('area-tool').after(toggle);
  const ui=document.createElement('div');ui.className='rd-ui';ui.innerHTML=shell();ui.hidden=true;
  canvas.parentNode.append(ui);
  const q=sel=>ui.querySelector(sel),btn=name=>q('[data-do="'+name+'"]');
  const panel=q('.rd-content'),status=q('.rd-footer b'),info=q('.rd-footer small'),hint=q('.rd-hint');
  const layer=overlay(canvas,geometry);layer.sheet.hidden=true;
  let city,log=history(),active=false,fold=false,mode='select',node=0,edge=0,bank=0,filter='all',expanded=false;
  let guides=[];
  let selected,drag,pressed,mouse,points=[],compare=false,frame,cam,toastTimer,epoch=0,checkTimer;
  const say=msg=>{
    const toast=q('.rd-toast');toast.textContent=msg;toast.hidden=false;
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.hidden=true,4200);
  };
  const display=(text,error=false)=>{status.textContent=text;status.dataset.error=error;if(error)say(text);};
  const gpu=preview(r,display);
  const full=()=>[...log.edits,...city.roads.filter(s=>!log.edits.some(t=>t.id===s.id))];
  const pending=()=>{
    if(!selected)return log.edits;
    const next=log.edits.slice(),index=next.findIndex(s=>s.id===selected.id);
    if(index<0)next.push(selected);else next[index]=selected;
    return next;
  };
  function paint(){
    if(!active)return;
    layer.sheet.hidden=compare;
    if(!compare)layer.draw(selected,node,edge,bank,points,mouse,log.edits,guides);
  }
  function tick(){
    if(!active)return;
    const c=r.camera,key=[...c.target,c.distance,c.yaw,c.pitch,canvas.width,canvas.height,canvas.clientWidth,canvas.clientHeight].join();
    if(cam!==key){cam=key;paint();}
    frame=requestAnimationFrame(tick);
  }
  function check(){
    const box=q('.rd-check');
    if(!box||!selected||isWater(selected))return;
    const {grade,gap}=clearance(selected,full().filter(row=>!row.reference));
    const warn=grade>.12||gap<4.5;
    box.textContent='Макс. уклон '+(grade*100).toFixed(1).replace('.',',')+' %'+
      (Number.isFinite(gap)?' · просвет ≈ '+gap.toFixed(1).replace('.',',')+' м':'')+
      (gap<4.5?' · проверьте пересечение':grade>.12?' · крутой участок':'');
    box.dataset.warning=warn;
  }
  function sync(){
    if(btn('remove'))btn('remove').disabled=!log.edits.some(s=>s.id===selected?.id);
    btn('undo').disabled=compare||(!points.length&&!log.undoable);
    btn('redo').disabled=compare||!log.redoable||mode!=='select';
    btn('compare').disabled=!log.edits.length||mode!=='select';
    btn('save').disabled=!log.edits.length;
    btn('compare').setAttribute('aria-pressed',compare);
    info.textContent='В браузере · правок '+log.edits.length;
    clearTimeout(checkTimer);checkTimer=setTimeout(check,110);
  }
  function show(){
    guides=mode!=='select'||selected||filter==='all'||filter==='water'?[]:
      city.roads.filter(s=>filter==='axis'?s.reference:!s.reference&&Math.sign(s.level)===+filter);
    for(const k in names){btn(k).setAttribute('aria-pressed',mode===k&&!compare);btn(k).disabled=compare;}
    btn('fold').setAttribute('aria-expanded',!fold);
    panel.innerHTML=inspector({selected,node,edge,bank,mode,points,filter,expanded,compare,edits:log.edits});
    if(q('.rd-section')){
      q('.rd-section').ontoggle=e=>{expanded=e.target.open;};
      section(q('.rd-section'),selected,done=>{if(done)commit(false);else update();});
    }
    if(btn('leftBank'))[btn('leftBank'),btn('rightBank')].forEach((b,i)=>b.setAttribute('aria-pressed',bank===i));
    hint.textContent=compare?'Исходная сцена · нажмите «До», чтобы вернуться':
      mode!=='select'?'Клик — точка    ·    Enter — готово    ·    Esc — отмена':
      selected?'Тяните точку    ·    Клик по линии — сегмент    ·    Shift + мышь — сдвиг карты':
      'Клик по дороге — выбор    ·    Колесо — масштаб    ·    Shift + мышь — сдвиг карты';
    canvas.style.cursor=mode==='select'?'':'crosshair';
    sync();paint();
  }
  function save(){
    try{localStorage.setItem(storageKey,encode(log.edits,city));}
    catch{info.textContent='Без автосохранения';say('Скачайте проект JSON. Хранилище браузера недоступно.');}
  }
  function apply(){gpu.request(compare?[]:log.edits);show();save();}
  function update(){
    if(selected?.type==='pond'&&!validRing(selected.points))return;
    paint();gpu.request(pending());clearTimeout(checkTimer);checkTimer=setTimeout(check,150);
  }
  function commit(redraw=true){
    if(!selected)return;
    try{
      const data=decode(encode(pending(),city),city);
      log.replace(data);gpu.request(log.edits);
      if(redraw||btn('build'))show();else sync();
      save();
    }catch(error){say(error.message);reload();}
  }
  function clear(){
    mode='select';selected=null;node=edge=bank=0;points=[];drag=pressed=mouse=null;epoch++;
  }
  function reload(id=selected?.id){
    const previous=selected,position=node,segment=edge,shore=bank;
    clear();
    const item=log.edits.find(t=>t.id===id)??city.roads.find(t=>t.id===id)??log.edits.at(-1);
    if(item){
      choose(item,item.id===previous?.id?segment:undefined);
      if(item.id===previous?.id){
        node=Math.min(position,selected.points.length-1);bank=shore;
      }
    }
    apply();
  }
  function choose(row,i){
    clear();fold=false;
    selected=row.type?structuredClone(row):makeEdit(row);
    const n=selected.points.length;
    edge=clamp(i??Math.floor((n-1)/2),0,n-(selected.type==='pond'?1:2));
    node=clamp(edge,selected.base?1:0,n-(selected.base?2:1));
    show();
  }
  function focus(){
    const s=selected;if(!s)return;
    const [l,t,b,d]=box(s.points);
    const pos=s.points[node],z=isWater(s)?s.datum:pos[1];
    r.camera={yaw:-.32,pitch:1.04,distance:clamp(Math.hypot(b-l,d-t)*1.25,85,310),target:[pos[0],z+s.height,pos[2]]};
    moved();
  }
  function underDeck(){
    const path=samples(selected);
    const station=path[Math.floor(path.length/2)];
    const d=Math.max(19,1.35*selected.width);
    const left=station.nx*Math.sin(r.camera.yaw)+station.nz*Math.cos(r.camera.yaw)>0?1:-1;
    r.camera={yaw:Math.atan2(left*station.nx,left*station.nz)+.26,pitch:-Math.asin(2.4/d),distance:d,
      target:[station.p[0],station.p[1]-1.2,station.p[2]]};
    moved();
  }
  function sample(){
    const target=[-250,0,-1785];
    const roads=city.roads.filter(s=>!s.reference&&!s.estimated&&!s.level&&s.points.length>5);
    const best=roads.reduce((a,s)=>Math.min(...s.points.map(p=>distance(p,target)))<Math.min(...a.points.map(p=>distance(p,target)))?s:a);
    choose(log.edits.find(e=>e.id===best.id)??best,best.points.findIndex(p=>distance(p,target)<16));
    focus();
  }
  function finish(){
    if(mode==='select'||points.length<(mode==='pond'?3:2))return;
    if(mode==='pond'&&!validRing(points))return say('Контур должен быть замкнутым, без пересечений.');
    choose(makeNew(mode,'new-'+crypto.randomUUID(),points),0);
    filter='all';commit();
  }
  function setMode(k){
    clear();mode=k;fold=false;if(k!=='select')filter='all';show();
  }
  function action(k){
    if(Object.hasOwn(names,k))return setMode(k);
    switch(k){
      case 'close':return close();
      case 'home':r.camera=structuredClone(overview);moved();return;
      case 'fold':fold=!fold;btn('fold').setAttribute('aria-expanded',!fold);return;
      case 'cancel':return setMode('select');
      case 'finish':return finish();
      case 'focus':return focus();
      case 'under':return underDeck();
      case 'sample':return sample();
      case 'last':choose(log.edits.at(-1));return focus();
      case 'leftBank':case 'rightBank':bank=Number(k==='rightBank');return show();
      case 'split':
        split(selected,edge);node=edge+1;return commit();
      case 'build':return commit();
      case 'remove':
        log.replace(log.edits.filter(e=>e.id!==selected.id));clear();return apply();
      case 'compare':compare=!compare;gpu.request(compare?[]:log.edits);return show();
      case 'undo':case 'redo':
        if(compare)return;
        if(mode!=='select'){if(k==='undo'){points.pop();show();}return;}
        log[k]();return reload();
      case 'save':{
        const a=document.createElement('a');a.download='Moscow-City.nuray.json';
        a.href=URL.createObjectURL(new Blob([encode(log.edits,city)],{type:'application/json'}));
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);return;
      }
      case 'load':return q('input[type=file]').click();
    }
  }
  ui.onclick=e=>{const target=e.target.closest('button[data-do]');if(target)action(target.dataset.do);};
  function param(el){
    const key=el.dataset.param;if(!key||!selected||!Number.isFinite(el.valueAsNumber))return;
    const v=clamp(el.valueAsNumber,+el.min,+el.max);
    if(key==='node')selected.points[node][1]=(selected.base?.[node][1]??selected.datum)+v;
    else if(key==='width'||key==='height')selected[key]=v;
    else selected.profile[key]=v;
    for(const field of panel.querySelectorAll('[data-param="'+key+'"]'))if(field!==el)field.value=v;
    if(expanded&&q('.rd-section'))section(q('.rd-section'),selected,done=>{if(done)commit(false);else update();});
    update();
  }
  panel.oninput=e=>param(e.target);
  ui.onchange=async e=>{
    const el=e.target;
    if(el.type==='file'){
      const file=el.files[0];el.value='';if(!file)return;
      try{
        if(file.size>5e6)throw Error('Файл проекта слишком большой');
        const rows=decode(await file.text(),city);
        if(!active)return;
        compare=false;log.replace(rows);reload(null);focus();
      }catch(error){say(error.message);}
    }else if(el.hasAttribute('data-filter')){filter=el.value;clear();show();}
    else if(el.hasAttribute('data-bank')){selected.banks[edge][bank]=el.value;commit();}
    else if(el.dataset.param){param(el);commit();}
  };
  function xy(e){const b=canvas.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top];}
  function plane(q,h){
    const {eye,direction:d}=geometry.rayAt(...q);
    const t=(h-eye[1])/d[1];
    return t>0&&Number.isFinite(t)?[eye[0]+t*d[0],h,eye[2]+t*d[2]]:null;
  }
  async function click(q0){
    if(mode==='select'&&selected){
      const ix=layer.segment(q0);
      if(ix!=null){edge=ix;node=ix;show();return;}
    }
    if(mode==='pond'&&points.length>=3){
      const start=geometry.project(points[0]);
      if(start&&Math.hypot(q0[0]-start[0],q0[1]-start[1])<12)return finish();
    }
    const token=epoch;
    const p=(await geometry.pick(...q0))?.point;
    if(token!==epoch||!active||compare)return;
    if(!p||!within(p,city.bounds))return say('Выберите поверхность в границах 3 × 3 км.');
    if(mode!=='select'){
      if(points.length&&distance(points.at(-1),p)<.5)return;
      points.push(p);return show();
    }
    const hit=findRoad(full(),p,filter,r.camera.distance/canvas.clientHeight);
    if(!hit){setMode('select');return say('Приблизьте дорогу или выберите другой уровень.');}
    if(hit.row.reference){
      filter='all';
      const street=makeNew('street','new-'+crypto.randomUUID(),hit.row.points);
      street.width=hit.row.width;
      choose(street,hit.edge);
      say('На этой оси нет полотна. Измените параметр, чтобы создать дорогу.');
      return;
    }
    choose(hit.row,hit.edge);
    if(selected.type==='river'){bank=hit.bank;show();}
    if(r.camera.distance>750)focus();
  }
  canvas.addEventListener('pointerdown',e=>{
    if(!active||compare||e.button!==0||e.shiftKey||!e.isPrimary){pressed=null;return;}
    const pos=xy(e),h=selected&&layer.handle(pos);
    if(!h){pressed={pos,id:e.pointerId};return;}
    e.stopImmediatePropagation();canvas.setPointerCapture(e.pointerId);
    node=h.i;edge=Math.min(node,selected.points.length-(selected.type==='pond'?1:2));
    const fixed=selected.base&&(node===0||node===selected.points.length-1);
    if(!fixed)drag={id:e.pointerId,start:plane(pos,h.p[1]),y:h.p[1],point:selected.points[node].slice(),changed:false};
    show();
  },true);
  canvas.addEventListener('pointermove',e=>{
    if(!active||compare)return;
    mouse=xy(e);
    if(pressed&&Math.hypot(mouse[0]-pressed.pos[0],mouse[1]-pressed.pos[1])>4)pressed=null;
    if(!drag||drag.id!==e.pointerId){
      if(mode!=='select')paint();
      else canvas.style.cursor=layer.handle(mouse)?'grab':'';
      return;
    }
    e.stopImmediatePropagation();
    const dest=plane(mouse,drag.y);
    if(!dest||!drag.start)return;
    const p=selected.points[node],src=selected.base?.[node];
    const next=[drag.point[0]+dest[0]-drag.start[0],drag.y,drag.point[2]+dest[2]-drag.start[2]];
    if(!within(next,city.bounds))return;
    const t=src?Math.min(1,12/(distance(src,next)||1)):1;
    for(const k of [0,2])p[k]=src?src[k]+t*(next[k]-src[k]):next[k];
    drag.changed=true;canvas.style.cursor='grabbing';update();
  },true);
  canvas.addEventListener('pointerup',e=>{
    if(drag?.id===e.pointerId){const done=drag.changed;drag=null;canvas.style.cursor='';if(done)commit();return;}
    if(pressed?.id===e.pointerId){pressed=null;click(xy(e)).catch(err=>say(err.message));}
  },true);
  canvas.addEventListener('pointercancel',()=>{pressed=null;if(drag)reload();});
  document.addEventListener('keydown',e=>{
    if(!active||e.target.matches('input,select,textarea,[contenteditable=true]'))return;
    if(e.key==='Escape'){if(compare)action('compare');else if(selected||mode!=='select')setMode('select');else close();}
    else if(e.key==='Enter'&&mode!=='select'&&!e.target.matches('button:focus-visible'))finish();
    else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();action(e.shiftKey?'redo':'undo');}
  });
  async function open(){
    if(r.state.engine!=='raster'||r.loading)return;
    const token=++epoch;
    toggle.disabled=true;
    try{
      if(!city){
        const res=await fetch(new URL('./city-v1.json.gz',import.meta.url));
        if(!res.ok)throw Error('Не удалось загрузить оси дорог. Обновите страницу.');
        const bytes=new Uint8Array(await res.arrayBuffer());
        // Pages and mirrors can serve either a gzip file or already decoded JSON.
        const stream=new Blob([bytes]).stream();
        const index=await new Response(bytes[0]===31&&bytes[1]===139?stream.pipeThrough(new DecompressionStream('gzip')):stream).json();
        const [x,y]=index.origin,[l,t,b,d]=index.bounds;
        if(!index.origin.every((v,i)=>v===r.tileset.origin[i])||
           ![x+l,y-d,x+b,y-t].every((v,i)=>v===r.tileset.manualAreas.initial.boundsMSK[i]))
          throw Error('Координаты дорог не совпадают с загруженным участком.');
        city=index;
        try{const raw=localStorage.getItem(storageKey);if(raw)log=history(decode(raw,city));}
        catch{say('Не удалось восстановить локальный проект.');}
      }
      if(token!==epoch)return;
      for(const id of otherTools)if($(id).getAttribute('aria-pressed')==='true')$(id).click();
      $('area-picker').disabled=true;toggle.setAttribute('aria-pressed','true');
      compare=false;active=true;ui.hidden=false;fold=false;filter='all';clear();
      gpu.request(log.edits);
      if(auto){
        auto=false;
        if(log.edits.length){choose(log.edits.at(-1));focus();}else sample();
      }else show();
      tick();
    }catch(err){
      close();const notice=$('error');notice.hidden=false;notice.textContent=err.message;
    }finally{toggle.disabled=r.state.engine!=='raster';}
  }
  function close(){
    if(!active)return;
    clear();active=false;cancelAnimationFrame(frame);gpu.restore();canvas.style.cursor='';
    toggle.setAttribute('aria-pressed','false');ui.hidden=layer.sheet.hidden=true;$('area-picker').disabled=false;
  }
  toggle.onclick=()=>active?close():open();
  for(const id of otherTools)$(id).addEventListener('click',close,true);
  $('engine').addEventListener('change',()=>{close();toggle.disabled=$('engine').value!=='raster';},true);
  window.addEventListener('pagehide',close,{capture:true,once:true});
  toggle.disabled=r.state.engine!=='raster';if(auto)open();
}
