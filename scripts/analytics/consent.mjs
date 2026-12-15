import {projectPage, recordView} from './project.mjs';

const counter = Number(new URL(import.meta.url).searchParams.get('id'));
const page = projectPage(new URL(location.href));
const key = 'nuray:analytics-choice:v1';
if (page && Number.isSafeInteger(counter) && counter > 0) mount();

function mount() {
  const host = document.createElement('div');
  host.id = 'nuray-privacy';
  const shadow = host.attachShadow({mode:'open'});
  shadow.innerHTML = `
    <style>
      :host{all:initial;position:fixed;z-index:1000;bottom:max(12px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:min(640px,calc(100vw - 24px));font:14px/1.45 system-ui,sans-serif;color:#f6fafc}
      :host([compact]){width:auto;bottom:max(5px,env(safe-area-inset-bottom))}
      [hidden]{display:none!important}
      section{display:flex;align-items:center;gap:14px;padding:14px 16px;border:1px solid #46515b;border-radius:12px;background:#172027;box-shadow:0 6px 28px #0003;max-height:65vh;overflow:auto}
      p{margin:0} a{color:#b0dffc;text-underline-offset:2px}
      div{display:flex;gap:8px}button{font:inherit;white-space:nowrap;cursor:pointer;background:#293742;color:inherit;padding:8px 13px;border:1px solid #657886;border-radius:7px}
      button:hover{background:#40505c}button:focus-visible,a:focus-visible{outline:2px solid #98d7ff;outline-offset:2px}
      #change{font-size:11px;line-height:16px;background:#172027df;padding:3px 9px;border-color:#63768366}
      @media(max-width:600px){section{flex-direction:column;align-items:stretch;gap:10px;padding:12px}div button{flex:1}}
    </style>
    <section role="region" aria-label="Статистика посещений">
      <p>Разрешить Яндекс Метрике использовать cookie и данные браузера для подсчёта посетителей по проектам и городам?
      <a href="/NURAY/privacy/" target="_blank" rel="noopener noreferrer">Подробнее</a></p>
      <div><button id="no">Отказаться</button><button id="yes">Разрешить</button></div>
    </section>
    <button hidden id="change" aria-label="Изменить выбор для Яндекс Метрики">Статистика посещений</button>`;
  document.body.append(host);
  const el = selector => shadow.querySelector(selector);
  const disabled = 'disableYaCounter' + counter;
  let active = false;
  let disabledHere = false;
  let loading = false;
  let allowed = false;

  function start() {
    if (!allowed || active || loading || window[disabled]) return;
    if (typeof window.ym === 'function') {
      active = true;
      recordView(window.ym, counter, page);
      return;
    }
    // Register the API queue before loading the library. Don't put a view
    // in the queue while downloading, since consent can change meanwhile.
    function queue() { (queue.a ||= []).push(arguments); }
    queue.l = Date.now();
    window.ym = queue;
    loading = true;
    const script = document.createElement('script');
    script.async = true;
    script.referrerPolicy = 'strict-origin';
    script.src = 'https://mc.yandex.ru/metrika/tag.js?id=' + counter;
    script.onload = () => { loading = false; start(); };
    script.onerror = () => {
      loading = false;
      if (window.ym === queue) delete window.ym;
      script.remove();
    };
    document.head.append(script);
  }

  function show(compact) {
    host.toggleAttribute('compact', compact);
    el('section').hidden = compact;
    el('#change').hidden = !compact;
  }
  function update(value) {
    allowed = value === 'yes';
    show(allowed || value === 'no');
    if (!allowed) {
      if ((active || loading) && !window[disabled]) {
        disabledHere = true;
        window[disabled] = true;
      }
      if (active) window.ym(counter, 'destruct');
      active = false;
      return;
    }
    if (disabledHere) {
      disabledHere = false;
      window[disabled] = false;
    }
    start();
  }
  for (const value of ['yes','no']) {
    el('#'+value).onclick = () => {
      try { localStorage.setItem(key, value); } catch { /* choice lasts for this page */ }
      update(value);
    };
  }
  el('#change').onclick = () => show(false);
  window.addEventListener('storage', e => {
    if (e.key === key || e.key === null) update(e.newValue);
  });
  let choice;
  try { choice = localStorage.getItem(key); } catch { /* ask on this page */ }
  update(choice);
}
