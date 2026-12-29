import {WaterHeights} from '../../../src/district/ocean/planar-math.js';

export function preview(r,onState,getRoads=()=>[]){
  let worker,busy=false,pending,version=0,base,own=[],timer,originalWater;
  const destroy=items=>items.forEach(c=>{c.vertex.destroy();c.index.destroy();});
  function refresh(){
    r.revision++;r.shadowDirty=true;r.gpu=null;r.waterFrameSignature=null;
    for(const ref of [r.reflection,r.groundReflection])if(ref)ref.key=null;
    r.updateCounts();r.publish(true);
  }
  function upload(rows){
    const draws=[],changed=new Map(),add=[],water=new WaterHeights();
    const identity=base.find(m=>m.name==='roadbed_flat'&&!m.instanced);
    if(!identity)throw Error('Верните исходный участок 3 × 3 км');
    function buffer(bytes,usage){
      const b=r.device.createBuffer({size:bytes.byteLength,usage:usage|GPUBufferUsage.COPY_DST});
      r.device.queue.writeBuffer(b,0,bytes);return b;
    }
    try{
      for(const row of rows){
        const src=base.find(m=>m.id===row.id);
        const mesh={...(src??{name:'project',id:row.id,instanceFirst:identity.instanceFirst,instanceCount:1}),
          bounds:row.bounds,vertexCount:row.vertices.byteLength/32,triangles:row.indices.byteLength/12,
          vertexBytes:row.vertices.byteLength,indexBytes:row.indices.byteLength};
        mesh.vertex=buffer(row.vertices,GPUBufferUsage.VERTEX);
        try{mesh.index=buffer(row.indices,GPUBufferUsage.INDEX);}catch(error){mesh.vertex.destroy();throw error;}
        draws.push(mesh);
        if(src)changed.set(row.id,mesh);else add.push(mesh);
        if(row.water)water.add(row.id,row.vertices,r.tileset.materials);
      }
    }catch(error){destroy(draws);throw error;}
    if(water.cells.size){
      for(const [k,v] of originalWater.cells)if(!water.cells.has(k))water.cells.set(k,v);
      water.version=r.waterHeights.version+1;r.waterHeights=water;
    }else r.waterHeights=originalWater;
    r.chunks=base.map(m=>changed.get(m.id)||m).concat(add);
    destroy(own);own=draws;refresh();
    return new Set([...changed.values()].map(m=>m.tileId)).size;
  }
  function restore(){
    version++;pending=null;clearTimeout(timer);worker?.terminate();worker=null;busy=false;
    if(base){
      if(r.state.engine==='raster'&&r.chunks!==base&&r.chunks.some(c=>own.includes(c))){
        r.chunks=base;r.waterHeights=originalWater;refresh();
      }else if(r.waterHeights!==originalWater)r.waterHeights=originalWater;
      destroy(own);own=[];base=null;
    }
  }
  function run(){
    if(!pending||busy||r.state.engine!=='raster')return;
    if(!r.ready){clearTimeout(timer);timer=setTimeout(run,120);return;}
    if(!worker){
      base=r.chunks;originalWater=r.waterHeights;
      worker=new Worker(new URL('./rebuild.worker.js',import.meta.url),{type:'module'});
      const catalog=base.filter(c=>!c.instanced&&r.assets.has(c.id)).map(({id,name,bounds})=>({id,name,bounds}));
      worker.postMessage({catalog,roads:getRoads()});
      worker.onerror=e=>{restore();onState('Ошибка расчёта · '+e.message,true);};
    }
    const token=version;
    busy=true;
    const owner=worker;
    worker.onmessage=async({data})=>{
      if(owner!==worker)return;
      if(data.load){
        // Use the viewer's cache, range reader and district geometry corrections.
        // Clone only the requested buffers. The renderer must keep its originals.
        try{
          await r.loadMeshes(data.load,(id,{vertices,indices})=>{
            if(owner===worker)owner.postMessage({source:{id,vertices,indices}});
          });
          if(owner===worker)owner.postMessage({done:true});
        }catch(e){
          if(owner===worker)owner.postMessage({done:true,error:e.message});
        }finally{if(r.rasterMeshes)r.trimCache(r.rasterMeshes);}
        return;
      }
      busy=false;
      if(token===version){
        try{
          if(data.error)throw Error(data.error);
          const tiles=upload(data.out);
          if(!tiles&&!data.out.length)onState('Покрытие не изменилось');
          else onState(tiles?'Перестроено тайлов · '+tiles:'Объект добавлен');
        }catch(e){onState(e.message,true);}
      }
      run();
    };
    worker.postMessage({edits:pending});pending=null;
  }
  return {restore,request(edits){
    if(!edits.length){restore();onState('Исходная геометрия');return;}
    pending=edits;version++;clearTimeout(timer);timer=setTimeout(run,65);
    onState('Перестраиваем…');
  }};
}
