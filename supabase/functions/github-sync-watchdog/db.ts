export const env=(name:string)=>Deno.env.get(name)||"";
export async function db(path:string, data?:unknown) {
  const key=env("SUPABASE_SERVICE_ROLE_KEY");
  const res=await fetch(env("SUPABASE_URL")+"/rest/v1/"+path,{
    method:data?"POST":"GET", headers:{"content-type":"application/json",apikey:key,authorization:"Bearer "+key},
    body:data?JSON.stringify(data):undefined, signal:AbortSignal.timeout(6000), redirect:"error"
  });
  if(!res.ok) throw new Error("storage_"+res.status);
  return await res.json();
}
export async function start(req:Request) {
  const ticket=req.headers.get("x-ei-tick");
  if(req.method!=="POST"||!ticket||!/^[a-f0-9-]{72}$/.test(ticket))return null;
  return await db("rpc/ei_watchdog_begin",{p_ticket:ticket});
}
export async function save(lease:string,state:unknown,event:unknown=null,result:unknown=null) {
  const ok=await db("rpc/ei_watchdog_save",{p_lease:lease,p_state:state,p_event:event,p_result:result});
  if(ok!==true)throw new Error("expired lease");
}
