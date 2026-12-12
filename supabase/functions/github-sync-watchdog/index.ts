import {unzipSync} from "npm:fflate@0.8.2";
import {env,start,save} from "./db.ts";
import {GitHub} from "./github.ts";
import {control,summary} from "./engine.ts";
import type {Save,State} from "./engine.ts";
import {alert} from "./alerts.ts";
import {owner} from "./owner.ts";

function report(bytes:Uint8Array) {
  const filename="partants-discovery.json";
  const files=unzipSync(bytes,{filter:f=>f.name===filename && f.originalSize<=1048576});
  return JSON.parse(new TextDecoder().decode(files[filename]));
}
Deno.serve(async req=>{
  try{
    const c=await start(req);
    if(!c)return new Response(null,{status:401});
    if(c.busy)return Response.json({busy:true});
    const state:State=c.state;
    const checkpoint:Save=(event)=>save(c.lease,state,event);
    const api=new GitHub(env("GITHUB_WATCHDOG_TOKEN").trim(),report);
    if(c.source==="probe"){
      const copy=structuredClone(state);
      const wouldDispatch:string[]=[];
      api.dispatch=async flow=>{wouldDispatch.push(flow);return 0;};
      await control(api,copy,Date.now(),async()=>{});
      const result={dryRun:true,wouldDispatch,...summary(copy,api.calls)};
      await save(c.lease,state,null,result);
      return Response.json(result);
    }
    await control(api,state,Date.now(),checkpoint);
    await alert(state,Date.now(),c.expiry,checkpoint,body=>owner(c.manager,body));
    const out=summary(state,api.calls);
    await save(c.lease,state,null,out);
    return Response.json(out);
  }catch{
    // Do not leak signed URLs, headers, request bodies or device details.
    return Response.json({failure:"internal"},{status:500});
  }
});
