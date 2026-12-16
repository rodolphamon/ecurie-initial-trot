// Relance indépendante du moteur GitHub si une arrivée manque à H+15.
// Ne crée aucune alerte et ne modifie aucun résultat. GitHub valide les sources.
import {createClient} from "npm:@supabase/supabase-js@2";
const env=(k:string)=>Deno.env.get(k)||"";
const JOB_SECRET_HASH="b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc";
async function authorized(req:Request){
 if(req.method!=="POST")return false;
 const token=req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
 if(!token)return false;
 const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
 let mismatch=0;for(let i=0;i<bytes.length;i++)mismatch|=bytes[i]^parseInt(JOB_SECRET_HASH.slice(2*i,2*i+2),16);
 return mismatch===0;
}
const sb=createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false,autoRefreshToken:false}});
const workflow="https://api.github.com/repos/rodolphamon/ecurie-initial-trot/actions/workflows/surveiller-resultats-pmu.yml";
const normalize=(v:unknown)=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
async function missingResults(now:number){
 const {data:races,error}=await sb.from("ei_push_races").select("event_key,cheval_slug,date_course,hippodrome,depart,course")
 .eq("statut","partant").lte("depart",new Date(now-15*60000).toISOString()).gte("depart",new Date(now-12*3600000).toISOString());
 if(error)throw Error("races: "+error.message);
 if(!races?.length)return [];
 const {data:alerts,error:alertError}=await sb.from("ei_push_alerts").select("cheval_slug,payload").eq("categorie","results")
  .in("cheval_slug",[...new Set(races.map(r=>r.cheval_slug))]).gte("created_at",new Date(now-24*3600000).toISOString());
 if(alertError)throw Error("alerts: "+alertError.message);
 return races.filter(r=>!alerts?.some(a=>a.cheval_slug===r.cheval_slug&&a.payload?.official===true&&
  a.payload?.date===r.date_course&&normalize(a.payload?.hippodrome)===normalize(r.hippodrome)));
}
async function gh(path:string,method="GET"){
 const token=env("GITHUB_WATCHDOG_TOKEN").trim();
 if(!token)throw Error("GitHub token unavailable");
 const res=await fetch(workflow+path,{method,signal:AbortSignal.timeout(6000),redirect:"error",headers:{
  Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28",
  "User-Agent":"EcurieInitial-ResultRecovery/1.0","Content-Type":"application/json"},
  ...(method==="POST"?{body:JSON.stringify({ref:"main"})}:{})});
 if(!res.ok)throw Error("GitHub "+method+" HTTP "+res.status);
 return method==="POST"?{status:res.status}:await res.json();
}
Deno.serve(async req=>{
 if(!await authorized(req))return Response.json({error:"Non autorisé"},{status:401});
 try{
  const body=await req.json().catch(()=>({}));const now=Date.now();
  const missing=await missingResults(now);
  if(!missing.length&&body?.probe!==true)return Response.json({ok:true,missing:0,action:"none"});
  const list=await gh("/runs?branch=main&per_page=10");
  if(!Array.isArray(list?.workflow_runs))throw Error("Invalid workflow list");
  const runs=list.workflow_runs.filter((r:any)=>r.head_branch==="main");
  const busy=runs.some((r:any)=>r.status!=="completed");
  const recent=runs.some((r:any)=>now-Date.parse(r.created_at)<5*60000);
  if(body?.probe===true)return Response.json({ok:true,probe:true,missing:missing.length,busy,recent,wouldDispatch:!!missing.length&&!busy&&!recent});
  if(busy||recent)return Response.json({ok:true,missing:missing.length,action:busy?"existing-run":"cooldown"});
  // Un seul appel par réservation CRON, même si plusieurs courses sont en retard.
  const dispatched=await gh("/dispatches","POST");
  console.info(JSON.stringify({event:"result-recovery-dispatched",missing:missing.map(r=>r.event_key),http:dispatched.status}));
  return Response.json({ok:true,missing:missing.length,action:"dispatched",http:dispatched.status});
 }catch(error){console.warn(JSON.stringify({event:"result-recovery-failed",reason:error instanceof Error?error.message:String(error)}));return Response.json({ok:false,error:"Recovery unavailable"},{status:502});}
});
