import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';
import {openAsset,readAssetJSON,mapConcurrent} from '../src/district/asset-fetch.js';
import {readTexture} from '../src/district/city-materials.js';

test('a stale HTTP error and a bad PNG are retried without reloading the city',async t=>{
  const owner={streamStats:{requests:0,downloadBytes:0}},calls=[];
  const url=new URL('https://example.org/NC_Frit.png');
  const previous=globalThis.createImageBitmap;
  t.after(()=>{if(previous)globalThis.createImageBitmap=previous;else delete globalThis.createImageBitmap;});
  globalThis.createImageBitmap=async (blob,options)=>{
    assert.equal(options.resizeWidth,512);
    if(await blob.text()==='broken')throw Error('decode');
    return 'bitmap';
  };
  const image=await readTexture(owner,url,{resizeWidth:512},async (u,opts)=>{
    assert.equal(u.href,url.href);
    calls.push(opts.cache);
    if(calls.length===1)return new Response('',{status:404});
    return new Response(calls.length===2?'broken':'valid');
  });
  assert.equal(image,'bitmap');
  assert.deepEqual(calls,[undefined,'reload','reload']);
  assert.equal(owner.streamStats.requests,3);
  assert.equal(owner.missingTextures,undefined);
});

test('a failed texture is reported without multiplying mobile mirror attempts or masking a broken GLB',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  let calls=0;
  const owner={mobileAssetFetch:async()=>{calls++;throw Error('HTTP 503');}};
  assert.equal(await readTexture(owner,new URL('https://example.org/frit.png')),null);
  assert.equal(calls,1);
  assert.deepEqual([...owner.missingTextures],['frit.png']);
  assert.equal(warn.mock.calls.length,1);
  await assert.rejects(readTexture({},new URL('blob:https://example.org/1'),{},async()=>new Response('',{status:404})),/HTTP 404/);
});

test('viewer bootstrap remains valid JavaScript after updating its cache version',()=>{
  const html=readFileSync(new URL('../prototype/tiles/index.html',import.meta.url),'utf8');
  for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))new Script(match[1]);
});

test('gzip delivery restores exact bytes and reports compressed transfer bytes',async()=>{
  const original=Buffer.from(JSON.stringify({geometry:Array.from({length:20000},(_,i)=>i%31)}));
  const zipped=gzipSync(original);let transferred=0;
  const spec={url:'catalog.json.gz',encoding:'gzip',bytes:zipped.length,decodedBytes:original.length,
    decodedSha256:createHash('sha256').update(original).digest('hex')};
  const fetcher=async()=>new Response(new ReadableStream({start(c){for(let i=0;i<zipped.length;i+=13)c.enqueue(zipped.subarray(i,i+13));c.close();}}));
  assert.deepEqual(await readAssetJSON(spec,'https://example.org/',n=>transferred=n,fetcher),JSON.parse(original));
  assert.equal(transferred,zipped.length);assert.ok(transferred<original.length/5);
  await assert.rejects(readAssetJSON({...spec,decodedSha256:'0'.repeat(64)},'https://example.org/',null,fetcher),/сумма/);
});

test('truncated gzip, a corrupt trailer, and wrong decoded size fail at EOF',async()=>{
  const raw=Buffer.from('verified data'.repeat(10000)),zip=gzipSync(raw),bad=Buffer.from(zip);bad[bad.length-5]^=1;
  for(const [bytes,decodedBytes] of [[zip.subarray(0,-4),raw.length],[bad,raw.length],[zip,raw.length+1]]){
    const stream=await openAsset({url:'model.glb.gz',encoding:'gzip',bytes:bytes.length,decodedBytes},'https://example.org/',undefined,async()=>new Response(bytes));
    await assert.rejects(new Response(stream).arrayBuffer());
  }
});

test('legacy uncompressed files still load; failed work settles before returning',async()=>{
  assert.deepEqual(await readAssetJSON({url:'old.json'},'https://example.org/',undefined,async()=>new Response('{"old":true}')),{old:true});
  let active=0;const seen=[];
  await assert.rejects(mapConcurrent([0,1,2,3,4,5],async n=>{seen.push(n);active++;try{if(n===0)throw Error('failed');await new Promise(r=>setTimeout(r,10));}finally{active--;}}),/failed/);
  assert.equal(active,0);assert.ok(seen.length<=4);
});

test('mobile transport retries interrupted bodies and uses the second bucket address for the same range',async()=>{
  const {mobileAssetFetch}=await import('../prototype/tiles/mobile-asset-fetch.js');
  const base='https://storage.example/bucket/',mirror='https://bucket.storage.example/';
  const calls=[];
  const fetcher=mobileAssetFetch(base,mirror,async(url,opts)=>{
    calls.push(url.href);
    assert.equal(opts.headers.Range,'bytes=3-4');
    if(calls.length===1)return new Response(new ReadableStream({start(c){c.error(new TypeError('Load failed'));}}));
    if(calls.length===2)return new Response(new Uint8Array([5]),{headers:{'Content-Length':'2'}});
    return new Response(new Uint8Array([5,6]),{status:206,headers:{'Content-Range':'bytes 3-4/10'}});
  });
  const result=await fetcher(new URL('release/a.pack',base),{headers:{Range:'bytes=3-4'}});
  assert.equal(result.status,206);assert.equal(result.headers.get('Content-Range'),'bytes 3-4/10');
  assert.deepEqual([...new Uint8Array(await result.arrayBuffer())],[5,6]);
  assert.deepEqual(calls,[base+'release/a.pack',base+'release/a.pack',mirror+'release/a.pack']);
});

test('mobile GLB keeps one decoder stream through an interrupted body, including a server ignoring Range',async()=>{
  const {mobileModelResponse}=await import('../prototype/tiles/mobile-model-response.js');
  const bytes=Uint8Array.of(12,21,34,41);
  for(const supportsRange of [true,false]){
    const requests=[];
    const fetcher=async(_,options)=>{
      requests.push(options.headers.Range);
      if(requests.length===1){
        let sent=false;
        return new Response(new ReadableStream({pull(controller){
          if(sent){controller.error(new TypeError('Load failed'));return;}
          controller.enqueue(bytes.subarray(0,2));sent=true;
        }}));
      }
      return supportsRange?new Response(bytes.subarray(2),{status:206,headers:{'Content-Range':'bytes 2-3/4'}}):new Response(bytes);
    };
    const response=mobileModelResponse('https://example.org/city.glb.gz',4,null,fetcher);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
    assert.deepEqual(requests,[undefined,'bytes=2-']);
  }
});

test('Ekaterinburg WebGL uses the original full-district raster GLB from the release',()=>{
  const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
  const config=read('../ekaterinburg/config.json');
  const manifest=read('../../../docs/assets-ekaterinburg-3x4-r10-manifest.json');
  const delivery=config.assetDelivery[config.catalog];
  assert.equal(config.defaultLayout,'merged');
  assert.deepEqual(delivery.webglRaster,delivery.merged);
  const key=config.catalog.replace(/tileset\.json$/,delivery.webglRaster.url);
  const original=manifest.files.find(file=>file.path===key);
  assert.equal(delivery.webglRaster.sha256,original.sha256);
  assert.equal(delivery.webglRaster.bytes,original.bytes);
  assert.equal(delivery.mergedTrace,'embedded');
});
