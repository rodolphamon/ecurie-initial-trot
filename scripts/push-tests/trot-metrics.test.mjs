import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";

const engine=new PGlite();
const lease="11111111-1111-4111-8111-111111111111";
const link="https://www.letrot.com/stats/chevaux/example/ExampleId/courses";
const migrations=new URL("../../supabase/migrations/",import.meta.url);
const file=readdirSync(migrations).find(name=>name.endsWith("_ei_repliquer_indicateurs_trot.sql"));
await engine.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema ei_github_watchdog;
  create table ei_github_watchdog.control(singleton bool, lease uuid, lease_until timestamptz);
  create table public.ei_effectif_gestion(cheval_slug text,actif bool,discipline text);
  create table public.ei_contributions_gains(cheval_slug text primary key,gains bigint,source_url text,updated_at timestamptz);
  create table public.ei_contributions_records(cheval_slug text primary key,chrono text,source_url text,updated_at timestamptz);
  insert into ei_github_watchdog.control values (true,'${lease}',now()+interval '10 minutes');
  insert into public.ei_effectif_gestion values ('inactif',false,'Trot');
  insert into public.ei_contributions_gains values ('audit',7600,null,now()-interval '2 hours');
`);
await engine.exec(readFileSync(new URL(file,migrations),"utf8"));
const verified=new Date(Date.now()-3600000).toISOString();
const entry={gains:8900,gains_source:"LeTROT - Gains Totaux",gains_source_url:link,gains_verified_at:verified,
  record:"1'13\"2",record_source_url:link,record_verified_at:verified};
const replicate=async (entries,id=lease)=>(await engine.query(
  "select public.ei_watchdog_publish_trot_metrics($1,$2) as result",[id,JSON.stringify(entries)],
)).rows[0].result;
await engine.exec("set role anon");
await assert.rejects(replicate({audit:entry}),/permission denied/);
await engine.exec("reset role; set role service_role");
await assert.rejects(replicate({audit:entry},"11111111-1111-4111-8111-222222222222"),/Cycle superviseur expiré/);
assert.deepEqual(await replicate({
  audit:entry,inactif:entry,
  "valid-old":{...entry,gains_verified_at:"2025-01-01T10:00:00Z",record_verified_at:"2025-01-01T10:00:00Z"},
  "invalid-url":{...entry,gains_source_url:"https://example.invalid/",record_source_url:"https://example.invalid/"},
}),{gains:1,records:1});
assert.deepEqual(await replicate({audit:entry}),{gains:0,records:0});
assert.deepEqual(await replicate({audit:{...entry,gains:5000,record:"1'20\"1",
  gains_verified_at:new Date().toISOString(),record_verified_at:new Date().toISOString()}}),{gains:0,records:0});
await engine.exec("reset role");
assert.equal(Number((await engine.query("select gains from public.ei_contributions_gains where cheval_slug='audit'")).rows[0].gains),8900);
await engine.exec("update public.ei_contributions_gains set gains=9500,updated_at=now() where cheval_slug='audit'; set role service_role;");
assert.deepEqual(await replicate({audit:{...entry,gains:10000}}),{gains:0,records:0});
await engine.close();
console.log("[OK] Gains et records : source officielle, hausse du cumul, meilleur chrono, droits et rejeu idempotent");
