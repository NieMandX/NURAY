import {profileChart,rampWizard} from './ramp-panel.js';
import {laneRange,nodesOf,taperFor} from './width.js';
import {anchor,locked,removable} from './spline.js';
import {limits,banks} from './project.js';
import {isWater,ringArea,samples} from './shapes.js';

export const names={select:'Выбор',street:'Дорога',ramp:'Съезд',bridge:'Мост / эстакада',tunnel:'Тоннель',river:'Река',pond:'Пруд'};
const paths={
  tangent:'M3 19C5 6 19 18 21 5M4 16l16-8M2 14l-2 2 2 2 2-2zM22 6l-2 2 2 2 2-2z',
  vertical:'M12 2v20M7 7l5-5 5 5M7 17l5 5 5-5',
  cloud:'M6 18a5 5 0 0 1-1-9.9A7 7 0 0 1 18.5 9 4.5 4.5 0 0 1 18 18H6zm3-6 2 2 4-4',
  erase:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  soft:'M13 3a9 9 0 1 1-2 0M12 7a5 5 0 1 0 .1 0M12 11v2',
  editor:'M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4M3 5h6M6 2v6',
  select:'M5 3l15 10-7 1-3 7z',
  street:'M8 3 3 21m13-18 5 18M12 4v3m0 4v3m0 4v3',
  ramp:'M5 21V3m6 18v-4c0-6 3-10 10-13m-6-1 6 1-1 6M11 3v3m0 3v1',
  bridge:'M2 14h20M6 20V5m12 15V5M2 11l4-5q6 10 12 0l4 5M3 20h6m6 0h6',
  tunnel:'M2 20v-7a10 10 0 0 1 20 0v7h-4v-7a6 6 0 0 0-12 0v7zM10 20l1-5m3 5-1-5',
  river:'M3 3c16 5-6 13 9 18m0-18c15 7-6 13 9 18',
  pond:'M4 11q-3-7 6-7c4 0 3 5 8 5 6 0 4 12-5 11C3 20 1 17 4 11zM8 14q4 3 8 0',
  undo:'M9 5l-6 6 6 6M3 11h11q7 0 7 8',redo:'M15 5l6 6-6 6m6-6H10q-7 0-7 8',
  compare:'M12 2v20M9 5H3v14h6m6-14h6v14h-6',
  focus:'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5M9 12h6m-3-3v6',
  close:'M6 6l12 12M6 18 18 6',fold:'M5 15l7-7 7 7',
  save:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',load:'M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4',
  home:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6M8 8h8v8H8z',
};
export const icon=k=>'<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[k]+'"/></svg>';
const btn=(action,label,text='')=>'<button data-do="'+action+'" aria-label="'+label+'" title="'+label+'">'+
  (paths[action]?icon(action):'')+(text?'<span>'+text+'</span>':'')+'</button>';
export function shell(){
  return '<div class="rd-bar" role="toolbar" aria-label="Инструменты проекта">'+
    Object.entries(names).map(([k,v])=>btn(k,v,v)).join('')+'<i></i>'+
    btn('undo','Отменить ⌘Z')+btn('redo','Повторить ⇧⌘Z')+btn('compare','Показать исходную сцену','До')+'</div>'+
    '<section class="rd-panel" aria-label="Параметры проекта"><div class="rd-head"><strong>Редактор участка</strong>'+
    btn('cloud','Яндекс Облако')+btn('home','Весь участок 3 × 3 км')+btn('fold','Свернуть параметры')+btn('close','Закрыть редактор')+'</div>'+
    '<div class="rd-inside"><div class="rd-content"></div><div class="rd-footer"><div><b></b><small></small></div>'+
    btn('load','Открыть проект JSON')+btn('save','Скачать проект JSON')+'<input type="file" accept=".json" hidden></div></div></section>'+
    '<dialog class="rd-cloud" aria-label="Яндекс Облако"><div class="rd-row"><strong>Яндекс Облако</strong>'+btn('dismiss','Закрыть окно', 'Закрыть')+'</div>'+
    '<p role="status"></p><div data-pair><label>Личный ключ редактора<input class="ym-disable-keys" type="password" placeholder="Вставьте ключ" autocomplete="off" spellcheck="false"></label>'+
    '<div class="rd-row">'+btn('keyfile','Выбрать файл ключа','Из файла…')+'<input type="file" accept=".key,.txt" hidden>'+
    '<button data-do="connect" class="rd-primary">Подключить</button></div></div>'+
    '<div data-linked class="rd-row">'+btn('refresh','Загрузить из облака','Загрузить из облака')+btn('disconnect','Убрать ключ с этого устройства','Отключить')+'</div>'+
    '<div class="rd-row">'+btn('local','Скачать местную копию','Скачать JSON')+btn('backup','Скачать предыдущую копию','Предыдущая копия')+'</div></dialog>'+
    '<div class="rd-hint"></div><div class="rd-toast" role="status" hidden></div>';
}
const fmt=v=>Math.round(v*100)/100;
function slider(id,label,unit,min,max,value,step=.05){
  return '<label class="rd-slider"><span>'+label+'</span>'+
    '<input aria-label="'+label+'" data-param="'+id+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="'+fmt(value)+'">'+
    '<input aria-label="'+label+', '+unit+'" data-param="'+id+'" type="number" step="any" min="'+min+'" max="'+max+'" value="'+fmt(value)+'"><small>'+unit+'</small></label>';
}
const direction=sign=>sign<0?'Слева':'Справа';
export function laneCaption(l,nodes){
  const {length,ramp}=taperFor(l,nodes);
  return 'Длина '+fmt(length).toLocaleString('ru')+' м · '+(ramp<l.taper?'переход сокращён до ':'переход ')+fmt(ramp).toLocaleString('ru')+' м';
}
function lanes(s,node,path,open){
  const nodes=nodesOf(path),rows=s.lanes||[];
  const card=(l,i)=>{
    const selector=k=>{
      const from=k==='start';
      const options=nodes.map((v,j)=>{
        if((from?j>=l.end:j<=l.start)||rows.some(o=>o!==l&&o.side===l.side&&o.start<=(from?l.end:j)&&o.end>=(from?j:l.start)))return '';
        return '<option value="'+j+'" '+(l[k]===j?'selected':'')+'>№ '+(j+1)+'</option>';
      });
      return '<select aria-label="'+(from?'Начало':'Конец')+' полосы '+(i+1)+'" data-lane="'+i+'" data-bound="'+k+'">'+options.join('')+'</select>';
    };
    return '<div class="rd-lane"><div class="rd-row"><strong>'+direction(l.side)+'</strong>'+selector('start')+'<span>→</span>'+selector('end')+
      '<button data-do="dropLane" data-index="'+i+'" title="Убрать полосу" aria-label="Убрать полосу '+(i+1)+'">'+icon('erase')+'</button></div>'+
      slider('laneWidth'+i,'Полоса','м',2.5,4.5,l.width,.05)+slider('laneRamp'+i,'Переход','м',3,100,l.taper,1)+
      '<small data-run="'+i+'">'+laneCaption(l,nodes)+'</small></div>';
  };
  return '<details class="rd-fold" data-lanes '+(open?'open':'')+'><summary>Дополнительные полосы'+
    (rows.length?' <em>'+rows.length+'</em>':'')+'</summary><div class="rd-sides">'+[-1,1].map(sign=>
    '<button data-do="addLane" data-side="'+sign+'" '+(laneRange(s,node,sign)?'':'disabled')+'>+ '+direction(sign)+'</button>').join('')+
    '</div><small>Стороны по ходу нумерации точек. Переход на обоих концах.</small>'+rows.map(card).join('')+'</details>';
}
function joints(s,open){
  if(s.level)return '';
  return '<details class="rd-fold" data-joints '+(open?'open':'')+'><summary>Перекрёстки'+
    (s.corner?' <em>'+fmt(s.corner)+' м</em>':'')+'</summary>'+
    '<button data-do="join" aria-pressed="'+!!s.corner+'">Сопрягать на земле</button>'+
    (s.corner?slider('corner','Радиус','м',1,20,s.corner,.5):'')+
    '<p data-match>Проверяем пересечения…</p><div class="rd-links"></div></details>';
}
export function inspector({selected:s,node,edge,bank,mode,points,filter,expanded,compare,edits,soft,radius,vertical,tangents,localWidth,laneOpen,jointOpen,plan}){
  if(compare)return '<h3>Исходная сцена</h3><p>Правки временно скрыты.</p>'+btn('compare','Показать проект','К проекту');
  if(mode==='ramp')return rampWizard(plan,slider);
  if(mode!=='select')return '<h3>'+names[mode]+'</h3><p>'+(mode==='pond'?'Обведите берег пруда. Замкните контур кликом по первой точке.':
    'Отметьте начало, изгибы и конец '+({bridge:'эстакады',tunnel:'тоннеля',street:'дороги',river:'русла'})[mode]+'.')+'</p>'+
    '<div class="rd-row"><span>Точек · '+points.length+'</span>'+btn('cancel','Отмена','Отмена')+
    '<button class="rd-primary" data-do="finish" '+(points.length<(mode==='pond'?3:2)?'disabled':'')+'>Готово</button></div>';
  const layer='<label class="rd-row rd-layer">Выбор<select aria-label="Уровень выбора" data-filter>'+
    [['all','Все уровни'],['0','На земле'],['1','Эстакады'],['-1','Тоннели'],['water','Водоёмы'],['axis','Оси без покрытия']].map(([k,v])=>'<option value="'+k+'" '+(k===filter?'selected':'')+'>'+v+'</option>').join('')+'</select></label>';
  if(!s)return layer+'<h3>Москва-Сити · 3 × 3 км</h3><p>'+(filter==='axis'?'Пунктиром показаны оси без подтверждённого покрытия. Выберите ось, чтобы создать полотно.':'Выберите дорогу на карте или начните новый объект на панели сверху.')+'</p>'+
    btn('sample','Приблизить дорогу','К дороге')+(edits.length?'<hr>'+btn('last','Перейти к правке','К последней правке'):'');
  const title=s.type==='edit'?(s.level>0?'Эстакада':s.level<0?'Тоннель':'Дорога'):names[s.type];
  const [min,max,low,high]=limits[s.type],pond=s.type==='pond',water=isWater(s);
  const fixed=locked(s,node),ramp=s.type==='ramp';
  const path=samples(s);
  const pr=s.profile;
  const local=!water&&localWidth&&!fixed;
  const widthOptions=water?'':'<div class="rd-scope" role="group" aria-label="Область изменения ширины">'+
    '<button data-do="globalWidth" aria-pressed="'+!local+'">'+(ramp?'Весь съезд':'Вся дорога')+'</button>'+
    '<button data-do="localWidth" '+(fixed?'disabled':'')+' aria-pressed="'+local+'">Точка № '+(node+1)+'</button></div>';
  const width=local?nodesOf(path)[node].core:s.width;
  const section=water?'':'<details class="rd-section" '+(expanded?'open':'')+'><summary>Поперечный профиль</summary>'+
    '<div class="rd-presets"></div><svg viewBox="0 0 256 112" aria-label="Разрез дороги"></svg><div class="rd-row" data-outline></div>'+
    (s.level>0?'<div class="rd-presets">'+btn('under','Камера под пролётом','Под пролёт')+btn('focus','Вернуться к виду сверху','Сверху')+'</div>':'')+
    (s.level>0||s.type==='tunnel'?'<p>Перетащите вершины '+(s.level>0?'низа плиты':'свода')+' на разрезе.</p>':'')+
    (s.level<0?'':'<small>'+(s.level?'Вынос плиты':'Ширина тротуара')+'</small>'+slider('left','Слева','м',.25,8,pr.left)+slider('right','Справа','м',.25,8,pr.right)+slider('curb','Бордюр','м',0,.4,pr.curb,.01))+
    slider('slope','Уклон','%',-6,6,pr.slope,.1)+'</details>';
  const shore=water?'<div class="rd-bank">'+(pond?'':'<div class="rd-sides">'+btn('leftBank','Левый берег','Левый')+btn('rightBank','Правый берег','Правый')+'</div>')+
    '<label>Берег · сегмент '+(edge+1)+'<select data-bank>'+Object.entries(banks).map(([k,v])=>'<option value="'+k+'" '+(s.banks[edge][bank]===k?'selected':'')+'>'+v+'</option>').join('')+'</select></label></div>':'';
  return layer+'<div class="rd-row"><div><h3>'+title+'</h3><small>'+
    (pond?Math.abs(Math.round(ringArea(s.points)))+' м²':Math.round(path.at(-1).run??path.at(-1).l)+' м')+' · точек '+s.points.length+(s.level&&!ramp?' · ур. '+(s.level>0?'+':'')+s.level:'')+
    '</small></div><div class="rd-row">'+(water?'':'<button data-do="tangent" aria-pressed="'+tangents+'" aria-label="Касательные" title="Касательные · настройка поворота">'+icon('tangent')+'</button>')+
    btn('focus','Приблизить объект')+'</div></div><hr>'+
    (ramp?'<div class="rd-chart">'+profileChart(s)+'</div><div class="rd-check" role="status"></div>':'')+
    (tangents&&!water&&!fixed?'<div class="rd-row"><span>Касательные</span>'+btn('autoArms','Вернуть автоматические касательные','Авто')+'</div>':'')+
    '<div class="rd-soft"><button data-do="soft" aria-pressed="'+soft+'" title="Плавно перемещать соседние точки" aria-label="Мягкое выделение">'+icon('soft')+'Мягкое выделение</button>'+
    '<select data-radius aria-label="Соседей с каждой стороны" title="Количество точек с каждой стороны">'+
    [1,2,3,4,5,6,8,10,12].map(n=>'<option value="'+n+'" '+(n===radius?'selected':'')+'>± '+n+'</option>').join('')+'</select>'+
    (water?'':'<button data-do="vertical" aria-label="Только по высоте" aria-pressed="'+vertical+'" title="Только по высоте · Shift при перетаскивании">'+icon('vertical')+'</button>')+'</div>'+
    widthOptions+(pond?'':slider(local?'nodeWidth':'width',s.estimated?'Ширина ≈':'Ширина','м',min,max,width,.1))+
    (local&&typeof s.widths?.[node]==='number'?btn('resetWidth','Вернуть ширину этой точки','Сброс ширины точки'):'')+
    slider('height',ramp?'Подъём':water?'Уровень Δ':'Высота Δ','м',low,high,s.height,.1)+
    (water?'':fixed?'<p>Конец закреплён на стыке дорог.</p>':slider('node','Точка '+(node+1)+' Δ','м',ramp?-12:-6,ramp?12:6,s.points[node][1]-(anchor(s,node)?.[1]??s.datum)))+
    (s.estimated?'<p>Ширина оценочная. Проверьте края по покрытию.</p>':'')+shore+(water?'':lanes(s,node,path,laneOpen)+joints(s,jointOpen))+section+
    (ramp?'':'<div class="rd-check"></div>')+'<hr><div class="rd-row">'+btn('split','Разделить сегмент '+(edge+1),'+ Точка')+
    '<button data-do="erase" '+(removable(s,node)?'':'disabled')+' title="Удалить точку · Delete" aria-label="Удалить точку">'+icon('erase')+'</button>'+
    (!s.base&&!edits.some(item=>item.id===s.id)?btn('build','Создать полотно','Создать'):
      btn('remove',s.base?'Сбросить правки дороги':'Удалить объект',s.base?'Сбросить':'Удалить'))+
    '<button data-do="cancel" title="Снять выделение" aria-label="Снять выделение">'+icon('close')+'</button></div>';
}
