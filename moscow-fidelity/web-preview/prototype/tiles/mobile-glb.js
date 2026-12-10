import {WebGLTileRenderer} from './webgl-renderer.js?v=geometry-update-1';
import {openMergedAsset} from './merged-asset.js?v=geometry-update-1';
import {validateVisibility} from './merged-visibility.js?v=scene-layers-1';
import {sha256} from './merged-trace.js?v=large-region-1';
import {mobileModelResponse} from './mobile-model-response.js';

// Upload exact source bytes in bounded blocks. Vertex blocks end on 32-byte
// records, index blocks on 12-byte triangles, even across gzip boundaries.
const VERTEX_BLOCK = 32 * 65536;
const INDEX_BLOCK = 12 * 65536;

export class MobileGlbRenderer extends WebGLTileRenderer {
  overviewCamera(target){
    const aspect=this.canvas.width/this.canvas.height;
    const tanY=Math.tan(44*Math.PI/360)*Math.max(1,1.1/aspect);
    return {yaw:0,pitch:1.55,distance:1.10*this.tileset.extentMetres/(2*tanY*Math.min(1,aspect)),target:[...target]};
  }
  chooseTiles(){return new Map([['whole','full']]);}
  async updateTiles(){this.ready=true;}
  draw(chunks){
    if(this.sceneLayers.fences)super.draw(chunks);
    else super.draw(chunks.flatMap(mesh=>mesh.withoutFences??[mesh]));
  }
  async open(catalogURL){
    const spec=this.assetDelivery.webglRaster;
    this.base=new URL('.',catalogURL);this.modelURL=new URL(spec.url,catalogURL);
    this.loading=true;this.phase='Загружаем исходный GLB всего района';this.progress=0;this.publish(true);
    this.streamStats.requests++;
    const asset=await openMergedAsset(this.modelURL,{
      spec,base:catalogURL,fetcher:url=>mobileModelResponse(url,spec.bytes,this.mobileMirrorURL),
      onBytes:n=>{this.streamStats.downloadBytes=n;this.progress=n/spec.bytes;this.publish();},
    });
    const data=asset.doc.extras?.nuray,reader=asset.reader,urls=new Map();
    try{
      if(data?.format!=='nuray-merged-glb-v1'||!data.stats.allVertexAttributesBitIdentical||
        !data.stats.instanceMatricesPreserved||asset.length!==spec.decodedBytes)throw Error('Не удалось проверить исходную модель');
      const visibility=await fetch(this.visibilityURL);
      if(!visibility.ok)throw Error('Не найдена карта категорий GLB');
      this.visibilityMetadata=validateVisibility(await visibility.json(),data.embeddedTrace?.sourceHeaderSha256??await sha256(asset.header),data.draws);
      this.merged=true;this.sceneName='moscow';this.state.exposure=.85;
      this.tileset={...data,tileSizeM:data.extentMetres,grid:{columns:1,rows:1},tiles:[],chunks:[]};
      this.city=this.tileset;
      const gl=this.gl,views=asset.doc.bufferViews;
      let position=0;
      const seekView=async index=>{
        const v=views[index],offset=v?.byteOffset??0;
        if(!v||v.buffer!==0||offset<position||offset+v.byteLength>asset.binaryLength)throw Error('Повреждён буфер GLB');
        await reader.take(offset-position,false);position=offset+v.byteLength;
        return v.byteLength;
      };
      for(const image of asset.doc.images){
        const bytes=await reader.take(await seekView(image.bufferView));
        urls.set(image.name,URL.createObjectURL(new Blob([bytes],{type:image.mimeType})));
      }
      this.massing?.prepare(data.materials);
      this.tileset.materials=data.materials.map(m=>{
        if(!m.texture)return m;
        const texture=urls.get(m.texture.split('/').pop());
        if(!texture)throw Error('В исходном GLB отсутствует текстура');
        return {...m,texture};
      });
      // These blob URLs are local to the page; the source images live in the GLB.
      await this.loadMaterials();
      const transforms=await reader.take(await seekView(data.transformsView));
      const matrices=this.massing?.appendTransforms(transforms)??transforms;
      gl.bindBuffer(gl.ARRAY_BUFFER,this.instanceBuffer);gl.bufferData(gl.ARRAY_BUFFER,matrices,gl.STATIC_DRAW);
      this.rasterInstanceBytes=matrices.byteLength;
      this.assets=new Map(data.draws.map(d=>[d.id,d]));
      for(const draw of data.draws){
        const record=this.visibilityMetadata.get(draw.id);
        const vertexBytes=await seekView(draw.vertexView);
        if(vertexBytes!==draw.vertexCount*32||draw.indexBytes!==draw.triangles*12||
          (draw.instanceFirst+draw.instanceCount)*48>transforms.length)throw Error('Некорректная геометрия исходного GLB');
        const mesh=this.uploadMesh({id:draw.id,vertices:vertexBytes,indices:draw.indexBytes});
        mesh.layer=record.layer;mesh.fenceTriangles=record.fenceTriangles??0;
        this.rasterMeshes.set(draw.id,mesh);
        this.assertGL('выделение памяти для исходной модели');
        gl.bindBuffer(gl.ARRAY_BUFFER,mesh.vertex);
        for(let offset=0;offset<vertexBytes;offset+=VERTEX_BLOCK){
          const bytes=await reader.take(Math.min(VERTEX_BLOCK,vertexBytes-offset));
          gl.bufferSubData(gl.ARRAY_BUFFER,offset,bytes);
          const id=draw.id+'@'+offset;
          this.waterHeights.add(id,bytes,data.materials,draw.instanced);
          this.groundHeights.add(id,bytes,data.materials,draw.instanced);
        }
        const indexBytes=await seekView(draw.indexView);
        if(indexBytes!==draw.indexBytes)throw Error('Некорректный индекс исходного GLB');
        let fenceMask,runStart=null;
        if(record.fenceVertexRanges?.length){
          fenceMask=new Uint8Array(draw.vertexCount);
          for(const [first,count] of record.fenceVertexRanges)fenceMask.fill(1,first,first+count);
          mesh.withoutFences=[];
        }
        gl.bindVertexArray(mesh.vao);
        for(let offset=0;offset<indexBytes;offset+=INDEX_BLOCK){
          const bytes=await reader.take(Math.min(INDEX_BLOCK,indexBytes-offset));
          gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER,offset,bytes);
          // Keep the original index order. Mixed batches need only a few
          // contiguous ranges for the optional "hide fences" control.
          if(fenceMask){
            const ix=new Uint32Array(bytes.buffer);
            for(let i=0;i<ix.length;i+=3){
              const triangle=(offset/4+i)/3;
              if(!fenceMask[ix[i]]){
                if(runStart===null)runStart=triangle;
              }else if(runStart!==null){
                mesh.withoutFences.push({triangles:triangle-runStart,indexOffset:runStart*12});runStart=null;
              }
            }
          }
        }
        if(fenceMask){
          if(runStart!==null)mesh.withoutFences.push({triangles:draw.triangles-runStart,indexOffset:runStart*12});
          if(mesh.withoutFences.reduce((n,r)=>n+r.triangles,0)!==draw.triangles-mesh.fenceTriangles)throw Error('Категории полигонов не совпали с исходной моделью');
          for(const range of mesh.withoutFences)Object.assign(range,{vao:mesh.vao,instanceCount:mesh.instanceCount,instanceFirst:mesh.instanceFirst});
        }
        gl.bindVertexArray(null);this.assertGL('загрузка исходной геометрии');
      }
      await reader.take(asset.binaryLength-position,false);await reader.finish();
      this.chunks=[...this.rasterMeshes.values()];this.tileModes=this.chooseTiles();
      this.stats.geometryBytes=data.stats.geometryBytes;this.stats.bvhBytes=0;
      Object.assign(this.streamStats,{residentBytes:data.stats.geometryBytes,peakResidentBytes:data.stats.geometryBytes,fullTiles:1,coarseTiles:0});
      this.updateCounts();
      if(this.stats.triangles!==data.stats.expandedTriangles||this.stats.uniqueTriangles!==data.stats.uniqueTriangles)throw Error('Число треугольников отличается от исходной модели');
      this.massing?.uploadMerged(this);
      this.shadowDirty=true;this.revision++;this.loading=false;this.progress=1;this.publish(true);
    }catch(error){
      await reader.reader.cancel().catch(()=>{});
      for(const mesh of this.rasterMeshes.values())this.releaseMesh(mesh);
      this.rasterMeshes.clear();throw error;
    }finally{for(const url of urls.values())URL.revokeObjectURL(url);}
  }
}
