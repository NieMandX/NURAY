// Standalone Yandex Cloud Function, Node 22. No application secrets in the environment.
'use strict';
const {verify,randomUUID}=require('node:crypto');

exports.handler=async(event,context)=>{
  const origin=event.headers?.Origin??event.headers?.origin;
  if(origin!=='https://niemandx.github.io'&&origin!=='http://127.0.0.1:8776')return {statusCode:403,body:''};
  const reply=(statusCode,result={})=>({statusCode,headers:{
    'Access-Control-Allow-Origin':origin,'Vary':'Origin','Cache-Control':'no-store',
    'Content-Type':'application/json','X-Content-Type-Options':'nosniff'
  },body:JSON.stringify(result)});
  if(event.httpMethod!=='POST')return reply(405);
  const {PUBLIC_KEY,BUCKET,EDITOR_ID}=process.env;
  let input;
  try{
    const body=event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body;
    if(!body||body.length>3000100||body[88]!=='\n')return reply(401);
    const msg=body.slice(89);
    if(!verify('sha256',Buffer.from(msg),{
      key:Buffer.from(PUBLIC_KEY,'base64'),format:'der',type:'spki',dsaEncoding:'ieee-p1363'
    },Buffer.from(body.slice(0,88),'base64')))return reply(401);
    input=JSON.parse(msg);
    if(!EDITOR_ID||input.id!==EDITOR_ID||!Number.isFinite(input.time)||Math.abs(Date.now()-input.time)>300000)return reply(401);
  }catch{return reply(401);}
  const {revision,project}=input;
  const write=project!==null;
  if(write&&(project?.schema!==1||project.release!=='moscow-city-20261108-r1'||!Array.isArray(project.edits)||
    JSON.stringify(project.origin)!=='[2125,8070,145]'||JSON.stringify(project.bounds)!=='[-1237,-3056,1763,-56]'||
    revision!==null&&!/^"[a-f0-9-]{16,80}"$/i.test(revision)))return reply(400);
  const token=context.token?.access_token;
  if(!token||!BUCKET)return reply(503);
  // Use the object's own strong ETag for If-Match, not the weak tag of a gzip response.
  const headers={Authorization:'Bearer '+token,'Cache-Control':'no-store','Accept-Encoding':'identity'};
  if(write){
    headers['Content-Type']='application/json';
    if(revision)headers['If-Match']=revision;else headers['If-None-Match']='*';
  }
  try{
    // A unique write id makes the ETag change even for undo back to identical values.
    const res=await fetch('https://storage.yandexcloud.net/'+BUCKET+'/moscow-city/project.json',{
      method:write?'PUT':'GET',headers,redirect:'error',signal:AbortSignal.timeout(8500),
      body:write?JSON.stringify({writeId:randomUUID(),project}):undefined,
    });
    if(!write&&res.status===404)return reply(200,{revision:null,project:null});
    if(res.status===412||res.status===409)return reply(409);
    if(!res.ok){
      console.warn('Storage',res.status,(await res.text()).match(/<Code>(\w+)<\/Code>/)?.[1]);
      return reply(502);
    }
    const tag=res.headers.get('etag');
    if(!tag)return reply(502);
    return reply(200,{revision:tag,project:write?undefined:(await res.json()).project});
  }catch{return reply(502);}
};
