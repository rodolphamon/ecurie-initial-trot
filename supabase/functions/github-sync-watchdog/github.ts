// GitHub Actions only. Neither redirect targets, error bodies nor credentials are logged.
export type Flow = "sync" | "discovery";
export const flows: Flow[] = ["sync", "discovery"];
const api = "https://api.github.com/repos/rodolphamon/ecurie-initial-trot/actions";
const workflows = {sync:"verifier-partants-pmu.yml", discovery:"decouvrir-partants-pmu.yml"};
const reports = {sync:"coherence-github-supabase", discovery:"PMU-entire-roster-discovery"};
const base = (flow:Flow) => "/workflows/" + workflows[flow];
const validID = (id:unknown) => Number.isSafeInteger(id) && Number(id)>0;
const downloadLimit=262144;
const decoder=new TextDecoder();
export type Run = {
  id:number; attempt:number; event:string; created:number; updated:number;
  status:string; conclusion:string|null; branch:string; path:string;
};
export type Proof = {
  run:number; attempt:number; at:number; quality:string;
  checked?:number; programmed?:number; roster?:number;
  artifact?:number; job?:number; source?:"artifact"|"logs";
  matches?:number; errors?:number; missing?:number; sourceIssues?:number;
  unavailableProviders?:string[];
  retry?:"scheduled";
};
export class Fault extends Error {
  code:string; until:number;
  constructor(code:string, until=0) {super(code); this.code=code; this.until=until;}
}
export function normalize(raw:any):Run {
  if(!validID(raw?.id)||!validID(raw.run_attempt)||!Date.parse(raw.updated_at)||
     !Date.parse(raw.created_at)||typeof raw.status!=="string") throw new Fault("invalid_run");
  return {id:raw.id,attempt:raw.run_attempt,event:raw.event,created:Date.parse(raw.created_at),
    updated:Date.parse(raw.updated_at),status:raw.status,conclusion:raw.conclusion,
    branch:raw.head_branch,path:raw.path};
}
export function production(flow:Flow,r:Run) {
  return r.branch==="main" && r.path===".github/workflows/"+workflows[flow] &&
    ["schedule","workflow_dispatch","push"].includes(r.event);
}
export function coverage(doc:any, start=0, end=0, legacyLog=false) {
  if(!doc||typeof doc.complete!=="boolean"||!Array.isArray(doc.errors)||!Array.isArray(doc.matches))
    throw new Fault("report_format");
  const {checked_races:checked,programmed_races:programmed,roster_count:roster}=doc;
  if(![checked,programmed,roster].every(n=>Number.isSafeInteger(n)&&n>=0)||checked>programmed||
    doc.matches.some((m:any)=>!m||typeof m.slug!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(m.date)||
      !/^R\d+C\d+$/.test(m.course)||!validID(m.numero)||typeof m.known!=="boolean"))
    throw new Fault("report_format");
  if(!legacyLog && (!Number.isSafeInteger(doc.days)||!timestampInJob(doc.checked_at,start,end)))
    throw new Fault("report_timestamp");
  const full=doc.complete && checked>0 && checked===programmed && roster>0 &&
    (legacyLog||doc.days>=3) && doc.errors.length===0;
  return {quality:full?"ok":"partial",checked,programmed,roster,matches:doc.matches.length,
    errors:doc.errors.length,missing:doc.matches.filter((m:any)=>!m.known).length};
}

function timestampInJob(value:string,start:number,end:number) {
  const at=Date.parse(value);
  return !!at && at>=start-5000 && at<=end+60000;
}

export function discoveryHandoff(doc:any,start:number,end:number,legacyLog=false) {
  const details=coverage(doc,start,end,legacyLog);
  if(!Array.isArray(doc.handoff_pending)||
     (doc.handoff_issues!==undefined&&!Array.isArray(doc.handoff_issues)))throw new Fault("handoff_format");
  if(doc.handoff_status!==undefined&&(!["success","partial"].includes(doc.handoff_status)||
     !timestampInJob(doc.handoff_checked_at,start,end)))throw new Fault("handoff_format");
  const missing=doc.handoff_pending.length, issues=doc.handoff_issues?.length??0;
  return {...details,missing,errors:details.errors+issues,
    quality:missing||issues||doc.handoff_status==="partial"?"partial":details.quality};
}

export function syncCoverage(sync:any,sources:any,cycle?:any) {
  if(!sync||!validID(sync.contributions_lues)||!Array.isArray(sync.chevaux_a_synchroniser)||
    !Array.isArray(sync.resultats_a_synchroniser)||!Array.isArray(sync.anomalies)||
    !sources||!Array.isArray(sources.anomalies)||!Array.isArray(sources["écritures"])||
    ![sources["réunions_PMH_LeTROT_lues"],sources.courses_France_Galop_lues]
      .every(n=>Number.isSafeInteger(n)&&n>=0))throw new Fault("report_format");
  const unavailableProviders=[["France Galop",sources.courses_France_Galop_lues],
    ...(sources.LeTROT_statut==="suspendu_en_attente_API"?[]:[["LeTROT",sources["réunions_PMH_LeTROT_lues"]]]),
    ...(sources.Geny?[["Geny",sources.Geny.checked]]:[])].filter(([name,pages])=>
      pages===0&&sources.anomalies.some((issue:any)=>issue?.source===name)).map(([name])=>name as string);
  const hasCycle=Array.isArray(cycle?.errors)&&validID(cycle.roster_count)&&
    Date.parse(cycle.finished_at)>=Date.parse(cycle.started_at);
  const fullCycle=hasCycle&&cycle.status==="success"&&cycle.errors.length===0;
  const partial=sync.anomalies.length || (cycle!==undefined&&!fullCycle) ||
    (sources.status && (sources.status!=="success" || !fullCycle));
  const retry=hasCycle&&cycle.status==="partial"&&cycle.errors.length>0&&cycle.retry==="scheduled"
    ? "scheduled" as const : undefined;
  return {quality:partial?"partial":"ok",errors:cycle?.errors?.length??sync.anomalies.length,
    sourceIssues:sources.anomalies.length,checked:sync.contributions_lues,unavailableProviders,retry};
}

function logReports(log:string) {
  const docs: Record<string,any>={};
  for(const entry of log.split("\n")){
    const match=entry.match(/^(\S+) (?:EI_(?:DISCOVERY_REPORT|COHERENCE_CYCLE) )?(\{.*\})\s*$/);
    if(!match||!Date.parse(match[1]))continue;
    try{
      const doc=JSON.parse(match[2]);
      if("roster_count" in doc)docs.discovery={...doc,log_at:match[1]};
      if("contributions_lues" in doc)docs.sync=doc;
      if("courses_France_Galop_lues" in doc)docs.sources=doc;
      if("contribution_rows" in doc&&"cycle_id" in doc)docs.cycle=doc;
    }catch{ /* Une ligne tronquée ne prouve rien. */ }
  }
  return docs;
}

async function boundedBody(response:Response,limit:number) {
  if(Number(response.headers.get("content-length"))>limit||!response.body){
    await response.body?.cancel();
    throw new Fault("report_size");
  }
  const reader=response.body.getReader(), chunks:Uint8Array[]=[];
  let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>limit){await reader.cancel();throw new Fault("report_size");}
      chunks.push(value);
    }
  }catch(error){
    if(error instanceof Fault)throw error;
    throw new Fault("report_network");
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return bytes;
}

export function httpFault(response:Response, now:number, message="") {
  const h=response.headers, s=response.status;
  const retry=h.get("retry-after"), reset=Number(h.get("x-ratelimit-reset"))*1000;
  const date=retry ? (/^\d+$/.test(retry)?now+Number(retry)*1000:Date.parse(retry)) : 0;
  if(s===429 || (s===403&&(retry||h.get("x-ratelimit-remaining")==="0"||/rate limit|abuse detection/i.test(message)))) {
    return new Fault("rate_limit",Math.max(now+60000,date||0,h.get("x-ratelimit-remaining")==="0"?reset+10000:0));
  }
  if(s===401||s===403)return new Fault(s===401?"authentication":"permission");
  if(s>=500||s===408)return new Fault("github_unavailable",date||0);
  return new Fault("github_"+s);
}

export class GitHub {
  token:string; unzip:(data:Uint8Array)=>any; expires=0; calls=0; limitUntil=0;
  constructor(token:string, unzip:(data:Uint8Array)=>any){this.token=token;this.unzip=unzip;}
  async request(path:string, method="GET") {
    if(!this.token)throw new Fault("missing_token");
    if(this.limitUntil>Date.now())throw new Fault("rate_limit",this.limitUntil);
    this.calls++;
    const res=await fetch(api+path,{
      method,redirect:"manual",signal:AbortSignal.timeout(6500),
      headers:{Accept:"application/vnd.github+json","User-Agent":"EI-Sync-Watchdog",
        "X-GitHub-Api-Version":"2026-03-10", Authorization:"Bearer "+this.token,"Content-Type":"application/json"},
      body:method==="POST"?JSON.stringify({ref:"main"}):undefined
    }).catch(()=>{throw new Fault("network")});
    const h=res.headers;
    const exp=Date.parse((h.get("github-authentication-token-expiration")||"").replace(" UTC","Z").replace(" ","T"));
    if(exp)this.expires=exp;
    if(h.get("x-ratelimit-remaining")==="0")this.limitUntil=(Number(h.get("x-ratelimit-reset"))*1000||Date.now()+60000)+10000;
    if(!res.ok&&!(res.status===302&&/\/(?:zip|logs)$/.test(path))) {
      const msg=res.status===403?await res.text().catch(()=>""):"";
      if(res.status!==403)await res.body?.cancel();
      throw httpFault(res,Date.now(),msg);
    }
    return res;
  }
  async json(path:string) {
    return await (await this.request(path)).json().catch(()=>{throw new Fault("github_response")});
  }
  async list(flow:Flow, filter="", count=3) {
    const data=await this.json(base(flow)+"/runs?exclude_pull_requests=true&per_page="+count+filter);
    if(!Array.isArray(data?.workflow_runs))throw new Fault("invalid_list");
    return data.workflow_runs.map(normalize) as Run[];
  }
  async get(id:number) {return normalize(await this.json("/runs/"+id));}

  // Only on a stale workflow. Also catch an older run hidden below the recent page.
  async busy(flow:Flow) {
    for(const status of ["waiting","pending","requested","queued","in_progress"]) {
      const [run]=await this.list(flow,"&branch=main&status="+status,1);
      if(run)return run;
    }
  }
  async dispatch(flow:Flow) {
    const res=await this.request(base(flow)+"/dispatches","POST");
    // 2026-03-10 returns the id. Never blindly repeat a 204 or a lost response.
    if(res.status===204)return 0;
    const out=await res.json().catch(()=>null);
    return validID(out?.workflow_run_id)?out.workflow_run_id:0;
  }
  async inspect(flow:Flow,r:Run):Promise<Proof> {
    const jobs=await this.json("/runs/"+r.id+"/attempts/"+r.attempt+"/jobs?per_page=5");
    const list=Array.isArray(jobs?.jobs)?jobs.jobs:[];
    const job=list.find((j:any)=>j.name===(flow==="sync"?"verifier":"discovery"));
    const handoff=flow==="discovery"?list.find((j:any)=>j.name==="handoff"):undefined;
    const publication=handoff||job;
    const at=Date.parse(publication?.completed_at),start=Date.parse(job?.started_at);
    if(!at||!start||at<start||at>Date.now()+60000||![job,publication].every(step=>
      validID(step?.id)&&["success","failure"].includes(step?.conclusion)&&step.run_id===r.id))
      throw new Fault("job_unverified");
    const good=(prefix:string,step=job)=>Array.isArray(step.steps)&&step.steps.some((s:any)=>
      typeof s?.name==="string"&&s.name.startsWith(prefix)&&s.conclusion==="success");
    const proof={run:r.id,attempt:r.attempt,at,quality:"ok",job:publication.id};
    const proven = (details:ReturnType<typeof coverage>|ReturnType<typeof syncCoverage>) => ({
      ...proof,...details,quality:r.conclusion==="success"?details.quality:"partial",
    });
    if(flow==="sync"){
      if(!good("Tester les fusions")||!good("Répliquer et relire le fichier publié"))
        return {...proof,quality:"missing_sync"};
    }else if(!good("Rechercher indépendamment")||!good("Rendre visibles les trous")){
      return {...proof,quality:"missing_scan"};
    }else if(handoff&&handoff.conclusion==="success"&&!good("Vérifier les deux bases",handoff)){
      return {...proof,quality:"missing_handoff"};
    }
    let artifacts:any[]=[];
    try {
      const list=await this.json("/runs/"+r.id+"/artifacts?per_page=30");
      if(Array.isArray(list?.artifacts))artifacts=list.artifacts;
    }catch(error){
      if(error instanceof Fault&&error.code==="rate_limit")throw error;
    }
    const reportName=handoff?"PMU-handoff-verification":reports[flow];
    const art=artifacts.filter((a:any)=>a.name===reportName&&!a.expired&&
      a.workflow_run?.id===r.id&&timestampInJob(a.created_at,start,at)&&validID(a.id))
      .sort((a:any,b:any)=>Date.parse(b.created_at)-Date.parse(a.created_at)||b.id-a.id)[0];
    if(art&&art.size_in_bytes>0&&art.size_in_bytes<=downloadLimit){
      try{
        const bytes=await this.download("/artifacts/"+art.id+"/zip");
        if(bytes.length!==art.size_in_bytes)throw new Fault("report_size");
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
        if(art.digest!=="sha256:"+hash)throw new Fault("report_digest");
        const docs=this.unzip(bytes);
        const doc=docs["partants-discovery.json"];
        const details=flow==="sync"?
          syncCoverage(docs["coherence-partants.json"],docs["coherence-sources.json"],docs["coherence-cycle.json"]):
          handoff?discoveryHandoff(doc,start,at):coverage(doc,start,at);
        return {...proven(details),source:"artifact",artifact:art.id};
      }catch(error){
        if(error instanceof Fault&&error.code==="rate_limit")throw error;
      }
    }
    const docs=logReports(decoder.decode(await this.download("/jobs/"+publication.id+"/logs")));
    if(flow==="sync")return {...proven(syncCoverage(docs.sync,docs.sources,docs.cycle)),source:"logs"};
    if(!timestampInJob(docs.discovery?.log_at,start,at))throw new Fault("report_timestamp");
    const legacy=!docs.discovery.checked_at;
    const discovery=handoff?discoveryHandoff(docs.discovery,start,at,legacy):coverage(docs.discovery,start,at,legacy);
    return {...proven(discovery),source:"logs"};
  }

  async download(path:string) {
    const hop=await this.request(path);
    if(hop.ok)return boundedBody(hop,downloadLimit);
    const location=hop.headers.get("location");
    await hop.body?.cancel();
    let url:URL;
    try {url=new URL(location||"about:blank");}catch{throw new Fault("report_origin");}
    if(url.protocol!=="https:"||url.port||url.username||url.password||
      !/(\.blob\.core\.windows\.net|\.actions\.githubusercontent\.com|\.githubusercontent\.com)$/.test(url.hostname))
      throw new Fault("report_origin");
    const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(7000)}).catch(()=>{throw new Fault("report_network")});
    if(!res.ok){await res.body?.cancel();throw new Fault("report_download");}
    return boundedBody(res,downloadLimit);
  }
}
