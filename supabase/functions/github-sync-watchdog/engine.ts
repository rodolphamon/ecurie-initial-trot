import {Fault,flows,production} from "./github.ts";
import type {Flow,GitHub,Proof,Run} from "./github.ts";

export const minute=60000, hour=60*minute;
export type Intent={id:string; workflow:Flow; sent:number; before:number; run?:number};
export type Track={
  last?:Proof; cache:Proof[]; pending?:Intent; status:string; since?:number;
  errors:number; lastError?:string; pause?:number; attempts:number[]; active?:number;
  latest?:Proof; lastAttempt?:{run?:number;conclusion:string}; checked?:number;
  observed?:{run:number;status:string;conclusion:string|null};
  providers?:Record<string,{since:number;at:number;reports:number}>;
};
export type State={
  sync?:Track; discovery?:Track; expires?:number; pause?:number; reason?:string;
  notice?:{incident?:number;expiry?:string;retry?:number;delivery?:string;tries?:number};
  metrics?:{at:number; status:"ok"|"unavailable"; gains?:number; records?:number};
};
export type Event={id:string;workflow:Flow|"notice";run?:number;status:string;conclusion?:string};
export type Save=(event?:Event)=>Promise<void>;
export type API=Pick<GitHub,"list"|"get"|"inspect"|"busy"|"dispatch"|"expires"|"limitUntil">;
// Le contrôle de cohérence est planifié à :43 et :53, avec un trou normal
// de 50 minutes. Le superviseur intervient quand l'ordonnanceur ne répond plus.
const syncMaxAge=65*minute;
export function fresh(p:Proof|undefined,now:number,flow:Flow="discovery") {
  const maxAge=flow==="sync"?syncMaxAge:hour;
  return !!p&&p.quality==="ok"&&now-p.at<=maxAge;
}
const green=(r:Run)=>r.status==="completed"&&r.conclusion==="success";
const failed=(r:Run)=>r.status==="completed"&&["failure","timed_out","startup_failure","action_required","cancelled","stale"].includes(r.conclusion||"");
const cooldown=(count:number)=>[15,30,60,120][Math.min(3,Math.max(0,count-1))]*minute;
const auth=(code:string)=>["authentication","permission","missing_token"].includes(code);

function recordFailure(t:Track,f:Fault,now:number) {
  t.since??=now;
  t.errors++;
  t.status="error"; t.lastError=f.code;
  t.pause=Math.max(f.until,now+cooldown(t.errors));
}
function healthy(t:Track) {
  t.status="fresh"; t.errors=0; t.attempts=[];
  delete t.lastError; delete t.since; delete t.pause;
}
async function proof(api:API,t:Track,flow:Flow,r:Run) {
  let p=t.cache.find(p=>p.run===r.id&&p.attempt===r.attempt&&p.source);
  if(!p){
    p=await api.inspect(flow,r);
    t.cache=[p,...t.cache].slice(0,6);
  }
  if(!t.latest||p.at>=t.latest.at){
    if(flow==="sync"&&p.unavailableProviders&&(!t.latest?.source||p.at>t.latest.at)){
      const local=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Paris",hour:"2-digit",
        minute:"2-digit",hourCycle:"h23"}).format(p.at);
      const problems:NonNullable<Track["providers"]>={};
      if(local>="08:00"&&local<"22:30")for(const name of p.unavailableProviders){
        const previous=t.providers?.[name];
        problems[name]=previous&&p.at-previous.at<=2*hour?
          {since:previous.since,at:p.at,reports:previous.reports+1}:{since:p.at,at:p.at,reports:1};
      }
      t.providers=problems;
    }
    t.latest=p;
  }
  if(green(r)&&p.quality==="ok"&&(!t.last||p.at>=t.last.at))t.last=p;
  return p;
}

async function settle(t:Track,save:Save,status:string,conclusion:string) {
  const intent=t.pending!;
  t.lastAttempt={run:intent.run,conclusion};
  delete t.pending;
  await save({id:intent.id,workflow:intent.workflow,run:intent.run,status,conclusion});
}
async function follow(api:API,t:Track,list:Run[],now:number,save:Save) {
  const intent=t.pending!;
  const flow=intent.workflow;
  if(!intent.run){
    const candidates=list.filter(r=>r.id>intent.before&&r.created>=intent.sent-15000&&
      r.created<=intent.sent+5*minute&&production(flow,r)&&r.event==="workflow_dispatch");
    if(candidates.length===1)intent.run=candidates[0].id;
    else if(now-intent.sent<30*minute){t.status="reconciling";return;}
    else {await settle(t,save,"uncertain","no_unique_id");return;}
  }
  let r=list.find(r=>r.id===intent.run);
  if(!r){
    try{r=await api.get(intent.run);}
    catch(e){
      if(e instanceof Fault&&e.code==="github_404"&&now-intent.sent>=30*minute){
        await settle(t,save,"missing","deleted_or_lost");return;
      }
      throw e;
    }
  }
  if(!production(flow,r)||r.id!==intent.run||r.event!=="workflow_dispatch")throw new Fault("run_mismatch");
  if(r.status!=="completed"){
    t.active=r.id; t.status=now-r.created>30*minute?"blocked":"running";
    await save({id:intent.id,workflow:flow,run:r.id,status:r.status});return;
  }
  let result=r.conclusion||"unknown";
  if(green(r)){
    try{
      const p=await proof(api,t,flow,r);
      if(p.quality!=="ok")result=p.quality;
    }catch(e){
      // A late artifact can appear on the next poll. Never hang on a deleted artifact.
      if(!(e instanceof Fault)||auth(e.code)||e.code==="rate_limit"||now-r.updated<30*minute)throw e;
      result="unverified";
    }
  }
  await settle(t,save,"completed",result);
}

async function check(api:API,flow:Flow,t:Track,now:number,save:Save) {
  t.checked=now; delete t.active;
  const list=(await api.list(flow,"&branch=main")).filter(r=>production(flow,r))
    .sort((a,b)=>b.created-a.created||b.id-a.id);
  const newest=list[0];
  if(newest)t.observed={run:newest.id,status:newest.status,conclusion:newest.conclusion};
  if(t.pending)await follow(api,t,list,now,save);
  if(newest&&failed(newest)&&newest.updated>=(t.last?.at||0)){
    try {await proof(api,t,flow,newest);}
    catch(e){
      if(!(e instanceof Fault)||auth(e.code)||e.code==="rate_limit")throw e;
      // Une interruption peut précéder la création de l'archive.
    }
  }
  const completed=list.filter(r=>production(flow,r)&&green(r));
  if(!completed.length&&!fresh(t.last,now,flow)){
    const older=await api.list(flow,"&branch=main&status=success",3);
    completed.push(...older.filter(r=>production(flow,r)&&green(r)));
  }
  // Inspect the newest success, and another recent one if the first was partial.
  for(const r of completed) {
    if(t.last&&r.updated<t.last.at)break;
    try{
      const p=await proof(api,t,flow,r);
      if(p.quality==="ok")break;
    }catch(e){
      if(!(e instanceof Fault)||auth(e.code)||e.code==="rate_limit"||r.updated>=now-hour)throw e;
      // An expired historical artifact cannot make a run fresh. Allow a new scan.
      t.lastError=e.code;break;
    }
  }
  const busy=list.find(r=>r.status!=="completed");
  const failure=newest&&failed(newest)&&newest.updated>=(t.last?.at||0);
  const partial=t.latest&&t.latest.quality!=="ok"&&t.latest.at>=(t.last?.at||0);
  if(fresh(t.last,now,flow)&&!failure&&!partial){
    healthy(t);
    if(t.pending)t.status="following";
    return;
  }
  t.since??=now;
  if(t.pending)return;
  if(busy){t.status=now-busy.created>30*minute?"blocked":"running";t.active=busy.id;return;}
  // Une relance immédiate répéterait les mêmes lectures incomplètes.
  // Un nouveau rapport doit arriver à l'heure prévue, sinon le cycle est relancé.
  if(flow==="sync"&&newest&&green(newest)&&t.latest?.run===newest.id&&
      t.latest.quality==="partial"&&t.latest.retry==="scheduled"&&now-t.latest.at<=syncMaxAge){
    t.status="partial"; t.errors=0; delete t.lastError;
    return;
  }
  if((failure||partial)&&now-(failure?newest.updated:t.latest!.at)<15*minute){
    t.status=failure?"failed":"partial";
    return;
  }
  // Rolling window independent of API retry delays. After 3 starts cool off until
  // a slot actually frees up. A verified success immediately closes the incident.
  t.attempts=t.attempts.filter(at=>now-at<3*hour);
  if(t.attempts.length>=3){t.status="cooldown";return;}
  if(t.attempts.length&&now-t.attempts[t.attempts.length-1]<cooldown(t.attempts.length)){
    t.status="backoff";return;
  }
  const hidden=await api.busy(flow);
  if(hidden){t.active=hidden.id;t.status=now-hidden.created>30*minute?"blocked":"running";return;}
  const intent:Intent={id:crypto.randomUUID(),workflow:flow,sent:now,before:Math.max(0,...list.map(r=>r.id))};
  t.status="dispatching";t.pending=intent;t.attempts.push(now);
  await save({id:intent.id,workflow:flow,status:"reserved"});
  let id:number;
  try{id=await api.dispatch(flow);}
  catch(e){
    if(!(e instanceof Fault))throw e;
    if(["network","github_unavailable"].includes(e.code)){
      await save({id:intent.id,workflow:flow,status:"uncertain",conclusion:e.code});
    }else{
      await settle(t,save,"rejected",e.code);
    }
    throw e;
  }
  if(id)intent.run=id;
  t.status=id?"dispatched":"reconciling";
  await save({id:intent.id,workflow:flow,status:t.status,run:id||undefined});
}

export async function control(api:API,state:State,now:number,save:Save) {
  if((state.pause||0)>now)return;
  delete state.pause;delete state.reason;
  for(const flow of flows){
    const t:Track=state[flow]??={cache:[],attempts:[],status:"new",errors:0};
    if((t.pause||0)>now)continue;
    delete t.pause;
    try{await check(api,flow,t,now,save);}
    catch(e){
      if(!(e instanceof Fault))throw e; // Database errors must fail closed.
      recordFailure(t,e,now);
      if(auth(e.code)||e.code==="rate_limit"||e.code==="github_unavailable"||e.code==="network"){
        state.reason=e.code;state.pause=t.pause;
      }
    }
    if(api.expires)state.expires=api.expires;
    if(api.limitUntil>now){
      state.pause=Math.max(state.pause||0,api.limitUntil);state.reason="rate_limit";
    }
    if(state.pause)break;
  }
}
export function summary(state:State,calls:number) {
  const out:any={calls};
  for(const flow of flows){
    const t=state[flow];
    if(t)out[flow]={status:t.status,success:t.last?.run,at:t.last?.at,active:t.pending?.run||t.active,
      error:t.lastError,quality:t.latest?.quality,observed:t.observed,report:t.latest,providers:t.providers};
  }
  if(state.reason)out.pause=state.reason;
  if(state.expires)out.tokenExpiry=new Date(state.expires).toISOString();
  if(state.metrics)out.metrics=state.metrics;
  return out;
}
