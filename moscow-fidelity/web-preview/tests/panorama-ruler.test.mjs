import test from 'node:test';
import assert from 'node:assert/strict';
import {degreeScales, measure, onPhoto, panoramaURL, readStation, sight} from '../ekaterinburg/panorama-math.js';

test('common corner at 15 m, different camera elevations, and a crossing of true north', () => {
  const lat = 56.83, lon = 60.59, [east,north] = degreeScales(lat);
  const stations = [[1,-30,2.1],[-25,-10,3.8]].map(([x,y,z]) => {
    const bearing = Math.atan2(-x,-y)*180/Math.PI, pitch = h => Math.atan2(h-z,Math.hypot(x,y))*180/Math.PI;
    return {lat:lat+y/north,lon:lon+x/east,top:{bearing:(bearing+360)%360,pitch:pitch(15)},foot:{bearing,pitch:pitch(0)}};
  });
  const result = measure(stations);
  assert.ok(Math.abs(result.height-15)<.001);
  assert.ok(result.difference<.001);
  stations[1].foot.pitch -= 2;
  assert.ok(measure(stations).difference>.8);
});
test('rejects repeated stations, nearly collinear rays, and mismarked edges', () => {
  const a = {lat:56.83,lon:60.59,top:{bearing:89,pitch:26},foot:{bearing:89,pitch:-3}};
  assert.equal(measure([a,{}]),null);
  assert.throws(()=>measure([a,a]),/разные/);
  const b = {...a,lat:a.lat+.0002};
  assert.throws(()=>measure([a,b]),/параллельны/);
  assert.throws(()=>measure([a,{...b,foot:{bearing:80,pitch:-3}}]),/ребре/);
});
test('pan, zoom, and resized portrait and landscape photos preserve sight angles', () => {
  const view = {span:60,bearing:357,pitch:14};
  for (const aspect of [.6,1.3,2.7]) for (const uv of [[.5,.5],[.12,.76],[.71,.19]]) {
    const r = sight(view,...uv,aspect), projected = onPhoto(view,r,aspect);
    projected.forEach((v,i)=>assert.ok(Math.abs(v-uv[i])<1e-10));
    const zoomed = {...view,span:35,bearing:8,pitch:20}, xy = onPhoto(zoomed,r,aspect);
    assert.ok(Math.abs(sight(zoomed,...xy,aspect).pitch-r.pitch)<1e-10);
  }
});
test('imports the panorama station rather than the map centre and rejects non-panorama links', () => {
  const s = {lat:56.83,lon:60.59,bearing:85,pitch:6,span:60};
  const u = new URL(panoramaURL(s,1.5,false));
  u.searchParams.set('ll','0,0');assert.deepEqual(readStation(u.href),{...s,id:undefined});
  u.searchParams.delete('panorama[point]');assert.throws(()=>readStation(u.href));
  assert.throws(()=>readStation('https://example.com/maps/'));
});
