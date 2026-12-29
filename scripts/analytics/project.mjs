// Canonical page titles are the first grouping in the owner's Metrica report.
// Do not forward arbitrary query strings (camera, layers, catalog, variant etc).
const projects = new Map([
  ['moscow', 'Москва · Сити'],
  ['moscow-city-editor', 'Москва · Сити · Редактор'],
  ['ramenki', 'Москва · Раменки'],
  ['guryanova', 'Москва · Гурьянова'],
  ['spb', 'Санкт-Петербург'],
  ['kursk', 'Курск'],
  ['ekaterinburg', 'Екатеринбург'],
  ['Avia', 'Екатеринбург · Приаэродромные территории'],
  ['severny-namyv', 'Северный намыв'],
  ['tree', 'Осеннее дерево'],
  ['tree/autumn-100k', 'Осеннее дерево · 100 тыс.'],
  ['tree/maple', 'Зелёный клён'],
  ['vegetation-study', 'Исследование растительности'],
]);

function viewerProject(params) {
  const fixed = params.get('project');
  if (['guryanova', 'ramenki', 'ekaterinburg'].includes(fixed)) return fixed;
  const catalog = params.get('catalog');
  if (!catalog) return 'moscow';
  if (catalog === 'assets-hosek-check/tileset.json') return 'spb';
  return /^assets-(moscow|spb|kursk|ekaterinburg|ramenki|guryanova)-[a-z0-9-]+\/tileset\.json$/.exec(catalog)?.[1];
}

export function projectPage(url) {
  if (url.origin !== 'https://niemandx.github.io') return;
  const match = /^\/NURAY\/(.+?)\/(?:index\.html)?$/.exec(url.pathname);
  if (!match) return;
  const path = match[1];
  // Short city routes immediately replace location. Count the destination only.
  if (['moscow', 'spb', 'kursk'].includes(path)) return;
  const key = path === 'prototype/tiles' ? viewerProject(url.searchParams) : path;
  const title = projects.get(key);
  if (title) return {title, url: url.origin + '/NURAY/' + key + '/'};
}

export function recordView(ym, id, page) {
  ym(id, 'init', {defer: true, clickmap: false, trackLinks: false,
    accurateTrackBounce: false, webvisor: false, trackHash: false});
  ym(id, 'hit', page.url, {title: page.title, params: {'Проект': page.title}});
}
