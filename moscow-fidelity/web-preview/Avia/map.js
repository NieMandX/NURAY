const variants = {
  koltsovo: {
    title: 'Кольцово',
    subtitle: 'Четвёртая подзона',
    sourceLabel: 'Таблицы 5.1 и 5.4',
    source: 'Граница четвёртой подзоны и 159 секторов нанесены по таблицам 5.1 и 5.4 приказа Росавиации от 2 июня 2023 г. № 367-П.',
    notes: 'В секторе 1 высота не указана. В контуре 20 сектора 23 пропущены номера точек 712–714. В контуре 6 сектора 75 две записи точки 41 содержат разные координаты, поэтому контур показан разомкнутым.',
    dwg: 'koltsovo-zone4-labels.dwg',
  },
  aramil: {
    title: 'Арамиль',
    subtitle: 'Третья подзона',
    sourceLabel: 'Пункт 29 · таблица 9',
    source: '63 сектора третьей подзоны аэродрома Екатеринбург (Арамиль) нанесены по таблице 9 пункта 29 приказа Росгвардии от 15 августа 2022 г. № 277.',
    notes: 'У сектора 9 есть внутренний контур. Область внутри него исключена из площади сектора 9.',
    dwg: 'aramil-zone3.dwg',
  },
};

const get = id => document.getElementById(id);
const tabs = document.querySelectorAll('[data-variant]');
const search = get('search');
const list = get('sectors');
const labelsButton = get('labels');
const { L } = window;

function variantFromUrl() {
  const key = new URLSearchParams(location.search).get('map');
  return Object.hasOwn(variants, key) ? key : 'koltsovo';
}

function setIdentity(key) {
  const variant = variants[key];
  document.title = `${variant.title} · ${variant.subtitle}`;
  get('map-title').textContent = variant.title;
  get('map-subtitle').textContent = variant.subtitle;
  get('map').setAttribute('aria-label', `Карта секторов · ${variant.title}`);
  get('download').href = `dwg/${variant.dwg}`;
  get('source-label').textContent = variant.sourceLabel;
  get('about-source').textContent = variant.source;
  get('about-notes').textContent = variant.notes;
  get('about-notes').hidden = !variant.notes;
  for (const tab of tabs) {
    if (tab.dataset.variant === key) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function sectorQuery(value) {
  const lookalikes = {a:'а', b:'в', c:'с', e:'е', k:'к', o:'о', p:'р', t:'т', x:'х', y:'у'};
  return value.trim().toLowerCase().replace(/^сектор\s*/u, '').replace(/\s+/g, '')
    .replace(/[abcekoptxy]/g, letter => lookalikes[letter]);
}

async function loadData(name) {
  const response = await fetch(`data/${name}.json`);
  if (!response.ok) throw new Error(`data/${name}.json returned ${response.status}`);
  return response.json();
}

function addBasemap(map, basemap) {
  const colors = {
    wood: ['#dfe9d4', 0], water: ['#add3df', 0], river: ['#96c4d6', 1.7],
    residential: ['#fff', 1.15], tertiary: ['#fff', 2], secondary: ['#efe4c8', 2.5],
    primary: ['#eed9ac', 3.2], trunk: ['#eecf9e', 3.7], motorway: ['#e9c291', 4.3], runway: ['#858c97', 3.1],
  };
  L.geoJSON(basemap.features, {
    interactive: false,
    smoothFactor: .6,
    style(feature) {
      const [color, weight] = colors[feature.properties.kind];
      return {color, weight, fillColor: color, fillOpacity: .94, opacity: 1};
    },
  }).addTo(map);
  map.attributionControl.setPrefix(false);
  map.attributionControl.addAttribution('&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>');
}

function sectorLayer(sector, active = false) {
  const color = sector.color;
  const style = {
    pane: active ? 'highlight' : 'sectors', interactive: !active, smoothFactor: .25, color,
    fillColor: color, fillOpacity: active ? .17 : .10, weight: active ? 2.35 : 1.05, opacity: active ? 1 : .78,
  };
  const layers = [L.polygon(sector.polygons, style)];
  if (sector.lines.length) {
    layers.push(L.polyline(sector.lines, {...style, dashArray: '5 4', opacity: 1, weight: active ? 3 : 1.8}));
  }
  return L.featureGroup(layers);
}

function sectorButton(sector) {
  const button = document.createElement('button');
  button.className = 'sector-row';
  button.type = 'button';
  button.setAttribute('aria-pressed', 'false');
  button.style.setProperty('--sector-color', sector.color);
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.textContent = `Сектор ${sector.id}`;
  const height = document.createElement('span');
  height.className = 'list-height';
  height.textContent = sector.height || '—';
  if (!sector.height) height.setAttribute('aria-label', 'Высотная отметка отсутствует в источнике');
  button.append(dot, name, height);
  return button;
}

function showLegend(scale) {
  const legend = get('legend');
  get('low-height').textContent = `${scale.low} м`;
  get('high-height').textContent = `${scale.high} м`;
  legend.setAttribute('aria-label', `Шкала абсолютных высот от ${scale.low} до ${scale.high} метров`);
  legend.style.setProperty('--blue-stop', `${scale.blueStop}%`);
  legend.hidden = false;
}

function labelMarker(content, position, className, pane) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = content;
  return L.marker(position, {
    pane, interactive: false, keyboard: false,
    icon: L.divIcon({className: '', html: span, iconAnchor: [0, 0], iconSize: [0, 0]}),
  });
}

function canPlace([left, top, right, bottom], placed, size) {
  if (left < 8 || top < 8 || right > size.x - 8 || bottom > size.y - 8) return false;
  return placed.every(([l, t, r, b]) => right < l || left > r || bottom < t || top > b);
}

function startMap(basemap, datasets) {
  const map = L.map('map', {maxZoom: 19, minZoom: 7, zoomSnap: .25, zoomDelta: .75, preferCanvas: true})
    .setView([56.74, 60.81], 10);
  addBasemap(map, basemap);
  L.control.scale({imperial: false, maxWidth: 130}).addTo(map);
  map.zoomControl.getContainer().querySelector('.leaflet-control-zoom-in').title = 'Приблизить';
  map.zoomControl.getContainer().querySelector('.leaflet-control-zoom-out').title = 'Отдалить';
  map.createPane('sectors').style.zIndex = '420';
  map.createPane('highlight').style.zIndex = '430';
  map.createPane('places').style.zIndex = '600';
  map.getPane('places').style.pointerEvents = 'none';
  map.createPane('labels').style.zIndex = '610';
  const area = L.layerGroup().addTo(map);
  const highlights = L.layerGroup().addTo(map);
  const labels = L.layerGroup().addTo(map);
  const places = L.layerGroup().addTo(map);
  const byId = new Map();
  const ctx = document.createElement('canvas').getContext('2d');
  let selected = null;
  let current = null;
  let sectors = [];
  let allBounds;
  let labelsFrame = 0;

  function select(id, fit = false) {
    if (selected) byId.get(selected).button.setAttribute('aria-pressed', 'false');
    selected = id;
    highlights.clearLayers();
    get('details').hidden = !selected;
    if (selected) {
      const {sector, layer, button} = byId.get(selected);
      button.setAttribute('aria-pressed', 'true');
      get('sector-title').textContent = `Сектор ${selected}`;
      get('sector-height').textContent = sector.height ? `Набс · ${sector.height}` : 'Высота не указана';
      const note = [sector.note, sector.page ? `Начало сектора на стр. ${sector.page} PDF.` : ''].filter(Boolean).join(' ');
      get('sector-note').textContent = note;
      get('sector-note').hidden = !note;
      highlights.addLayer(sectorLayer(sector, true));
      if (fit) map.fitBounds(layer.getBounds(), {padding: [47, 42], maxZoom: 17, animate: false});
    }
    scheduleLabels();
  }

  function showAll() {
    select(null);
    map.fitBounds(allBounds, {padding: [16, 20], maxZoom: 13, animate: false});
  }

  function updateSearch() {
    const query = sectorQuery(search.value);
    let visible = 0;
    for (const {sector, item} of byId.values()) {
      item.hidden = !sector.id.startsWith(query);
      if (!item.hidden) visible++;
    }
    get('count').textContent = visible;
    get('empty').hidden = visible > 0;
    list.scrollTop = 0;
  }

  function switchVariant(key) {
    if (key === current) return;
    select(null);
    current = key;
    const data = datasets[key];
    sectors = data.sectors;
    area.clearLayers();
    byId.clear();
    list.replaceChildren();
    search.value = '';
    setIdentity(key);
    showLegend(data.scale);
    const perimeter = L.polyline(data.outline, {interactive: false, color: '#333d48', opacity: .88, weight: 1.75, smoothFactor: .25});
    area.addLayer(perimeter);
    allBounds = perimeter.getBounds();
    const rows = document.createDocumentFragment();
    for (const sector of sectors) {
      const item = document.createElement('li');
      const button = sectorButton(sector);
      const layer = sectorLayer(sector);
      item.append(button);
      rows.append(item);
      layer.on('click', () => select(sector.id));
      button.addEventListener('click', () => select(sector.id, true));
      area.addLayer(layer);
      allBounds.extend(layer.getBounds());
      byId.set(sector.id, {sector, layer, button, item});
    }
    list.append(rows);
    updateSearch();
    showAll();
  }

  function renderLabels() {
    labelsFrame = 0;
    labels.clearLayers();
    places.clearLayers();
    const size = map.getSize();
    const zoom = map.getZoom();
    const visible = labelsButton.getAttribute('aria-pressed') === 'true';
    const occupied = [];

    function place(content, position, font, gap, height, className, pane, group) {
      const {x, y} = map.latLngToContainerPoint(position);
      ctx.font = font;
      const half = ctx.measureText(content).width / 2 + gap;
      const rect = [x - half, y - height, x + half, y + height];
      if (!canPlace(rect, occupied, size)) return;
      occupied.push(rect);
      labelMarker(content, position, className, pane).addTo(group);
    }

    function placeSector(sector, active) {
      place(`Сектор ${sector.id} · ${sector.height ?? 'высота не указана'}`, sector.anchor,
        active ? '650 13px sans-serif' : '650 11px sans-serif', zoom < 12 ? 22 : 10, zoom < 12 ? 17 : 12,
        active ? 'sector-tag selected' : 'sector-tag', 'labels', labels);
    }

    function placeNames(major) {
      for (const [name, position, rank] of basemap.places) {
        if ((rank < 2) !== major || (!major && zoom < 10 + rank * .53)) continue;
        place(name, position, major ? '700 16px sans-serif' : '560 12px sans-serif', 8, 10,
          major ? 'place-label major' : 'place-label', 'places', places);
      }
    }

    if (visible && selected) placeSector(byId.get(selected).sector, true);
    placeNames(true);
    if (visible) {
      for (const sector of sectors) if (sector.id !== selected) placeSector(sector, false);
    }
    placeNames(false);
  }

  function scheduleLabels() {
    if (!labelsFrame) labelsFrame = requestAnimationFrame(renderLabels);
  }

  map.on('moveend resize', scheduleLabels);
  get('all').addEventListener('click', showAll);
  get('clear').addEventListener('click', () => {
    byId.get(selected)?.button.focus({preventScroll: true});
    select(null);
  });
  labelsButton.addEventListener('click', () => {
    labelsButton.setAttribute('aria-pressed', String(labelsButton.getAttribute('aria-pressed') !== 'true'));
    scheduleLabels();
  });
  search.addEventListener('input', updateSearch);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const exact = byId.get(sectorQuery(search.value));
    const match = exact ?? [...byId.values()].find(record => !record.item.hidden);
    match?.button.click();
  });
  for (const tab of tabs) tab.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const key = tab.dataset.variant;
    if (key === current) return;
    history.pushState(null, '', tab.href);
    switchVariant(key);
  });
  addEventListener('popstate', () => switchVariant(variantFromUrl()));
  switchVariant(variantFromUrl());
  for (const control of [search, get('all'), labelsButton]) control.disabled = false;
}

setIdentity(variantFromUrl());
get('about').addEventListener('click', () => get('about-dialog').showModal());
try {
  const [basemap, koltsovo, aramil] = await Promise.all(['basemap', 'koltsovo', 'aramil'].map(loadData));
  startMap(basemap, {koltsovo, aramil});
  get('load-status').hidden = true;
} catch (error) {
  console.error(error);
  get('load-status').textContent = 'Карта не загрузилась. Обновите страницу.';
}
