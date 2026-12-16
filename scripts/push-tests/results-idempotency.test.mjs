// PostgreSQL embarqué, vrais objets SQL et vrai moteur JS ; aucun accès production.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {resultVenue,resultDeadline} from '../../supabase/functions/push-dispatch/delivery-policy.ts';
import {venueKey} from '../../supabase/functions/_shared/hippodromes.ts';
import {sameRace,sameStart,pmuCandidates} from '../../supabase/functions/_shared/course-identity.ts';

// Régressions réelles : sponsor, alias hippodrome, identifiants et groupes contradictoires.
const oldRace={date:'2026-12-16',hippodrome:'Pornichet',prix:'Prix du Bois Joli',course:'R4C5',type:'Plat',numero:1};
const sponsored={...oldRace,prix:"PRIX LA P'TITE CASQUETTE LA TURBALLE (PRIX DU BOIS JOLI)"};
assert.equal(sameRace(oldRace,sponsored),true);
assert.equal(sameRace(sponsored,oldRace),true);
assert.equal(sameRace(oldRace,{...sponsored,course:'R4C4'}),false);
assert.equal(sameRace(oldRace,{...sponsored,date:'2026-12-17'}),false);
assert.equal(sameRace(oldRace,{...sponsored,hippodrome:'Deauville'}),false);
assert.equal(sameRace(oldRace,{...sponsored,type:'Attelé'}),false);
assert.equal(sameRace({...oldRace,id_course_pmu:'2026-12-16|PLB|6216'},{...sponsored,id_course_pmu:'2026-12-16|PLB|6217'}),false);
assert.equal(sameRace({...oldRace,prix:'Autre nom',id_course_pmu:'2026-12-16|PLB|6216'},{...sponsored,id_course_pmu:'2026-12-16|PLB|6216'}),true);
assert.equal(sameRace({...oldRace,prix:'Prix X (Gr A)',id_course_pmu:'id'},{...oldRace,prix:'Prix X (Gr B)',id_course_pmu:'id'}),false);
assert.equal(sameStart(oldRace,{...sponsored,numero:2}),false);
assert.equal(sameRace({...oldRace,hippodrome:'Bordeaux'},{...sponsored,hippodrome:'Bordeaux-Le Bouscat'}),true);
assert.equal(sameRace({...oldRace,hippodrome:'Lyon La Soie'},{...sponsored,hippodrome:'Lyon Parilly'}),false);
const programFixture={reunions:[{numOfficiel:4,hippodrome:{code:'PLB',libelleCourt:'PORNICHET',libelleLong:'HIPPODROME DE PORNICHET'},courses:[{numOrdre:5,numSocieteMere:6216,discipline:'PLAT',libelle:sponsored.prix}]}]};
assert.equal(pmuCandidates(programFixture,oldRace).length,1);
assert.equal(pmuCandidates(programFixture,{...oldRace,hippodrome:'HIPPODROME DE PORNICHET'}).length,1);
assert.equal(pmuCandidates(programFixture,{...oldRace,hippodrome:'Deauville'}).length,0);

const venueGroups=JSON.parse(readFileSync(new URL('../../supabase/functions/_shared/hippodromes.json',import.meta.url),'utf8'));
const at=Date.parse('2026-12-09T08:00:00Z');
assert.equal(resultVenue('Bordeaux-Le Bouscat'),resultVenue('Bordeaux'));
assert.equal(resultVenue('Lyon (La Soie)'),resultVenue('LYON LA SOIE'));
assert.notEqual(resultVenue('Lyon La Soie'),resultVenue('Lyon Parilly'));
assert.equal(resultVenue('Cagnes/Mer'),resultVenue('Cagnes-sur-Mer'));
assert.equal(resultVenue('Bordeaux Bouscat'),'bordeaux');
assert.equal(resultVenue('Paris-Vincennes'),'vincennes');
assert.equal(resultVenue('Toulouse La Cépière'),'toulouse');
assert.notEqual(resultVenue('Deauville Clairefontaine'),resultVenue('Deauville'));
assert.notEqual(resultVenue('Cagnes-sur-Seine'),resultVenue('Cagnes-sur-Mer'));

assert.ok(resultDeadline({date:'2026-12-07'})<at,'La mise à jour mercredi ne rajeunit pas une course de lundi');
assert.equal(resultDeadline({date:'2026-12-08',race_departure:'2026-12-08T22:00:00Z'}),Date.parse('2026-12-09T10:00:00Z'),'Une nocturne différée respecte le silence');
assert.equal(resultDeadline({date:'2026-07-01'}),Date.parse('2026-07-01T22:00:00Z'),'Minuit Paris en été');
{
 const source=readFileSync(new URL('../../supabase/functions/push-dispatch/index.ts',import.meta.url),'utf8');
 const producer=source.slice(source.indexOf('async function saveAlert('),source.indexOf('async function getJSON('));
 const writes=[];
 const previous={id:'results:fixture',expires_at:'2026-12-07T18:00:00Z',payload:{date:'2026-12-07',rang:'1',performance:{rang:'1',gain:1000,arrivee:[1,2,3]}}};
 const sb={from:()=>({select(){return this;},eq(){return this;},async maybeSingle(){return {data:previous,error:null};},update(v){writes.push(v);return {eq:async()=>({error:null})};}})};
 const context={Date,JSON,sb,resultDeadline};vm.runInNewContext(stripTypeScriptTypes(producer)+'\nthis.save=saveAlert;',context);
 await context.save({id:previous.id,categorie:'results',payload:{date:'2026-12-07',rang:'2',performance:{rang:'2',chrono:'1:17'}},expires_at:'2026-12-11T00:00Z'});
 assert.equal(writes.length,1);
 assert.equal(writes[0].payload.performance.gain,1000);assert.equal(writes[0].payload.performance.chrono,'1:17');
 assert.equal(writes[0].payload.rang,'2','La fiche reçoit le classement corrigé même après péremption des notifications');
 assert.equal(Date.parse(writes[0].expires_at),Date.parse(previous.expires_at),'Une correction ne prolonge pas la file');
 assert.equal(writes[0].created_at,undefined,'Date de création conservée');
}
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema ei_internal;
 create table public.ei_push_alerts(id text primary key,categorie text,cheval_slug text,payload jsonb,created_at timestamptz default now(),expires_at timestamptz);
 create table public.ei_push_deliveries(alert_id text,subscription_id uuid,state text,attempts int default 1,updated_at timestamptz default now(),primary key(alert_id,subscription_id));
 create table public.ei_native_push_deliveries(alert_id text,device_id uuid,state text,updated_at timestamptz default now(),primary key(alert_id,device_id));
 create table public.ei_native_push_devices(id uuid primary key);
 create table public.ei_push_receipts(id uuid primary key,subscription_id uuid,alert_id text,category text,created_at timestamptz,
 accepted_at timestamptz,received_at timestamptz,shown_at timestamptz,display_error text,worker_version text,
 received_reported_at timestamptz,shown_reported_at timestamptz,duplicate_at timestamptz,original_shown_at timestamptz,retry_safe boolean not null default false);
 create table public.ei_push_races(cheval_slug text,date_course date,hippodrome text,depart timestamptz);
 grant select,insert,update on all tables in schema public to service_role;`);
const user='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
async function alert(id,{date='2026-12-09',venue='Bordeaux',rank='0',slug='fixture',departure='2026-12-09T06:00:00Z'}={}){
 await db.query(`insert into public.ei_push_alerts values($1,'results',$2,$3,'2026-12-09T07:00Z','2026-12-11T00:00Z')`,[id,slug,JSON.stringify({date,hippodrome:venue,rang:rank,official:true,race_departure:departure})]);
}
await alert('old');
await db.query(`insert into public.ei_push_deliveries(alert_id,subscription_id,state) values('old',$1,'sent')`,[user]);
const migration=readFileSync(new URL('../../supabase/migrations/20261209075107_ei_result_delivery_identity.sql',import.meta.url),'utf8');
// Horloge déterministe dans cette base locale uniquement.
const fixedClock=(sql)=>sql.replace(/\bnow\(\)/g,"timestamptz '2026-12-09T08:00:00Z'");
await db.exec(fixedClock(migration));
await db.exec(readFileSync(new URL('../../supabase/migrations/20261212204459_ei_hippodromes_aliases_reference.sql',import.meta.url),'utf8'));
for(const group of venueGroups)for(const alias of [group.label,...group.aliases])for(const spelling of [alias,alias.replace(/ /g,''),alias.toLowerCase().replace(/ /g,'/')]){
 assert.equal(venueKey(spelling),group.label);
 assert.equal(resultVenue(spelling),group.key);
 assert.equal((await db.query('select ei_internal.result_venue($1) as venue',[spelling])).rows[0].venue,group.key);
}

const claim=async(id,channel='web',recipient=user)=>(await db.query('select public.ei_claim_result_delivery($1,$2,$3) as claimed',[id,channel,recipient])).rows[0].claimed;
await alert('cagnes-original',{slug:'cagnes-fixture',venue:'Cagnes-sur-Mer'});
assert.equal(await claim('cagnes-original'),true);
await alert('cagnes-alias',{slug:'cagnes-fixture',venue:'Cagnes/Mer'});
assert.equal(await claim('cagnes-alias'),false,'Même résultat Cagnes sous un autre libellé : aucun doublon');
await alert('renamed',{venue:'Bordeaux-Le Bouscat'});
assert.equal(await claim('renamed'),false,'Historique déjà envoyé sous Bordeaux : pas de doublon après renommage');
assert.equal(await claim('renamed','web',other),true,'Destinataire distinct');
assert.equal(await claim('renamed','native'),true,'Canal Android indépendant de la PWA');
assert.equal(await claim('renamed','native'),false,'Relance native bloquée');
await db.exec("delete from public.ei_push_deliveries where alert_id='old'; update public.ei_push_alerts set created_at='2026-12-09T08:00Z',expires_at='2026-12-12T00:00Z' where id='renamed'");
assert.equal(await claim('renamed'),false,'Une remise en file manuelle ne supprime pas la réservation persistante');
await alert('fresh',{slug:'another'});
assert.equal((await Promise.all(Array.from({length:8},()=>claim('fresh')))).filter(Boolean).length,1,'Réservation unique concurrente');
await db.exec("update public.ei_push_alerts set payload=payload||'{\"performance\":{\"gains\":1000,\"rang_exact\":12}}'::jsonb where id='fresh'");
assert.equal(await claim('fresh'),false,'Enrichir gains/chrono ne rediffuse pas');
await db.exec("update public.ei_push_alerts set payload=payload||'{\"rang\":\"2\"}'::jsonb where id='fresh'");
assert.equal(await claim('fresh'),true,'Correction de classement officiel encore frais');
assert.equal(await claim('fresh'),false,'Correction déjà diffusée non rejouée');
await alert('stale',{date:'2026-12-07',departure:'2026-12-07T12:40:00Z',slug:'stale'});
assert.equal(await claim('stale'),false,'Lundi reste périmé mercredi malgré created_at/expires_at récents');
await alert('night',{date:'2026-12-08',departure:'2026-12-08T22:00:00Z',slug:'night'});
assert.equal(await claim('night'),true,'Nocturne récente traitée après la plage de silence');
await db.exec('set role authenticated');
await assert.rejects(claim('fresh'),/permission denied/);
await assert.rejects(db.exec('select * from ei_internal.result_delivery_claims'),/permission denied/);
await db.exec('reset role; set role service_role');
assert.equal(await claim('fresh'),false,'Le rôle serveur peut lire les réservations mais ne les contourne pas');

await db.exec('reset role');
const receiptMigration=readFileSync(new URL('../../supabase/migrations/20261209163441_ei_push_display_receipts.sql',import.meta.url),'utf8');
await db.exec(fixedClock(receiptMigration));
await alert('display-retry',{slug:'retry-fixture'});
await db.query(`update public.ei_push_alerts set created_at='2026-12-09T07:55:00Z' where id='display-retry'`);
assert.ok(await claim('display-retry','web',user));
assert.ok(await claim('display-retry','web',other));
assert.ok(await claim('display-retry','native',user));
await db.query('insert into public.ei_native_push_devices values ($1)',[user]);
await db.exec(`update public.ei_push_deliveries set state='sent',updated_at='2026-12-09T07:56:30Z' where alert_id='display-retry';
 update public.ei_native_push_deliveries set state='sent',updated_at='2026-12-09T07:56:30Z' where alert_id='display-retry';`);
const webReceipt='11111111-1234-4234-8234-111111111111', nativeReceipt='22222222-1234-4234-8234-222222222222';
await db.query(`insert into public.ei_push_receipts(id,alert_id,subscription_id,native_device_id,category,created_at,accepted_at,retry_safe) values
 ($1,'display-retry',$3,null,'results','2026-12-09T07:56Z','2026-12-09T07:56:01Z',true),
 ($2,'display-retry',null,$3,'native_results','2026-12-09T07:56Z','2026-12-09T07:56:01Z',true)`,[webReceipt,nativeReceipt,user]);
const record=async(id,status,at,error=null,receivedAt=null,worker='20261209-push-v26')=>
 (await db.query('select public.ei_record_push_receipt($1,$2,$3,$4,$5,$6,null) as ok',[id,status,at,receivedAt,error,worker])).rows[0].ok;
const retry=async(channel,target=user)=>(await db.query(
 'select public.ei_claim_push_display_retry($1,$2,$3) as retry',['display-retry',channel,target])).rows[0].retry;
await db.exec('set role service_role');
assert.equal(await retry('native'),false,'Une acceptation Firebase sans ACK reste incertaine');
assert.equal(await record(webReceipt,'error','2026-12-09T07:56:14Z','display-timeout','2026-12-09T07:56:02Z'),true);
assert.equal(await retry('web'),false,'Un délai dépassé ne confirme pas un rejet');
assert.equal(await record(webReceipt,'error','2026-12-09T07:56:16Z','display-failed','2026-12-09T07:56:02Z'),true);
assert.equal(await record(webReceipt,'shown','2026-12-09T07:56:17Z',null,'2026-12-09T07:56:02Z'),true);
assert.equal(await record(webReceipt,'error','2026-12-09T07:56:15Z','display-timeout'),true);
const recorded=(await db.query('select received_at,shown_at,display_error from public.ei_push_receipts where id=$1',[webReceipt])).rows[0];
assert.equal(recorded.received_at.toISOString(),'2026-12-09T07:56:02.000Z');
assert.equal(recorded.shown_at.toISOString(),'2026-12-09T07:56:17.000Z');
assert.equal(recorded.display_error,null,'Un accusé tardif ne peut annuler la preuve d’affichage');
assert.equal(await retry('web'),false,'Chrome a déjà affiché le résultat');
assert.equal(await retry('web',other),false,'Aucune relance sur un autre appareil du même canal');
assert.equal(await record(nativeReceipt,'error','2026-12-09T07:56:04Z','display-failed','2026-12-09T07:56:02Z','native-1.0.9'),true);
assert.equal((await Promise.all(Array.from({length:8},()=>retry('native')))).filter(Boolean).length,1,'Une seule relance APK concurrente');
assert.equal(await retry('native'),false,'Plus de relance après réservation du deuxième essai');
assert.equal(await record(other,'received','2026-12-09T08:00:00Z'),false,'Aucun accusé n’est créé sur un identifiant inconnu');
await db.exec('reset role; set role authenticated');
await assert.rejects(retry('native'),/permission denied/);
await assert.rejects(record(webReceipt,'shown','2026-12-09T08:00:00Z'),/permission denied/);
await db.close();
console.log('[OK] PostgreSQL hors production : identité des résultats, accusés monotones, relance par appareil, concurrence, péremption, correction officielle et rôle serveur');
