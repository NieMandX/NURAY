export const SCENE_LAYERS=Object.freeze({vegetation:'Деревья и кустарники',fences:'Заборы',playgrounds:'Оборудование детских площадок',lights:'Фонари'});
export const layerDefaults=()=>Object.fromEntries(Object.keys(SCENE_LAYERS).map(k=>[k,true]));
export function sceneLayer(mesh){
  if(mesh.layer)return mesh.layer;
  const name=mesh.name||'';
  if(mesh.category==='vegetation'||name.startsWith('nuray-approved-'))return 'vegetation';
  if(name==='greenwich-site-buildings'||name==='greenwich-site-pavement')return 'siteBuildings';
  if(name==='street-fences')return 'fences';
  if(name.startsWith('street-lamppost'))return 'lights';
  if(/^street-(swing|slide|trampoline)/.test(name))return 'playgrounds';
  return null;
}
export function layerVisible(mesh,state){return state?.[sceneLayer(mesh)]!==false;}
export function normalizeLayers(value){
  const result=layerDefaults();
  for(const key of [...Object.keys(result),'siteBuildings']){
    if(typeof value?.[key]==='boolean')result[key]=value[key];
  }
  return result;
}
export function installSceneLayers(renderer,catalog,apply=value=>renderer.setSceneLayers(value),hasSite=false){
  const panel=document.getElementById('scene-layers'),storageKey='nuray-scene-layers-v1:'+catalog;
  const site=document.getElementById('site-buildings');
  let state=layerDefaults();
  try{state=normalizeLayers(JSON.parse(localStorage.getItem(storageKey)));}catch{}
  if(hasSite)state.siteBuildings??=true;
  else delete state.siteBuildings;
  const controls=[];
  const sync=()=>{
    for(const input of controls)input.checked=state[input.dataset.sceneLayer];
    if(hasSite){
      site.setAttribute('aria-pressed',String(state.siteBuildings));
      site.title=state.siteBuildings?'Скрыть дома на участке':'Показать дома на участке';
    }
  };
  async function change(key,visible){
    const previous=state;
    state={...state,[key]:visible};
    panel.disabled=true;if(site)site.disabled=true;sync();
    try{
      await apply(state);
      try{localStorage.setItem(storageKey,JSON.stringify(state));}catch{}
    }catch(error){
      state=previous;sync();renderer.onError(error.message);
    }finally{
      panel.disabled=false;if(site)site.disabled=!hasSite;
    }
  }
  for(const [key,label] of Object.entries(SCENE_LAYERS)){
    const row=document.createElement('label'),input=document.createElement('input');
    row.style.display='flex';input.type='checkbox';input.dataset.sceneLayer=key;
    row.append(input,document.createTextNode(label));panel.append(row);controls.push(input);
    if(key==='fences'&&renderer.merged&&!renderer.visibilityMetadata){
      input.disabled=true;input.title='Для этого GLB ещё не подготовлена карта категорий';state[key]=true;
    }
    input.onchange=()=>change(key,input.checked);
  }
  if(hasSite)site.onclick=()=>change('siteBuildings',!state.siteBuildings);
  if(site){site.hidden=!hasSite;site.disabled=!hasSite;}
  panel.disabled=false;sync();
  return apply(state);
}
