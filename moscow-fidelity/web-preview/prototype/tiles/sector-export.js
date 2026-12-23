import {sceneInstances} from './tile-scene.js?v=moscow-defaults-1';
import {isFacade,facadePixels} from '../../src/district/facade-relief.js?v=moscow-defaults-1';

// Read the actual patched draw buffers. A batch never retains mapped GPU memory
// across a yield, and no permanent CPU copy is needed for normal browsing.
async function readBatch(renderer,ids,consume){
  const meshes=ids.map(id=>renderer.rasterMeshes.get(id));
  if(meshes.some(m=>!m))throw Error('Сектор изменился. Повторите после загрузки.');
  const gl=renderer.gl;
  if(gl){
    const previous=gl.getParameter(gl.COPY_READ_BUFFER_BINDING);
    function read(buffer,size){
      const data=new Uint8Array(size);
      gl.bindBuffer(gl.COPY_READ_BUFFER,buffer);
      gl.getBufferSubData(gl.COPY_READ_BUFFER,0,data);
      return data.buffer;
    }
    try{
      for(const m of meshes)consume(m.id,read(m.vertex,m.vertexBytes),read(m.index,m.indexBytes));
    }finally{gl.bindBuffer(gl.COPY_READ_BUFFER,previous);}
    return;
  }
  const device=renderer.device;
  const size=meshes.reduce((n,m)=>n+m.vertexBytes+m.indexBytes,0);
  const buffer=device.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  try{
    const commands=device.createCommandEncoder();
    let offset=0;
    for(const m of meshes){
      commands.copyBufferToBuffer(m.vertex,0,buffer,offset,m.vertexBytes);
      offset+=m.vertexBytes;
      commands.copyBufferToBuffer(m.index,0,buffer,offset,m.indexBytes);
      offset+=m.indexBytes;
    }
    device.queue.submit([commands.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const data=buffer.getMappedRange();
    offset=0;
    for(const m of meshes){
      const split=offset+m.vertexBytes;
      consume(m.id,data.slice(offset,split),data.slice(split,split+m.indexBytes));
      offset=split+m.indexBytes;
    }
  }finally{buffer.destroy();}
}

async function readMeshes(renderer,ids,writer,consume){
  if(renderer.state.engine!=='raster'){
    // Trace arenas also contain BVH nodes. Use the normal verified tile loader
    // with an independent cache and without modifying navigation or progress.
    const loader=Object.create(renderer);
    Object.assign(loader,{meshCache:new Map(renderer.meshCache),streamStats:{...renderer.streamStats},
      waterHeights:{add(){}},groundHeights:{add(){}},publish(){}});
    await loader.loadMeshes(ids,async(id,m)=>{
      consume(id,m.vertices,m.indices);
      loader.meshCache.delete(id);
      if(writer.flush)await writer.flush();
    });
    return;
  }
  let batch=[],bytes=0;
  for(const id of ids){
    const m=renderer.assets.get(id);
    batch.push(id);
    bytes+=m.vertexBytes+m.indexBytes;
    if(bytes>=16*1024*1024){
      await readBatch(renderer,batch,consume);
      if(writer.flush)await writer.flush();
      await new Promise(resolve=>setTimeout(resolve,0));
      batch=[];bytes=0;
    }
  }
  if(batch.length)await readBatch(renderer,batch,consume);
  if(writer.flush)await writer.flush();
}

// Keep only referenced vertices. Retired patches collapse old triangle indices,
// and negative tints hide geometry in the city shader.
function unpack(vertices,indices,materialCount,fbx){
  const v=new Float32Array(vertices),words=new Uint32Array(vertices);
  const oct=new Int16Array(vertices),tri=new Uint32Array(indices);
  const groups=new Map();
  for(let i=0;i<tri.length;i+=3){
    const a=tri[i],b=tri[i+1],c=tri[i+2];
    if(a===b||b===c||a===c||v[a*8+7]<0||v[b*8+7]<0||v[c*8+7]<0)continue;
    const face=words[a*8+6],kind=face&15;
    const mat=(face>>>31)?face&0x7fffffff:kind+11*((face>>>4)%Math.floor((materialCount+10-kind)/11));
    if(!(mat>=0&&mat<materialCount))throw Error('Неизвестный материал '+mat);
    if(!groups.has(mat))groups.set(mat,[]);
    groups.get(mat).push(a,b,c);
  }
  const map=new Uint32Array(v.length/8),parts=[];
  const Real=fbx?Float64Array:Float32Array;
  let base=0;
  for(const [material,faces] of groups){
    let n=0;
    for(const a of faces)if(!map[a])map[a]=++n;
    const position=new Real(n*3),normal=new Real(n*3),uv=new Real(n*2);
    const index=new Uint32Array(faces.length),min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    let tint,filled=0;
    for(let i=0;i<faces.length;i++){
      const a=faces[i],p=a*8,j=map[a]-1;
      index[i]=j+base;
      if(j<filled)continue;
      filled++;
      for(let k=0;k<3;k++){
        const value=v[p+k];
        position[3*j+k]=value;
        min[k]=Math.min(min[k],value);
        max[k]=Math.max(max[k],value);
      }
      let x=Math.max(-1,oct[2*p+6]/32767),y=Math.max(-1,oct[2*p+7]/32767);
      const z=1-Math.abs(x)-Math.abs(y),t=Math.max(0,-z);
      x+=x<0?t:-t;y+=y<0?t:-t;
      const length=Math.hypot(x,y,z);
      normal[3*j]=x/length;normal[3*j+1]=y/length;normal[3*j+2]=z/length;
      uv[2*j]=v[p+4];uv[2*j+1]=fbx?1-v[p+5]:v[p+5];
      if(!fbx&&v[p+7]>0&&v[p+7]<1){
        tint??=new Uint8Array(n*4).fill(255);
        tint.fill(Math.round(255*v[p+7]),4*j,4*j+3);
      }
    }
    for(const a of faces)map[a]=0;
    if(fbx)base+=n;
    parts.push({position,normal,uv,tint,index,min,max,material});
  }
  return parts;
}

async function loadImages(materials,base){
  const sources=new Map();
  for(const m of materials){
    if(!m.texture&&!isFacade(m))continue;
    const key=isFacade(m)?'facade':new URL(m.texture,base).href;
    if(!sources.has(key))sources.set(key,sources.size);
    m.image=sources.get(key);
  }
  const queue=[...sources],images=[];
  async function load(){
    while(queue.length){
      const [url,i]=queue.shift();
      let blob;
      if(url==='facade'){
        const canvas=new OffscreenCanvas(8,512);
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(facadePixels()),8,512),0,0);
        blob=await canvas.convertToBlob();
      }else{
        const response=await fetch(url);
        if(!response.ok)throw Error('Не удалось получить текстуру '+(i+1));
        blob=await response.blob();
      }
      const data=new Uint8Array(await blob.arrayBuffer());
      const jpeg=data[0]===255&&data[1]===216;
      if(!jpeg&&data[0]!==137)throw Error('Неподдерживаемая текстура '+(i+1));
      images[i]={name:'NURAY_'+i+(jpeg?'.jpg':'.png'),mimeType:jpeg?'image/jpeg':'image/png',data};
    }
  }
  await Promise.all(Array.from({length:4},load));
  return images;
}

export async function exportSector(renderer,format,status){
  const modes=new Map(renderer.tileModes),instances=new Map();
  for(const {mesh,matrix} of sceneInstances(renderer.tileset,modes)){
    if(!renderer.isChunkVisible(renderer.assets.get(mesh)))continue;
    if(!instances.has(mesh))instances.set(mesh,[]);
    instances.get(mesh).push(matrix);
  }
  const fbx=format==='fbx',writer=fbx?new (await import('./sector-fbx.js?v=oasis-1')).FbxWriter():new GlbWriter();
  const materials=[],slots=new Map();
  let done=0,objects=0;
  await readMeshes(renderer,[...instances.keys()],writer,(id,vertices,indices)=>{
    const parts=unpack(vertices,indices,renderer.tileset.materials.length,fbx);
    if(parts.length){
      for(const part of parts){
        if(!slots.has(part.material)){
          slots.set(part.material,materials.length);
          materials.push({...renderer.tileset.materials[part.material]});
        }
        part.material=slots.get(part.material);
      }
      const asset=renderer.assets.get(id);
      writer.mesh(String(asset.name||id),parts,instances.get(id));
      objects++;
    }
    if(++done%32===0)status('Геометрия · '+Math.round(100*done/instances.size)+'%');
  });
  if(!objects)throw Error('Нет видимой геометрии.');
  status('Упаковка материалов…');
  const images=await loadImages(materials,renderer.base);
  return {blob:writer.finish(materials,images),count:modes.size};
}

class GlbWriter{
  constructor(){
    this.doc={asset:{version:'2.0',generator:'NURAY'},scene:0,scenes:[{nodes:[]}],
      nodes:[],meshes:[],accessors:[],bufferViews:[],buffers:[{byteLength:0}]};
    this.blocks=[];
  }
  buffer(data,target){
    const b=this.doc.buffers[0],pad=(-data.byteLength)&3;
    const i=this.doc.bufferViews.push({buffer:0,byteOffset:b.byteLength,byteLength:data.byteLength,target})-1;
    this.blocks.push(data);
    if(pad)this.blocks.push(new Uint8Array(pad));
    b.byteLength+=data.byteLength+pad;
    return i;
  }
  accessor(data,size,min,max){
    const type=['','SCALAR','VEC2','VEC3','VEC4'][size];
    const normalized=data instanceof Uint8Array||undefined;
    return this.doc.accessors.push({bufferView:this.buffer(data,size===1?34963:34962),
      componentType:normalized?5121:size===1?5125:5126,count:data.length/size,type,min,max,normalized})-1;
  }
  mesh(name,parts,instances){
    const primitives=parts.map(p=>{
      const attributes={POSITION:this.accessor(p.position,3,p.min,p.max),
        NORMAL:this.accessor(p.normal,3),TEXCOORD_0:this.accessor(p.uv,2)};
      if(p.tint)attributes.COLOR_0=this.accessor(p.tint,4);
      return {attributes,indices:this.accessor(p.index,1),material:p.material};
    });
    const mesh=this.doc.meshes.push({name,primitives})-1;
    for(const m of instances){
      const matrix=[m[0],m[4],m[8],0,m[1],m[5],m[9],0,m[2],m[6],m[10],0,m[3],m[7],m[11],1];
      this.doc.scenes[0].nodes.push(this.doc.nodes.push({name,mesh,matrix})-1);
    }
  }
  finish(materials,images){
    if(images.length){
      this.doc.images=images.map(({data,name,mimeType})=>({name,mimeType,bufferView:this.buffer(data)}));
      this.doc.textures=images.map((_,source)=>({source}));
    }
    const clamp=n=>Math.min(1,Math.max(0,n));
    this.doc.materials=materials.map(m=>{
      const pbr={baseColorFactor:[...m.color.map(clamp),1],metallicFactor:clamp(m.metallic),roughnessFactor:clamp(m.roughness)};
      if(m.image!=null)pbr.baseColorTexture={index:m.image};
      const material={name:m.name,pbrMetallicRoughness:pbr,doubleSided:true};
      if(m.alphaCutoff>0)Object.assign(material,{alphaMode:'MASK',alphaCutoff:m.alphaCutoff});
      else if(m.opacity<1){pbr.baseColorFactor[3]=clamp(m.opacity);material.alphaMode='BLEND';}
      return material;
    });
    const json=new TextEncoder().encode(JSON.stringify(this.doc)),pad=(-json.length)&3;
    const bytes=this.doc.buffers[0].byteLength,total=28+json.length+pad+bytes;
    if(total>0xffffffff)throw Error('Для GLB выберите меньше секторов.');
    return new Blob([new Uint32Array([0x46546c67,2,total,json.length+pad,0x4e4f534a]),
      json,new Uint8Array(pad).fill(32),new Uint32Array([bytes,0x004e4942]),...this.blocks],{type:'model/gltf-binary'});
  }
}
