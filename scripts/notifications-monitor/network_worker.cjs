// Only public network reads and the already authorized function inventory.
// Database and log reads remain on the authorized Supabase connector.
const fs=require('fs');
const path=require('path');
const execFile=require('util').promisify(require('child_process').execFile);
const REPO='rodolphamon/ecurie-initial-trot';
const BRANCH='monitoring/notifications';
const ROOT='scripts/notifications-monitor/';
async function api(host,token,resource,method='GET',body){
 const r=await fetch(host+resource,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','User-Agent':'ei-readonly-monitor','Cache-Control':'no-cache'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error(method+' '+resource.split('?')[0]+' HTTP '+r.status);
 return r.json();
}
const gh=(p,m,b)=>api('https://api.github.com',process.env.GITHUB_TOKEN,'/repos/'+REPO+p,m,b);
async function read(p,ref=BRANCH){const f=await gh('/contents/'+p+'?ref='+encodeURIComponent(ref));return {sha:f.sha,content:Buffer.from(f.content,'base64').toString('utf8')};}
async function save(p,data){
 if(![ROOT+'components/network.json',ROOT+'components/versions.json',ROOT+'network-result.json'].includes(p))throw Error('Monitoring write denied');
 const content=JSON.stringify(data,null,2)+'\n';
 for(let attempt=0;attempt<3;attempt++){
  try{
   let sha;try{sha=(await read(p)).sha;}catch(e){if(!String(e).includes('HTTP 404'))throw e;}
   await gh('/contents/'+p,'PUT',{branch:BRANCH,sha,content:Buffer.from(content).toString('base64'),message:'monitor: verified '+p+' [skip ci]'});
   if((await read(p)).content!==content)throw Error('Persisted bytes differ');
   return;
  }catch(e){if(attempt===2)throw e;}
 }
}
async function retry(fn){let error;for(let i=0;i<3;i++){try{return await fn();}catch(e){error=e;}}throw error;}
(async()=>{
 const request=JSON.parse((await read(ROOT+'request.json')).content);
 const outcome=await Promise.allSettled([
  retry(async()=>{
   const {stdout}=await execFile('python3',[path.join(__dirname,'network_check.py')],{timeout:30000,maxBuffer:16384});
   const data=JSON.parse(stdout);if(Object.keys(data.errors).length)throw Error(JSON.stringify(data.errors));
   const worker=await read('docs/application/sw.js','main');
   data.source_matches=data.http['/application/sw.js'].git_blob_sha===worker.sha;
   const value={observed_at:new Date().toISOString(),covered_until:new Date().toISOString(),request_id:request.request_id,data};
   await save(ROOT+'components/network.json',value);return {component:'network',observed_at:value.observed_at,source_matches:data.source_matches};
  }),
  retry(async()=>{
   const functions=await api('https://api.supabase.com',process.env.SUPABASE_ACCESS_TOKEN,'/v1/projects/yeecwaaizmvrhwobukfa/functions');
   const worker=await read('docs/application/sw.js','main');
   const data={functions:functions.filter(f=>['push-dispatch','push-receipt','tribune-dispatch'].includes(f.slug)).map(f=>({id:f.id,slug:f.slug,status:f.status,version:f.version,updated_at:f.updated_at})),worker:worker.content.match(/WORKER_VERSION\s*=\s*['"]([^'"]+)/)?.[1],worker_source_sha:worker.sha};
   const value={observed_at:new Date().toISOString(),covered_until:new Date().toISOString(),request_id:request.request_id,data};
   await save(ROOT+'components/versions.json',value);return {component:'versions',observed_at:value.observed_at,worker:data.worker};
  })
 ]);
 const result={request_id:request.request_id,completed_at:new Date().toISOString(),workflow_run_id:process.env.GITHUB_RUN_ID,components:outcome.map((r,i)=>r.status==='fulfilled'?{ok:true,...r.value}:{ok:false,component:['network','versions'][i],error:String(r.reason)})};
 await save(ROOT+'network-result.json',result);
 console.log(JSON.stringify(result));if(result.components.some(c=>!c.ok))process.exitCode=1;
})().catch(error=>{console.error(String(error));process.exitCode=1;});
