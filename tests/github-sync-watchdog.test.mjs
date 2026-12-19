// node --experimental-strip-types --test tests/github-sync-watchdog.test.mjs
// No network. These fakes deliberately cannot reach GitHub, Supabase or a phone.
import test from "node:test";
import assert from "node:assert/strict";
import {control,minute,hour} from "../supabase/functions/github-sync-watchdog/engine.ts";
import {coverage,Fault,httpFault,GitHub} from "../supabase/functions/github-sync-watchdog/github.ts";
import {alert,due,quiet} from "../supabase/functions/github-sync-watchdog/alerts.ts";
import {start} from "../supabase/functions/github-sync-watchdog/db.ts";

const now=Date.parse("2026-12-12T10:00:00Z");
const expiry="2027-03-12";
const iso=time=>new Date(time).toISOString();
const run=(id,age,flow="sync",over={})=>({
  id,attempt:1,event:"workflow_dispatch",created:now-age-30000,updated:now-age,status:"completed",conclusion:"success",
  branch:"main",path:".github/workflows/"+(flow==="sync"?"verifier":"decouvrir")+"-partants-pmu.yml",...over
});
function fixture() {
  const starts=[], events=[], state={};
  const runs={sync:[run(11,66*minute)],discovery:[run(13,0,"discovery")]};
  const api={
    expires:Date.parse(expiry),limitUntil:0,
    list:async flow=>runs[flow],busy:async()=>undefined,
    inspect:async(_,r)=>({run:r.id,attempt:r.attempt,at:r.updated,
      quality:r.quality||"ok",source:"artifact"}),
    get:async()=>{throw new Fault("github_404");},
    dispatch:async flow=>{starts.push(flow);return 20+starts.length;}
  };
  const save=async e=>events.push(structuredClone(e));
  const check=(at=now)=>control(api,state,at,save);
  return {runs,api,state,starts,events,check,save};
}
test("65 minutes exactement, aucun départ. 65 minutes et 1 ms, une relance",async()=>{
  const x=fixture();x.runs.sync=[run(11,65*minute)];
  await x.check();assert.equal(x.starts.length,0);
  await x.check(now+1);assert.deepEqual(x.starts,["sync"]);
  assert.deepEqual(x.events.map(e=>e.status),["reserved","dispatched"]);
  assert.equal(x.state.sync.pending.run,21);
});
test("suivi du run exact, aucune relance si déjà en cours, retour au vert",async()=>{
  const x=fixture();await x.check();
  x.runs.sync.unshift(run(21,0,"sync",{status:"in_progress",conclusion:null}));
  await x.check(now+minute);assert.equal(x.state.sync.active,21);
  x.runs.sync[0]=run(21,-2*minute);
  await x.check(now+3*minute);assert.equal(x.state.sync.status,"fresh");
  assert.equal(x.state.sync.last.run,21);assert.equal(x.events.at(-1).conclusion,"success");
  assert.equal(x.state.sync.pending,undefined);assert.equal(x.starts.length,1);
});
test("une exécution masquée plus ancienne bloque la relance",async()=>{
  for(const status of ["in_progress","queued","waiting","pending","requested"]){
    const x=fixture();x.api.busy=async()=>run(10,2*hour,"sync",{status,conclusion:null});
    await x.check();assert.equal(x.starts.length,0);assert.equal(x.state.sync.active,10);
  }
});
test("succès non effectif ou sur une autre branche ignoré",async()=>{
  for(const extra of [{branch:"pr"},{event:"pull_request"},{status:"completed",conclusion:"failure"},{quality:"missing_sync"}]){
    const x=fixture();x.runs.sync.unshift(run(14,16*minute,"sync",extra));
    await x.check();assert.deepEqual(x.starts,["sync"]);assert.equal(x.state.sync.last.run,11);
  }
});
test("rapport partiel avec workflow vert détecté, rapport complet lu une seule fois",async()=>{
  const x=fixture();x.runs.sync=[run(12,0)];x.runs.discovery=[run(13,16*minute,"discovery",{quality:"partial"})];
  await x.check();assert.deepEqual(x.starts,["discovery"]);
  assert.equal(x.state.discovery.last,undefined);
  x.runs.discovery.unshift(run(21,0,"discovery",{created:now}));
  await x.check(now+minute);
  let reads=0;x.api.inspect=async()=>{reads++;throw Error("unexpected");};
  await x.check(now+15*minute);assert.equal(reads,0);
  assert.equal(x.state.discovery.last.run,21);
});
test("intégralité du rapport, effectif et nombre de courses",()=>{
  const full={complete:true,checked_races:73,programmed_races:73,days:3,errors:[],roster_count:34,
    matches:[],checked_at:iso(now)};
  assert.equal(coverage(full,now-minute,now).quality,"ok");
  for(const extra of [{complete:false},{checked_races:56},{roster_count:0},{days:1},{errors:["PMU"]}]){
    assert.equal(coverage({...full,...extra},now-minute,now).quality,"partial");
  }
});
test("contrôle de l’étape de réplication et de son résultat réel",async()=>{
  const api=new GitHub("",()=>{});
  const job={name:"verifier",id:12,started_at:iso(now-2*minute),completed_at:iso(now),
    conclusion:"success",run_id:11,
    steps:[{name:"Tester les fusions et la protection des résultats",conclusion:"success"},
      {name:"Répliquer et relire le fichier publié",conclusion:"skipped"}]};
  api.json=async()=>({jobs:[job]});
  assert.equal((await api.inspect("sync",run(11,0))).quality,"missing_sync");
  job.steps[1].conclusion="success";
  await assert.rejects(api.inspect("sync",run(11,0)),{code:"missing_token"});
  const source={contributions_lues:21,chevaux_a_synchroniser:[],resultats_a_synchroniser:[],anomalies:[]};
  const galop={courses_France_Galop_lues:18,"réunions_PMH_LeTROT_lues":0,"écritures":[],anomalies:[]};
  api.download=async()=>new TextEncoder().encode([source,galop].map(doc=>iso(now)+" "+JSON.stringify(doc)).join("\n"));
  assert.equal((await api.inspect("sync",run(11,0))).quality,"ok");
});
test("trois relances maximum en trois heures, puis récupération",async()=>{
  const x=fixture();
  for(const minutes of [0,15,30,45,60,75,90,120,165]){
    x.runs.discovery=[run(50+minutes,-minutes*minute,"discovery")];
    await x.check(now+minutes*minute);
    if(x.state.sync.pending)x.runs.sync.unshift(run(x.state.sync.pending.run,-minutes*minute,"sync",{conclusion:"failure"}));
  }
  assert.equal(x.starts.length,3);assert.equal(x.state.sync.status,"cooldown");
  assert.equal(x.events.filter(e=>e.conclusion==="failure").length,3);
  x.runs.sync.unshift(run(35,-166*minute));await x.check(now+166*minute);
  assert.equal(x.state.sync.status,"fresh");assert.equal(x.state.sync.attempts.length,0);
});
test("réponse perdue après POST, rapprochement par événement unique sans nouvel envoi",async()=>{
  const x=fixture();x.api.dispatch=async()=>{x.starts.push("sync");throw new Fault("network");};
  await x.check();assert.equal(x.events.at(-1).status,"uncertain");
  x.runs.sync.unshift(run(31,-minute));await x.check(now+15*minute);
  assert.equal(x.starts.length,1);assert.equal(x.state.sync.lastAttempt.run,31);
});
test("perte du verrou avant envoi, aucun effet externe",async()=>{
  const x=fixture();
  await assert.rejects(control(x.api,x.state,now,async()=>{throw Error("lease lost");}));
  assert.equal(x.starts.length,0);
});
test("classification des erreurs et respect du délai GitHub",()=>{
  const issue=(s,h={})=>httpFault(new Response("",{status:s,headers:h}),now);
  assert.equal(issue(401).code,"authentication");assert.equal(issue(403).code,"permission");
  assert.equal(issue(503).code,"github_unavailable");
  assert.equal(issue(429,{"retry-after":"3600"}).until,now+hour);
  assert.equal(issue(403,{"x-ratelimit-remaining":"0","x-ratelimit-reset":String((now+hour)/1000)}).until,now+hour+10000);
});
test("erreur d’accès persistante, un seul avis simulé, reprise après résolution",async()=>{
  const x=fixture(), original=x.api.list;let attempts=0,push=0;
  x.api.list=async()=>{attempts++;throw new Fault("authentication");};
  for(const min of [0,5,15,30,45,50]){
    await x.check(now+min*minute);
    await alert(x.state,now+min*minute,expiry,x.save,async body=>{assert.match(body,/jeton refusé/);push++;return "android";});
  }
  assert.equal(attempts,3);assert.equal(push,1);assert.equal(x.starts.length,0);
  x.api.list=original;x.runs.sync=[run(17,-105*minute)];x.runs.discovery=[run(18,-105*minute,"discovery")];
  await x.check(now+105*minute);assert.equal(x.state.sync.status,"fresh");
  assert.equal(due(x.state,now+105*minute,expiry),undefined);
});
test("rappels d’expiration à 30, 7 et 1 jours sans répétition",async()=>{
  const x=fixture();let sent=0;
  x.state.expires=now+30*24*hour;
  for(const day of [0,0,1,7,23,23,29,29,31]){
    await alert(x.state,now+day*24*hour,expiry,x.save,async body=>{assert.match(body,/renouveler/);sent++;return "web";});
  }
  assert.equal(sent,3);
});
test("silence en heure de Paris, hiver et été, puis report à la journée",async()=>{
  for(const date of ["2026-12-12T21:30Z","2026-07-12T20:30Z","2026-12-12T06:59Z","2026-07-12T05:59Z"])assert.equal(quiet(Date.parse(date)),true);
  for(const date of ["2026-12-12T21:29Z","2026-07-12T20:29Z","2026-12-12T07:00Z","2026-07-12T06:00Z"])assert.equal(quiet(Date.parse(date)),false);
  const x=fixture();x.state.sync={since:now,status:"running"};let sent=0;
  for(const time of ["2026-12-12T22:00Z","2026-12-13T04:00Z","2026-12-13T07:00Z","2026-12-13T07:15Z"]){
    await alert(x.state,Date.parse(time),expiry,x.save,async()=>{sent++;return "web";});
  }
  assert.equal(sent,1);
});
test("pas d’appel autorisé sans ticket ou par GET",async()=>{
  assert.equal(await start(new Request("https://example.test/")),null);
  assert.equal(await start(new Request("https://example.test/",{method:"POST"})),null);
});
