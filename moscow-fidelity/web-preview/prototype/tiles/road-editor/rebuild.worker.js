import {network} from './junction.js';
import {isWater} from './shapes.js';
import {generate,generateJoint,applies,deform} from './geometry.js';
const cache=new Map();
let bytes=0;
function retain(key,block){
  cache.set(key,block);bytes+=block.vertices.byteLength+block.indices.byteLength;
  while(bytes>96*1048576){
    const first=cache.keys().next().value,b=cache.get(first);
    bytes-=b.vertices.byteLength+b.indices.byteLength;cache.delete(first);
  }
}
let catalog,roads,job;
function rebuild(edits){
  const {fields,joints}=network(edits,roads),out=[],transfer=[];
  let total=0;
  function collect(id,mesh,water=false){
    if(!mesh||!mesh.indices.byteLength)return;
    total+=mesh.vertices.byteLength+mesh.indices.byteLength;
    if(total>220*1048576)throw Error('Слишком большая область правки. Разделите её на варианты.');
    out.push({id,...mesh,water});transfer.push(mesh.vertices,mesh.indices);
  }
  for(const f of fields)if(f.s.type!=='edit'||f.s.lanes?.length)collect('draft/'+f.s.id,generate(f),isWater(f.s));
  joints.forEach((j,i)=>collect('junction/'+i,generateJoint(j)));
  fields.push(...joints);
  const pending=new Map();
  for(const c of catalog){
    const touching=fields.filter(f=>applies(f,c));
    if(!touching.length)continue;
    const run=block=>collect(c.id,deform(block,touching,c.name));
    if(cache.has(c.id))run(cache.get(c.id));
    else pending.set(c.id,run);
  }
  job={pending,out,transfer};
  if(pending.size)self.postMessage({load:[...pending.keys()]});
  else finish();
}
function finish(){
  if(job.error||job.pending.size)self.postMessage({error:job.error||'Загружены не все фрагменты дорог'});
  else self.postMessage({out:job.out},job.transfer);
  job=null;
}
self.onmessage=({data})=>{
  try{
    if(data.catalog){catalog=data.catalog;roads=data.roads;return;}
    if(data.edits){rebuild(data.edits);return;}
    if(data.done){
      if(data.error)job.error=data.error;
      finish();return;
    }
    if(data.source&&!job.error){
      const {id,vertices,indices}=data.source;
      const run=job.pending.get(id);
      if(!run)return;
      const block={vertices,indices};
      retain(id,block);run(block);job.pending.delete(id);
    }
  }catch(error){
    if(data.source)job.error=error.message;
    else{job=null;self.postMessage({error:error.message});}
  }
};
