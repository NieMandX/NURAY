import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {projectPage} from './project.mjs';

const root = 'https://niemandx.github.io/NURAY/';
const html = path => readFileSync(new URL('../../moscow-fidelity/web-preview/' + path + '/index.html', import.meta.url), 'utf8');

test('Published entry points yield thirteen distinct projects without duplicate redirect hits', () => {
  const paths = ['moscow-city-editor', 'ramenki', 'guryanova', 'ekaterinburg', 'Avia', 'severny-namyv',
    'tree', 'tree/autumn-100k', 'tree/maple', 'vegetation-study'];
  const titles = new Set();
  for (const path of paths) {
    const page = projectPage(new URL(root + path + '/index.html?variant=b22a#test'));
    assert.equal(page.url, root + path + '/');
    titles.add(page.title);
  }
  for (const city of ['moscow', 'spb', 'kursk']) {
    const from = new URL(root + city + '/');
    assert.equal(projectPage(from), undefined);
    assert.ok(!html(city).includes('consent.mjs'));
    const target = html(city).match(/id="viewer" href="([^"]+)"/)[1].replaceAll('&amp;', '&');
    const page = projectPage(new URL(target, from));
    assert.equal(page.url, from.href);
    titles.add(page.title);
  }
  assert.equal(titles.size, 13);
  for (const path of ['', 'privacy/', 'tests/', 'prototype/tiles/?catalog=unknown']) {
    assert.equal(projectPage(new URL(root + path)), undefined);
  }
  assert.equal(projectPage(new URL('http://localhost:8776/NURAY/ekaterinburg/')), undefined);
  assert.equal(projectPage(new URL(root + 'prototype/tiles/?project=ramenki')).title, 'Москва · Раменки');
});

test('No requests on refusal, late opt-out cancels a pending hit, and a grant records a single clean view', async () => {
  const tags = [], ui = {}, calls = [];
  let storage;
  const host = {attachShadow: () => ({querySelector: id => ui[id] ??= {}}), toggleAttribute() {}};
  globalThis.document = {
    createElement: tag => tag === 'div' ? host : {},
    head: {append: s => tags.push(s)}, body: {append() {}}
  };
  globalThis.location = {href: root + 'ekaterinburg/?variant=b22a#camera'};
  globalThis.window = {addEventListener: (type, cb) => {if (type === 'storage') storage = cb;}};
  let saved;
  globalThis.localStorage = {getItem: () => saved, setItem: (key, value) => {saved = value;}};
  await import('./consent.mjs?id=123');
  assert.equal(tags.length, 0);
  ui['#no'].onclick();
  assert.equal(saved, 'no');
  assert.equal(tags.length, 0);
  ui['#change'].onclick();
  ui['#yes'].onclick();
  assert.equal(tags.length, 1);
  assert.equal(typeof window.ym, 'function');
  ui['#no'].onclick();
  window.ym = (...args) => calls.push(args);
  tags[0].onload();
  assert.equal(calls.length, 0);
  ui['#yes'].onclick();
  ui['#yes'].onclick();
  assert.deepEqual(calls.map(c => c[1]), ['init', 'hit']);
  assert.equal(calls[0][2].defer, true);
  assert.equal(calls[0][2].webvisor, false);
  assert.equal(calls[1][2], root + 'ekaterinburg/');
  assert.equal(calls[1][3].title, 'Екатеринбург');
  storage({key:null, newValue:null});
  assert.equal(calls[2][1], 'destruct');
  assert.equal(window.disableYaCounter123, true);
  assert.equal(ui.section.hidden, false);
});
