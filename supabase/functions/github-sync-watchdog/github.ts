// GitHub Actions only. Neither redirect targets, error bodies nor credentials are logged.
export type Flow = "sync" | "discovery";
export const flows: Flow[] = ["sync", "discovery"];
const api = "https://api.github.com/repos/rodolphamon/ecurie-initial-trot/actions";
const workflows = {sync:"verifier-partants-pmu.yml", discovery:"decouvrir-partants-pmu.yml"};
const base = (flow:Flow) => "/workflows/" + workflows[flow];
const validID = (id:unknown) => Number.isSafeInteger(id) && Number(id)>0;
export type Run = {
  id:number; attempt:number; event:string; created:number; updated:number;
  status:string; conclusion:string|null; branch:string; path:string;
};
export type Proof = {
  run:number; attempt:number; at:number; quality:string;
  checked?:number; programmed?:number; roster?:number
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
export function coverage(doc:any) {
  const {checked_races:checked,programmed_races:programmed,roster_count:roster}=doc;
  if(![checked,programmed,roster].every(n=>Number.isSafeInteger(n)&&n>=0))throw new Fault("report_format");
  const full=doc.complete===true && checked>0 && checked===programmed && roster>0 &&
    doc.days>=3 && Array.isArray(doc.errors) && doc.errors.length===0;
  return {quality:full?"ok":"partial",checked,programmed,roster};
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
    if(!res.ok&&!(res.status===302&&path.endsWith("/zip"))) {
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
      const [run]=await this.list(flow,"&status="+status,1);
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
    const job=jobs?.jobs?.find((j:any)=>j.name===(flow==="sync"?"verifier":"discovery"));
    const at=Date.parse(job?.completed_at);
    if(!at||at>Date.now()+60000||job?.conclusion!=="success"||job.run_id!==r.id)throw new Fault("job_unverified");
    const good=(prefix:string)=>job.steps?.some((s:any)=>s.name.startsWith(prefix)&&s.conclusion==="success");
    const proof={run:r.id,attempt:r.attempt,at,quality:"ok"};
    if(flow==="sync"){
      if(!good("Tester les fusions")||!good("Répliquer et relire le fichier publié"))proof.quality="missing_sync";
      return proof;
    }
    if(!good("Rechercher indépendamment")||!good("Rendre visibles les trous"))return {...proof,quality:"missing_scan"};
    // The scan accepts a partial PMU response. Read only the small, new discovery
    // artifact once, never synchronization archives, logs or arbitrary redirect URLs.
    const list=await this.json("/runs/"+r.id+"/artifacts?name=PMU-entire-roster-discovery&per_page=5");
    const art=list?.artifacts?.find((a:any)=>a.name==="PMU-entire-roster-discovery"&&!a.expired&&
      a.workflow_run?.id===r.id&&Date.parse(a.created_at)>=Date.parse(job.started_at)-5000);
    if(!art||!validID(art.id)||!(art.size_in_bytes>0&&art.size_in_bytes<=262144))throw new Fault("report_missing");
    const hop=await this.request("/artifacts/"+art.id+"/zip");
    const url=new URL(hop.headers.get("location")||"about:blank");
    await hop.body?.cancel();
    if(url.protocol!=="https:"||!/(\.blob\.core\.windows\.net|\.actions\.githubusercontent\.com|\.githubusercontent\.com)$/.test(url.hostname))throw new Fault("report_origin");
    const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(7000)}).catch(()=>{throw new Fault("report_network")});
    if(!res.ok||Number(res.headers.get("content-length"))>262144)throw new Fault("report_download");
    const bytes=new Uint8Array(await res.arrayBuffer());
    if(bytes.length!==art.size_in_bytes)throw new Fault("report_size");
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
    if(art.digest!=="sha256:"+hash)throw new Fault("report_digest");
    try{return {...proof,...coverage(this.unzip(bytes))};}catch{throw new Fault("report_format");}
  }
}
