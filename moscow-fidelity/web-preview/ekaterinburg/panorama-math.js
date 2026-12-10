// Bearings are clockwise from north. Elevations and vertical fields of view are in degrees.
const rad = Math.PI / 180;
const wrap = angle => (angle + 540) % 360 - 180;
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

export function degreeScales(latitude) {
  const phi = latitude * rad, e2 = 0.0066943799901413165;
  const n = 6378137 / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  return [rad * n * Math.cos(phi), rad * n ** 3 * (1 - e2) / 6378137 ** 2];
}

export function sight(view, u, v, aspect) {
  const scale = Math.tan(view.span * rad / 2);
  const x = (2 * u - 1) * scale * aspect, y = (1 - 2 * v) * scale;
  const p = view.pitch * rad, forward = Math.cos(p) - y * Math.sin(p);
  return {
    bearing: (view.bearing + Math.atan2(x, forward) / rad + 360) % 360,
    pitch: Math.atan2(Math.sin(p) + y * Math.cos(p), Math.hypot(x, forward)) / rad
  };
}

export function onPhoto(view, mark, aspect) {
  const a = wrap(mark.bearing - view.bearing) * rad, b = mark.pitch * rad, p = view.pitch * rad;
  const north = Math.cos(a) * Math.cos(b), up = Math.sin(b);
  const depth = north * Math.cos(p) + up * Math.sin(p);
  if (depth <= 0) return null;
  const scale = 2 * depth * Math.tan(view.span * rad / 2);
  return [0.5 + Math.sin(a) * Math.cos(b) / (scale * aspect), 0.5 - (up * Math.cos(p) - north * Math.sin(p)) / scale];
}

export function measure(stations) {
  if (stations.length !== 2 || stations.some(s => !s.top || !s.foot)) return null;
  const [a, b] = stations;
  const scales = degreeScales((a.lat + b.lat) / 2);
  const base = [(b.lon - a.lon) * scales[0], (b.lat - a.lat) * scales[1]];
  const baseline = Math.hypot(...base);
  if (baseline < 2) throw Error('Выберите две разные, разнесённые точки съёмки.');
  const rays = stations.map(s => {
    const delta = wrap(s.foot.bearing - s.top.bearing);
    if (Math.abs(delta) > 3) throw Error('Верх и низ должны лежать на одном вертикальном ребре. Проверьте отметки.');
    if (s.top.pitch <= s.foot.pitch) throw Error('Отметка верха должна быть выше основания.');
    const bearing = (s.top.bearing + delta / 2) * rad;
    return [Math.sin(bearing), Math.cos(bearing)];
  });
  const determinant = cross(...rays);
  if (Math.abs(determinant) < Math.sin(8 * rad)) throw Error('Направления почти параллельны. Возьмите другой ракурс сбоку.');
  const ranges = [cross(base, rays[1]) / determinant, cross(base, rays[0]) / determinant];
  if (ranges.some(d => d <= 0)) throw Error('Направления расходятся. Отметьте один угол дома в обоих ракурсах.');
  const heights = stations.map((s, i) => ranges[i] * (Math.tan(s.top.pitch * rad) - Math.tan(s.foot.pitch * rad)));
  return {heights, height: (heights[0] + heights[1]) / 2, difference: Math.abs(heights[0] - heights[1]), baseline};
}

export function readStation(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !/^(?:www\.)?yandex\.(?:ru|com)$/.test(u.hostname) || !/^\/(maps\/|map-widget\/)/.test(u.pathname))
    throw Error('Нужен полный адрес открытой Яндекс.Панорамы.');
  function pair(key) {
    const parts = u.searchParams.get('panorama[' + key + ']')?.split(',');
    if (parts?.length !== 2 || parts.some(s => !s.trim() || !Number.isFinite(Number(s)))) return null;
    return parts.map(Number);
  }
  const pos = pair('point'), dir = pair('direction');
  if (!pos || !dir || Math.abs(pos[0]) > 180 || Math.abs(pos[1]) >= 90 || Math.abs(dir[1]) >= 90)
    throw Error('Скопируйте полный адрес из адресной строки открытой панорамы с точкой и направлением камеры.');
  // The receiving widget uses an explicit perspective field of view, independent of the source screen size.
  return {lon: pos[0], lat: pos[1], bearing: dir[0], pitch: dir[1], span: 60, id: u.searchParams.get('panorama[id]') || undefined};
}

export function panoramaURL(s, aspect, widget = true) {
  const u = new URL(widget ? 'https://yandex.ru/map-widget/v1/' : 'https://yandex.ru/maps/54/yekaterinburg/');
  const point = [s.lon, s.lat].join(',');
  const horizontal = 2 * Math.atan(Math.tan(s.span * rad / 2) * aspect) / rad;
  const params = {l:'stv,sta', ll:point, z:'19', 'panorama[full]':'true', 'panorama[point]':point,
    'panorama[direction]':[s.bearing, s.pitch].join(','), 'panorama[span]':[horizontal,s.span].join(',')};
  if (s.id) params['panorama[id]'] = s.id;
  u.search = new URLSearchParams(params);
  return u.href;
}
