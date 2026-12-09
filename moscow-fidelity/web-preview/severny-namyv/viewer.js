const $ = id => document.getElementById(id);
const canvas = $("scene"), film = $("film");
let pc, app, cam, config, tour, assetBase, active, controller;
let generation = 0, queue = Promise.resolve(), mode = "3d", model = "trained", quality = "full";
let automaticQuality = true;
let camera = null, playhead = 0, playing = false, previousTime = 0, refreshedUntil = 0;
const points = new Map(), worldUp = [0, 0, 1];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const add = (a,b) => a.map((v,i)=>v+b[i]), sub = (a,b) => a.map((v,i)=>v-b[i]);
const mul = (a,k) => a.map(v=>v*k), length = a => Math.hypot(...a);
const unit = a => mul(a, 1/length(a)), cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const local = ["localhost","127.0.0.1","[::1]"].includes(location.hostname) && new URLSearchParams(location.search).get("local")==="1";
const assetUrl = filename => new URL(filename,assetBase).href;
async function json(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`HTTP ${response.status} · ${url}`);
  return response.json();
}

function message(text, {progress=false, fallback=false}={}) {
  $("overlay").hidden=!text;
  $("load-text").textContent=text || "";
  $("progress").hidden=!progress; $("progress").removeAttribute("value");
  $("fallback").hidden=!fallback;
}
function redraw(seconds=.3) {
  refreshedUntil=Math.max(refreshedUntil,performance.now()+seconds*1000);
  if(app) app.renderNextFrame=true;
}
function applyCamera() {
  if(!cam || !camera) return;
  const {eye,fw,up,hfov}=camera;
  cam.setPosition(...eye);
  cam.lookAt(new pc.Vec3(...add(eye,fw)),new pc.Vec3(...up));
  const aspect=canvas.clientWidth/Math.max(1,canvas.clientHeight);
  cam.camera.fov=2*Math.atan(Math.tan(hfov*Math.PI/360)*Math.max(1,aspect/(4/3)))*180/Math.PI;
  redraw();
}
function setTour(t) {
  if(!tour) return;
  playhead=clamp(t,0,tour.frames.length-1);
  const i=Math.floor(playhead), f=playhead-i, a=tour.frames[i], b=tour.frames[Math.min(i+1,tour.frames.length-1)];
  const row=a.map((v,k)=>v+(b[k]-v)*f);
  const eye=row.slice(0,3), fw=unit(row.slice(3,6)), up=unit(row.slice(6,9));
  const range=Math.abs((22-eye[2])/fw[2]);
  camera={eye,fw,up,hfov:row[9],pivot:add(eye,mul(fw,range))};
  $("time").value=String(Math.round(playhead));
  $("timestamp").textContent="0:"+String(Math.floor(playhead/tour.fps)).padStart(2,"0");
  applyCamera();
}
function setPlaying(value) {
  playing=value; previousTime=performance.now();
  $("play").textContent=playing?"Ⅱ":"▶";
  $("play").setAttribute("aria-label",playing?"Приостановить облёт":"Воспроизвести облёт");
  $("play").title=$("play").getAttribute("aria-label");
}
function referencePose() {
  setPlaying(false); setTour(0); canvas.focus({preventScroll:true});
}
function focusArch() {
  setPlaying(false);
  // Held-out 3ds Max camera in the parcel's local, Z-up coordinate system.
  const eye = [-698.951425, -195.862576, 181.360088];
  const pivot = [-420.121384, -205.599536, 41.360088];
  const fw = unit(sub(pivot, eye));
  camera = {eye, pivot, fw, up: unit(cross(unit(cross(fw, worldUp)), fw)), hfov: 34};
  applyCamera();
  canvas.focus({preventScroll: true});
}

function navigate(dx,dy,zoom=1,pan=false) {
  if(!camera || mode!=="3d") return;
  setPlaying(false);
  let {eye,pivot,fw,hfov}=camera;
  const back=sub(eye,pivot), distance=length(back);
  const yaw=Math.atan2(back[0],back[1]), pitch=Math.asin(clamp(back[2]/distance,-1,1));
  if(pan) {
    const right=unit(cross(fw,worldUp)), along=unit(cross(worldUp,right));
    const metres=2*distance*Math.tan(hfov*Math.PI/360)/Math.max(canvas.clientWidth,1);
    const delta=add(mul(right,-dx*metres),mul(along,dy*metres));
    eye=add(eye,delta);pivot=add(pivot,delta);
  } else {
    const heading=yaw-dx*.006, angle=clamp(pitch+dy*.005,6*Math.PI/180,87*Math.PI/180);
    const radius=clamp(distance*zoom,50,6800);
    eye=add(pivot,mul([Math.sin(heading)*Math.cos(angle),Math.cos(heading)*Math.cos(angle),Math.sin(angle)],radius));
  }
  fw=unit(sub(pivot,eye));
  camera={eye,pivot,fw,up:unit(cross(unit(cross(fw,worldUp)),fw)),hfov};
  applyCamera();
}

function release(item) {
  if(!item) return;
  if(item.entity) item.entity.destroy();
  if(item.asset) { item.asset.unload(); app.assets.remove(item.asset); }
  redraw();
}
async function init3D() {
  if(app) return;
  pc=await import("./vendor/playcanvas-2.24.3.min.mjs");
  app=new pc.Application(canvas,{graphicsDeviceOptions:{antialias:false, alpha:false, powerPreference:"high-performance"}});
  app.autoRender=false;
  app.graphicsDevice.maxPixelRatio=Math.min(devicePixelRatio||1,1.5);
  app.setCanvasFillMode(pc.FILLMODE_NONE);
  cam=new pc.Entity("Общая камера");
  cam.addComponent("camera",{clearColor:new pc.Color(33/255,39/255,46/255),nearClip:.1,farClip:18000,horizontalFov:true});
  app.root.addChild(cam);
  const resize=()=>{if(mode!=="3d")return;app.graphicsDevice.resizeCanvas(canvas.clientWidth||1,canvas.clientHeight||1);applyCamera();};
  new ResizeObserver(resize).observe($("tools").parentElement);
  app.on("update",()=>{
    const now=performance.now();
    if(playing && mode==="3d") {
      setTour(playhead+Math.min(now-previousTime,120)*tour.fps/1000);
      if(playhead>=tour.frames.length-1)setPlaying(false);
    }
    previousTime=now;
    if(mode==="3d" && now<refreshedUntil) app.renderNextFrame=true;
  });
  app.start();resize();
}

function assetSelection(){
  const name=config.models[model][quality];
  return {name,url:assetUrl(name)};
}
function updateButtons() {
  document.querySelectorAll("[data-model]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.model===model)));
  $("mode-3d").setAttribute("aria-pressed",String(mode==="3d"));
  $("mode-film").setAttribute("aria-pressed",String(mode==="film"));
  $("settings").hidden=mode!=="3d"; $("film-note").hidden=mode!=="film";
  $("tools").hidden=mode!=="3d"; canvas.hidden=mode!=="3d";film.hidden=mode!=="film";
  if(config) $("model-file").href=assetSelection().url;
}
async function loadModel(ticket,signal) {
  const current=()=>tierCurrent(ticket,signal);
  if(!current())return;
  let fresh;
  try {
    await init3D();
    if(!current())return;
    app.graphicsDevice.resizeCanvas(canvas.clientWidth||1,canvas.clientHeight||1);
    applyCamera();
    if(quality==="full" && config.models[model].fullCount>=10000000 && ((navigator.deviceMemory && navigator.deviceMemory<=4) || app.graphicsDevice.maxTextureSize<4096)) {
      if (!automaticQuality) throw Error("Для полной версии этой модели недостаточно памяти устройства. Выберите облегчённую модель или видео.");
      quality = "preview";
      $("quality").value = quality;
      updateButtons();
    }
    const {name,url}=assetSelection();
    const response=await fetch(url,{signal,mode:"cors",credentials:"omit"});
    if(!response.ok)throw Error(`Не удалось получить модель (HTTP ${response.status}).`);
    if(!current()){await response.body?.cancel();return;}
    const asset=new pc.Asset(name,"gsplat",{url,filename:name,contents:response},{decompress:false});
    fresh={asset,entity:null};
    app.assets.add(asset);
    let lastProgress=0;
    asset.on("progress",(bytes,total)=>{
      if(!current())return;
      const now=performance.now();
      if(now-lastProgress<180 && bytes!==total)return;
      lastProgress=now;
      $("load-text").textContent=`Загрузка · ${(bytes/1048576).toFixed(1)} МБ`;
      if(total>0){$("progress").max=total;$("progress").value=bytes;}
    });
    await new Promise((resolve,reject)=>{
      asset.once("load",resolve);asset.once("error",err=>reject(new Error(String(err))));
      app.assets.load(asset);
    });
    if(!current())return;
    const count=asset.resource?.numSplats || asset.resource?.gsplatData?.numSplats;
    if(!count)throw Error("В загруженном файле не найдены гауссианы.");
    fresh.entity=new pc.Entity(config.models[model].name);
    // Both models use the same local coordinates as the camera trajectory.
    fresh.entity.addComponent("gsplat",{asset,unified:false});
    app.root.addChild(fresh.entity);
    // At an aerial scale most water and facade splats project below two pixels.
    // Preserve them for both models instead of accepting the engine's default cull.
    fresh.entity.gsplat.instance.material.setParameter("minPixelSize",0);
    fresh.entity.gsplat.instance.sorter?.on("updated",()=>redraw(.14));
    active=fresh;fresh=null;redraw(3);message("");
    const formatCount = value => new Intl.NumberFormat("ru").format(value);
    const fullCount = config.models[model].fullCount;
    $("model-info").textContent = quality==="preview" && fullCount
      ? `${formatCount(count)} из ${formatCount(fullCount)} гауссиан`
      : `${formatCount(count)} гауссиан`;
    canvas.dataset.state="ready";canvas.dataset.model=model;canvas.dataset.quality=quality;
    canvas.dispatchEvent(new CustomEvent("splatready",{detail:{model,quality,count}}));
  } catch(error) {
    if(current()) {
      $("model-info").textContent="Модель не загружена.";canvas.dataset.state="error";
      const text=app ? error.message : "Устройству не удалось запустить 3D-графику. Можно открыть синхронное видео.";
      message(text,{fallback:true});
    }
  } finally {release(fresh);}
}
function tierCurrent(ticket,signal){return ticket===generation && !signal.aborted && mode==="3d";}
function selectFilm() {
  const arch = $("film-choice").value === "arch";
  const url = assetUrl(arch ? config.archVideo : config.video);
  $("film-caption").textContent = arch
    ? "Слева на дом выделено 94 811 гауссиан, справа — 750 000. Обе модели содержат по 10 млн гауссиан."
    : "Архивный облёт участка. Слева — собственная сборка, справа — первая версия Nerfstudio на 10 млн гауссиан.";
  if (film.src !== url) {
    film.src = url;
    film.load();
  }
}
function changeView() {
  setPlaying(false);const ticket=++generation;
  controller?.abort();controller=new AbortController();
  const signal=controller.signal;
  release(active);active=null;delete canvas.dataset.model;delete canvas.dataset.quality;updateButtons();
  if(mode==="film"){
    message("");canvas.dataset.state="video";
    selectFilm();
    return;
  }
  film.pause();canvas.dataset.state="loading";
  $("model-info").textContent="Загружается…";message("Загрузка модели…",{progress:true});
  queue=queue.catch(()=>{}).then(()=>loadModel(ticket,signal));
}
function changeMode(value) { if(!config || mode===value)return; mode=value;changeView(); }
$("mode-3d").onclick=()=>changeMode("3d");$("mode-film").onclick=$("fallback").onclick=()=>changeMode("film");
document.querySelectorAll("[data-model]").forEach(b=>b.onclick=()=>{
  if(!config || (model===b.dataset.model && canvas.dataset.state!=="error"))return;
  model=b.dataset.model;changeView();
});
$("quality").onchange=e=>{automaticQuality=false;quality=e.target.value;if(config)changeView();};
$("focus-arch").onclick=focusArch;
$("film-choice").onchange=selectFilm;
$("reset").onclick=referencePose;$("zoom-in").onclick=()=>navigate(0,0,.8);$("zoom-out").onclick=()=>navigate(0,0,1.25);
$("play").onclick=()=>{if(!tour)return;if(!playing && playhead>=tour.frames.length-1)setTour(0);setPlaying(!playing);};
$("time").oninput=e=>{setPlaying(false);setTour(Number(e.target.value));};
film.addEventListener("error",()=>{if(mode==="film")message("Видео не удалось загрузить. Проверьте соединение или откройте 3D-модель.");});
canvas.addEventListener("webglcontextlost",e=>{e.preventDefault();setPlaying(false);message("Видеопамять устройства занята. Для продолжения доступно видео.",{fallback:true});});
canvas.addEventListener("contextmenu",e=>e.preventDefault());
canvas.addEventListener("wheel",e=>{if(!camera)return;e.preventDefault();navigate(0,0,Math.exp(clamp(e.deltaY*(e.deltaMode===1?16:1),-400,400)*.0015));},{passive:false});
canvas.addEventListener("pointerdown",e=>{canvas.focus({preventScroll:true});canvas.setPointerCapture(e.pointerId);points.set(e.pointerId,[e.clientX,e.clientY]);});
canvas.addEventListener("pointermove",e=>{
  if(!points.has(e.pointerId))return;const before=[...points.values()];
  const old=points.get(e.pointerId), p=[e.clientX,e.clientY];points.set(e.pointerId,p);
  if(points.size===1){navigate(p[0]-old[0],p[1]-old[1],1,e.shiftKey || (e.buttons&6)!==0);return;}
  if(points.size===2){
    const after=[...points.values()], span=pair=>length(sub(pair[1],pair[0]));
    const a=mul(add(...before),.5),b=mul(add(...after),.5);
    navigate(b[0]-a[0],b[1]-a[1],1,true);navigate(0,0,clamp(span(before)/Math.max(span(after),1),.7,1.4));
  }
});
for(const name of ["pointerup","pointercancel","lostpointercapture"])canvas.addEventListener(name,e=>points.delete(e.pointerId));
canvas.addEventListener("keydown",e=>{
  const keys={ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,-10],ArrowDown:[0,10],"+":[0,0,.8],"=":[0,0,.8],"-":[0,0,1.25]};
  if(e.key==="Home"){e.preventDefault();referencePose();}
  else if(keys[e.key]){e.preventDefault();navigate(...keys[e.key]);}
});
try {
  config=await json("./viewer.json?v=arch750-1");
  const requested = new URLSearchParams(location.search);
  if (requested.get("model") === "cpu") model = "cpu";
  const detail = requested.get("quality");
  if (detail === "preview" || detail === "full") {
    quality = detail;
    automaticQuality = false;
  }
  $("quality").value=quality;
  assetBase=new URL(local?config.localAssetBase:config.assetBase,location.href);
  tour=await json(config.trajectory);
  $("time").max=String(tour.frames.length-1);
  setTour(0);
  if (requested.get("view") === "arch") focusArch();
  changeView();
}catch(error){message("Не удалось загрузить конфигурацию просмотра. Обновите страницу.");}
