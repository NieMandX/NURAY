import {installSceneLayers} from './scene-layers.js?v=greenwich-massing-2';
import {installWaterPanel} from './water-panel.js?v=spb-water-2';
import {installHeliodon,sceneGeography} from './heliodon.js?v=moscow-defaults-1';
import {MergedGlbRenderer} from './merged-glb-renderer.js?v=retry-1';
import {TileRenderer} from './tile-renderer.js?v=retry-1';
import {mobileAssetFetch,MobileAssetError} from './mobile-asset-fetch.js?v=1';
import {WebGLTileRenderer} from './webgl-renderer.js?v=retry-1';
import {areaTileIds,hydrateAreas,installAreaPicker} from './manual-areas.js?v=manual-areas-2';
import {bindCameraInput,MIN_ORBIT_PITCH} from './camera-input.js?v=cursor-1';
import {createMeasurementGeometry} from './measurement-pick.js?v=greenwich-massing-1';
import {createMeasureTools} from './viewer-measure-tools.js?v=walk-1';
import {createStatsPanel} from './viewer-stats.js?v=gs-16';
import {viewerDefaults,catalogKey,defaultSunPreset} from '../../src/district/viewer-defaults.js?v=guryanova-1';
import {readAssetJSON} from '../../src/district/asset-fetch.js?v=asset-delivery-1';
const $=id=>document.getElementById(id),showStats=createStatsPanel();
const cityEditor=document.querySelector('base[data-editor="moscow-city"]')!==null;
const pageParams=new URLSearchParams(cityEditor?'layout=sectors&renderer=webgpu&engine=raster':location.search);
const project=document.querySelector('base[data-project]')?.dataset.project || pageParams.get('project');
const fixedDistrict=['ramenki','guryanova','ekaterinburg'].includes(project);
let mergedMode=!fixedDistrict&&pageParams.get('layout')==='merged';
let manualMode=!fixedDistrict&&pageParams.get('layout')==='sectors';
let canvas=$('scene'),renderer,measureTools,massingTools,navigation;
let resumeTileLoad,mobileWhole=false;
let initialized=false,pending=false,draining=false,layerChanging=false,debounce,currentDrain=Promise.resolve();
function tilesMidHeight(tiles){
  const heights=tiles.map(t=>t.bounds.min[1]).sort((a,b)=>a-b);
  return heights[Math.floor(heights.length/2)];
}
function fail(message){
  resumeTileLoad=null;
  $('retry').textContent='Восстановить сцену';$('retry').hidden=false;
  $('error').textContent=message;$('error').hidden=false;$('loading').hidden=true;
  if(mobileWhole){
    const tiles=new URL(location.href);tiles.searchParams.set('layout','tiles');
    const link=document.createElement('a');link.href=tiles.href;link.textContent='Открыть исходную сцену по участкам';
    $('error').append(document.createElement('br'),link);
  }
  console.error(message);
}
function report(s){
  const st=renderer.streamStats;canvas.dataset.camera=JSON.stringify(renderer.camera);
  if(mergedMode&&!mobileWhole)$('stats-scope').textContent='Счётчики относятся к включённым объектам всей карты. Рейтрейс учитывает их и вне кадра; отключённые объекты не видны лучам.';
  if(manualMode)canvas.dataset.selectedTiles=JSON.stringify([...(renderer.manualTiles??[])]);
  canvas.dataset.sceneLayers=JSON.stringify(renderer.sceneLayers);
  canvas.dataset.residency=JSON.stringify({modes:[...renderer.tileModes],bytes:st.residentBytes,released:st.releasedGpuBytes,revision:renderer.revision,gpuPages:renderer.mergedArenas?.length??renderer.tilePages.size,gpuPageLimit:renderer.pageLimit,wholeSceneTrace:!!renderer.mergedTraceReady});
  showStats(s,st);
  $('residency').textContent=mergedMode?`Единая сцена · ${renderer.tileset?.nodes??'—'} объекта · вся карта`:`250 × 250 м · подробно: ${st.fullTiles??0} · обзор: ${st.coarseTiles??0}${st.budgetLimited?' · лимит нагрузки':''}`;
  if(s.loading){const msg=`${s.phase} · ${Math.round(s.progress*100)}%`;$('loading').textContent=msg;$('activity').textContent=msg;}
  else if(initialized)$('activity').textContent=st.budgetLimited?(manualMode?'Лимит этого режима: показана часть выбранной территории. В WebGPU-растеризации она доступна полностью.':'Ограничение нагрузки: показаны ближайшие участки. Переместите камеру для подгрузки соседних.'):mergedMode?'Карта загружена целиком':manualMode?'Выбранные участки загружены. Остальная карта — по выбору.':'Участки загружены';
  for(const b of document.querySelectorAll('[data-tile]')){
    const mode=renderer.tileModes.get(b.dataset.tile);
    if(b.dataset.detail===(mode||''))continue;
    b.dataset.detail=mode||'';
    b.querySelector('small').textContent=mode==='full'?'Подробно':mode==='coarse'?'Обзор':'Ожидание';
  }
}
const views={
  overview:{yaw:.12,pitch:1.03,distance:710,target:[0,0,0]},
  buildings:{yaw:-.5,pitch:.58,distance:590,target:[-30,65,-205]},
  buildingSlope:{yaw:10.56075,pitch:.206,distance:102.90914,target:[196.1649918,5.674041,-394.79903]},
  courtyard:{yaw:1.484,pitch:.332,distance:176.81355,target:[285.805,4,-325.74056]},
  streetSwings:{yaw:-2.65,pitch:.5,distance:18,target:[275.492,-2.73269,-357.475]},
  vegetation:{yaw:.15,pitch:.7,distance:240,target:[350,0,-290]},
  vegetationClose:{yaw:2.15,pitch:1.12,distance:40,target:[348,4,-287]},
  landscape:{yaw:.12,pitch:1.14,distance:180,target:[392,5,-100]},
  fountainGreen:{yaw:6.56475,pitch:.476,distance:123.632,target:[204.731365,5.674041,-161.593467]},
  greenCurb:{yaw:.4,pitch:.75,distance:45,target:[391.973,-.915,-104.194]},
  railway:{yaw:.9,pitch:.82,distance:34,target:[200,-6.7,190]},
  railwayCurve:{yaw:-.6,pitch:.85,distance:65,target:[250,-3.6,527]},
  railwayEntry:{yaw:.678,pitch:.67,distance:66.30514724315945,target:[66.52168504264506,0,-371.0960860803684]},
  pedestrianPortal:{yaw:.45,pitch:.65,distance:29,target:[251,-3.4,-47]},
  railwayPortal:{yaw:3.25,pitch:.6,distance:37,target:[82,-5,-125]},
  nw:{yaw:.12,pitch:1.15,distance:180,target:[-125,0,-125]},ne:{yaw:.12,pitch:1.15,distance:180,target:[125,0,-125]},
  sw:{yaw:.12,pitch:1.15,distance:180,target:[-125,0,125]},se:{yaw:.12,pitch:1.15,distance:180,target:[125,0,125]},
  center:{yaw:.2,pitch:1.18,distance:150,target:[0,0,0]},
  seam:{yaw:.3,pitch:.62,distance:75,target:[0,1.5,-5]},
  entry:{yaw:-1.05,pitch:.28,distance:31,target:[81.614,-2.407,3.360]},
  descentJoin:{yaw:.663555921538755,pitch:.422,distance:48,target:[239.7,-5.12,90.49]},
  rampContext:{yaw:-5.619629385640831,pitch:.422,distance:243.98028325671973,target:[156.6472928019499,0,-20.094273294466376]},
  tunnelWalls:{yaw:.663555921538755,pitch:.55,distance:75,target:[239.7,-5.12,90.49]},
  pedestrian:{yaw:-5.151629385640837,pitch:.584,distance:89.4755,target:[156.6472928019499,0,-20.094273294466376]},
  stopPaint:{yaw:.42,pitch:.88,distance:108,target:[144,0,-18]},
  crackMain:{yaw:.3,pitch:.55,distance:30,target:[-45.24155,1.6,-13.35367]},
  crackLocal:{yaw:2.570370614359168,pitch:.08,distance:8.41857081436576,target:[42.40180911369523,0,168.13779004027322]},
};
function moved(){renderer.revision++;renderer.gpu=null;renderer.tracer.reset();measureTools?.update();massingTools?.update();renderer.publish(true);schedule();}
function schedule({immediate=false}={}){
  if(!initialized)return;clearTimeout(debounce);
  if(immediate){pending=true;void drain();}else debounce=setTimeout(()=>{pending=true;void drain();},140);
}
function drain(){if(draining||layerChanging)return currentDrain;currentDrain=drainTiles();return currentDrain;}
async function drainTiles(){
  draining=true;$('engine').disabled=true;
  try{
    while(pending&&!layerChanging){pending=false;
      const modes=renderer.chooseTiles({full:$('streaming').value==='full'});
      await updateVisibleTiles(modes);
    }
  }catch(e){renderer.loading=false;fail(e.message);$('activity').textContent='Ошибка загрузки';}
  finally{draining=false;$('engine').disabled=false;renderer.publish(true);}
}
async function applySceneLayers(value){
  layerChanging=true;$('settings').disabled=true;
  try{await currentDrain;await renderer.setSceneLayers(value);}
  finally{layerChanging=false;$('settings').disabled=false;if(pending)void drain();}
}
$('engine').onchange=()=>{
  const engine=$('engine').value;
  renderer.ready=false;renderer.state.engine=engine;
  if(!mergedMode&&!manualMode&&engine!=='raster')$('streaming').value='auto';
  renderer.syncWaterPanel?.();
  renderer.tracer.cache.invalidate();renderer.tracer.reset();
  // The trace/cascade switch shares geometry, but still resumes rendering.
  const key=JSON.stringify([renderer.state.engine==='raster'?'raster':'trace',[...renderer.tileModes]]);
  if(key===renderer.streamKey)renderer.ready=true;
  schedule({immediate:true});
};
$('contact-shadows').onchange=e=>{renderer.state.contactAO=e.target.checked;moved();};
$('sun-shadows').onchange=e=>{renderer.state.shadows=e.target.checked;renderer.shadowDirty=true;moved();};
$('quality').onchange=e=>{renderer.state.pixels=Number(e.target.value);renderer.resize();};
$('samples').onchange=e=>{renderer.tracer.limit=Number(e.target.value);renderer.tracer.reset();renderer.publish(true);};
$('streaming').onchange=()=>schedule({immediate:true});
$('views').onclick=e=>{
  const b=e.target.closest('[data-view]');if(!b||!initialized)return;
  measureTools?.resetCamera();
  renderer.camera=b.dataset.view==='overview'&&renderer.backend==='webgl2'&&!manualMode&&!fixedDistrict
    ?renderer.overviewCamera(renderer.camera.target):structuredClone(views[b.dataset.view]);
  $('view-name').textContent=b.firstChild.textContent;
  document.querySelectorAll('[data-view]').forEach(v=>v.setAttribute('aria-pressed',v===b));moved();schedule({immediate:true});
};
$('backend').onchange=e=>{
  const url=new URL(location.href),backend=e.target.value;
  url.searchParams.set('renderer',backend);
  if(viewerDefaults(url.searchParams.get('catalog')||'').id.startsWith('spb-')){
    const gpu=backend!=='webgl2'&&!!navigator.gpu;
    url.searchParams.set('layout',gpu?'merged':'tiles');
    if(gpu)url.searchParams.delete('streaming');
    else{url.searchParams.set('streaming','camera');url.searchParams.set('engine','raster');}
  }
  location.href=url.href;
};
async function updateVisibleTiles(modes){
  for(;;){
    try{
      await renderer.updateTiles(modes);
      if(initialized)$('loading').hidden=true;
      return;
    }catch(error){
      if(!(error instanceof MobileAssetError) || !renderer.running)throw error;
      renderer.loading=false;
      fail('Геометрия района. '+error.message);
      $('retry').textContent='Продолжить загрузку';
      await new Promise(resolve=>{resumeTileLoad=resolve;});
      $('error').hidden=true;$('error').textContent='';$('retry').hidden=true;$('loading').hidden=false;
    }
  }
}
$('retry').onclick=()=>{
  if(!resumeTileLoad){location.reload();return;}
  const resume=resumeTileLoad;resumeTileLoad=null;resume();
};
$('measure-scene').onclick=async()=>{
  const button=$('measure-scene'),output=$('benchmark-result');button.disabled=true;output.hidden=false;delete output.dataset.result;output.textContent='Замер: 8 кадров прогрева + 48 кадров. Камеру пока не двигать.';
  try{const result=await renderer.measure(48);const record={layout:mergedMode?'merged-glb':'tiles',camera:structuredClone(renderer.camera),...result};output.textContent=JSON.stringify(record,null,2);output.dataset.result=JSON.stringify(record);}
  catch(error){output.textContent=error.message;delete output.dataset.result;}
  finally{button.disabled=false;}
};
async function openViewer(){
  // Only this small configuration changes when assets move to cloud storage.
  const configURL=new URL(fixedDistrict?`../../${project}/config.json`:'config.json',import.meta.url),response=await fetch(configURL,{cache:'no-store'});
  if(!response.ok)throw Error('Не найдена настройка источника сцены');
  const config=await response.json(),params=pageParams;
  const preview=!fixedDistrict&&params.get('catalog');
  if(preview){
    if(!/^assets[-a-z0-9]+\/tileset\.json$/.test(preview))throw Error('Неверный адрес локального каталога');
    config.catalog=preview;config.canonicalModel=preview.replace('tileset.json','canonical/full/model.glb');
  }
  if(!params.has('layout')&&config.manualCatalogs?.[config.catalog])manualMode=true;
  if(manualMode){
    const sectors=config.manualCatalogs?.[config.catalog];
    if(!sectors)throw Error('Для этой сцены выбор участков ещё не подготовлен');
    config.assetDelivery??={};
    config.assetDelivery[config.catalog]={...config.assetDelivery[config.catalog],...sectors};
  }
  const approvedDefaults=viewerDefaults(config.catalog),defaults=approvedDefaults.display;
  const isPetersburg=approvedDefaults.id.startsWith('spb-');
  const requestedEngine=params.get('engine')??defaults.engine;
  const touchDevice=matchMedia('(pointer: coarse)').matches||/iPad|iPhone|Android/.test(navigator.userAgent);
  const defaultBackend=fixedDistrict && config.defaultLayout==='merged' && touchDevice?'auto':defaults.renderer;
  const requestedBackend=params.get('renderer')||defaultBackend;
  const useGL=requestedBackend==='webgl2'||!navigator.gpu||(requestedBackend==='auto'&&touchDevice&&!(isPetersburg&&mergedMode));
  if(fixedDistrict && config.defaultLayout==='merged'){
    const layout=params.get('layout')??config.defaultLayout;
    mobileWhole=useGL && layout==='merged' && !!config.assetDelivery?.[config.catalog]?.webglRaster;
    mergedMode=layout==='merged' && (!useGL||mobileWhole);
  }
  // Mirrors are opt-in and replace only the compressed GLB, keeping the same
  // catalog identity, materials, visibility, presets and integrity checks.
  const mirrorKey=mergedMode&&!mobileWhole?params.get('mirror'):null;
  const mirror=mirrorKey?config.mergedMirrors?.[config.catalog]?.[mirrorKey]:null;
  if(mirrorKey&&(!mirror||!config.assetDelivery?.[config.catalog]?.merged))throw Error('Для этой сцены зеркало GLB не настроено');
  const assetBase=config.assetBase?new URL(config.assetBase,configURL):configURL;
  const catalogURL=new URL(config.catalog,assetBase),validationURL=new URL(mergedMode?'merged/validation.json':'validation.json',catalogURL);
  $('catalog-link').href=catalogURL.href;$('validation-link').href=new URL((!mergedMode&&config.assetDelivery?.[config.catalog]?.validation?.url)||validationURL.href,catalogURL).href;
  if(mergedMode)config.canonicalModel=config.catalog.replace('tileset.json','merged/model.glb');
  if(config.canonicalModel)$('model-link').href=new URL(config.canonicalModel,assetBase).href;else $('model-link').hidden=true;
  const downloadDelivery=config.assetDelivery?.[config.catalog];
  if(downloadDelivery?.merged){
    const format=/\.gltf(?:\.gz)?(?:\?|$)/.test(downloadDelivery.merged.url)?'glTF':'GLB';
    $('model-link').hidden=false;
    $('model-link').href=new URL(downloadDelivery.merged.url,catalogURL).href;
    $('model-link').textContent=`Общий участок · ${format}`+(downloadDelivery.merged.encoding==='gzip'?' gzip':'');
    if(downloadDelivery.mergedBuffer){
      $('model-buffer-link').href=new URL(downloadDelivery.mergedBuffer.url,catalogURL).href;
      $('model-buffer-link').textContent='Буфер BIN'+(downloadDelivery.mergedBuffer.encoding==='gzip'?' gzip':'');
      $('model-buffer-link').hidden=false;
    }
  }
  if(manualMode){
    const delivery=config.assetDelivery?.[config.catalog];
    $('model-link').href=new URL(delivery?.merged?.url||'merged/model.gltf',catalogURL).href;$('model-link').textContent='Вся Москва · glTF'+(delivery?.merged?.encoding==='gzip'?' gzip':'');
    $('model-buffer-link').href=new URL(delivery?.mergedBuffer?.url||'merged/model.bin',catalogURL).href;$('model-buffer-link').textContent='Буфер BIN'+(delivery?.mergedBuffer?.encoding==='gzip'?' gzip':'');$('model-buffer-link').hidden=false;
  }
  readAssetJSON((!mergedMode&&config.assetDelivery?.[config.catalog]?.validation)||{url:validationURL.href,cache:'no-cache'},catalogURL).then(r=>{
    if(mergedMode){$('validation').textContent=r.passed?`Единая сцена проверена: ${r.objects} объекта, ${r.gpuBatches} групп отрисовки. Атрибуты вершин и матрицы инстансов сохранены; геометрия не упрощена.`:'Проверка сцены выявила расхождения';return;}
    if(r.adapter==='fixed-district'||r.adapter==='2gis-browser-source-review'){
      $('validation').textContent=`Проверены ${r.tiles} тайла, ${r.meshes} блока геометрии и ${r.instances.toLocaleString('ru-RU')} экземпляров.`;return;
    }
    if(r.adapter==='yandex-2gis'){$('validation').textContent=r.passed?`Проверено ${r.chunks} блоков: контрольные суммы, BVH, материалы, сохранение геометрии и ${r.plantInstances.toLocaleString('ru-RU')} инстансов растений.`:'Проверка сцены выявила расхождения';return;}
    $('validation').textContent=r.passed?`Границы и BVH проверены. Максимальное расхождение шва: ${(r.seams.maxGapM*1000).toFixed(4)} мм. Все ${r.meshes} блоков сохраняют происхождение граней.${r.roadInterfaces?.passed?` Проверены ${r.roadInterfaces.interfaces} стыков дорожных и пешеходных поверхностей: поперечных бетонных препятствий нет.`:''}${r.roadSeams?.passed?` Проверены ${r.roadSeams.passages} сшитых дорожных проходов: поперечных бордюров и поднятой земли нет.`:''}`:'Проверка выявила расхождения — см. JSON';
    if(r.roadPaint?.passed)$('validation').textContent+=` Разметка проверена по полотну: ${r.roadPaint.trianglesChecked.toLocaleString('ru-RU')} граней, заступов на недорожные поверхности нет.`;
    if(r.transportClearance?.fullWidth?.passed){
      const t=r.transportClearance;
      $('validation').textContent+=` Проверена полная ширина ${t.source.interfaces} примыканий и ${t.source.corridorCount??t.source.corridors.length} открытых спусков: заступов бордюров, стенок и газонов нет.`;
    }
    if(r.tunnelWalls){
      const groups=r.tunnelWalls.groups??[],confirmed=groups.reduce((n,g)=>n+g.sourceMatchedBoundaryM,0),inferred=groups.reduce((n,g)=>n+g.fallbackBoundaryM,0);
      $('validation').textContent+=` Стенки: ${confirmed.toFixed(1)} м подтверждено исходными контурами; ${inferred.toFixed(1)} м границ без подтверждения, с восстановленной тонкой стенкой.`;
      const headers=groups.reduce((n,g)=>n+(g.portalHeaders?.count??0),0);
      if(headers)$('validation').textContent+=` Над ${headers} входами в подземную часть построены короткие перемычки; проходы под ними открыты.`;
    }
  }).catch(e=>{$('validation').textContent=e.message;});
  const alternate=new URL(location.href);if(mergedMode)alternate.searchParams.set('layout',config.manualCatalogs?.[config.catalog]?'sectors':'tiles');else{alternate.searchParams.set('layout','merged');alternate.searchParams.set('renderer','webgpu');}$('layout-link').href=alternate.href;$('layout-link').textContent=mergedMode&&config.manualCatalogs?.[config.catalog]?'Загрузить только выбранный сектор':mergedMode?'Открыть тайловую версию':'Открыть всю карту · большая загрузка';
  $('layout-link').hidden=!mergedMode;
  if(fixedDistrict && !mergedMode)$('layout-link').removeAttribute('href');
  if(!mergedMode&&!fixedDistrict&&!cityEditor)fetch(new URL('merged/metadata.json',catalogURL),{method:'HEAD'}).then(r=>{$('layout-link').hidden=!r.ok;}).catch(()=>{});
  const isKursk=approvedDefaults.id.startsWith('kursk-');
  const header=document.querySelector('.viewer-header');
  header.classList.toggle('viewer-header-centered',isPetersburg||isKursk||fixedDistrict||cityEditor);
  header.classList.toggle('viewer-header-petersburg',isPetersburg||fixedDistrict||cityEditor);
  if(fixedDistrict)$('region-title').textContent=config.title;
  if(isPetersburg)$('region-title').textContent='Санкт-Петербург · SSA · LSR';
  if(isKursk)$('region-title').textContent='SSA · KURSK';
  $('quality').value=String(defaults.pixels);$('samples').value=String(defaults.samples);
  $('contact-shadows').checked=defaults.contactAO;$('sun-shadows').checked=defaults.shadows;
  $('backend').value=['auto','webgpu','webgl2'].includes(requestedBackend)?requestedBackend:'auto';
  if(mergedMode&&useGL&&!mobileWhole)throw Error('Пробная цельная сцена требует WebGPU. Тайловая версия доступна по ссылке внизу.');
  if(mobileWhole){
    const {MobileGlbRenderer}=await import('./mobile-glb.js?v=glazing-1');
    renderer=new MobileGlbRenderer(canvas,report,fail);
  }else renderer=mergedMode?new MergedGlbRenderer(canvas,report,fail):useGL?new WebGLTileRenderer(canvas,report,fail):new TileRenderer(canvas,report,fail);
  renderer.state.engine=!useGL&&['trace','cascade'].includes(requestedEngine)?requestedEngine:'raster';
  $('engine').value=renderer.state.engine;
  if(!mergedMode&&(params.get('streaming')==='camera'||renderer.state.engine!=='raster'))$('streaming').value='auto';
  renderer.state.pixels=Number($('quality').value);renderer.tracer.limit=defaults.samples;
  renderer.state.contactAO=defaults.contactAO;renderer.state.shadows=defaults.shadows;
  let fallbackReason='';
  try{await renderer.init();}catch(e){
    if(mergedMode && !useGL && config.defaultLayout==='merged'){
      const fallback=new URL(location.href);
      fallback.searchParams.set('renderer','webgl2');
      console.warn('WebGPU initialization failed:',e.message);
      location.replace(fallback);
      return;
    }
    if(useGL||mergedMode)throw e;
    fallbackReason=e.message;console.warn('WebGPU initialization failed:',fallbackReason);renderer.dispose();
    // A canvas cannot change context type after a WebGPU context was created.
    const replacement=canvas.cloneNode(false);canvas.replaceWith(replacement);canvas=replacement;
    renderer=new WebGLTileRenderer(canvas,report,fail);renderer.state.engine='raster';renderer.state.pixels=Number($('quality').value);
    await renderer.init();
  }
  const isGL=renderer.backend==='webgl2';$('engine').value=renderer.state.engine;$('measure-scene').hidden=isGL;canvas.dataset.backend=isGL?'webgl2':'webgpu';
  $('backend-note').textContent=isGL?`WebGL 2 · PBR · геометрия до ${renderer.geometryBudget/1048576} МиБ. Обзор окрестностей; весь участок можно исследовать перемещением камеры или выбором тайла. Общий план и рейтрейс — в WebGPU.${fallbackReason?` WebGPU недоступен — включён совместимый режим. Причина: ${fallbackReason}`:''}`:'WebGPU · PBR и рейтрейс';
  if(isGL){
    for(const option of $('engine').options)option.disabled=option.value!=='raster';
    $('samples').closest('label').hidden=true;
  }
  if(isGL && renderer.mobile && config.mobileAssetMirror){
    renderer.mobileAssetFetch=mobileAssetFetch(assetBase,config.mobileAssetMirror);
  }
  const geometry=createMeasurementGeometry(()=>renderer);
  navigation=bindCameraInput(canvas,()=>renderer,()=>initialized,moved,geometry);
  if(!mergedMode&&config.meshPacks?.[config.catalog]){
    const p=await (renderer.mobileAssetFetch??fetch)(new URL(config.meshPacks[config.catalog],configURL));
    if(!p.ok)throw Error('Не найден индекс контейнера тайлов');
    renderer.meshPack=await p.json();
  }
  if(mergedMode&&config.visibilityMetadata?.[config.catalog])renderer.visibilityURL=new URL(config.visibilityMetadata[config.catalog],configURL);
  renderer.assetDelivery=config.assetDelivery?.[config.catalog];
  if(mirror)renderer.assetDelivery={...renderer.assetDelivery,merged:{...renderer.assetDelivery.merged,url:new URL(mirror.url,configURL).href}};
  if(mobileWhole && config.mobileAssetMirror)renderer.mobileMirrorURL=new URL(renderer.assetDelivery.webglRaster.url,new URL(config.catalog,config.mobileAssetMirror));
  if(config.massing){
    try{
      const {loadMassing}=await import('./site-massing.js?v=4');
      renderer.massing=await loadMassing(config.massing,assetBase);
    }catch(error){
      console.error(error);
      const note=document.createElement('span');
      note.className='massing-error';note.textContent='Не удалось загрузить варианты комплекса';
      $('site-buildings').before(note);
    }
  }
  if(renderer.assetDelivery?.geometryUpdate){
    const {installGeometryUpdate}=await import('./geometry-update.js?v=1');
    const model=mobileWhole?renderer.assetDelivery.webglRaster:mergedMode?renderer.assetDelivery.merged:null;
    await installGeometryUpdate(renderer,new URL(renderer.assetDelivery.geometryUpdate,configURL),model);
  }
  const cityTowers=!mergedMode && config.catalog==='assets-moscow-10km-20261108-r1/tileset.json'
    ? await (await import('./moscow-city/buildings.js?v=city-1')).prepareBuildings(renderer,config.catalog)
    : null;
  const landmarks=cityTowers
    ? await (await import('./city-landmarks.js?v=1')).prepareLandmarks(renderer,config.catalog)
    : null;
  const riverfront=landmarks
    ? await (await import('./riverfront.js?v=1')).prepareRiverfront(renderer,config.catalog)
    : null;
  const interchange=cityTowers && params.get('interchange')!=='0'
    ? await (await import('./interchange/site.js?v=lot8-1')).prepareSite(renderer,config.catalog)
    : null;
  await renderer.open(catalogURL);
  $('engine').value=renderer.state.engine;
  if(manualMode){
    renderer.manualTiles=areaTileIds(renderer.tileset.manualAreas);
    await hydrateAreas(renderer,renderer.manualTiles);
  }
  await cityTowers?.();
  await interchange?.();
  await landmarks?.();
  await riverfront?.();
  if(mobileWhole){
    $('model-link').href=renderer.modelURL.href;$('model-link').textContent='Исходная модель · GLB gzip';
  }else if(mergedMode&&renderer.modelURL){
    const delivery=renderer.assetDelivery;
    $('model-link').href=new URL(delivery?.merged?.url||renderer.modelURL.href,catalogURL).href;
    $('model-link').textContent='Общий участок · GLB'+(delivery?.merged?.encoding==='gzip'?' gzip':'');
    if(renderer.mergedFormat==='gltf'){
      $('model-link').href=new URL(delivery?.merged?.url||renderer.modelURL.href,catalogURL).href;
      $('model-link').textContent='Общий участок · glTF'+(delivery?.merged?.encoding==='gzip'?' gzip':'');
      $('model-buffer-link').href=new URL(delivery?.mergedBuffer?.url||new URL('model.bin',renderer.modelURL).href,catalogURL).href;
      $('model-buffer-link').textContent='Буфер BIN'+(delivery?.mergedBuffer?.encoding==='gzip'?' gzip':'');
      $('model-buffer-link').hidden=false;
    }
  }
  if(renderer.assetDelivery?.geometryUpdate)$('model-link').textContent='Исходная модель · GLB gzip до правок высоты';
  if(config.surfaceEffects?.[config.catalog])await renderer.loadSurfaceEffects(new URL(config.surfaceEffects[config.catalog],assetBase));
  const sourceGeo=sceneGeography(renderer.tileset,config.geography?.[config.catalog]);
  installWaterPanel(renderer,config.settingsCatalogs?.[config.catalog]||config.catalog,()=>{renderer.revision++;renderer.gpu=null;renderer.publish(true);});
  installHeliodon(renderer,sourceGeo,()=>{renderer.revision++;renderer.gpu=null;renderer.tracer.cache.invalidate();renderer.tracer.reset();renderer.publish(true);},defaultSunPreset(params,approvedDefaults));
  const data=renderer.tileset,ox=data.origin[0],oy=data.origin[1],bounds=data.boundsMSK;
  const target=[(bounds[0]+bounds[2])/2-ox,0,oy-(bounds[1]+bounds[3])/2];
  views.overview=isGL&&!manualMode?renderer.overviewCamera(target):{yaw:.12,pitch:1.03,distance:data.extentMetres*1.8,target};
  if(manualMode){
    const initial=data.manualAreas.initial,center=[initial.centerMSK[0]-ox,0,oy-initial.centerMSK[1]];
    views.overview={yaw:0,pitch:1.493,distance:initial.sizeM*1.48,target:center};
    views['selected-site']={yaw:-.35,pitch:.8,distance:650,target:center};
  }
  if(isGL&&!mobileWhole)for(const button of document.querySelectorAll('[data-view="overview"]'))button.textContent='Обзор окрестностей';
  views.center.target=mergedMode?target:[bounds[0]+data.tileSizeM*Math.floor((data.grid?.columns??2)/2)-ox,0,oy-bounds[1]-data.tileSizeM*Math.floor((data.grid?.rows??2)/2)];
  const title=cityEditor?$('region-title').textContent:fixedDistrict?config.title:manualMode?'Москва · сектор 3 × 3 км':data.radiusM?`${data.regionName} · радиус ${data.radiusM/1000} км`:`${data.regionName||'Участок'} · ${data.extentMetres/1000} × ${data.extentMetres/1000} км`;
  document.title=`Inn.vision · ${title}`;
  if(!isPetersburg&&!isKursk)$('region-title').textContent=title;
  const regionName=data.regionName||'Кутузовская',isMoscow=!fixedDistrict&&approvedDefaults.id.startsWith('moscow-');
  $('region-subtitle').textContent=mergedMode?`${regionName} · единая сцена · ${data.nodes} объекта`:`${regionName} · ${data.tiles.length} тайлов по ${data.tileSizeM} м`;
  if(manualMode){
    $('region-subtitle').textContent='Москва · начальный участок 3 × 3 км · доступно 10 × 10 км';
    $('streaming').disabled=true;$('streaming').value='full';$('streaming').selectedOptions[0].textContent='Только выбранные участки';
    $('streaming-note').textContent='При перемещении камеры остальная карта не загружается. Добавляйте участки на схеме выше. Общий план возвращает к начальному квадрату.';
    $('stats-scope').textContent='Счётчики относятся только к загруженным выбранным участкам.';
    $('backend-note').textContent=isGL?'WebGL 2 · выбранные участки с ограничением памяти устройства. Полная детализация выбранной территории — в WebGPU.':'WebGPU · выбранные участки. Свет, материалы, вода и инстансы сохранены.';
    if(cityEditor){
      $('region-subtitle').textContent='Москва-Сити · 3 × 3 км';
      $('streaming').selectedOptions[0].textContent='Весь участок 3 × 3 км';
      $('streaming-note').textContent='Правки сохраняются в этом браузере. Для другого компьютера скачайте проект JSON.';
      $('backend').disabled=true;
      for(const option of $('engine').options)option.disabled=option.value!=='raster';
      $('engine').disabled=true;
      $('backend-note').textContent=isGL?'Режим просмотра. Для редактирования нужен WebGPU.':'Редактор работает в WebGPU с растеризацией.';
    }else installAreaPicker(renderer,async ids=>{
      layerChanging=true;$('settings').disabled=true;
      const previous=renderer.manualTiles;
      try{await currentDrain;await hydrateAreas(renderer,ids);renderer.manualTiles=ids;await renderer.updateTiles(renderer.chooseTiles());renderer.publish(true);}
      catch(e){renderer.manualTiles=previous;fail(e.message);throw e;}
      finally{layerChanging=false;$('settings').disabled=false;if(pending)void drain();}
    });
  }
  if(mirror)$('region-subtitle').textContent+=` · зеркало: ${mirror.label}`;
  if(mergedMode){$('streaming').disabled=true;$('streaming').value='full';$('streaming').selectedOptions[0].textContent='Вся карта · единая сцена';$('streaming-note').textContent='Вся карта загружается из объединённой геометрии. Деревья и городские предметы сохраняют общие модели и инстансы.';$('backend-note').textContent='WebGPU · объединённая карта. Растр, рейтрейс и каскады используют включённые объекты всей карты, включая объекты вне кадра.';$('objects-summary').textContent=`Статическая геометрия: 1 объект · общие модели: ${data.nodes-1} · инстансов: ${data.stats.sharedInstances.toLocaleString('ru-RU')}`;}
  if(mobileWhole){
    $('layout-link').textContent='Открыть по участкам';
    $('backend-note').textContent='WebGL 2 · исходная геометрия всего района';
    $('stats-scope').textContent='Счётчики относятся к объектам единой мобильной модели.';
  }
  if(renderer.traceInGlb)$('backend-note').textContent='WebGPU · растеризация и трассировка лучей используют один GLB всего района.';
  if(mergedMode&&renderer.mergedTraceUnavailable){$('backend-note').textContent='WebGPU · вся карта в растеризации. '+renderer.mergedTraceUnavailable;for(const o of $('engine').options)if(o.value!=='raster')o.disabled=true;}
  canvas.setAttribute('aria-label',`Трёхмерная модель · ${regionName}`);
  if(!isMoscow){
    // Source-specific witnesses belong to their own region. Global navigation
    // and tile cameras below are derived from this catalog's metric bounds.
    for(const key of Object.keys(views))if(!['overview','center'].includes(key))delete views[key];
    for(const button of document.querySelectorAll('[data-view]')){
      if(!Object.hasOwn(views,button.dataset.view))button.remove();
      else if(button.dataset.view==='center')button.textContent='Центр участка';
    }
  }
  if(data.objectLayer){
    const o=data.objectLayer.stats;
    $('objects-summary').textContent=`Здания: ${o.buildingObjects} объектов · деревья и кустарники: ${o.vegetationInstances.toLocaleString('ru-RU')} · PBR-материалы: ${data.materials.length}`;
    if(data.objectLayer.foundations)$('objects-summary').textContent+=` · адаптивные цоколи: ${data.objectLayer.foundations.stats.supportedObjects}`;
    if(data.objectLayer.customLibrary){
      $('objects-summary').textContent+=` · моделей растительности: ${o.treeTemplates}`;
      $('vegetation-library-link').href=new URL(config.libraryPreview||'library/preview.png',config.libraryPreview?configURL:catalogURL).href;
      $('vegetation-library-link').textContent=`Библиотека растительности · ${o.treeTemplates} моделей`;
      $('vegetation-library-link').hidden=false;
    }
  }
  if(data.railwayLayer){
    const r=data.railwayLayer;
    $('objects-summary').textContent+=` · железная дорога: ${(r.stats.sourceLengthM/1000).toFixed(1)} км исходных осей`;
  }
  if(data.streetLayer){
    const s=data.streetLayer.stats;
    $('objects-summary').textContent+=` · городские предметы и ограды: ${s.objects} · моделей предметов: ${s.templates}`;
    if(data.streetLayer.fences){
      $('fence-library-link').href=new URL(config.fenceLibraryPreview||'fence-library/preview.png',config.fenceLibraryPreview?configURL:catalogURL).href;
      $('fence-library-link').hidden=false;
    }
    const group=document.createElement('div');group.className='views';group.style.marginBottom='12px';
    for(const view of data.streetLayer.witnessViews??[]){
      views[view.key]=view.camera;
      const button=document.createElement('button');button.dataset.view=view.key;button.textContent=view.label;group.append(button);
    }
    $('tile-grid').after(group);
  }
  if(regionName==='Санкт-Петербург'&&data.witnessViews?.['parking-asphalt-review']){
    data.witnessViews['vegetation-contact-review']={yaw:-.8,pitch:.5,distance:20,target:[678.3396,7.7953,260.3076]};
    data.witnessViews['contact-shadows-review']={yaw:-4.8653125,pitch:.764,distance:158.96537538,target:[626.95619194,7.88677683,276.77457352]};
  }
  const grid=$('tile-grid');grid.replaceChildren();if(mergedMode||manualMode)grid.style.display='none';grid.style.gridTemplateColumns=`repeat(${data.grid?.columns??2},1fr)`;
  if((data.grid?.columns??2)>8)grid.classList.add('compact');
  for(const tile of manualMode?[]:[...data.tiles].sort((a,b)=>b.north-a.north||a.east-b.east)){
    const key=`tile:${tile.id}`,button=document.createElement('button'),small=document.createElement('small');
    button.dataset.tile=tile.id;button.dataset.view=key;button.title=`Тайл ${tile.id}`;
    button.append(document.createTextNode(`${tile.east+1} · ${tile.north+1}`));small.textContent='Ожидание';button.append(small);grid.append(button);
    views[key]={yaw:.12,pitch:1.1,distance:260,target:[(tile.bounds.min[0]+tile.bounds.max[0])/2,0,(tile.bounds.min[2]+tile.bounds.max[2])/2]};
  }
  if(data.witnessViews?.['waterfront-review']){data.witnessViews['water-ripples-review']={...data.witnessViews['waterfront-review'],pitch:.50,distance:80};data.witnessViews['water-sky-review']={...data.witnessViews['waterfront-review'],pitch:.12,distance:180};}
  if(data.witnessViews){
    Object.assign(views,data.witnessViews);
    const labels={'water-sky-review':'Вода · небо и блики','water-ripples-review':'Вода · рябь и берег','vegetation-contact-review':'Растительность · контакт с землёй','contact-shadows-review':'Тени · здания и деревья','facade-bands-review':'Фасады · этажные пояса','parking-asphalt-review':'Парковки · светлый асфальт','waterfront-review':'Набережная · гранит','waterfront-parapet-review':'Набережная · каменный парапет','waterfront-bridge-review':'Вода · дорожный разрыв','flat-roof-review':'Крыша · парапет','pitched-roof-review':'Скатная кровля · матовый металл','paving-asphalt':'Покрытие · асфальт','paving-stone':'Покрытие · брусчатка','paving-gravel':'Покрытие · гравий','paving-sand':'Покрытие · песок','paving-wood':'Покрытие · настил'};
    Object.assign(labels,data.witnessViewLabels??{});
    const group=document.createElement('div');group.className='views';
    for(const [key,label] of Object.entries(labels))if(data.witnessViews[key]){const button=document.createElement('button');button.dataset.view=key;button.textContent=label;group.append(button);}
    $('tile-grid').after(group);
  }
  if((isMoscow||fixedDistrict)&&config.inspectionViews?.length){
    const group=document.createElement('div');group.className='views';
    for(const view of config.inspectionViews){
      if((view.minExtentMetres??0)>data.extentMetres)continue;
      views[view.key]=view.camera;
      const button=document.createElement('button');button.dataset.view=view.key;button.textContent=view.label;group.append(button);
    }
    $('tile-grid').after(group);
  }
  if(fixedDistrict){
    const overviewElevation=mergedMode ? config.overviewElevation : tilesMidHeight(data.tiles);
    target[1]=overviewElevation;
    views.center.target=[...target];
    const [west,south,east,north]=bounds;
    const width=east-west, depth=north-south;
    views.overview=depth>width
      ? {yaw:0,pitch:1.557,distance:depth*1.36,target:[...target]}
      : isGL?renderer.overviewCamera(target):{yaw:Math.PI/2,pitch:1.52,distance:4500,target:[...target]};
    $('streaming').value=isGL&&!mobileWhole?'auto':'full';$('streaming').disabled=true;
    $('streaming').selectedOptions[0].textContent=isGL&&!mobileWhole?'Тайлы района у камеры':'Весь район';
    $('streaming-note').textContent=`Границы проекта · ${width/1000} × ${depth/1000} км.`;
    $('tile-grid').hidden=true;
  }
  const requestedView=params.get('view')??(renderer.massing?.models.some(m=>m.key===params.get('variant'))?'massing':null);
  if(manualMode){
    for(const b of document.querySelectorAll('[data-view]'))if(b.dataset.view!=='overview')b.hidden=true;
    const b=document.createElement('button');b.dataset.view='selected-site';b.textContent='Начальный участок · ближе';$('views').append(b);
  }
  if(cityTowers){
    const cityViews=[
      ['nc-russia','НЦ «Россия» · с реки',.52,.38,554,[856,-1,-1276]],
      ['nc-park','НЦ «Россия» · парк',-1.10,.48,347,[841,-3,-1226]],
      ['nc-square','НЦ «Россия» · амфитеатр',-1.10,.105,162,[896,-7,-1183]],
      ['kutuzovsky-14','Кутузовский, 14 · с реки',-1.93,.285,514,[1370,98,-1020]],
      ['kutuzovsky-garden','Кутузовский, 14 · двор',.53,.81,382,[1360,22,-1014]],
      ['two-banks','Оба берега · Сити',1.22,.58,1195,[1092,61,-1186]],
      ['lot8','LOT 8 · Москва-Сити',-1.42,.51,648,[111,188,-1628]],
      ['lot8-city','LOT 8 · с высоты',-2.22,.65,757,[115,156,-1618]],
      ['lot8-terraces','LOT 8 · террасы',1.45,.49,159,[124,15,-1614]],
      ['lot8-court','LOT 8 · двор',1.73,.65,100,[126,5,-1611]],
      ['lot8-street','LOT 8 · у эстакады',-1.66,.19,164,[102,13,-1623]],
      ['aurus','AURUS · Москва-Сити',2.87,.64,737,[184,219,-1507]],
      ['aurus-city','AURUS · со стороны Сити',-1.10,.49,725,[186,177,-1506]],
      ['aurus-pond','AURUS · от пруда',2.52,.24,198,[196,42,-1509]],
      ['aurus-garden','AURUS · терраса',2.82,.57,135,[199,18,-1516]],
      ['aurus-street','AURUS · вход',2.38,.14,109,[210,2,-1522]],
      ['icity','iCITY · панорама',-1.10,.42,512,[-117,106,-1701]],
      ['icity-park','iCITY · атриум',-1.49,.68,217,[-129,17,-1704]],
      ['icity-time','iCITY · Time Tower',.045,.30,263,[-101,62,-1673]],
      ['icity-front','iCITY · обе башни',-1.92,.17,462,[-115,108,-1707]],
      ['icity-space','iCITY · Space Tower',-2.27,.20,402,[-120,116,-1746]],
      ['icity-city','iCITY и TOP TOWER',-1.16,.52,790,[-120,105,-1610]],
      ['top-tower','TOP TOWER · панорама',-1.05,.54,595,[-147.29,135,-1520.98]],
      ['top-wave','TOP TOWER · фасад',1.33,.16,458,[-147.29,135,-1520.98]],
      ['top-garden','TOP TOWER · сад',2.4,.46,137,[-144,12,-1532]],
      ['top-entrance','TOP TOWER · вход',2.38,.114,38,[-148,-5.35,-1558]],
      ['interchange-plan','Развязка · план',-1.779,1.565,1010,[295,-12,-1730]],
      ['interchange','Развязка · съезды',-1.67,.88,590,[184,-8,-1780]],
      ['park-plan','Площадки и парк · план',-1.779,1.563,349,[167.7,-12.8,-1670.21]],
      ['park-crossing','Парк · под съездом',-2.20,.76,156,[137.7,-13.6,-1731.46]],
      ['junction-detail','Парк · примыкания',-1.865,1.43,190,[119.54,-10.9,-1735.3]],
      ['park-loop','Парк · два съезда',-3.072,1.22,170,[124.63,-11.8,-1745.21]],
      ['pond','Пруд · общий вид',-2.335,.896,153,[272.19,-14.5,-1563.97]],
      ['pond-steps','Пруд · амфитеатр',.89,.44,79,[252.58,-14.9,-1591.98]],
      ['east-feeder','Дублёр у башен',-1.88,1.15,204,[135.5,-11,-1462.8]],
      ['east-span','Выезд с эстакады',-2.092,.59,200,[203.69,-13,-1419.98]],
      ['north-hub','Перекрёсток у Сити',-1.11,.63,202,[384,-14.5,-1329]],
      ['west-ramp','Западный съезд',-2.36,.63,148,[164.09,-8.5,-2116.29]],
      ['right-ramp','Правый съезд вдоль эстакады',-2.14,.79,246,[139.44,-9.6,-1980.71]],
      ['city21-plan','Новые кварталы · план',-1.851,1.565,1140,[310,-12,-1724]],
      ['city21-view','Новые кварталы · панорама',-1.98,.73,1130,[291,119,-1751]],
      ['city21-walk','Переход над дорогой',-1.14,1.14,284,[193,-10,-1776]],
      ['moscow-city','Москва-Сити · три башни',-2.84,.32,735,[587,146,-1330]],
      ['city-panorama','Панорама Сити',2.93,.36,825,[585,150,-1310]],
      ['city-top','Сити сверху',-2.67646,.905,758,[593,88,-1382]]
    ];
    const group=document.createElement('div');group.className='views';
    for(const [key,label,yaw,pitch,distance,target] of cityViews){
      views[key]={yaw,pitch,distance,target};
      const b=document.createElement('button');b.dataset.view=key;b.textContent=label;group.append(b);
    }
    $('views').append(group);
  }
  const initialView=Object.hasOwn(views,requestedView)?requestedView:(isGL&&!manualMode&&!fixedDistrict?'center':'overview');
  renderer.camera=structuredClone(views[initialView]);
  const approvedCamera=!manualMode&&!requestedView&&!isGL&&approvedDefaults.scene.catalogs.includes(catalogKey(config.catalog));
  if(approvedCamera)renderer.camera=structuredClone(approvedDefaults.scene.camera);
  // A review link can preserve the exact user view while reloading shaders.
  try {
    const c=JSON.parse(params.get('camera')||'null');
    if(c&&Array.isArray(c.target)&&c.target.length===3&&[c.yaw,c.pitch,c.distance,...c.target].every(Number.isFinite)&&c.distance>0&&c.distance<1e6&&c.pitch>=MIN_ORBIT_PITCH&&c.pitch<Math.PI/2)
      renderer.camera={yaw:c.yaw,pitch:c.pitch,distance:c.distance,target:[...c.target]};
  } catch {}
  document.querySelectorAll('[data-view]').forEach(button=>{
    const selected=button.dataset.view===initialView;
    button.setAttribute('aria-pressed',selected);
    if(selected)$('view-name').textContent=button.firstChild.textContent;
  });
  if(approvedCamera)$('view-name').textContent='Сохранённый вид';
  await updateVisibleTiles(renderer.chooseTiles({full:$('streaming').value==='full'}));await installSceneLayers(renderer,config.settingsCatalogs?.[config.catalog]||config.catalog,applySceneLayers,config.siteBuildingsToggle===true);
  if(params.get('instanceCulling')==='1')(await import('./main-instance-culling.js?v=gs-16')).installInstanceCulling(renderer);
  if(params.get('splats')==='1')await (await import('./gaussian-panel.js?v=gs-16')).installGaussianPanel(renderer,params.has('splatCatalog')?new URL(params.get('splatCatalog'),assetBase):undefined);
  const distanceButton=$('distance-tool'),areaButton=$('area-tool');
  const cameraButton=$('eye-level');
  measureTools=createMeasureTools({canvas,distanceButton,areaButton,geometry,cameraButton,navigation});
  if(cameraButton)cameraButton.disabled=false;
  if(renderer.missingTextures?.size){
    const warning=document.createElement('p');
    warning.className='shell-notice';warning.setAttribute('role','status');
    warning.textContent='Использован базовый материал. Не загрузились текстуры — '+[...renderer.missingTextures].join(', ');
    document.body.append(warning);
    setTimeout(()=>warning.remove(),8000);
  }
  if(project==='ekaterinburg' && $('pano-pick')){
    canvas.addEventListener('nuray:panorama-pick', event => {
      event.detail.resolve(geometry.pick(event.detail.x,event.detail.y));
    });
    $('pano-pick').disabled=false;
  }
  if(renderer.massing && $('massing-edit')){
    const {installMassingTools}=await import('./massing-tools.js?v=3');
    massingTools=installMassingTools(renderer,geometry,$('massing-edit'));
  }
  distanceButton.disabled=false;areaButton.disabled=false;
  if(cityTowers&&!cityEditor)installSectorDownloads();
  initialized=true;$('measure-scene').disabled=false;$('settings').disabled=false;$('views').disabled=false;$('area-picker').disabled=false;$('loading').hidden=true;renderer.publish(true);
  if(cityEditor){
    if(isGL){
      const notice=document.createElement('p');
      notice.className='shell-notice';notice.setAttribute('role','status');
      notice.textContent='Только просмотр. Для редактирования откройте страницу в браузере с поддержкой WebGPU.';
      document.body.append(notice);
    }else{
      const {install}=await import('./road-editor/editor.js');
      install({r:renderer,canvas,geometry,moved,overview:views.overview,auto:true});
    }
  }
}
function installSectorDownloads(){
  let busy=false,notice,timer;
  document.addEventListener('keydown',async event=>{
    if(event.defaultPrevented||event.repeat||event.isComposing||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
    if(event.target.isContentEditable||event.target.closest?.('input,textarea,select,[role="textbox"]'))return;
    const key=event.code||'Key'+event.key.toUpperCase();
    const format=key==='KeyF'?'fbx':key==='KeyG'?'glb':null;
    if(!format||busy)return;
    event.preventDefault();
    busy=true;
    clearTimeout(timer);
    if(!notice){
      notice=document.createElement('output');
      notice.style.cssText='position:fixed;z-index:10000;bottom:24px;left:50%;transform:translateX(-50%);background:#13202bef;color:white;padding:10px 18px;font:14px system-ui;border-radius:8px;pointer-events:none';
    }
    document.body.append(notice);
    const status=message=>{ notice.textContent=format.toUpperCase()+' · '+message; };
    status('Подготовка модели…');
    try{
      const {exportSector}=await import('./sector-export.js?v=oasis-1');
      const {blob,count}=await exportSector(renderer,format,status);
      const link=document.createElement('a');
      link.href=URL.createObjectURL(blob);
      link.download='NURAY-Moscow-'+count+'-tiles.'+format;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      status('Файл готов · '+Math.ceil(blob.size/1048576)+' МБ');
    }catch(error){
      console.error(error);
      status('Ошибка экспорта. '+error.message);
    }finally{
      busy=false;
      timer=setTimeout(()=>notice.remove(),6000);
    }
  });
}
await openViewer().catch(e=>fail(e.message));
window.addEventListener('pagehide',()=>{navigation?.dispose();massingTools?.dispose();measureTools?.dispose();renderer?.dispose();},{once:true});
document.addEventListener('visibilitychange',()=>renderer?.publish(true));
