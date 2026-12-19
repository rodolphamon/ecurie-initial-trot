import assert from "node:assert/strict";
import { Fault, GitHub, discoveryHandoff, flows, syncCoverage } from "../../supabase/functions/github-sync-watchdog/github.ts";
import { control, minute } from "../../supabase/functions/github-sync-watchdog/engine.ts";
import { due } from "../../supabase/functions/github-sync-watchdog/alerts.ts";

const now = Date.parse("2026-12-13T10:00:00Z");
const iso = t => new Date(t).toISOString();
const day = "2026-12-13";
const run = (flow, values = {}) => ({
  id: 100, attempt: 1, event: "workflow_dispatch", created: now - 20 * minute,
  updated: now - 19 * minute, status: "completed", conclusion: "success",
  branch: "main", path: ".github/workflows/" + (flow === "sync" ?
    "verifier-partants-pmu.yml" : "decouvrir-partants-pmu.yml"), ...values,
});
const discovery = {
  checked_at: iso(now - 19 * minute), days: 3, roster_count: 34, programmed_races: 133,
  checked_races: 133, complete: true, errors: [],
  matches: [{ slug: "memphis-belle", date: day, course: "R10C3", numero: 11, known: true }],
};
const fake = new GitHub("unused", () => { throw Error("ZIP indisponible"); });
fake.json = async path => {
  if (path.endsWith("jobs?per_page=5")) {
    return { jobs: [{
      id: 313, run_id: 100, name: "discovery", conclusion: "success",
      started_at: iso(now - 20 * minute), completed_at: iso(now - 19 * minute),
      steps: ["Rechercher indépendamment", "Rendre visibles les trous"].map(name => ({ name, conclusion: "success" })),
    }] };
  }
  return { artifacts: [
    { id: 234, name: "PMU-entire-roster-discovery", size_in_bytes: 25, created_at: iso(now - 19.8 * minute), workflow_run: { id: 100 } },
    { id: 456, name: "PMU-entire-roster-discovery", size_in_bytes: 25, created_at: iso(now - 19.2 * minute), workflow_run: { id: 100 } },
    { id: 543, name: "PMU-entire-roster-discovery", size_in_bytes: 25, created_at: iso(now - 40 * minute), workflow_run: { id: 100 } },
  ] };
};
const downloads = [];
fake.download = async path => {
  downloads.push(path);
  if (path.endsWith("/zip")) throw new Fault("report_download");
  return new TextEncoder().encode(iso(now - 19 * minute) + " EI_DISCOVERY_REPORT " + JSON.stringify(discovery));
};
const report = await fake.inspect("discovery", run("discovery"));
assert.deepEqual(downloads, ["/artifacts/456/zip", "/jobs/313/logs"]);
assert.equal(report.source, "logs");
assert.equal(report.matches, 1);
assert.equal(report.quality, "ok");
const transmitted = {...discovery,handoff_pending:[],handoff_issues:[],handoff_status:"success",
  handoff_checked_at:iso(now-18*minute)};
assert.equal(discoveryHandoff(transmitted,now-20*minute,now-17*minute).quality,"ok");
assert.equal(discoveryHandoff({...transmitted,handoff_pending:[{slug:"memphis-belle"}]},
  now-20*minute,now-17*minute).quality,"partial");
assert.throws(()=>discoveryHandoff(discovery,now-20*minute,now-17*minute),{code:"handoff_format"});
assert.equal(syncCoverage(
  { contributions_lues: 21, chevaux_a_synchroniser: [], resultats_a_synchroniser: [], anomalies: [{}] },
  { "réunions_PMH_LeTROT_lues": 6, courses_France_Galop_lues: 100, "écritures": [], anomalies: [] },
).quality, "partial");
const outage = syncCoverage(
  {contributions_lues:21,chevaux_a_synchroniser:[],resultats_a_synchroniser:[],anomalies:[]},
  {"réunions_PMH_LeTROT_lues":0,courses_France_Galop_lues:102,"écritures":[],
    anomalies:[{source:"LeTROT",http_status:403}]},
);
assert.deepEqual(outage.unavailableProviders, ["LeTROT"]);
assert.equal(outage.quality,"ok");
assert.equal(due({sync:{providers:{LeTROT:{since:now-100*minute,at:now,reports:2}}}},now,"")?.incident,true);
const partialProof=syncCoverage(
  {contributions_lues:21,chevaux_a_synchroniser:[],resultats_a_synchroniser:[],anomalies:[]},
  {"réunions_PMH_LeTROT_lues":0,courses_France_Galop_lues:18,"écritures":[],
    anomalies:[{source:"Geny"}],status:"partial",LeTROT_statut:"suspendu_en_attente_API"},
  {status:"partial",roster_count:36,errors:[{source:"Geny"}],retry:"scheduled",
    started_at:iso(now-21*minute),finished_at:iso(now-19*minute)},
);
assert.equal(partialProof.quality,"partial");
assert.equal(partialProof.retry,"scheduled");

let runs = Object.fromEntries(flows.map(flow => [flow, [run(flow)]]));
let unavailable = false;
const dispatched = [];
const api = {
  list: async flow => { if (unavailable) throw new Fault("network"); return runs[flow]; },
  get: async id => Object.values(runs).flat().find(r => r.id === id),
  busy: async flow => runs[flow].find(r => r.status !== "completed"),
  inspect: async (_, r) => ({ run: r.id, attempt: r.attempt, at: r.updated, quality: "ok", source: "artifact" }),
  dispatch: async flow => { dispatched.push(flow); return 107; },
  expires: 0, limitUntil: 0,
};
const state = {};
const save = async () => {};
await control(api, state, now - 18 * minute, save);
assert.equal(state.sync.status, "fresh");
runs.sync.unshift(run("sync", { id: 105, created: now - 17 * minute, updated: now - 16 * minute, conclusion: "failure" }));
await control(api, state, now - 15 * minute, save);
assert.equal(state.sync.status, "failed");
assert.equal(dispatched.length, 0);
await control(api, state, now, save);
assert.deepEqual(dispatched, ["sync"]);
assert.equal(due(state, now, ""), undefined);
runs.sync.unshift(run("sync", { id: 107, created: now, updated: now + minute }));
await control(api, state, now + 15 * minute, save);
assert.equal(state.sync.lastAttempt.conclusion, "success");
assert.deepEqual(dispatched, ["sync"]);
unavailable = true;
await control(api, state, now + 25 * minute, save);
assert.equal(state.reason, "network");
assert.deepEqual(dispatched, ["sync"]);
unavailable = false;
await control(api, state, now + 40 * minute, save);
assert.equal(state.sync.status, "fresh");
assert.deepEqual(dispatched, ["sync"]);
const stoppedAt=now+41*minute;
runs.discovery.unshift(run("discovery", {id: 106, created: stoppedAt, updated: stoppedAt, conclusion:"cancelled"}));
await control(api,state,stoppedAt+minute,save);
assert.equal(state.discovery.status,"failed");
assert.notEqual(state.discovery.last.run,106);
await control(api,state,stoppedAt+16*minute,save);
assert.deepEqual(dispatched,["sync","discovery"]);
const scheduled = {};
const nextStarts = [];
const reports = {
  ...api,
  list: async flow => [run(flow, {updated:flow==="sync"?now-20*minute:now, event:"schedule"})],
  busy: async () => undefined,
  inspect: async (flow,r) => ({run:r.id,attempt:r.attempt,at:r.updated,source:"artifact",
    ...(flow==="sync"?partialProof:{quality:"ok"})}),
  dispatch: async flow => {nextStarts.push(flow);return 108;},
};
await control(reports,scheduled,now,save);
assert.equal(scheduled.sync.status,"partial");
assert.equal(scheduled.sync.last,undefined);
assert.deepEqual(nextStarts,[]);
await control(reports,scheduled,now+46*minute,save);
assert.deepEqual(nextStarts,["sync"]);
console.log("OK : preuve, rapport partiel sans relance immédiate, interruption, relance unique et reprise réseau");
