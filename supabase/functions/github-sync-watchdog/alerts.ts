import {hour,minute} from "./engine.ts";
import type {State,Save} from "./engine.ts";
import {flows} from "./github.ts";

export function quiet(now:number) {
  const local=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Paris",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(now);
  return local<"08:00"||local>="22:30";
}
export type Notice={incident:boolean;expiry?:string;body:string};
const reasons:Record<string,string>={
  authentication:"jeton refusé",permission:"droits GitHub insuffisants",missing_token:"jeton absent",
  rate_limit:"quota GitHub",github_unavailable:"GitHub indisponible",network:"réseau indisponible",
  partial:"rapport hippique incomplet",failed:"exécution échouée",blocked:"exécution bloquée",
  running:"exécution en attente",cooldown:"relances suspendues"
};
export function due(state:State,now:number,fallback:string):Notice|undefined {
  const n=state.notice||{};
  if(quiet(now)||now<(n.retry||0))return;
  const problems:string[]=[];
  for(const key of flows){
    const t=state[key];
    if(!t?.since||now-t.since<45*minute)continue;
    const cause=state.reason||t.lastError||t.latest?.quality==="partial"&&"partial"||t.status;
    problems.push((key==="sync"?"Synchronisation":"Partants")+" ("+(reasons[cause]||"succès non confirmé")+")");
  }
  for(const [provider,outage] of Object.entries(state.sync?.providers||{}))
    if(outage.reports>=2&&outage.at-outage.since>=90*minute&&now-outage.at<=2*hour)
      problems.push(provider+" (source indisponible sur plusieurs rapports)");
  const texts:string[]=[];
  const incident=!!problems.length && now-(n.incident||0)>=24*hour;
  if(incident)texts.push("Depuis au moins 45 min · "+problems.join(", ")+".");
  const expires=state.expires||Date.parse(fallback+"T00:00:00Z");
  const left=(expires-now)/(24*hour);
  const milestone=[1,7,30].find(d=>left>0&&left<=d);
  let expiry:string|undefined;
  if(milestone&&n.expiry!==expires+"/"+milestone){
    expiry=expires+"/"+milestone;
    const when=new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Paris",dateStyle:"short"}).format(expires);
    texts.push("Jeton GitHub à renouveler avant le "+when+".");
  }
  if(texts.length)return {incident,expiry,body:texts.join(" ")};
}
export async function alert(state:State,now:number,fallback:string,save:Save,
    send:(body:string)=>Promise<string>) {
  const plan=due(state,now,fallback);
  if(!plan)return;
  const id=crypto.randomUUID();
  const n=state.notice??={};
  n.retry=now+hour;
  await save({id,workflow:"notice",status:"reserved"});
  let delivery="unconfirmed";
  try{delivery=await send(plan.body);}catch{/* No recipient, token, or provider error in logs. */}
  n.delivery=delivery;
  if(["web","android"].includes(delivery)){
    if(plan.incident)n.incident=now;
    if(plan.expiry)n.expiry=plan.expiry;
    n.tries=0;delete n.retry;
  }else{
    n.tries=Math.min(4,(n.tries||0)+1);
    n.retry=now+Math.pow(2,n.tries-1)*hour;
  }
  await save({id,workflow:"notice",status:"completed",conclusion:delivery});
}
