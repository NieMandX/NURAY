import {rampClearance} from './ramp-clearance.js';
import {hostRoad,linkRamps,locateRamp,makeRamp} from './ramp.js';
import {profileChart} from './ramp-panel.js';
import {clearUnused,laneRange,nodesOf,setWidth} from './width.js';
import {network,snapStreet} from './junction.js';
import {aim,anchor,locked,influence,translateNodes,liftNodes,removeNode} from './spline.js';
import {clamp,clearance,distance,isWater,makeEdit,makeNew,samples,split,validRing,box} from './shapes.js';
import {history,decode,encode,within} from './project.js';
import {projectSync,parseKey} from './sync.js';
import {preview} from './preview.js';
import {overlay,findRoad} from './overlay.js';
import {section} from './section.js';
import {names,icon,shell,inspector,laneCaption} from './panel.js';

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
  let plan,lowSpot;
  let localWidth=false,laneOpen=false,jointOpen=false,matches=[];
  let guides=[],soft=false,radius=4,insertAt=null,vertical=false,tangents=false;
  let selected,drag,pressed,mouse,points=[],compare=false,frame,cam,toastTimer,epoch=0,checkTimer;
  const say=msg=>{
    const toast=q('.rd-toast');toast.textContent=msg;toast.hidden=false;
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.hidden=true,4200);
  };
  const display=(text,error=false)=>{status.textContent=text;status.dataset.error=error;if(error)say(text);};
  const gpu=preview(r,display,()=>city.roads);
  const dialog=q('.rd-cloud'),keyInput=q('.rd-cloud input[type=password]');
  let cloud,cloudStatus,viewTimer,lastView,initial;
  function cloudInfo(s=cloudStatus){
    if(!s)return;
    cloudStatus=s;
    const warning=!!s.message||!s.local;
    info.textContent=(!s.local&&!s.paired?'Без сохранения':s.state)+' · правок '+log.edits.length;
    info.dataset.warn=warning;
    btn('cloud').dataset.state=warning?'warn':s.paired&&!s.dirty?'ok':'';
    btn('cloud').title='Яндекс Облако · '+s.state;
    q('.rd-cloud p').textContent=(s.message||(s.paired?s.state+'. Правки и ракурс сохраняются автоматически.':
      'Введите ключ один раз в этом браузере. На другом компьютере используйте тот же ключ. До подключения правки остаются здесь.'))+
      (!s.local?' Не удалось записать копию в браузер.':'');
    q('[data-pair]').hidden=s.paired;q('[data-linked]').hidden=!s.paired;
    for(const k of ['connect','keyfile','disconnect','refresh','dismiss'])btn(k).disabled=s.busy;
    btn('refresh').disabled=s.busy||s.dirty&&!s.blocked;
    btn('refresh').textContent=s.blocked?'Принять облачную копию':'Загрузить из облака';
    btn('backup').hidden=!cloud?.backup;
  }
  function view(){
    const {target,distance,yaw,pitch}=r.camera;
    return {target:[...target],distance,yaw,pitch,selected:selected?.id,node,edge,bank,soft,radius,filter,expanded,vertical,tangents,localWidth,laneOpen,jointOpen};
  }
  function restore(doc){
    if(!doc)return false;
    clear();compare=false;log=history(doc.edits);gpu.request(log.edits);
    const v=doc.view;
    if(!Array.isArray(v?.target)||v.target.length!==3||!v.target.every(x=>Number.isFinite(x)&&Math.abs(x)<1e6)||
      ![v.distance,v.pitch,v.yaw].every(Number.isFinite)||v.distance<.05||v.distance>1e6||Math.abs(v.pitch)>Math.PI){
      if(log.edits.length){choose(log.edits.at(-1));focus();}else sample();
    }else{
      r.camera={target:[...v.target],distance:v.distance,pitch:v.pitch,yaw:v.yaw};moved();
      const item=log.edits.find(t=>t.id===v.selected)??city.roads.find(t=>t.id===v.selected&&!t.reference);
      if(item){
        selected=item.type?structuredClone(item):makeEdit(item);
        node=clamp(v.node|0,0,selected.points.length-1);
        edge=clamp(v.edge|0,0,selected.points.length-(selected.type==='pond'?1:2));bank=+(v.bank===1);
      }
      soft=v.soft===true;vertical=v.vertical===true;radius=[1,2,3,4,5,6,8,10,12].includes(v.radius)?v.radius:4;
      localWidth=!!v.localWidth;laneOpen=!!v.laneOpen;jointOpen=!!v.jointOpen;
      tangents=!vertical&&v.tangents===true;
      filter=['0','1','-1','water','axis'].includes(v.filter)?v.filter:'all';expanded=!!v.expanded;
      show();
    }
    lastView=JSON.stringify(view());return true;
  }
  function queueView(){
    if(!active||!lastView||dialog.open)return;
    clearTimeout(viewTimer);viewTimer=setTimeout(saveView,950);
  }
  function saveView(){
    if(active&&lastView&&!dialog.open&&lastView!==JSON.stringify(view()))save();
  }
  function download(raw,name='Moscow-City.nuray.json'){
    const a=document.createElement('a');a.download=name;
    a.href=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  async function cloudAction(k){
    if(k==='local')return download(encode(log.edits,city));
    if(k==='backup')return download(cloud.backup,'Moscow-City.backup.json');
    if(cloud.busy)return;
    if(k==='dismiss')return dialog.close();
    if(k==='keyfile')return q('.rd-cloud input[type=file]').click();
    try{
      if(k==='disconnect'){await cloud.disconnect();return;}
      const candidate=k==='connect'?await parseKey(keyInput.value):undefined;
      keyInput.value='';
      const next=await cloud.connect(candidate,k==='refresh'?'cloud':'');
      if(next){restore(next);if(!cloudStatus.message)dialog.close();}
      else if(!cloudStatus.message&&cloud.paired){save();dialog.close();}
    }catch{q('.rd-cloud p').textContent='Проверьте файл ключа и разрешение браузера на хранение данных.';}
  }
  dialog.oncancel=e=>{if(cloud.busy)e.preventDefault();};
  dialog.onclose=()=>{keyInput.value='';};
  keyInput.onkeydown=e=>{if(e.key==='Enter')cloudAction('connect');};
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
    const level=selected&&!isWater(selected)&&!locked(selected,node)&&(vertical||drag?.lift)?
      selected.points[node][1]-(anchor(selected,node)?.[1]??selected.datum):null;
    if(mode==='ramp'&&plan.trial){
      layer.draw(plan.trial,-1,-1,0,[],null,log.edits,[],0,null,false,[],false,true);
      return;
    }
    if(!compare)layer.draw(selected,node,edge,bank,points,mouse,log.edits,guides,soft?radius:0,level,tangents&&selected&&!isWater(selected),jointOpen?matches:[],localWidth);
  }
  function tick(){
    if(!active)return;
    const c=r.camera,key=[...c.target,c.distance,c.yaw,c.pitch,canvas.width,canvas.height,canvas.clientWidth,canvas.clientHeight].join();
    if(cam!==key){cam=key;paint();queueView();}
    frame=requestAnimationFrame(tick);
  }
  function check(){
    const box=q('.rd-check');
    const current=plan?.trial??selected;
    if(!box||!current||isWater(current))return;
    if(current.type==='ramp')q('.rd-chart').innerHTML=profileChart(current);
    const match=q('[data-match]');
    if(match&&jointOpen){
      const {joints,skipped}=network(pending(),city.roads,true);
      matches=joints.filter(j=>j.arms.some(a=>a.f.s.id===selected.id));
      const warn=skipped.has(selected.id);
      match.dataset.warning=warn;
      if(matches.length&&selected.corner==null)btn('join').textContent='Задать радиус для этой дороги';
      else btn('join').textContent='Сопрягать на земле';
      match.textContent=matches.length?'Сопряжений · '+matches.length:
        selected.corner===0?'Сопряжение отключено.':selected.corner?'Нет подходящих пересечений.':'Включите для настройки радиуса. Учитываются улицы на одном уровне.';
      if(matches.some(j=>j.radius<selected.corner))match.textContent+=' Применён меньший радиус двух дорог.';
      if(warn)match.textContent+=' Тесный или сложный узел пропущен. Уменьшите радиус или поправьте оси.';
      q('.rd-links').innerHTML=matches.map((j,i)=>'<button data-do="focusJoin" data-index="'+i+'">'+(j.arms.length===3?'Т':'Х')+' · '+(i+1)+' · R '+j.radius+' м</button>').join('');
      paint();
    }
    const inspect=current.type==='ramp'?rampClearance:clearance;
    const {grade,gap,spot,tight}=inspect(current,full().filter(row=>!row.reference));
    lowSpot=spot;
    const endpoints=current.type==='ramp'&&current.ends.some(({length,run},i)=>
      (current.links[i].dir*(i?-1:1)>0?run:length-run)<5);
    const warn=grade>.12||gap<4.5||endpoints||tight;
    box.textContent='Макс. уклон '+(grade*100).toFixed(1).replace('.',',')+' %'+
      (Number.isFinite(gap)?(gap<0?' · наложение ≈ ':' · просвет ≈ ')+Math.abs(gap).toFixed(1).replace('.',',')+' м':'')+
      (gap<4.5?' · проверьте пересечение':'')+(grade>.12?' · крутой участок':'')+
      (endpoints?' · мало места для примыкания':'')+(tight?' · слишком резкий изгиб':'');
    if(spot){
      const find=document.createElement('button');
      find.dataset.do='gap';find.textContent='Показать место замера';
      find.title='Оценка по ширине дорожных полотен. Железные дороги и здания не учитываются.';
      box.append(' ',find);
    }
    box.dataset.warning=warn;
  }
  function sync(){
    if(btn('remove'))btn('remove').disabled=!log.edits.some(s=>s.id===selected?.id);
    btn('undo').disabled=compare||(!points.length&&!log.undoable);
    btn('redo').disabled=compare||!log.redoable||mode!=='select';
    btn('compare').disabled=!log.edits.length||mode!=='select';
    btn('save').disabled=!log.edits.length;
    btn('compare').setAttribute('aria-pressed',compare);
    cloudInfo();
    clearTimeout(checkTimer);checkTimer=setTimeout(check,110);
  }
  function show(){
    guides=mode!=='select'||selected||filter==='all'||filter==='water'?[]:
      city.roads.filter(s=>filter==='axis'?s.reference:!s.reference&&Math.sign(s.level)===+filter);
    for(const k in names){btn(k).setAttribute('aria-pressed',mode===k&&!compare);btn(k).disabled=compare;}
    btn('fold').setAttribute('aria-expanded',!fold);
    panel.innerHTML=inspector({selected,node,edge,bank,mode,points,filter,expanded,compare,edits:log.edits,soft,radius,vertical,tangents,localWidth,laneOpen,jointOpen,plan});
    for(const details of panel.querySelectorAll('.rd-fold'))details.ontoggle=()=>{
      if(!details.isConnected)return;
      if(details.hasAttribute('data-joints')){
        if(jointOpen===details.open)return;
        jointOpen=details.open;check();paint();
      }else{
        if(laneOpen===details.open)return;
        laneOpen=details.open;
      }
      if(details.open)details.scrollIntoView({block:'nearest'});
      queueView();
    };
    if(q('.rd-section')){
      q('.rd-section').ontoggle=e=>{expanded=e.target.open;};
      section(q('.rd-section'),selected,done=>{if(done)commit(false);else update();},node);
    }
    if(btn('leftBank'))[btn('leftBank'),btn('rightBank')].forEach((b,i)=>b.setAttribute('aria-pressed',bank===i));
    hint.textContent=compare?'Исходная сцена · нажмите «До», чтобы вернуться':
      mode==='ramp'?(plan.trial?'Проверьте стыки · Enter — построить · Esc — отменить':
        plan.via?'Щёлкните в точке изгиба':plan.hits.length?'Б · Выберите вторую дорогу или добавьте изгиб':'А · Щёлкните по дороге в месте ответвления'):
      mode!=='select'?'Клик — точка    ·    Enter — готово    ·    Esc — отмена':
      selected&&tangents&&!drag?.lift&&!isWater(selected)?'Тяните ромб, чтобы изменить поворот · Авто — сброс касательных':
      selected&&localWidth&&!isWater(selected)&&!vertical&&!drag?.lift&&!locked(selected,node)?
        'Тяните жёлтые ручки для ширины · Shift + точка — высота':
      selected?(isWater(selected)?'Тяните точку':vertical||drag?.lift?'По высоте · Esc — отменить':'Shift + точка — высота')+
        '   ·   Двойной клик — вставить   ·   Delete — удалить':
      'Клик по дороге — выбор    ·    Колесо — масштаб    ·    Shift + мышь — сдвиг карты';
    canvas.style.cursor=mode==='select'||plan?.trial?'':'crosshair';
    sync();paint();queueView();
  }
  function save(){
    clearTimeout(viewTimer);
    const v=view();lastView=JSON.stringify(v);
    cloud.save({...JSON.parse(encode(log.edits,city)),view:v});
  }
  function apply(){gpu.request(compare?[]:log.edits);show();save();}
  function update(){
    if(selected?.type==='pond'&&!validRing(selected.points))return;
    try{
      const data=linkRamps(pending(),city.roads,city.bounds);
      if(selected?.type==='ramp')Object.assign(selected,data.find(s=>s.id===selected.id));
      paint();gpu.request(data);
    }catch(error){display(error.message,true);}
    clearTimeout(checkTimer);checkTimer=setTimeout(check,150);
  }
  function commit(redraw=true){
    if(!selected)return;
    try{
      const data=decode(encode(pending(),city),city);
      log.replace(data);
      if(selected.type==='ramp')selected=structuredClone(data.find(s=>s.id===selected.id));
      gpu.request(log.edits);
      if(redraw||btn('build'))show();else sync();
      save();
    }catch(error){say(error.message);reload();}
  }
  function clear(){
    if(plan?.trial)gpu.request(log.edits);
    plan=null;lowSpot=null;
    matches=[];mode='select';selected=null;insertAt=null;node=edge=bank=0;points=[];drag=pressed=mouse=null;epoch++;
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
    const pos=s.points[node],y=s.type==='ramp'?nodesOf(samples(s))[node].p[1]:(isWater(s)?s.datum:pos[1])+s.height;
    r.camera={yaw:-.32,pitch:1.04,distance:clamp(Math.hypot(b-l,d-t)*1.25,85,310),target:[pos[0],y,pos[2]]};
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
  function tryRamp(hits,reverse=plan.reverse){
    const trial=makeRamp(plan.id,hits,points.slice(1),full(),city.bounds,reverse);
    if(plan.trial){
      trial.width=plan.trial.width;trial.height=plan.trial.height;
    }
    const next=linkRamps([trial],full(),city.bounds)[0];
    Object.assign(plan,{trial:next,reverse,hits,via:false});
    gpu.request([...log.edits,next]);
    show();clearTimeout(checkTimer);check();
  }
  function rampClick(p){
    if(plan.via){
      if(distance(p,points.at(-1))<3)return say('Отступите от предыдущей точки хотя бы на 3 м.');
      points.push(p);plan.via=false;return show();
    }
    const roads=full().filter(hostRoad);
    const target=findRoad(roads,p,'all',Math.min(.5,r.camera.distance/canvas.clientHeight));
    if(!target)return say('Щёлкните по видимому полотну дороги или эстакады.');
    const hit=locateRamp(target.row,p);
    if(!plan.hits.length){
      plan.hits=[hit];points=[hit.p];return show();
    }
    tryRamp([...plan.hits,hit]);
  }
  function changeRampEnd(second){
    if(plan.trial)gpu.request(log.edits);
    plan.trial=null;plan.via=false;plan.reverse=[false,false];
    plan.hits=second?plan.hits.slice(0,1):[];
    if(!second)points=[];
    epoch++;show();
  }
  function finish(){
    if(mode==='ramp'){
      if(!plan.trial)return say('Сначала выберите обе дороги.');
      try{
        const data=decode(encode([...log.edits,plan.trial],city),city);
        plan=null;log.replace(data);localWidth=tangents=vertical=false;
        const item=data.at(-1);
        choose(item,Math.floor(item.points.length/2));apply();
      }catch(error){say(error.message);}
      return;
    }
    if(mode==='select'||points.length<(mode==='pond'?3:2))return;
    if(mode==='pond'&&!validRing(points))return say('Контур должен быть замкнутым, без пересечений.');
    const street=mode==='street';
    if(street){
      const roads=full();
      for(const i of [0,points.length-1]){
        const end=snapStreet(points[i],roads);
        if(within(end,city.bounds)&&distance(end,points[i?i-1:1])>.5)points[i]=end;
      }
    }
    const item=makeNew(mode,'new-'+crypto.randomUUID(),points);
    if(street)item.corner=5;
    choose(item,0);
    filter='all';commit();
  }
  function setMode(k){
    clear();mode=k;fold=false;
    if(k==='ramp')plan={id:'new-'+crypto.randomUUID(),hits:[],reverse:[false,false]};
    if(k!=='select')filter='all';
    show();
  }
  function action(k,target){
    if(dialog.open)return cloudAction(k);
    if(Object.hasOwn(names,k))return setMode(k);
    switch(k){
      case 'close':return close();
      case 'cloud':saveView();cloudInfo();dialog.showModal();return;
      case 'gap':
        if(lowSpot){r.camera={...r.camera,target:lowSpot.slice(0,3),distance:53,pitch:.6};moved();}
        return;
      case 'home':r.camera=structuredClone(overview);moved();return;
      case 'fold':fold=!fold;btn('fold').setAttribute('aria-expanded',!fold);return;
      case 'cancel':return setMode('select');
      case 'finish':return finish();
      case 'way':plan.via=!plan.via;return show();
      case 'again':return changeRampEnd(+target.dataset.index===1);
      case 'reverse':{
        const reverse=plan.reverse.slice(),i=+target.dataset.index;
        reverse[i]=!reverse[i];
        try{tryRamp(plan.hits,reverse);}catch(error){say(error.message);}
        return;
      }
      case 'focus':return focus();
      case 'under':return underDeck();
      case 'sample':return sample();
      case 'last':choose(log.edits.at(-1));return focus();
      case 'leftBank':case 'rightBank':bank=Number(k==='rightBank');return show();
      case 'globalWidth':localWidth=false;return show();
      case 'localWidth':localWidth=true;vertical=tangents=false;return show();
      case 'resetWidth':selected.widths[node]=null;clearUnused(selected);return commit();
      case 'join':selected.corner=selected.corner?0:5;return commit();
      case 'focusJoin':{
        const match=matches[+target.dataset.index];
        if(match){
          r.camera={...r.camera,target:match.center.slice(),distance:Math.max(52,...match.arms.map(a=>a.cut*4)),pitch:1.32};
          moved();
        }
        return;
      }
      case 'addLane':{
        const lane=laneRange(selected,node,+target.dataset.side);
        if(lane){
          (selected.lanes??=[]).push(lane);laneOpen=true;commit();
          q('.rd-lane:last-child')?.scrollIntoView({block:'nearest'});
        }
        return;
      }
      case 'dropLane':selected.lanes.splice(+target.dataset.index,1);clearUnused(selected);return commit();
      case 'soft':soft=!soft;return show();
      case 'vertical':vertical=!vertical;tangents=false;if(vertical)localWidth=false;return show();
      case 'tangent':tangents=!tangents;vertical=false;if(tangents)localWidth=false;return show();
      case 'autoArms':if(selected?.arcs){aim(selected,node,null);commit();}return;
      case 'erase':
        if(!selected||!removeNode(selected,node))return say('Концы исходной дороги и минимальное число точек защищены.');
        node=Math.min(node,selected.points.length-1);
        edge=Math.min(node,selected.points.length-(selected.type==='pond'?1:2));
        insertAt=null;return commit();
      case 'split':
        if(!split(selected,edge,insertAt??.5))return say('Добавьте точку дальше от соседних узлов или ближе к исходной оси.');
        node=edge+1;insertAt=null;return commit();
      case 'build':return commit();
      case 'remove':
        try{
          const data=linkRamps(log.edits.filter(e=>e.id!==selected.id),city.roads,city.bounds);
          log.replace(data);clear();return apply();
        }catch(error){return say(error.message);}
      case 'compare':compare=!compare;gpu.request(compare?[]:log.edits);return show();
      case 'undo':case 'redo':
        if(compare)return;
        if(mode!=='select'){
          if(k==='undo'){
            if(plan?.trial)return changeRampEnd(true);
            if(plan&&points.length<=1)return changeRampEnd(false);
            points.pop();show();
          }
          return;
        }
        log[k]();return reload();
      case 'save':return download(encode(log.edits,city));
      case 'load':return q('input[type=file]').click();
    }
  }
  ui.onclick=e=>{const target=e.target.closest('button[data-do]');if(target)action(target.dataset.do,target);};
  function param(el){
    const key=el.dataset.param;if(!key||!Number.isFinite(el.valueAsNumber))return;
    if(plan?.trial){
      try{
        const next={...plan.trial,[key]:clamp(el.valueAsNumber,+el.min,+el.max)};
        plan.trial=linkRamps([next],full(),city.bounds)[0];
        for(const field of panel.querySelectorAll('[data-param="'+key+'"]'))if(field!==el)field.value=next[key];
        gpu.request([...log.edits,plan.trial]);paint();
        clearTimeout(checkTimer);checkTimer=setTimeout(check,80);
      }catch(error){say(error.message);el.value=plan.trial[key];}
      return;
    }
    if(!selected)return;
    const v=clamp(el.valueAsNumber,+el.min,+el.max);
    if(key==='node'){
      const start=el.startPoints??=selected.points.map(p=>p.slice());
      const y=(anchor(selected,node)?.[1]??selected.datum)+v;
      liftNodes(selected,start,influence(selected,node,soft?radius:0),node,y-start[node][1]);
    }
    else if(key==='nodeWidth'){
      const nodes=el.startWidths??=nodesOf(samples(selected));
      setWidth(selected,nodes,influence(selected,node,soft?radius:0),node,v);
    }else if(key.startsWith('lane')){
      const i=+key.match(/\d+$/)[0],l=selected.lanes[i];
      l[key.startsWith('laneWidth')?'width':'taper']=v;
      q('[data-run="'+i+'"]').textContent=laneCaption(l,nodesOf(samples(selected)));
    }else if(key==='width'||key==='height'||key==='corner')selected[key]=v;
    else selected.profile[key]=v;
    for(const field of panel.querySelectorAll('[data-param="'+key+'"]'))if(field!==el)field.value=v;
    if(expanded&&q('.rd-section'))section(q('.rd-section'),selected,done=>{if(done)commit(false);else update();},node);
    update();
  }
  panel.oninput=e=>param(e.target);
  ui.onchange=async e=>{
    const el=e.target;
    if(el.type==='file'){
      const file=el.files[0];el.value='';if(!file)return;
      if(dialog.contains(el)){
        if(file.size>1024){q('.rd-cloud p').textContent='Выберите файл личного ключа.';return;}
        keyInput.value=(await file.text()).trim();return cloudAction('connect');
      }
      try{
        if(file.size>5e6)throw Error('Файл проекта слишком большой');
        const rows=decode(await file.text(),city);
        if(!active)return;
        compare=false;log.replace(rows);reload(null);focus();
      }catch(error){say(error.message);}
    }else if(el.hasAttribute('data-radius')){radius=+el.value;soft=true;show();}
    else if(el.hasAttribute('data-filter')){filter=el.value;clear();show();}
    else if(el.hasAttribute('data-bank')){selected.banks[edge][bank]=el.value;commit();}
    else if(el.hasAttribute('data-lane')){
      selected.lanes[+el.dataset.lane][el.dataset.bound]=+el.value;commit();
    }else if(el.dataset.param){param(el);commit();}
  };
  function xy(e){const b=canvas.getBoundingClientRect();return [e.clientX-b.left,e.clientY-b.top];}
  function plane(q,h){
    const {eye,direction:d}=geometry.rayAt(...q);
    const t=(h-eye[1])/d[1];
    return t>0&&Number.isFinite(t)?[eye[0]+t*d[0],h,eye[2]+t*d[2]]:null;
  }
  async function click(q0,insert=false){
    if(mode==='select'&&selected){
      const ix=layer.segment(q0);
      if(ix){edge=ix.i;insertAt=ix.t;node=ix.i;if(insert)action('split');else show();return;}
    }
    if(mode==='pond'&&points.length>=3){
      const start=geometry.project(points[0]);
      if(start&&Math.hypot(q0[0]-start[0],q0[1]-start[1])<12)return finish();
    }
    if(plan?.trial)return;
    const token=epoch;
    const p=(await geometry.pick(...q0))?.point;
    if(token!==epoch||!active||compare)return;
    if(!p||!within(p,city.bounds))return say('Выберите поверхность в границах 3 × 3 км.');
    if(mode==='ramp'){epoch++;return rampClick(p);}
    if(mode!=='select'){
      if(points.length&&distance(points.at(-1),p)<.5)return;
      points.push(p);return show();
    }
    const hit=findRoad(full(),p,filter,r.camera.distance/canvas.clientHeight);
    if(!hit){setMode('select');return say('Приблизьте дорогу или выберите другой уровень.');}
    if(hit.row.reference){
      filter='all';
      const street=makeNew('street','new-'+crypto.randomUUID(),hit.row.points);
      street.width=clamp(hit.row.width,3,42);street.corner=5;
      choose(street,hit.edge);
      say('На этой оси нет полотна. Измените параметр, чтобы создать дорогу.');
      return;
    }
    choose(hit.row,hit.edge);
    if(selected.type==='river'){bank=hit.bank;show();}
    if(r.camera.distance>750)focus();
  }
  canvas.addEventListener('dblclick',e=>{
    if(!active||compare||!selected||mode!=='select'||e.shiftKey||e.ctrlKey||e.metaKey)return;
    const pos=xy(e),ix=layer.segment(pos);
    if(!ix||layer.handle(pos))return;
    e.preventDefault();e.stopImmediatePropagation();
    edge=ix.i;insertAt=ix.t;action('split');
  },true);
  canvas.addEventListener('pointerdown',e=>{
    if(!active||compare||e.button!==0||!e.isPrimary){pressed=null;return;}
    const pos=xy(e),h=selected&&layer.handle(pos,e.ctrlKey||e.metaKey?5:10,e.shiftKey);
    if(e.shiftKey&&(!h||isWater(selected))){pressed=null;return;}
    if(!h){pressed={pos,id:e.pointerId,insert:e.ctrlKey||e.metaKey};return;}
    e.stopImmediatePropagation();canvas.setPointerCapture(e.pointerId);
    node=h.i;edge=Math.min(node,selected.points.length-(selected.type==='pond'?1:2));
    insertAt=null;
    if(!locked(selected,node)){
      const lift=!isWater(selected)&&(vertical||e.shiftKey);
      const up=lift&&geometry.project([h.p[0],h.p[1]+1,h.p[2]]);
      // Keep height controllable even in plan view, where the vertical axis projects to a dot.
      drag={id:e.pointerId,start:lift?null:plane(pos,h.p[1]),y:h.p[1],lift,startY:pos[1],
        sizing:h.widthGrip?{...h,nodes:nodesOf(samples(selected)),original:structuredClone(selected.widths)}:null,
        grip:h.arm?h:null,arcs:h.arm?structuredClone(selected.arcs):null,
        pxPerM:up?Math.max(20,Math.abs(up[1]-h.q[1])):20,
        original:selected.points.map(p=>p.slice()),weights:influence(selected,node,soft?radius:0),changed:false};
    }
    show();
  },true);
  canvas.addEventListener('pointermove',e=>{
    if(!active||compare)return;
    mouse=xy(e);
    if(pressed&&Math.hypot(mouse[0]-pressed.pos[0],mouse[1]-pressed.pos[1])>4)pressed=null;
    if(!drag||drag.id!==e.pointerId){
      // Suppress the viewer's Shift-hover pan while aiming at a height handle.
      // A real Shift drag on the background still goes to camera-input.
      if(selected&&!e.buttons&&e.shiftKey)e.stopImmediatePropagation();
      if(mode!=='select'&&!plan?.trial)paint();
      else canvas.style.cursor=layer.handle(mouse)?(!isWater(selected)&&(vertical||e.shiftKey)?'ns-resize':'grab'):'';
      return;
    }
    e.stopImmediatePropagation();
    if(drag.lift){
      const delta=Math.round(100*(drag.startY-mouse[1])/drag.pxPerM)/100;
      const dy=liftNodes(selected,drag.original,drag.weights,node,delta);
      const y=selected.points[node][1]-(anchor(selected,node)?.[1]??selected.datum);
      for(const field of panel.querySelectorAll('[data-param=node]'))field.value=y.toFixed(2);
      drag.changed=Math.abs(dy)>.0001;canvas.style.cursor='ns-resize';
    }else{
      const dest=plane(mouse,drag.y);
      if(!dest||!drag.start)return;
      const dx=dest[0]-drag.start[0],dz=dest[2]-drag.start[2];
      if(drag.sizing){
        const {nodes,sign,nx,nz,original}=drag.sizing;
        const delta=2*sign*(dx*nx+dz*nz);
        const value=Math.round((nodes[node].core+delta)*100)/100;
        selected.widths=structuredClone(original);
        setWidth(selected,nodes,drag.weights,node,value);
        const core=nodesOf(samples(selected))[node].core;
        for(const input of panel.querySelectorAll('[data-param=nodeWidth]'))input.value=core.toFixed(2);
        if(expanded&&q('.rd-section'))section(q('.rd-section'),selected,done=>{if(done)commit(false);else update();},node);
      }else if(drag.grip){
        const {arm,scale}=drag.grip;
        selected.arcs=structuredClone(drag.arcs);
        aim(selected,node,arm,arm.x+dx/scale,arm.z+dz/scale);
      }else translateNodes(selected,drag.original,drag.weights,dx,dz,city.bounds);
      drag.changed=true;canvas.style.cursor='grabbing';
    }
    drag.previewed=true;update();
  },true);
  canvas.addEventListener('pointerup',e=>{
    if(drag?.id===e.pointerId){
      const {changed,previewed,lift,grip,sizing}=drag;
      if(changed&&!lift&&!grip&&!sizing&&selected.type==='street'&&selected.corner&&
        (node===0||node===selected.points.length-1)){
        const end=snapStreet(selected.points[node],full().filter(s=>s.id!==selected.id));
        if(within(end,city.bounds)&&distance(end,selected.points[node?node-1:1])>.5)selected.points[node]=end;
      }
      drag=null;canvas.style.cursor='';
      if(changed)commit();else{show();if(previewed)gpu.request(log.edits);}
      return;
    }
    if(pressed?.id===e.pointerId){const insert=pressed.insert;pressed=null;click(xy(e),insert).catch(err=>say(err.message));}
  },true);
  canvas.addEventListener('pointercancel',()=>{pressed=null;if(drag)reload();});
  document.addEventListener('keydown',e=>{
    if(!active||dialog.open||e.target.matches('input,select,textarea,[contenteditable=true]'))return;
    if(e.key==='Escape'&&drag){
      selected.points=drag.original;if(drag.sizing)selected.widths=drag.sizing.original;
      if(drag.grip)selected.arcs=drag.arcs;
      drag=null;show();gpu.request(log.edits);return;
    }
    if(!compare&&selected&&!drag&&(e.key==='Delete'||e.key==='Backspace')){
      e.preventDefault();if(!e.repeat)action('erase');return;
    }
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
        cloud=projectSync({city,notify:cloudInfo});
        initial=await cloud.start();
      }
      if(token!==epoch)return;
      for(const id of otherTools)if($(id).getAttribute('aria-pressed')==='true')$(id).click();
      $('area-picker').disabled=true;toggle.setAttribute('aria-pressed','true');
      compare=false;active=true;ui.hidden=false;fold=false;filter='all';clear();
      if(initial){restore(initial);initial=null;auto=false;}
      else if(auto){
        auto=false;
        if(log.edits.length){choose(log.edits.at(-1));focus();}else sample();
      }else{gpu.request(log.edits);show();}
      lastView=JSON.stringify(view());
      if(cloudStatus?.message)say(cloudStatus.message);
      tick();
    }catch(err){
      close();const notice=$('error');notice.hidden=false;notice.textContent=err.message;
    }finally{toggle.disabled=r.state.engine!=='raster';}
  }
  function close(){
    if(!active)return;
    saveView();clearTimeout(viewTimer);cloud.flush(true);if(dialog.open)dialog.close();
    clear();active=false;cancelAnimationFrame(frame);gpu.restore();canvas.style.cursor='';
    toggle.setAttribute('aria-pressed','false');ui.hidden=layer.sheet.hidden=true;$('area-picker').disabled=false;
  }
  toggle.onclick=()=>active?close():open();
  for(const id of otherTools)$(id).addEventListener('click',close,true);
  $('engine').addEventListener('change',()=>{close();toggle.disabled=$('engine').value!=='raster';},true);
  const flush=()=>{if(active){saveView();cloud.flush(true);}};
  window.addEventListener('pagehide',flush,true);
  window.addEventListener('online',()=>cloud?.flush());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flush();else cloud?.flush();});
  toggle.disabled=r.state.engine!=='raster';if(auto)open();
}
