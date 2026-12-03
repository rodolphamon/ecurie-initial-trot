// Deterministic read-only adapter for the existing hourly ChatGPT task.
const fs = require('fs');
const path = require('path');
const {promisify} = require('util');
const execFile = promisify(require('child_process').execFile);
const REPO = 'rodolphamon/ecurie-initial-trot';
const BRANCH = 'monitoring/notifications';
const ROOT = 'scripts/notifications-monitor/';
const PROJECT = 'yeecwaaizmvrhwobukfa';
const ghToken = process.env.GITHUB_TOKEN;
const sbToken = process.env.SUPABASE_ACCESS_TOKEN;
if (!ghToken || !sbToken) throw Error('Required monitoring credentials are unavailable');

async function request(host, token, resource, method='GET', body) {
  const response = await fetch(host + resource, {method,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',
      'User-Agent':'ecurie-initial-readonly-monitor','Cache-Control':'no-cache'},
    body:body ? JSON.stringify(body) : undefined,signal:AbortSignal.timeout(45000)});
  const text = await response.text();
  if (!response.ok) {
    let detail='';
    try {const value=JSON.parse(text);detail=String(value.message||value.error_description||value.error||'').slice(0,350);} catch {}
    throw Error('Monitoring API '+method+' '+resource.split('?')[0]+' HTTP '+response.status+' '+detail);
  }
  const data = JSON.parse(text);
  if (data?.error) throw Error('Monitoring API query error: '+JSON.stringify(data.error).slice(0,500));
  return data;
}
const gh = (resource,method,body) => request('https://api.github.com',ghToken,'/repos/'+REPO+resource,method,body);
const sb = (resource,method,body) => request('https://api.supabase.com',sbToken,'/v1/projects/'+PROJECT+resource,method,body);
const envelope = data => ({result:'<untrusted-data-worker>\n'+JSON.stringify(data)+'\n</untrusted-data-worker>'});

async function readFile(file, ref=BRANCH) {
  const data = await gh('/contents/'+file+'?ref='+encodeURIComponent(ref));
  return {content:Buffer.from(data.content,'base64').toString('utf8'),sha:data.sha};
}
async function writeFile(file, content, message, sha) {
  if (![ROOT+'state.json',ROOT+'result.json'].includes(file)) throw Error('Write outside monitoring state denied');
  return gh('/contents/'+file,'PUT',{branch:BRANCH,content:Buffer.from(content).toString('base64'),message,sha});
}
const tools = {
  mcp__codex_apps__github_fetch_file:({repository_full_name,path,ref}) => {
    if (repository_full_name!==REPO || ![BRANCH,'main'].includes(ref)) throw Error('Unexpected repository/ref');
    return readFile(path,ref);
  },
  mcp__codex_apps__github_update_file:({repository_full_name,branch,path,content,message,sha}) => {
    if (repository_full_name!==REPO || branch!==BRANCH) throw Error('Production write denied');
    return writeFile(path,content,message,sha);
  },
  mcp__codex_apps__supabase_execute_sql:async ({project_id,query}) => {
    if (project_id!==PROJECT || !/^\s*(--[^\n]*\n\s*)*(select|with)\b/i.test(query)) throw Error('Only monitored SELECT queries are allowed');
    // Server-enforced read-only transaction, not merely a client-side convention.
    return envelope(await sb('/database/query/read-only','POST',{query,disable_statement_timeout:false}));
  },
  mcp__codex_apps__supabase_list_edge_functions:async () => ({functions:await sb('/functions')}),
  mcp__codex_apps__supabase_query_logs:async ({sql,iso_timestamp_start,iso_timestamp_end}) => {
    return envelope(await sb('/analytics/endpoints/logs','POST',{sql,iso_timestamp_start,iso_timestamp_end}));
  },
  mcp__codex_apps__supabase_get_issues:async () => {
    const services=await sb('/health?services=db&timeout_ms=5000');
    if(!Array.isArray(services)||!services.length) throw Error('Service health response missing');
    const unhealthy=services.filter(s=>s.status!=='ACTIVE_HEALTHY');
    return {checks:[{type:'health',status:'complete'}],issues:unhealthy,services};
  },
  exec_command:async () => {
    const {stdout}=await execFile('python3',[path.join(__dirname,'network_check.py')],{timeout:30000,maxBuffer:16384});
    return {output:stdout,exit_code:0};
  }
};

(async () => {
  const kickoff=JSON.parse((await readFile(ROOT+'request.json')).content);
  const result=await new Function('tools',fs.readFileSync(path.join(__dirname,'runner.js'),'utf8'))(tools);
  const summary={schema_version:1,request_id:kickoff.request_id,...result,
    completed_at:new Date().toISOString(),workflow_run_id:process.env.GITHUB_RUN_ID};
  let sha;
  try {sha=(await readFile(ROOT+'result.json')).sha;} catch(error) {
    if(!String(error).includes('HTTP 404')) throw error;
  }
  const content=JSON.stringify(summary,null,2)+'\n';
  await writeFile(ROOT+'result.json',content,'monitor: verified result '+result.run_id+' [skip ci]',sha);
  if((await readFile(ROOT+'result.json')).content!==content) throw Error('Result persistence verification failed');
  console.log(JSON.stringify(summary));
  if(Object.keys(result.errors).length) process.exitCode=1;
})().catch(error=>{console.error(String(error));process.exitCode=1;});
