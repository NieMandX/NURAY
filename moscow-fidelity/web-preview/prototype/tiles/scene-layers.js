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
export function layerVisible(mesh,state){
  if(mesh.massingKey)return mesh.massingKey===state?.massing;
  return state?.[sceneLayer(mesh)]!==false;
}
export function normalizeLayers(value){
  const result=layerDefaults();
  for(const key of [...Object.keys(result),'siteBuildings']){
    if(typeof value?.[key]==='boolean')result[key]=value[key];
  }
  if(typeof value?.massing==='string' && result.siteBuildings===false)result.massing=value.massing;
  return result;
}
export function massingChoices({models,site},requested,saved){
  const allowed=site.selectableVariants;
  const choices=allowed ? models.filter(model=>allowed.includes(model.key)) : models;
  const linked=models.find(model=>model.key===requested);
  const selected=linked??models.find(model=>model.key===saved);
  // Old links and remembered proposals follow the sole remaining alternative.
  const active=selected && choices.length===1 ? choices[0] : selected;
  return {choices,active:choices.includes(active) ? active : null};
}
function setVariantURL(variant){
  const url=new URL(location.href);
  if(variant)url.searchParams.set('variant',variant);
  else url.searchParams.delete('variant');
  history.replaceState(history.state,'',url);
}
export function installSceneLayers(renderer,catalog,apply=value=>renderer.setSceneLayers(value),hasSite=false){
  const panel=document.getElementById('scene-layers'),storageKey='nuray-scene-layers-v1:'+catalog;
  const site=document.getElementById('site-buildings');
  let state=layerDefaults();
  try{state=normalizeLayers(JSON.parse(localStorage.getItem(storageKey)));}catch{}
  if(hasSite)state.siteBuildings??=true;
  else delete state.siteBuildings;
  const controls=[],variants=[];
  if(renderer.massing){
    const requested=new URLSearchParams(location.search).get('variant');
    const {choices,active}=massingChoices(renderer.massing,requested,state.massing);
    if(active){
      state={...state,siteBuildings:false,massing:active.key};
      if(requested && requested!==active.key)setVariantURL(active.key);
    }
    for(const model of choices){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.variant=model.key;
      button.textContent=model.label;
      button.setAttribute('aria-label','Вариант комплекса '+model.label);
      button.onclick=()=>{
        const active=state.massing===model.key;
        if(!active){
          const camera=renderer.camera,[x,,z]=renderer.massing.site.origin;
          if(camera.distance>900||Math.hypot(camera.target[0]-x,camera.target[2]-z)>200){
            document.querySelector('[data-view="massing"]')?.click();
          }
        }
        change('siteBuildings',false,active?null:model.key);
      };
      variants.push(button);
    }
    site.after(...variants);
  }
  if(!variants.some(b=>b.dataset.variant===state.massing))delete state.massing;
  const sync=()=>{
    for(const button of variants){
      const active=state.massing===button.dataset.variant;
      button.setAttribute('aria-pressed',String(active));
      button.title=(active?'Скрыть':'Показать')+' вариант '+button.textContent;
      button.disabled=panel.disabled;
    }
    for(const input of controls)input.checked=state[input.dataset.sceneLayer];
    if(hasSite){
      site.setAttribute('aria-pressed',String(state.siteBuildings));
      site.title=state.siteBuildings?'Скрыть дома на участке':'Показать дома на участке';
    }
  };
  async function change(key,visible,variant=null){
    const previous=state;
    state={...state,[key]:visible};
    if(key==='siteBuildings'){
      if(variant)state.massing=variant;
      else delete state.massing;
    }
    panel.disabled=true;if(site)site.disabled=true;sync();
    try{
      await apply(state);
      if(variants.length && key==='siteBuildings')setVariantURL(variant);
      try{localStorage.setItem(storageKey,JSON.stringify(state));}catch{}
    }catch(error){
      state=previous;sync();renderer.onError(error.message);
    }finally{
      panel.disabled=false;if(site)site.disabled=!hasSite;sync();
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
