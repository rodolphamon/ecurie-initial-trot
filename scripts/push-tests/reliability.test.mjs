// Régressions du véritable worker et du transport chiffré. Aucun réseau réel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createECDH,randomBytes} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {IDBFactory as FDBFactory} from 'fake-indexeddb';
import {sendPushNotification} from '@mmmike/web-push/send';
import {shouldRetry,transportTTL,collapseTopic} from '../../supabase/functions/push-dispatch/delivery-policy.ts';

const at=Date.parse('2026-12-02T11:00:00Z');
const sub={client_info:{user_agent:'Mozilla/5.0 Android Mobile',worker_version:'20261201-push-v21'}};
const alert={id:'public_news:future',categorie:'public_news',created_at:'2026-12-02T10:01:00Z',expires_at:'2026-12-03T10:00:00Z'};
const previous={attempts:1,updated_at:new Date(at-120000).toISOString()};
const first={created_at:previous.updated_at,accepted_at:previous.updated_at,retry_safe:true};
const failed={...first,received_at:first.created_at,display_error:'display-failed'};
assert.equal(shouldRetry(alert,sub,previous,[first],at),false,'Un ACK absent ne permet aucun renvoi aveugle');
for(const patch of [{shown_at:first.created_at},{duplicate_at:first.created_at},{received_at:first.created_at},{received_at:first.created_at,display_error:'display-timeout'},{retry_safe:false},{created_at:'2026-12-01T07:00:00Z'}])
 assert.equal(shouldRetry(alert,sub,previous,[{...first,...patch}],at),false);
assert.equal(shouldRetry(alert,sub,{...previous,attempts:3},[first],at),false);
assert.equal(shouldRetry(alert,sub,{...previous,updated_at:new Date(at-60000).toISOString()},[first],at),false);
for(const user_agent of ['Windows NT','Macintosh','X11; Linux','unidentified'])
 assert.equal(shouldRetry(alert,{client_info:{...sub.client_info,user_agent}},previous,[first],at),false);
assert.equal(shouldRetry(alert,{client_info:{...sub.client_info,worker_version:'20261127-push-v18'}},previous,[first],at),false);
assert.equal(shouldRetry(alert,sub,previous,[failed],at),true);
assert.equal(shouldRetry(alert,sub,previous,[failed,{...first,created_at:new Date(at-60000).toISOString()}],at),false,'Ne pas reprendre à cause de l’erreur d’un essai antérieur');
assert.equal(shouldRetry(alert,sub,previous,[{...failed,created_at:'2026-12-02T09:00:00Z'}],at),false,'Aucun renvoi avant le correctif');
assert.equal(shouldRetry(alert,{client_info:{...sub.client_info,worker_version:'20261202-push-v22'}},previous,[failed],at),true);
assert.equal(transportTTL(alert.expires_at,'public_news',Date.parse('2026-12-01T21:29:50Z')),10);
assert.equal(transportTTL(alert.expires_at,'public_news',Date.parse('2026-12-01T21:30:00Z')),0);
assert.equal(transportTTL('2026-07-02T10:00:00Z','public_news',Date.parse('2026-07-01T20:29:50Z')),10);
assert.equal(transportTTL(alert.expires_at,'before15',at),900);
assert.equal(transportTTL(alert.expires_at,'public_news',Date.parse('2026-12-01T06:59:59Z')),0);
const topic=await collapseTopic(alert.id);assert.match(topic,/^[A-Za-z0-9_-]{32}$/);assert.equal(topic,await collapseTopic(alert.id));
assert.notEqual(topic,await collapseTopic('public_news:other'));
console.log('[OK] Reprises actualités/courses: mobiles compatibles, coupure, attente nocturne, ACK absent/présent, bornes et expiration été/hiver');

// Vérifier les vrais en-têtes HTTP après chiffrement de la bibliothèque épinglée.
const key=()=>{const k=createECDH('prime256v1');k.generateKeys();return k;};
const receiver=key(),vapid=key();let request;
const originalFetch=globalThis.fetch;
globalThis.fetch=async(url,options)=>{request={url,options};return new Response(null,{status:201});};
try{
 assert.equal(await sendPushNotification({endpoint:'https://fcm.googleapis.com/fcm/send/fixture',keys:{p256dh:receiver.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}},
 {title:'Fixture',body:'Fixture',url:'https://fiches.ecurie-initial.com/application/'},
 {publicKey:vapid.getPublicKey().toString('base64url'),privateKey:vapid.getPrivateKey().toString('base64url'),subject:'mailto:contact@ecurie-initial.com'},
 {urgency:'high',ttl:10,topic,timeoutMs:8000}),true);
 assert.equal(request.options.headers.Urgency,'high');assert.equal(request.options.headers.TTL,'10');assert.equal(request.options.headers.Topic,topic);
 assert.ok(request.options.body.byteLength>0);
}finally{globalThis.fetch=originalFetch;}
console.log('[OK] Transport réel simulé: chiffrement, Urgency high, TTL et Topic effectivement transmis');

const source=readFileSync(new URL('../../docs/application/sw.js',import.meta.url),'utf8');
let clock=at;class Clock extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}}
function worker({storage=new FDBFactory(),fail=false,blocked=false,offline=false,displayDelay=0,fastTimeout=false,visible=[]}={}){
 const handlers={},shown=[],reports=[];
 const context={Date:Clock,Intl,URL,AbortController,console,Promise,setTimeout,clearTimeout,
  indexedDB:blocked?{open(){return {};}}:storage,
  setTimeout:(fn,ms)=>setTimeout(fn,fastTimeout&&ms===12000?10:fastTimeout&&ms===30000?20:ms),
  fetch:async(_url,options)=>{reports.push(JSON.parse(options.body));return {ok:!offline};},
  self:{location:{origin:'https://fiches.ecurie-initial.com'},addEventListener(n,h){const old=handlers[n];handlers[n]=old?e=>{old(e);h(e);}:h;},
   registration:{async showNotification(title,options){if(fail)throw Error('OS rejected');if(displayDelay)await new Promise(r=>setTimeout(r,displayDelay));shown.push({title,options});},async getNotifications(){return [...visible,...shown.map(n=>({data:n.options.data}))];}}}
 };
 vm.runInNewContext(source,context);
 return {storage,shown,reports,context,async push(payload){const tasks=[];handlers.push({data:{json:()=>payload},waitUntil(p){tasks.push(p);}});for(let i=0;i<tasks.length;i++)await tasks[i];},async recover(){const tasks=[];handlers.message({data:{type:'ei-push-flush'},waitUntil(p){tasks.push(p);}});for(let i=0;i<tasks.length;i++)await tasks[i];}};
}
const id=n=>`12345678-1234-4234-8234-${String(n).padStart(12,'0')}`;
const payload={title:'Actualité',tag:'public_news:fixture',expires_at:alert.expires_at};
{
 const a=worker();await a.push({...payload,receipt_id:id(1)});assert.equal(a.shown.length,1);
 assert.equal(a.shown[0].options.icon,undefined,'Aucune vignette de logo à droite');
 assert.equal(a.shown[0].options.image,undefined);
 assert.equal(a.shown[0].options.badge,'/application/notification-ei-badge.png','Logo de gauche conservé');
 assert.ok(a.reports.some(r=>r.status==='shown'&&r.workerVersion==='20261209-push-v25'));
 const restarted=worker({storage:a.storage});await restarted.push({...payload,retry:true,receipt_id:id(2)});
 assert.equal(restarted.shown.length,0,'Fermeture de la notification et redémarrage du worker: aucune répétition');
 assert.ok(restarted.reports.some(r=>r.status==='duplicate'&&r.originalShownAt));
}
{
 const a=worker();await Promise.all([a.push({...payload,receipt_id:id(3)}),a.push({...payload,receipt_id:id(4)})]);assert.equal(a.shown.length,1,'Réservation IDB atomique');
}
{
 const a=worker({fail:true});await a.push({...payload,receipt_id:id(5)});assert.ok(a.reports.some(r=>r.error==='display-failed'));
 clock+=30000;const b=worker({storage:a.storage});await b.push({...payload,retry:true,receipt_id:id(6)});assert.equal(b.shown.length,1);
}
{
 const a=worker({blocked:true});await a.push({...payload,retry:true,receipt_id:id(7)});assert.equal(a.shown.length,0,'Une reprise sans stockage ne risque aucun doublon');
 assert.ok(a.reports.some(r=>r.error==='dedupe-unavailable'));
}
{
 clock=Date.parse('2026-12-01T21:30:00Z');const a=worker();await a.push({...payload,receipt_id:id(8)});assert.equal(a.shown.length,0);
 assert.ok(a.reports.some(r=>r.error==='quiet-hours'));
 clock=at;const b=worker();await b.push({...payload,expires_at:new Date(at-1).toISOString(),receipt_id:id(9)});assert.equal(b.shown.length,0);
 assert.ok(b.reports.some(r=>r.error==='expired'));
}
{
 clock=at;const a=worker({displayDelay:80,fastTimeout:true});await a.push({...payload,receipt_id:id(20)});
 assert.equal(a.shown.length,1);assert.ok(a.reports.some(r=>r.error==='display-timeout'));
 assert.ok(a.reports.some(r=>r.status==='shown'),'Le succès réel après le timeout remonte sans second affichage');
}
{
 const a=worker({offline:true});await a.push({...payload,receipt_id:id(21)});
 const recovered=worker({storage:a.storage});await recovered.recover();
 assert.ok(recovered.reports.some(r=>r.status==='received'));assert.ok(recovered.reports.some(r=>r.status==='shown'));
 assert.equal(recovered.shown.length,0,'La récupération des ACK ne rejoue aucune notification');
 const old=worker({visible:[{data:{receiptId:id(22),receivedAt:new Date(at-60000).toISOString()}}]});await old.recover();
 assert.ok(old.reports.every(r=>r.workerVersion==='unknown'),'Une notification ancienne ne prend pas la version du nouveau worker');
}
console.log('[OK] Vrai worker avec IndexedDB: redémarrage, notification fermée, concurrence, erreur système, stockage bloqué, silence et péremption');

{
 const a=worker();let release,calls=0;
 a.context.fetch=async()=>{calls++;await new Promise(r=>release=r);return {ok:true};};
 const entry={key:id(50)+':received',id:id(50),status:'received',at:new Date(at).toISOString()};
 const p=a.context.transmitReceipt(entry),q=a.context.transmitReceipt(entry);
 assert.equal(p,q,'Deux reprises simultanées partagent leur requête');
 assert.equal(calls,1);release();await Promise.all([p,q]);
}

// Vraie API d'accusé avec base simulée: les nouvelles mesures ne doivent
// ni annoncer un second affichage ni écraser un premier accusé concurrent.
{
 const records=new Map();let handle;
 const db={from(table){assert.equal(table,'ei_push_receipts');let values=null,identifier=null,nullColumn=null;
  const q={select(){return q;},eq(k,v){if(k==='id')identifier=v;return q;},is(k){nullColumn=k;return q;},maybeSingle(){return q;},update(v){values=v;return q;},
   then(resolve,reject){const row=records.get(identifier);if(values&&row&&(!nullColumn||row[nullColumn]==null))Object.assign(row,values);
    return Promise.resolve({data:values?null:row||null,error:null}).then(resolve,reject);}};return q;}};
 const api=stripTypeScriptTypes(readFileSync(new URL('../../supabase/functions/push-receipt/index.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
 const context={Date:Clock,Response,console,createClient:()=>db,Deno:{env:{get:()=>''},serve(h){handle=h;}}};
 vm.runInNewContext(api,context);
 records.set(id(10),{id:id(10),created_at:new Date(at-60000).toISOString()});
 const post=body=>handle(new Request('https://example.com',{method:'POST',headers:{origin:'https://fiches.ecurie-initial.com','content-type':'application/json'},body:JSON.stringify(body)}));
 const body={id:id(10),status:'received',at:new Date(at-50000).toISOString(),workerVersion:'20261201-push-v21'};
 assert.equal((await post(body)).status,200);assert.equal(records.get(id(10)).received_at,body.at);
 assert.equal(records.get(id(10)).received_reported_at,new Date(at).toISOString());
 await post({...body,at:new Date(at).toISOString()});assert.equal(records.get(id(10)).received_at,body.at);
 await post({...body,status:'duplicate',at:new Date(at).toISOString(),originalShownAt:new Date(at-120000).toISOString()});
 assert.ok(records.get(id(10)).duplicate_at);assert.equal(records.get(id(10)).shown_at,undefined);
 assert.equal(records.get(id(10)).original_shown_at,new Date(at-120000).toISOString());
 for(const status of ['error','duplicate']){
  const key=status==='error'?id(30):id(31);records.set(key,{id:key,created_at:new Date(at-60000).toISOString()});
  await post({...body,id:key,status,receivedAt:body.at,error:'display-failed'});
  assert.equal(records.get(key).received_at,body.at);assert.ok(records.get(key).received_reported_at);
  assert.equal(records.get(key).shown_at,undefined,'Un ACK erreur/doublon ne prouve pas un nouvel affichage');
 }
 const unknown=id(32);records.set(unknown,{id:unknown,created_at:new Date(at-60000).toISOString()});
 await post({...body,id:unknown,status:'shown',receivedAt:body.at,workerVersion:'unknown'});
 assert.equal(records.get(unknown).worker_version,undefined);
 await post({...body,id:unknown});assert.equal(records.get(unknown).worker_version,body.workerVersion);
 assert.equal((await post({...body,id:id(11)})).status,404);
 assert.equal((await post({...body,status:'accepted'})).status,400);
 const forbidden=await handle(new Request('https://example.com',{method:'POST',headers:{origin:'https://external.example'},body:JSON.stringify(body)}));assert.equal(forbidden.status,403);
}
console.log('[OK] Vraie API ACK: heure locale/heure serveur distinctes, écriture unique, doublon sans faux affichage, CORS et identifiant inconnu');

{
 clock=Date.parse('2026-12-09T08:00:00Z');
 const old=worker();
 await old.push({tag:'results:mona-lisa-stardust|2026-12-07|bordeaux-le bouscat',title:'Ancien résultat',expires_at:'2026-12-10T10:00:00Z',image:'/logo.png',icon:'/logo.png',receipt_id:id(70)});
 assert.equal(old.shown.length,0,'Ancien message déjà accepté en attente chez le fournisseur : pas d’affichage mercredi');
 const fresh=worker();
 await fresh.push({tag:'results:fixture|2026-12-09|bordeaux|rank:1',result_date:'2026-12-09',expires_at:'2026-12-09T18:00Z',icon:'/unwanted.png',image:'/unwanted.png',receipt_id:id(71)});
 assert.equal(fresh.shown.length,1);
 assert.equal(fresh.shown[0].options.icon,undefined);assert.equal(fresh.shown[0].options.image,undefined);
 await fresh.push({tag:'results:fixture|2026-12-09|bordeaux|rank:2',result_date:'2026-12-09',expires_at:'2026-12-09T18:00Z',receipt_id:id(72)});
 assert.equal(fresh.shown.length,2,'Une correction officielle de classement possède son propre tag');
}
