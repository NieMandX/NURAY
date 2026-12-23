// Binary FBX 7.4. Use absolute offsets, uncompressed typed arrays, and 64-bit
// object IDs. Patch record headers in place without copying the whole sector.
const utf8=new TextEncoder();
const double=value=>({value});
const version=7400;
class Binary{
  constructor(){
    this.blocks=[];
    this.start=0;
    this.pos=0;
    this.reserve(27);
    this.bytes(utf8.encode('Kaydara FBX Binary  \0\x1a\0'));
    this.uint(version);
  }
  get offset(){return this.start+this.pos;}
  reserve(n){
    if(this.page&&this.pos+n<=this.page.length)return;
    if(this.pos)this.blocks.push(this.page.subarray(0,this.pos));
    this.start+=this.pos;
    this.pos=0;
    this.page=new Uint8Array(Math.max(1024*1024,n));
    this.view=new DataView(this.page.buffer);
  }
  bytes(data){
    if(data.length>=16384){
      if(this.pos)this.blocks.push(this.page.subarray(0,this.pos));
      this.blocks.push(data);
      this.start+=this.pos+data.length;
      this.page=this.page.subarray(this.pos);
      this.view=new DataView(this.page.buffer,this.page.byteOffset);
      this.pos=0;
      return;
    }
    this.reserve(data.length);
    this.page.set(data,this.pos);
    this.pos+=data.length;
  }
  uint(value){
    this.reserve(4);
    this.view.setUint32(this.pos,value,true);
    this.pos+=4;
  }
  property(p){
    this.reserve(13);
    const code=c=>{this.page[this.pos++]=c.charCodeAt(0);};
    if(typeof p==='string'){
      const data=utf8.encode(p);
      code('S');this.uint(data.length);this.bytes(data);
    }else if(typeof p==='bigint'){
      code('L');this.view.setBigInt64(this.pos,p,true);this.pos+=8;
    }else if(typeof p==='number'){
      code('I');this.uint(p);
    }else if(p instanceof Uint8Array){
      code('R');this.uint(p.length);this.bytes(p);
    }else if(p.packed){
      code(p.type);
      this.uint(p.count);this.uint(1);this.uint(p.packed.length);
      this.bytes(p.packed);
    }else if(Array.isArray(p)){
      // The material batches already occur in vertex order. Concatenate their
      // arrays directly into one FBX attribute, keeping the same control points.
      const total=p.reduce((n,a)=>n+a.length,0);
      code(p[0] instanceof Float64Array?'d':'i');
      this.uint(total);this.uint(0);this.uint(total*p[0].BYTES_PER_ELEMENT);
      for(const a of p)this.bytes(new Uint8Array(a.buffer,a.byteOffset,a.byteLength));
    }else{
      code('D');this.view.setFloat64(this.pos,p.value,true);this.pos+=8;
    }
  }
  node(tag,props=[],children){
    const name=utf8.encode(tag);
    this.reserve(13+name.length);
    const v=this.view,at=this.pos;
    this.pos+=13;
    v.setUint8(at+12,name.length);
    this.bytes(name);
    const begin=this.offset;
    for(const p of props)this.property(p);
    v.setUint32(at+4,props.length,true);
    v.setUint32(at+8,this.offset-begin,true);
    if(children){
      children();
      this.zeros(13);
    }
    if(this.offset>0xffffffff)throw Error('Для FBX выберите меньше секторов.');
    v.setUint32(at,this.offset,true);
  }
  zeros(n){this.reserve(n);this.pos+=n;}
  finish(){
    this.zeros(13);
    this.bytes(Uint8Array.of(250,188,171,9,208,200,212,102,177,118,251,131,28,247,38,126));
    this.zeros(4);
    this.zeros(16-this.offset%16);
    this.uint(version);
    this.zeros(120);
    this.bytes(Uint8Array.of(248,90,140,106,222,245,217,126,236,233,12,227,117,143,41,11));
    return new Blob([...this.blocks,this.page.subarray(0,this.pos)],{type:'application/octet-stream'});
  }
}

// Convert the renderer's row-major 3x4 TRS to FBX Euler XYZ in degrees.
function transform(m){
  const [a,b,c,x,d,e,f,y,g,h,i,z]=m;
  const det=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
  const sx=Math.hypot(a,d,g)*(det<0?-1:1),sy=Math.hypot(b,e,h),sz=Math.hypot(c,f,i);
  const cos=Math.hypot(a,d)/Math.abs(sx);
  const rotation=cos>1e-7
    ?[Math.atan2(h/sy,i/sz),Math.atan2(-g/sx,cos),Math.atan2(d/sx,a/sx)]
    :[Math.atan2(-f/sz,e/sy),Math.atan2(-g/sx,cos),0];
  return [[x,y,z],rotation.map(r=>r*180/Math.PI),[sx,sy,sz]];
}

// FBX encoding 1 is a zlib stream per array. Compress before reading the
// next batch to keep full-sector downloads well below browser blob limits.
async function pack(arrays){
  const count=arrays.reduce((n,a)=>n+a.length,0);
  if(count*arrays[0].BYTES_PER_ELEMENT<8192)return arrays;
  const stream=new Blob(arrays).stream().pipeThrough(new CompressionStream('deflate'));
  const packed=new Uint8Array(await new Response(stream).arrayBuffer());
  return {packed,count,type:arrays[0] instanceof Float64Array?'d':'i'};
}

export class FbxWriter{
  constructor(){
    this.bin=new Binary();
    this.links=[];
    this.serial=10000n;
    this.objects=[];
    this.pending=[];
  }
  // Store geometry while reading tiles. The definition table must precede
  // objects, so defer node headers until all object counts are known.
  mesh(name,parts,instances){
    for(const p of parts)for(let k=2;k<p.index.length;k+=3)p.index[k]=~p.index[k];
    const object={name,instances,slots:parts.map(p=>p.material)};
    this.objects.push(object);
    for(const key of ['position','index','normal','uv','materials']){
      const arrays=parts.map((p,i)=>key==='materials'?new Int32Array(p.index.length/3).fill(i):p[key]);
      this.pending.push(async()=>{object[key]=await pack(arrays);});
    }
  }
  async flush(){
    const work=this.pending.splice(0);
    async function worker(){
      while(work.length)await work.pop()();
    }
    await Promise.all(Array.from({length:6},worker));
  }

  finish(materials,images){
    const node=this.bin.node.bind(this.bin);
    const field=(name,type,...values)=>node('P',[name,type,type==='double'?'Number':type==='int'?'Integer':'','',...values]);
    const label=(s,type)=>s+'\0\x01'+type;
    const link=(from,to,channel)=>this.links.push(channel?['OP',from,to,channel]:['OO',from,to]);
    const matIds=materials.map(()=>this.serial++);
    const videoIds=images.map(()=>this.serial++);
    const texIds=images.map(()=>this.serial++);
    const counts={Geometry:this.objects.length,Model:this.objects.reduce((n,o)=>n+o.instances.length,0),
      Material:materials.length,Video:images.length,Texture:images.length};
    node('FBXHeaderExtension',[],()=>{
      node('FBXHeaderVersion',[1003]);node('FBXVersion',[version]);node('EncryptionType',[0]);node('Creator',['NURAY']);
    });
    node('GlobalSettings',[],()=>{
      node('Version',[1000]);
      node('Properties70',[],()=>{
        for(const [key,value] of Object.entries({UpAxis:1,UpAxisSign:1,FrontAxis:2,FrontAxisSign:1,CoordAxis:0,CoordAxisSign:1,OriginalUpAxis:1,OriginalUpAxisSign:1}))field(key,'int',value);
        field('UnitScaleFactor','double',double(100));
        field('OriginalUnitScaleFactor','double',double(100));
      });
    });
    node('Documents',[],()=>{
      node('Count',[1]);
      node('Document',[1n,label('Scene','Document'),'Scene'],()=>node('RootNode',[0n]));
    });
    node('Definitions',[],()=>{
      node('Version',[100]);
      node('Count',[Object.values(counts).reduce((a,b)=>a+b,0)]);
      for(const [type,count] of Object.entries(counts))if(count)node('ObjectType',[type],()=>node('Count',[count]));
    });
    node('Objects',[],()=>{
      images.forEach(({name,data},i)=>{
        node('Video',[videoIds[i],label(name,'Video'),'Clip'],()=>{
          node('Type',['Clip']);node('Filename',[name]);node('RelativeFilename',[name]);node('Content',[data]);
        });
        node('Texture',[texIds[i],label(name,'Texture'),''],()=>{
          node('Type',['TextureVideoClip']);node('Version',[202]);
          node('TextureName',[label(name,'Texture')]);node('Media',[label(name,'Video')]);
          node('FileName',[name]);node('RelativeFilename',[name]);
          node('Properties70',[],()=>field('UVSet','KString','UVMap'));
        });
        link(videoIds[i],texIds[i]);
      });
      materials.forEach((m,i)=>{
        node('Material',[matIds[i],label(m.name||'Material '+i,'Material'),''],()=>{
          node('Version',[102]);node('ShadingModel',['phong']);node('MultiLayer',[0]);
          node('Properties70',[],()=>{
            field('DiffuseColor','Color',...m.color.map(double));
            field('DiffuseFactor','Number',double(1));
            field('Shininess','Number',double(100*(1-m.roughness)));
            field('Opacity','Number',double(m.opacity??1));
            if(m.opacity<1)field('TransparencyFactor','Number',double(1-m.opacity));
          });
        });
        if(m.image!=null)link(texIds[m.image],matIds[i],'DiffuseColor');
      });
      for(const object of this.objects){
        const {name,slots,instances}=object;
        const geometry=this.serial++;
        node('Geometry',[geometry,label(name,'Geometry'),'Mesh'],()=>{
          node('GeometryVersion',[124]);
          node('Vertices',[object.position]);
          node('PolygonVertexIndex',[object.index]);
          const layer=(kind,tag,arrays,perFace=false)=>node('LayerElement'+kind,[0],()=>{
            node('Version',[101]);
            node('Name',[kind==='UV'?'UVMap':'']);
            node('MappingInformationType',[perFace?'ByPolygon':'ByVertice']);
            node('ReferenceInformationType',[perFace?'IndexToDirect':'Direct']);
            node(tag,[arrays]);
          });
          layer('Normal','Normals',object.normal);
          layer('UV','UV',object.uv);
          layer('Material','Materials',object.materials,true);
          node('Layer',[0],()=>{
            node('Version',[100]);
            for(const type of ['Normal','UV','Material'])node('LayerElement',[],()=>{
              node('Type',['LayerElement'+type]);node('TypedIndex',[0]);
            });
          });
        });
        for(const matrix of instances){
          const id=this.serial++;
          node('Model',[id,label(name,'Model'),'Mesh'],()=>{
            node('Version',[232]);
            node('Properties70',[],()=>{
              const values=transform(matrix);
              ['Lcl Translation','Lcl Rotation','Lcl Scaling'].forEach((key,i)=>{
                node('P',[key,key,'','A',...values[i].map(double)]);
              });
            });
            node('Culling',['CullingOff']);
          });
          link(id,0n);
          link(geometry,id);
          for(const slot of slots)link(matIds[slot],id);
        }
      }
    });
    node('Connections',[],()=>{
      for(const props of this.links)node('C',props);
    });
    return this.bin.finish();
  }
}
