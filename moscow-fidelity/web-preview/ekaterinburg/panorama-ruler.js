import {degreeScales, measure, onPhoto, panoramaURL, readStation, sight} from './panorama-math.js';

const $ = id => document.getElementById(id);
const dialog = $('panorama-ruler'), tool = $('panorama-tool'), surface = $('pano-sight');
const frame = $('pano-frame'), source = [60.593541, 56.830003];
const original = [
  {lon:source[0],lat:source[1],bearing:87.765646,pitch:5.024122,span:60},
  {lon:60.593321,lat:56.830129,bearing:110,pitch:5,span:60}
];
// Observed bearings/elevations of the parapet corner and its foot, independently
// clicked in each embedded panorama. Heights are always calculated from the rays.
const reference = [
  {top:{bearing:89.267537,pitch:26.664118},foot:{bearing:88.645083,pitch:-4.537612}},
  {top:{bearing:109.203616,pitch:18.811933},foot:{bearing:109.009137,pitch:-2.391739}}
];
const fresh = () => original.map(s => ({...s,label:'Радищева, 23'}));
let stations = fresh(), selected = 0, endpoint = 'top', cursor = [.5,.5];
let gesture, currentFrame, resizeTimer, loadTimer, lastAspect, loaded = false, picking = false;
let mapPoint = source;
const active = () => stations[selected];
const aspect = () => surface.clientWidth / surface.clientHeight;
const format = (n, digits=1) => n.toLocaleString('ru-RU',{minimumFractionDigits:digits,maximumFractionDigits:digits});
function pin(el, uv) {
  el.hidden = !uv || uv.some(v => v < 0 || v > 1);
  if (!el.hidden) { el.style.left = uv[0] * 100 + '%'; el.style.top = uv[1] * 100 + '%'; }
}
function draw() {
  const s = active();
  // The keyless embed always opens at 60° vertically. Magnify the live frame
  // around its optical centre so the pixels and overlay use the same projection.
  const scale = Math.tan(Math.PI/6) / Math.tan(s.span*Math.PI/360);
  frame.style.transform = 'scale(' + scale + ')';
  for (const kind of ['top','foot']) pin($('pano-' + kind + '-dot'), s[kind] && onPhoto(s,s[kind],aspect()));
  const line = $('pano-ruler-line');
  const ends = [s.top,s.foot].map(m => m && onPhoto(s,m,aspect()));
  const hasLine = ends.every(Boolean);
  line.toggleAttribute('hidden',!hasLine);
  if (hasLine) ends.forEach(([x,y],i) => {
    line.firstElementChild.setAttribute('x'+(i+1),x*100+'%');
    line.firstElementChild.setAttribute('y'+(i+1),y*100+'%');
  });
  pin($('pano-cross'),cursor);
  for (const b of dialog.querySelectorAll('[data-pano-mark]')) {
    const k = b.dataset.panoMark;
    b.setAttribute('aria-pressed',String(k === endpoint));
    b.textContent = (k === 'top' ? 'Верх' : 'Низ') + (s[k] ? ' ✓' : '');
  }
  for (const b of dialog.querySelectorAll('[data-pano-view]')) {
    const i = Number(b.dataset.panoView);
    b.setAttribute('aria-pressed',String(i === selected));
    b.textContent = 'Ракурс ' + (i+1) + (stations[i].top && stations[i].foot ? ' ✓' : '');
  }
  $('pano-place').textContent = s.label || [s.lat.toFixed(6),s.lon.toFixed(6)].join(', ');
  $('pano-original').href = panoramaURL(s,aspect(),false);
  $('pano-map').href = 'https://yandex.ru/maps/54/yekaterinburg/?l=stv%2Csta&z=19&ll=' + mapPoint.join(',');
  $('pano-plus').disabled = s.span <= 20; $('pano-minus').disabled = s.span >= 60;
  $('pano-hint').textContent = !loaded ? 'Открываем панораму…' :
    s.top && s.foot && stations[1-selected].top && stations[1-selected].foot ? 'Четыре отметки готовы. Для поправки выберите «Верх» или «Низ».' :
    s.top && s.foot ? 'Откройте другой ракурс и отметьте то же ребро.' :
    'Отметьте ' + (endpoint === 'top' ? 'верхний угол парапета.' : 'основание того же угла у тротуара.');
  const result = $('pano-result');
  try {
    const r = measure(stations);
    result.textContent = r ? 'До парапета ≈ ' + format(r.height) + ' м\nРакурс 1 · ' + format(r.heights[0],2) +
      ' м\nРакурс 2 · ' + format(r.heights[1],2) + ' м\nРасхождение · ' + format(r.difference,2) + ' м' : '';
  } catch (e) { result.textContent = e.message; }
}
function showFrame() {
  if (!dialog.open) return;
  const iframe = document.createElement('iframe');
  iframe.title = 'Яндекс.Панорама · ракурс ' + (selected+1);
  iframe.tabIndex = -1;
  iframe.inert = true;
  lastAspect = aspect();
  iframe.src = panoramaURL({...active(),span:60},lastAspect);
  loaded = false; currentFrame = iframe;
  clearTimeout(loadTimer); $('pano-retry').hidden = true;
  loadTimer = setTimeout(() => {
    if (iframe === currentFrame && !loaded) {
      $('pano-hint').textContent = 'Панорама долго загружается. Проверьте соединение или откройте оригинал по ссылке.';
      $('pano-retry').hidden = false;
    }
  },15000);
  iframe.onload = () => {
    if (iframe !== currentFrame || !dialog.open) return;
    clearTimeout(loadTimer); $('pano-retry').hidden = true; loaded = true; draw();
  };
  frame.replaceChildren(iframe); draw();
}
function choose(index) {
  selected = index; cursor = [.5,.5]; gesture = null;
  endpoint = active().top && !active().foot ? 'foot' : 'top';
  $('pano-url').value = ''; $('pano-source-status').textContent = '';
  showFrame();
}
function mark(uv) {
  if (!loaded) return;
  active()[endpoint] = sight(active(),...uv,aspect());
  cursor = uv;
  if (endpoint === 'top' && !active().foot) endpoint = 'foot';
  draw();
}
function example() {
  stations = fresh();
  stations.forEach((s,i) => Object.assign(s,reference[i]));
  choose(0);
}
function open() {
  if (!dialog.open) dialog.showModal();
  tool.setAttribute('aria-expanded','true'); showFrame();
}
tool.onclick = open;
$('pano-retry').onclick = showFrame;
$('pano-close').onclick = () => dialog.close();
dialog.addEventListener('close',() => {
  tool.setAttribute('aria-expanded','false');
  clearTimeout(resizeTimer); clearTimeout(loadTimer); gesture = null; loaded = false; currentFrame = null; frame.replaceChildren();
  if (!picking) tool.focus();
});
dialog.addEventListener('keydown',e => e.stopPropagation());
dialog.querySelectorAll('[data-pano-view]').forEach(b => b.onclick = () => choose(Number(b.dataset.panoView)));
dialog.querySelectorAll('[data-pano-mark]').forEach(b => b.onclick = () => {endpoint = b.dataset.panoMark;draw();});
$('pano-reset').onclick = () => {
  for (const s of stations) {delete s.top;delete s.foot;}
  choose(0);
};
$('pano-example').onclick = example;
$('pano-apply').onclick = () => {
  try {
    const next = readStation($('pano-url').value.trim());
    const other = stations[1-selected];
    if (Math.abs(next.lat-other.lat)<.000003 && Math.abs(next.lon-other.lon)<.000005)
      throw Error('Этот ракурс уже используется. Перейдите в другую точку съёмки.');
    stations[selected] = next; mapPoint = [next.lon,next.lat]; choose(selected); $('pano-sources').open = false;
  } catch(e) { $('pano-source-status').textContent = e instanceof TypeError ? 'Вставьте полный адрес Яндекс.Панорамы.' : e.message; }
};
function zoom(factor) {
  active().span = Math.min(60, Math.max(20, active().span * factor)); draw();
}
$('pano-plus').onclick = () => zoom(1/1.5);
$('pano-minus').onclick = () => zoom(1.5);
function coords(e) {
  const b = surface.getBoundingClientRect();
  return [(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height];
}
surface.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0 || !loaded) return;
  gesture = {x:e.clientX,y:e.clientY,id:e.pointerId};
  surface.setPointerCapture(e.pointerId);
};
surface.onpointermove = e => {
  if (!gesture && e.pointerType === 'mouse') {cursor = coords(e);pin($('pano-cross'),cursor);}
};
surface.onpointercancel = () => {gesture = null;};
surface.onpointerup = e => {
  if (!gesture || e.pointerId !== gesture.id) return;
  const dx = e.clientX-gesture.x,dy = e.clientY-gesture.y; gesture = null;
  if (Math.hypot(dx,dy) < 5) {mark(coords(e));return;}
  const direction = sight(active(),.5-dx/surface.clientWidth,.5-dy/surface.clientHeight,aspect());
  Object.assign(active(),direction,{pitch:Math.max(-80,Math.min(80,direction.pitch))});
  cursor = [.5,.5]; showFrame();
};
surface.onkeydown = e => {
  const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if (delta) {
    e.preventDefault();
    cursor = cursor.map((v,i) => Math.min(1,Math.max(0,v+delta[i]*(e.shiftKey?10:1)/(i?surface.clientHeight:surface.clientWidth))));
    pin($('pano-cross'),cursor);
  } else if (e.key === 'Enter' || e.key === ' ') {e.preventDefault();mark(cursor);}
};
new ResizeObserver(() => {
  if (!dialog.open || Math.abs(aspect()-lastAspect) < .001) return;
  loaded = false;clearTimeout(resizeTimer);resizeTimer = setTimeout(showFrame,120);
}).observe(surface);

// Convert a picked scene surface to an approximate map search location. The measured
// stations always come from panorama coordinates, never from this local grid conversion.
$('pano-pick').onclick = () => {
  const canvas = $('scene'), layer = document.createElement('div'), cancel = document.createElement('button');
  layer.id = 'pano-site-picker';cancel.textContent = 'Нажмите на дом · отменить';
  layer.append(cancel);canvas.parentElement.append(layer);picking = true;dialog.close();cancel.focus();
  const finish = message => {
    if (!layer.isConnected) return;
    layer.remove();document.removeEventListener('keydown',escape,true);picking = false;
    open();$('pano-source-status').textContent = message;
  };
  const escape = e => {if (e.key === 'Escape') {e.preventDefault();finish('');}};
  document.addEventListener('keydown',escape,true);
  cancel.onclick = e => {e.stopPropagation();finish('');};
  layer.onclick = async e => {
    const b = canvas.getBoundingClientRect();
    try {
      const hit = await new Promise(resolve => canvas.dispatchEvent(new CustomEvent('nuray:panorama-pick',
        {detail:{x:e.clientX-b.left,y:e.clientY-b.top,resolve}})));
      if (!layer.isConnected) return;
      if (!hit) {finish('Поверхность не найдена. Выберите дом ещё раз.');return;}
      const [x,,z] = hit.point, lat = 56.828297,lon = 60.608262;
      const gamma = (lon-60.05)*Math.PI/180*Math.sin(lat*Math.PI/180), [east,north] = degreeScales(lat);
      mapPoint = [lon+(x*Math.cos(gamma)-z*Math.sin(gamma))/east,lat+(-x*Math.sin(gamma)-z*Math.cos(gamma))/north];
      finish('Откройте Яндекс Карты по ссылке выше, выберите точку на улице и скопируйте полный адрес панорамы.');
    } catch {finish('Не удалось определить точку на модели. Попробуйте ещё раз.');}
  };
};
if (new URLSearchParams(location.search).get('panorama') === 'rad23') {example();open();}
