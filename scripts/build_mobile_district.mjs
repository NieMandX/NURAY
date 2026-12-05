// Build from a verified version-2 district release. Run with Node and a Python
// environment containing NumPy, SciPy and Pillow (NURAY_PYTHON or python3).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {MeshoptSimplifier as opt} from '../moscow-fidelity/web-preview/vegetation-study/vendor/meshoptimizer/meshopt_simplifier.js';

const [release,output]=process.argv.slice(2);
if(!release||!output)throw Error('Usage: node scripts/build_mobile_district.mjs RELEASE OUTPUT');
const json=name=>JSON.parse(fs.readFileSync(path.join(release,name)));
const catalog=json('tileset.json'),pack=json('mesh-pack.json'),checks=json('validation.json');
if(!checks.passed||pack.version!==2)throw Error('Expected a verified district release');
const hash=b=>createHash('sha256').update(b).digest('hex');
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'nuray-mobile-'));
const folder=path.join(stage,'canonical/full'),python=process.env.NURAY_PYTHON||'python3';
const exporter=fileURLToPath(new URL('../moscow-fidelity/prototype/tiling/export_merged_glb.py',import.meta.url));
const identity=[1,0,0,0,0,1,0,0,0,0,1,0],groups=new Map();
const chunks=[],instances=[],shared=new Map(),covered=new Set();
let triangleCount=0;
await opt.ready;

function simplify(chunk,bytes,tile){
  const vertices=new Float32Array(bytes.buffer,bytes.byteOffset,chunk.vertexCount*8);
  const words=new Uint32Array(vertices.buffer,vertices.byteOffset,vertices.length);
  const indices=new Uint32Array(bytes.buffer,bytes.byteOffset+chunk.vertexBytes,chunk.triangles*3);
  const byMaterial=new Map();
  for(let i=0;i<indices.length;i+=3){
    const material=words[indices[i]*8+6];
    if(material!==words[indices[i+1]*8+6]||material!==words[indices[i+2]*8+6])throw Error('Inconsistent face material');
    if(!byMaterial.has(material))byMaterial.set(material,[]);
    byMaterial.get(material).push(indices[i],indices[i+1],indices[i+2]);
  }
  const lock=new Uint8Array(chunk.vertexCount);
  if(tile){
    for(let i=0;i<lock.length;i++){
      const x=vertices[i*8],z=vertices[i*8+2];
      if([0,2].some(a=>Math.min(Math.abs((a===0?x:z)-tile.bounds.min[a]),Math.abs((a===0?x:z)-tile.bounds.max[a]))<0.015))lock[i]=1;
    }
  }
  const reduced=[];
  for(const [material,faces] of byMaterial){
    // Work in this material's local vertex domain. In sloppy mode the grid
    // representative can otherwise belong to an unused, different material.
    const textured=!!catalog.materials[material&0x7fffffff].texture;
    const originals=[],keys=new Map(),locals=new Map(),src=new Uint32Array(faces.length);
    for(let i=0;i<faces.length;i++){
      const n=faces[i];
      if(!locals.has(n)){
        const j=n*8,normal=words[j+3];
        const key=[...vertices.subarray(j,j+3)].map(v=>Math.round(v*1000));
        key.push((normal&65535)>>>8,(normal>>>24),Math.round(vertices[j+7]*32));
        if(textured)key.push(Math.round(vertices[j+4]*512),Math.round(vertices[j+5]*512));
        const k=key.join(',');
        if(!keys.has(k)){keys.set(k,originals.length);originals.push(n);}
        locals.set(n,keys.get(k));
      }
      src[i]=locals.get(n);
    }
    const positions=new Float32Array(originals.length*3),locked=new Uint8Array(originals.length);
    originals.forEach((v,i)=>{positions.set(vertices.subarray(v*8,v*8+3),i*3);locked[i]=lock[v];});
    let dst;
    if(chunk.instanced||chunk.name==='street-fences'){
      const fraction=chunk.name==='street-fences'?.035:chunk.category==='vegetation'?.085:.3;
      const limit=Math.min(src.length,Math.max(3,3*Math.round(src.length/3*fraction)));
      [dst]=opt.simplifySloppy(src,positions,3,null,limit,chunk.instanced?.45:.045);
      // A tiny independent material island may collapse in sloppy mode.
      if(!dst.length)[dst]=opt.simplify(src,positions,3,limit,.04,['Permissive']);
    }else{
      const landmark=chunk.category==='landmark',building=chunk.category==='building';
      const ratio=landmark?.80:building?.36:.18,error=landmark?.055:building?.28:.30;
      const target=3*Math.max(1,Math.floor(src.length/3*ratio));
      [dst]=opt.simplifyWithAttributes(src,positions,3,new Float32Array(0),0,[],locked,target,error,['Permissive','ErrorAbsolute']);
    }
    for(const i of dst.length?dst:src)reduced.push(originals[i]);
  }
  const ix=Uint32Array.from(reduced),[remap,count]=opt.compactMesh(ix);
  const out=Buffer.alloc(count*32);
  for(let i=0;i<remap.length;i++)if(remap[i]!==0xffffffff)bytes.copy(out,remap[i]*32,i*32,i*32+32);
  // Millimetre vertical precision preserves the small offsets between road
  // paint and pavement. Centimetres in plan suffice for the city overview.
  const f=new Float32Array(out.buffer,out.byteOffset,count*8),w=new Uint32Array(f.buffer,f.byteOffset,f.length);
  const snorm=new Int16Array(f.buffer,f.byteOffset,f.length*2);
  for(let n=0;n<count;n++){
    const j=n*8,m=catalog.materials[w[j+6]&0x7fffffff];
    for(let axis=0;axis<3;axis++){
      const units=chunk.instanced||axis===1?1000:100;
      f[j+axis]=Math.round(f[j+axis]*units)/units;
    }
    for(const i of [j*2+6,j*2+7])snorm[i]=Math.max(-32767,Math.min(32767,Math.round(snorm[i]/32)*32));
    for(const i of [j+4,j+5])f[i]=m.texture?Math.round(f[i]*512)/512:0;
    f[j+7]=Math.round(f[j+7]*256)/256;
  }
  return {vertices:out,indices:ix};
}

function writeChunk(name,items,instanced=false,category=''){
  const id=chunks.length,file=id+'.bin.gz',v=Buffer.concat(items.map(i=>i.vertices));
  const indices=new Uint32Array(items.reduce((n,i)=>n+i.indices.length,0));
  let base=0,offset=0;
  for(const part of items){
    for(const index of part.indices)indices[offset++]=index+base;
    base+=part.vertices.length/32;
  }
  fs.writeFileSync(path.join(folder,file),gzipSync(Buffer.concat([v,Buffer.from(indices.buffer)]),{level:1}));
  chunks.push({id,name,file,instanced,vertexBytes:v.length,vertexTint:category==='vegetation'});
  triangleCount+=indices.length/3;
  if(!instanced)instances.push({mesh:id,matrix:identity});
  return id;
}

try{
  fs.mkdirSync(folder,{recursive:true});fs.mkdirSync(output,{recursive:true});
  const tiles=new Map(catalog.tiles.map(t=>[t.id,t]));
  const descriptors=pack.parts.map(p=>fs.openSync(path.join(release,p.url),'r'));
  try{
    for(const c of catalog.chunks){
      // These submerged/back faces are hidden by the road foundation.
      if(c.category==='curb_bottom'||c.category==='curb_back')continue;
      const [part,pos,size]=pack.entries[c.file],zip=Buffer.alloc(size);
      if(fs.readSync(descriptors[part],zip,0,size,pos)!==size)throw Error('Short read: '+c.file);
      const raw=gunzipSync(zip);
      if(hash(raw)!==c.sha256)throw Error('Source hash mismatch: '+c.file);
      const tile=tiles.get(c.tileId),partMesh=simplify(c,raw,tile);
      if(!partMesh.indices.length)throw Error('Empty mesh: '+c.id);
      if(c.instanced){shared.set(c.id,writeChunk(c.name,[partMesh],true,c.category));continue;}
      covered.add(c.tileId);
      const region=Math.floor(tile.east/3)+'-'+Math.floor(tile.north/3);
      const layer=c.name==='street-fences'?'street-fences':'city';
      const key=layer+'@'+region;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(partMesh);
    }
  }finally{descriptors.forEach(fd=>fs.closeSync(fd));}
  if(covered.size!==tiles.size)throw Error('Incomplete geographic coverage');
  for(const [key,items] of groups)writeChunk(key,items);
  for(const tile of tiles.values())for(const item of tile.instances){
    if(!shared.has(item.mesh))throw Error('Missing template: '+item.mesh);
    instances.push({mesh:shared.get(item.mesh),matrix:item.matrix});
  }
  const counts=new Map();
  for(const row of instances)counts.set(row.mesh,(counts.get(row.mesh)||0)+1);
  let expanded=0;
  for(const c of chunks){
    const bytes=gunzipSync(fs.readFileSync(path.join(folder,c.file))).length;
    expanded+=(bytes-c.vertexBytes)/12*counts.get(c.id);
  }
  const textures=[...new Set(catalog.materials.map(m=>m.texture).filter(Boolean).map(s=>path.basename(s)))];
  execFileSync(python,['-c',`import sys
from pathlib import Path
from PIL import Image
for name in sys.argv[3:]:
 with Image.open(Path(sys.argv[1])/name) as im:
  im.thumbnail((256,256),Image.Resampling.LANCZOS)
  im.save(Path(sys.argv[2])/name)`,path.join(release,'textures'),folder,...textures]);
  const scene={chunks,instances,materials:catalog.materials,textures,stats:{uniqueTriangles:triangleCount,expandedTriangles:expanded}};
  fs.writeFileSync(path.join(folder,'scene.json'),JSON.stringify(scene));
  fs.copyFileSync(path.join(release,'tileset.json'),path.join(stage,'tileset.json'));
  fs.copyFileSync(path.join(release,'validation.json'),path.join(stage,'validation.json'));
  const field=json('surface-effects.json');
  for(const name of ['surface-effects.json',field.file])fs.copyFileSync(path.join(release,name),path.join(stage,name));
  execFileSync(python,[exporter,'--source',stage,'--output',output,'--skip-trace','--keep-static-groups','--embed-surface-field'],{stdio:'inherit'});
  const model=fs.readFileSync(path.join(output,'model.glb')),gz=gzipSync(model,{level:9});
  const name='mobile-'+hash(gz).slice(0,16)+'.glb.gz';
  fs.writeFileSync(path.join(output,name),gz);
  const spec={url:'merged/'+name,encoding:'gzip',bytes:gz.length,sha256:hash(gz),decodedBytes:model.length};
  fs.writeFileSync(path.join(output,'mobile-delivery.json'),JSON.stringify(spec,null,2));
  console.log('Mobile release',JSON.stringify({spec,tiles:covered.size,unique:triangleCount,expanded}));
}finally{fs.rmSync(stage,{recursive:true,force:true});}
