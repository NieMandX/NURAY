import {storageKey,decode} from './project.js';

const ec={name:'ECDSA',namedCurve:'P-256'};
export async function parseKey(text){
  const m=/^nuray1\.([a-z0-9]{16,32})\.([a-zA-Z0-9+/=]{120,300})$/.exec(text.trim());
  if(!m)throw Error('Выберите личный ключ Москва-Сити.');
  const bytes=Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('pkcs8',bytes,ec,false,['sign']);
  return {id:m[1],key};
}
// A non-exportable signing key stays on this device. No key in the URL or project JSON.
async function keyring(pair){
  const db=await new Promise((ok,fail)=>{
    const req=indexedDB.open('nuray-editor-keys',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('keys');
    req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error);
  });
  try{
    return await new Promise((ok,fail)=>{
      const tx=db.transaction('keys',pair===undefined?'readonly':'readwrite'),s=tx.objectStore('keys');
      const req=pair===undefined?s.get(storageKey):pair?s.put(pair,storageKey):s.delete(storageKey);
      tx.oncomplete=()=>ok(req.result);tx.onabort=()=>fail(tx.error);
    });
  }finally{db.close();}
}
export async function request(pair,revision,project,keepalive=false){
  const msg=JSON.stringify({id:pair.id,time:Date.now(),nonce:crypto.randomUUID(),revision,project});
  const data=new TextEncoder().encode(msg);
  if(data.length>3000000)throw Object.assign(Error('Лимит облака 3 МБ. Скачайте проект JSON.'),{status:413});
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.key,data);
  const body=btoa(String.fromCharCode(...new Uint8Array(sig)))+'\n'+msg;
  const res=await fetch('https://functions.yandexcloud.net/'+pair.id,{
    method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body,
    redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(16000),keepalive:keepalive&&data.length<62000,
  });
  if(!res.ok)throw Object.assign(Error('Облако недоступно'),{status:res.status});
  const doc=await res.json();
  if(!(doc.revision===null&&doc.project===null&&!project)&&!/^"[a-fA-F0-9-]{16,80}"$/.test(doc.revision))
    throw Error('Ошибка версии облака');
  return doc;
}

export function projectSync({city,notify,send=request,keys=keyring,store}){
  if(!store)try{store=localStorage;}catch{store={getItem:()=>null,setItem:()=>{throw Error();}};}
  let pair,doc,revision=null,dirty=false,blocked=false,busy=false,timer,local=true,retry=2000;
  let state='В браузере',message='';
  function report(label,detail=''){
    state=label;message=detail;
    notify({state,message,local,busy,blocked,paired:!!pair,dirty});
  }
  function cache(){
    try{
      store.setItem(storageKey,JSON.stringify({...doc,_sync:pair?{id:pair.id,revision,dirty}:undefined}));
      local=true;
    }catch{local=false;}
  }
  function backup(){
    if(doc?.edits.length)store.setItem(storageKey+':backup',JSON.stringify(doc));
  }
  function validate(d){
    if(!d)return null;
    const edits=decode(JSON.stringify(d),city);
    return {schema:d.schema,release:d.release,origin:d.origin,bounds:d.bounds,edits,view:d.view};
  }
  function conflict(){
    blocked=true;
    report('Есть две версии','В облаке другая версия. Ваша правка осталась здесь. Скачайте её или выберите, какую версию продолжить.');
  }
  function failure(e){
    if(e.status===409||e.status===412)return conflict();
    if(e.status===401||e.status===403)return report('Проверьте ключ','Ключ отклонён. Проверьте ключ и время на компьютере.');
    if(e.status===413)return report('Превышен лимит','Слишком много данных для облака. Скачайте проект JSON.');
    report('Нет связи с облаком','Проверьте соединение и повторите синхронизацию.');
    if(pair&&dirty&&!blocked){timer=setTimeout(flush,retry);retry=Math.min(60000,retry*2);}
  }
  async function flush(keepalive=false){
    if(!pair||!dirty||busy||blocked)return;
    clearTimeout(timer);
    const sent=doc;busy=true;report('Сохранение…');
    try{
      const response=await send(pair,revision,sent,keepalive);
      revision=response.revision;dirty=sent!==doc;busy=false;retry=2000;cache();
      if(dirty)return flush(keepalive);
      report('В облаке');
    }catch(e){busy=false;failure(e);}
  }
  function save(next){
    doc=next;dirty=!!pair;cache();
    if(!pair||blocked)return report(state,message);
    clearTimeout(timer);report('Сохранение…');timer=setTimeout(flush,650);
  }
  async function connect(candidate=pair,choice=''){
    if(busy||!candidate)return;
    clearTimeout(timer);busy=true;report('Подключение…');
    try{
      const remote=await send(candidate,null,null);
      const next=validate(remote.project);
      if(!next&&remote.revision!==null)throw Error('Нет проекта');
      const same=candidate.id===pair?.id;
      if(!same)await keys(candidate);
      pair=candidate;busy=false;
      const divergent=next&&JSON.stringify(doc?.edits??[])!==JSON.stringify(next.edits);
      // The service can be provisioned with an empty project before the first pairing.
      const seed=next&&!next.edits.length&&!next.view;
      if(!same&&seed&&doc?.edits.length)dirty=true;
      if(!choice&&((same&&dirty&&remote.revision!==revision)||(!same&&!seed&&doc?.edits.length&&divergent))){
        if(!same){revision=null;dirty=true;}
        if(next&&JSON.stringify(doc)===JSON.stringify(next)){dirty=false;}
        else{cache();conflict();return;}
      }
      if(choice==='cloud'&&!next)throw Error('Нет проекта');
      if(next&&(!dirty||choice==='cloud')){
        if(divergent)backup();
        doc=next;dirty=false;
      }
      blocked=false;revision=remote.revision;
      if(doc&&!next)dirty=true;
      if(doc)cache();
      if(dirty)await flush();else report('В облаке');
      return doc;
    }catch(e){busy=false;failure(e);}
  }
  async function start(){
    try{
      const raw=JSON.parse(store.getItem(storageKey)||'null');
      doc=validate(raw);
      pair=await keys();
      if(pair){
        const meta=raw?._sync;
        if(meta?.id===pair.id){revision=meta.revision;dirty=!!meta.dirty;}
        else if(doc?.edits.length)dirty=true;
        await connect();
      }else report('В браузере');
    }catch{report('Проверьте копию','Не удалось открыть локальную копию или ключ.');}
    return doc;
  }
  async function disconnect(){
    if(busy)return;
    await keys(null);clearTimeout(timer);pair=null;revision=null;dirty=blocked=false;
    if(doc)cache();report('В браузере');
  }
  return {start,save,flush,connect,disconnect,get paired(){return !!pair;},get busy(){return busy;},
    get backup(){try{return store.getItem(storageKey+':backup');}catch{return null;}}};
}
