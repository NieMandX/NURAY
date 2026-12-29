import {samples} from './shapes.js';

const level=n=>n?'Эстакада +'+n:'На земле';
const metres=n=>Number(n.toFixed(1)).toLocaleString('ru')+' м';
const tone=['#91ecd3','#ffd183'];
export function profileChart(s){
  const path=samples(s),length=path.at(-1).run||1;
  let lo=Infinity,hi=-Infinity;
  for(const v of path){lo=Math.min(lo,v.p[1]);hi=Math.max(hi,v.p[1]);}
  const span=Math.max(4,hi-lo);
  const x=v=>(6+238*v.run/length).toFixed(2);
  const y=v=>(26-(v.p[1]-(lo+hi)/2)*36/span).toFixed(2);
  const line=path.map(v=>x(v)+','+y(v)).join(' ');
  const [a,b]=s.ends;
  return '<div class="rd-row"><strong>Продольный профиль</strong><small>'+metres(length)+'</small></div>'+
    '<svg viewBox="0 0 250 52" role="img" aria-label="Продольный профиль съезда">'+
    '<path d="M6 9H244M6 26H244M6 43H244" stroke="#ffffff22" stroke-dasharray="3 4"/>'+
    '<polygon points="6,51 '+line+' 244,51" fill="#86e4c61c"/>'+
    '<polyline points="'+line+'" fill="none" stroke="#8fead3" stroke-width="2"/>'+
    [path[0],path.at(-1)].map((v,i)=>'<circle cx="'+x(v)+'" cy="'+y(v)+'" r="3.6" fill="'+tone[i]+'"/>').join('')+
    '</svg><div class="rd-row"><span>А · '+level(a.level)+'</span><span>Б · '+level(b.level)+'</span></div>'+
    '<small>Перепад '+(b.y>a.y?'+':'')+metres(b.y-a.y)+' · вершина над А '+metres(hi-a.y)+'</small>';
}

export function rampWizard(plan,slider){
  const {hits,trial,via}=plan;
  const entry=(i,p)=>'<div class="rd-step" data-current="'+(hits.length===i)+'"><b>'+('АБ'[i])+'</b>'+
    '<div><strong>'+(i?'Выезд':'Начало')+'</strong><small>'+(p?level(p.level):'Выберите дорогу')+'</small></div>'+
    (p?'<button data-do="again" data-index="'+i+'">Изменить</button>':'')+'</div>';
  if(!trial)return '<h3>Съезд</h3><p>Щёлкните по полотну двух дорог. Уровень определяется по видимой поверхности.</p>'+
    entry(0,hits[0])+entry(1,hits[1])+(hits.length?
      '<button data-do="way" aria-pressed="'+via+'">+ Изгиб</button><p>'+(via?'Укажите точку на карте. Высота рассчитается автоматически.':'Добавьте промежуточную точку, чтобы обойти препятствие.')+'</p>':'')+
    '<div class="rd-row"><button data-do="cancel">Отмена</button></div>';
  return '<div class="rd-row rd-draft"><h3>Съезд</h3><small>Предпросмотр</small></div>'+
    '<div class="rd-chart">'+profileChart(trial)+'</div><div class="rd-check" role="status"></div>'+
    slider('width','Ширина','м',3,14,trial.width,.1)+slider('height','Подъём','м',0,32,trial.height,.1)+
    '<small>Подъём меняет середину пролёта. Высота на стыках сохраняется.</small>'+
    '<div class="rd-row rd-build"><button data-do="cancel">Отмена</button><button class="rd-primary" data-do="finish">Построить съезд</button></div>'+
    '<div class="rd-sides">'+['А','Б'].map((k,i)=>'<button data-do="reverse" data-index="'+i+'" aria-pressed="'+plan.reverse[i]+'">Развернуть '+k+'</button>').join('')+
    '</div><div class="rd-sides"><button data-do="again" data-index="0">Сначала</button><button data-do="again" data-index="1">Изменить Б</button></div>';
}
