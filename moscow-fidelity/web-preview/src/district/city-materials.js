import {groundMaterialRole} from './ground-surfaces.js?v=land-use-1';
import {isRoad} from './surface-effects.js?v=moscow-defaults-1';
import {isFacade,facadePixels} from './facade-relief.js?v=moscow-defaults-1';
import {cityBase} from './city-config.js?v=moscow-defaults-1';
import {mapConcurrent} from './asset-fetch.js?v=asset-delivery-1';
// Older city GLBs carry this atlas under its original landmark material name.
export const cityMaterialKind = m => m.name === 'Ельцин Центр · Яндекс Карты' ? 13 : m.kind;

// Keep the transfer, body read and decode inside one retry boundary. A cached
// error during deployment must not prevent the rest of the city from opening.
export async function readTexture(owner,url,resize={},fetcher=fetch){
  const remote=/^https?:$/.test(url.protocol);
  // The mobile mirror transport already has its own three-attempt policy.
  const attempts=remote&&!owner.mobileAssetFetch?3:1;
  let failure;
  for(let attempt=0;attempt<attempts;attempt++){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),20000);
    try{
      const options={signal:controller.signal};
      if(attempt)options.cache='reload';
      const response=await (owner.mobileAssetFetch??fetcher)(url,options);
      if(owner.streamStats&&remote)owner.streamStats.requests++;
      if(!response.ok){
        failure=new Error('HTTP '+response.status);
        await response.body?.cancel();
        if([400,401,403,410].includes(response.status))break;
      }else{
        const blob=await response.blob();
        if(owner.streamStats&&remote)owner.streamStats.downloadBytes+=blob.size;
        if(!blob.size)throw Error('Пустой ответ');
        return await createImageBitmap(blob,{...resize,premultiplyAlpha:'none',colorSpaceConversion:'none'});
      }
    }catch(error){failure=error;}
    finally{clearTimeout(timer);}
    if(attempt+1<attempts)await new Promise(resolve=>setTimeout(resolve,300*2**attempt));
  }
  // A missing colour map can use the base colour. Keep embedded model
  // corruption fatal so a broken GLB never passes as a valid scene.
  if(!remote)throw failure;
  console.warn('Не загрузилась текстура',url.pathname,failure.message);
  owner.missingTextures??=new Set();
  owner.missingTextures.add(url.pathname.split('/').pop());
  return null;
}

export async function loadCityMaterials(owner,scene,assetBase=cityBase){
  const d=owner.device,count=scene.materials.length,size=512,levels=10;
  if(count>d.limits.maxTextureArrayLayers)throw new Error('Недостаточно слоёв текстур для материалов сцены.');
  owner.changing=true;await d.queue.onSubmittedWorkDone();
  owner.materialBuffer?.destroy();owner.textures?.forEach(t=>t.destroy());
  const data=new Float32Array(count*12);
  scene.materials.forEach((m,i)=>data.set([...m.color,m.roughness,m.metallic,m.ior,cityMaterialKind(m),m.alphaCutoff,1,1,isFacade(m)?1:groundMaterialRole(m),isRoad(m)?1:0],i*12));
  owner.materialBuffer=d.createBuffer({size:data.byteLength,usage:GPUBufferUsage.STORAGE,mappedAtCreation:true});
  new Float32Array(owner.materialBuffer.getMappedRange()).set(data);owner.materialBuffer.unmap();
  owner.textures=[d.createTexture({size:[size,size,count],mipLevelCount:levels,format:'rgba8unorm',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING}),
    d.createTexture({size:[8,512,count],mipLevelCount:10,format:'rgba8unorm',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING}),
    d.createTexture({size:[1,1,count],format:'rgba8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING})];
  const source=d.createTexture({size:[size,size,count],format:'rgba8unorm-srgb',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT});
  try{
    const white=new Uint8Array(size*size*4).fill(255),images=new Map();
    for(let i=0;i<count;i++){
      const m=scene.materials[i];
      if(isFacade(m)){d.queue.writeTexture({texture:source,origin:[0,0,i]},facadePixels(size,size),{bytesPerRow:size*4},[size,size]);}
      else if(m.texture){
        if(!images.has(m.texture))images.set(m.texture,[]);images.get(m.texture).push(i);
      }else d.queue.writeTexture({texture:source,origin:[0,0,i]},white,{bytesPerRow:size*4},[size,size]);
      const normal=isFacade(m)?facadePixels(8,512,true):new Uint8Array(8*512*4);if(!isFacade(m))for(let j=0;j<normal.length;j+=4)normal.set([128,128,255,255],j);
      d.queue.writeTexture({texture:owner.textures[1],origin:[0,0,i]},normal,{bytesPerRow:32},[8,512]);
      d.queue.writeTexture({texture:owner.textures[2],origin:[0,0,i]},Uint8Array.of(255,Math.round(m.roughness*255),Math.round(m.metallic*255),255),{},[1,1]);
    }
    let loaded=0;
    if(owner.streamStats){owner.phase='Загружаем материалы';owner.progress=0;owner.publish(true);}
    await mapConcurrent([...images],async([texture,layers])=>{
      const image=await readTexture(owner,new URL(texture,assetBase),{resizeWidth:size,resizeHeight:size});
      try{
        for(const i of layers){
          if(image)d.queue.copyExternalImageToTexture({source:image},{texture:source,origin:[0,0,i],premultipliedAlpha:false},[size,size]);
          // Leave masked cards transparent instead of displaying solid quads.
          else if(!scene.materials[i].alphaCutoff)d.queue.writeTexture({texture:source,origin:[0,0,i]},white,{bytesPerRow:size*4},[size,size]);
        }
      }finally{image?.close();}
      if(owner.streamStats){owner.progress=++loaded/images.size;owner.publish();}
    });
    const r=await fetch(new URL('./city-textures.wgsl',import.meta.url));const module=d.createShaderModule({code:await r.text()});
    const errors=(await module.getCompilationInfo()).messages.filter(m=>m.type==='error');if(errors.length)throw new Error(errors.map(e=>e.message).join('\n'));
    const pipeline=await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}}),encoder=d.createCommandEncoder();
    for(let mip=0;mip<levels;mip++){
      const from=mip===0?source:owner.textures[0];
      const bind=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:from.createView({dimension:'2d-array',baseMipLevel:Math.max(0,mip-1),mipLevelCount:1})},
        {binding:1,resource:owner.textures[0].createView({dimension:'2d-array',baseMipLevel:mip,mipLevelCount:1})}]});
      const p=encoder.beginComputePass();p.setPipeline(pipeline);p.setBindGroup(0,bind);p.dispatchWorkgroups(Math.ceil((size>>mip)/8),Math.ceil((size>>mip)/8),count);p.end();
    }
    for(let mip=1;mip<levels;mip++){
      const bind=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:owner.textures[1].createView({dimension:'2d-array',baseMipLevel:mip-1,mipLevelCount:1})},{binding:1,resource:owner.textures[1].createView({dimension:'2d-array',baseMipLevel:mip,mipLevelCount:1})}]});
      const p=encoder.beginComputePass();p.setPipeline(pipeline);p.setBindGroup(0,bind);p.dispatchWorkgroups(1,Math.ceil((512>>mip)/8),count);p.end();
    }
    d.queue.submit([encoder.finish()]);await d.queue.onSubmittedWorkDone();
  }finally{source.destroy();}
  owner.state.materials=count;owner.stats.textureBytes=(size*size*4*(4/3)+8*512*4*(4/3)+4)*count+data.byteLength;
  owner.bindRaster();owner.tracer.bind();owner.changing=false;
}
