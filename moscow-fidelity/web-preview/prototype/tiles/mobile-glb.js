import {WebGLTileRenderer} from './webgl-renderer.js?v=mobile-delivery-1';
import {openMergedAsset} from './merged-asset.js?v=large-region-1';
import {installSurfaceField} from '../../src/district/surface-effects.js?v=mobile-delivery-1';
import {mobileModelResponse} from './mobile-model-response.js';

export class MobileGlbRenderer extends WebGLTileRenderer {
  overviewCamera(target){
    const aspect=this.canvas.width/this.canvas.height;
    const tanY=Math.tan(44*Math.PI/360)*Math.max(1,1.1/aspect);
    return {yaw:0,pitch:1.55,distance:1.10*this.tileset.extentMetres/(2*tanY*Math.min(1,aspect)),target:[...target]};
  }
  chooseTiles(){return new Map([['whole','full']]);}
  async updateTiles(){
    // All buffers stay resident across camera moves and saved viewpoints.
    this.ready=true;
  }
  async open(catalogURL){
    const spec=this.assetDelivery.mobile;
    this.base=new URL('.',catalogURL);this.modelURL=new URL(spec.url,catalogURL);
    this.loading=true;this.phase='Загружаем весь район · мобильный GLB';this.progress=0;this.publish(true);
    this.streamStats.requests++;
    const asset=await openMergedAsset(this.modelURL,{
      spec,base:catalogURL,fetcher:url=>mobileModelResponse(url,spec.bytes,this.mobileMirrorURL),
      onBytes:n=>{this.streamStats.downloadBytes=n;this.progress=n/spec.bytes;this.publish();},
    });
    const data=asset.doc.extras?.nuray,reader=asset.reader,urls=new Map();
    try{
      if(data?.format!=='nuray-merged-glb-v1'||!data.surfaceField||asset.length!==spec.decodedBytes)throw Error('Неверный формат мобильной модели');
      this.sceneName='moscow';this.state.exposure=.85;
      this.tileset={...data,tileSizeM:data.extentMetres,grid:{columns:1,rows:1},tiles:[],chunks:[]};
      this.city=this.tileset;
      const gl=this.gl,views=asset.doc.bufferViews;
      let position=0;
      const take=async index=>{
        const v=views[index],offset=v?.byteOffset??0;
        if(!v||v.buffer!==0||offset<position||offset+v.byteLength>asset.binaryLength)throw Error('Повреждён буфер мобильной модели');
        await reader.take(offset-position,false);position=offset+v.byteLength;
        return reader.take(v.byteLength);
      };
      for(const image of asset.doc.images){
        const bytes=await take(image.bufferView);
        urls.set(image.name,URL.createObjectURL(new Blob([bytes],{type:image.mimeType})));
      }
      this.tileset.materials=data.materials.map(m=>{
        if(!m.texture)return m;
        const texture=urls.get(m.texture.split('/').pop());
        if(!texture)throw Error('Пропущена текстура мобильного GLB');
        return {...m,texture};
      });
      await this.loadMaterials();
      const transforms=await take(data.transformsView);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.instanceBuffer);gl.bufferData(gl.ARRAY_BUFFER,transforms,gl.STATIC_DRAW);
      const field=await take(data.surfaceField.bufferView);
      installSurfaceField(this,new Float32Array(field.buffer));
      this.surfaceEffects=data.surfaceField.metadata;this.stats.surfaceEffectBytes=field.byteLength;
      this.assets=new Map(data.draws.map(d=>[d.id,d]));
      for(const draw of data.draws){
        const vertices=await take(draw.vertexView),indices=await take(draw.indexView);
        if(vertices.length!==draw.vertexCount*32||indices.length!==draw.triangles*12||
          (draw.instanceFirst+draw.instanceCount)*48>transforms.length)throw Error('Некорректная геометрия мобильного GLB');
        this.waterHeights.add(draw.id,vertices,data.materials,draw.instanced);
        this.groundHeights.add(draw.id,vertices,data.materials,draw.instanced);
        const mesh=this.uploadMesh({id:draw.id,vertices,indices});
        if(draw.name.startsWith('street-fences@'))mesh.layer='fences';
        this.rasterMeshes.set(draw.id,mesh);
      }
      await reader.take(asset.binaryLength-position,false);await reader.finish();
      this.assertGL('единая мобильная модель');this.chunks=[...this.rasterMeshes.values()];
      this.tileModes=this.chooseTiles();
      this.stats.geometryBytes=data.stats.geometryBytes;this.stats.bvhBytes=0;
      Object.assign(this.streamStats,{residentBytes:data.stats.geometryBytes,peakResidentBytes:data.stats.geometryBytes,fullTiles:1,coarseTiles:0});
      this.updateCounts();this.shadowDirty=true;this.revision++;
      this.loading=false;this.progress=1;this.publish(true);
    }catch(error){
      await reader.reader.cancel().catch(()=>{});throw error;
    }finally{for(const url of urls.values())URL.revokeObjectURL(url);}
  }
}
