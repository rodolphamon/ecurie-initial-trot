import {unzipSync} from "npm:fflate@0.8.2";
import {db,env,start,save} from "./db.ts";
import {GitHub} from "./github.ts";
import {control,hour,summary} from "./engine.ts";
import type {Save,State} from "./engine.ts";
import {alert} from "./alerts.ts";
import {owner} from "./owner.ts";

function report(bytes:Uint8Array) {
  const names=["partants-discovery.json","coherence-partants.json","coherence-sources.json","coherence-cycle.json"];
  const files=unzipSync(bytes,{filter:f=>names.includes(f.name)&&f.originalSize<=1048576});
  const decoder=new TextDecoder();
  return Object.fromEntries(Object.entries(files).map(([name,value])=>[name,JSON.parse(decoder.decode(value))]));
}
async function replicateMetrics(state:State,lease:string,now:number) {
  if(state.metrics?.status==="ok"&&now-state.metrics.at<hour/6)return;
  try{
    const url="https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/data/effectif-trot.json";
    const response=await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500)});
    if(!response.ok||Number(response.headers.get("content-length"))>150000){
      await response.body?.cancel();
      throw new Error("Catalogue trot inaccessible");
    }
    const text=await response.text();
    if(text.length>150000)throw new Error("Catalogue trot trop volumineux");
    const {horses}=JSON.parse(text);
    if(!horses||Array.isArray(horses)||typeof horses!=="object")throw new Error("Catalogue trot invalide");
    const counts=await db("rpc/ei_watchdog_publish_trot_metrics",{p_lease:lease,p_horses:horses});
    state.metrics={at:now,status:"ok",gains:counts.gains,records:counts.records};
  }catch{
    state.metrics={at:now,status:"unavailable"};
  }
}
Deno.serve(async req=>{
  let step="lease";
  try{
    const c=await start(req);
    if(!c)return new Response(null,{status:401});
    if(c.busy)return Response.json({busy:true});
    const state:State=c.state;
    const checkpoint:Save=(event)=>save(c.lease,state,event);
    const api=new GitHub(env("GITHUB_WATCHDOG_TOKEN").trim(),report);
    step="github";
    if(c.source==="probe"){
      const copy=structuredClone(state);
      const wouldDispatch:string[]=[];
      api.dispatch=async flow=>{wouldDispatch.push(flow);return 0;};
      await control(api,copy,Date.now(),async()=>{});
      const result={dryRun:true,wouldDispatch,...summary(copy,api.calls)};
      step="save";
      await save(c.lease,state,null,result);
      return Response.json(result);
    }
    await control(api,state,Date.now(),checkpoint);
    step="indicateurs";
    await replicateMetrics(state,c.lease,Date.now());
    step="alerte";
    await alert(state,Date.now(),c.expiry,checkpoint,body=>owner(c.manager,body));
    const out=summary(state,api.calls);
    step="save";
    await save(c.lease,state,null,out);
    return Response.json(out);
  }catch(error){
    // Étape uniquement : les données GitHub et les secrets restent hors des journaux.
    const code=error instanceof Error&&/^storage_\d{3}$|^expired lease$/.test(error.message)?
      error.message:"internal";
    console.error(JSON.stringify({event:"github-watchdog-cycle-failed",step,code}));
    return Response.json({failure:"internal"},{status:500});
  }
});
