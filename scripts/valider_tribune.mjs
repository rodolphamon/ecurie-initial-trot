// Tests sans réseau. Les contraintes/RLS réelles sont testées dans test_tribune_database.sql.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const timeSource=stripTypeScriptTypes(read('supabase/functions/tribune-dispatch/time.ts')).replaceAll('export function','function');
const time=vm.runInNewContext(timeSource+';({isQuiet,nextAllowed,pushTTL})',{Intl,Date});
for(const [input,quiet,expected] of [
 ['2026-11-30T21:29:59Z',false,'2026-11-30T21:29:59.000Z'],
 ['2026-11-30T21:30:00Z',true,'2026-12-01T07:00:00.000Z'],
 ['2026-11-30T23:30:00Z',true,'2026-12-01T07:00:00.000Z'],
 ['2026-12-01T02:00:00Z',true,'2026-12-01T07:00:00.000Z'],
 ['2026-12-01T06:59:59Z',true,'2026-12-01T07:00:00.000Z'],
 ['2026-12-01T07:00:00Z',false,'2026-12-01T07:00:00.000Z'],
 ['2027-03-27T21:30:00Z',true,'2027-03-28T06:00:00.000Z'],
 ['2027-10-30T20:30:00Z',true,'2027-10-31T07:00:00.000Z'],
 ['2027-06-01T20:29:59Z',false,'2027-06-01T20:29:59.000Z'],
 ['2027-06-01T20:30:00Z',true,'2027-06-02T06:00:00.000Z'],
]){assert.equal(time.isQuiet(new Date(input)),quiet);assert.equal(time.nextAllowed(new Date(input)).toISOString(),expected);}
assert.equal(time.pushTTL(new Date('2026-11-30T21:29:59Z')),1);
assert.equal(time.pushTTL(new Date('2026-11-30T14:00:00Z')),3600);
console.log('[OK] Tribune : 22h30, minuit, 8h, report 8h Paris, été/hiver et expiration avant silence');

const source=stripTypeScriptTypes(read('supabase/functions/tribune-dispatch/index.ts')).replace(/^import .*;\n/gm,'');
async function engine({quiet=false,inactive=false,self=false,fail=false,gone=false,permission='granted',kind='commentaire',reason='commentaire',news=false,eligible=true,publicNews=true,native=false,nativeEnabled=true,nativeState='sent'}={}){
 const jobs=[{id:'queue-1',event_id:'tribune:commentaire:12345678-1234-4234-8234-123456789abc',kind,reason,
  actor_id:self?'member-1':'member-2',target_user_id:'member-1',subscription_id:'sub-1',post_id:'post-1',comment_id:'comment-1',
  lease_token:'lease-1',attempts:1,not_before:'2026-11-30T08:00:00Z',...(news?{annonce_id:42,annonce_comment_id:'news-comment-1',post_id:null,comment_id:null,event_id:'public-news:commentaire:12345678-1234-4234-8234-123456789abc'}:{})}];
 if(native){jobs[0].native_device_id='native-1';jobs[0].subscription_id=null;}
 const writes=[],sent=[],reads=[];let handler,claims=0;
 const db={async rpc(name,args){
  if(name==='ei_public_news_notification_allowed'){assert.equal(args.news_id,42);assert.equal(args.news_comment_id,'news-comment-1');assert.equal(args.target_id,'member-1');return {data:eligible,error:null};}
  assert.equal(name,'ei_claim_tribune_notifications');claims++;return {data:claims===1?jobs:[],error:null};},from(table){
  reads.push(table);assert.notEqual(table,'ei_push_alerts');assert.notEqual(table,'ei_push_deliveries');
  let operation='read',values,filters=[];
  const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},update(v){operation='update';values=v;return q;},insert(v){operation='insert';values=v;return q;},
   maybeSingle(){return q;},single(){return q;},then(resolve,reject){
    if(operation!=='read'){writes.push({table,operation,values,filters});return Promise.resolve({data:{id:'receipt-1'},error:null}).then(resolve,reject);}
    const data=table==='associes'?{actif:!inactive,type_compte:'associe'}:table==='publications'?{id:'post-1'}:table==='ei_native_push_devices'?{user_id:'member-1',token:'test-token',enabled:nativeEnabled,expires_at:'2026-12-01T14:00:00Z',pilot_authorized_at:'2026-11-29T14:00:00Z',last_error:null,public_news:publicNews}:{user_id:'member-1',endpoint:'https://fcm.googleapis.com/test',p256dh:'test',auth_secret:'test',last_error:gone?'push-endpoint-gone':null,client_info:{permission},public_news:publicNews};
    return Promise.resolve({data,error:null}).then(resolve,reject);
   }};return q;
 }};
 class Clock extends Date{constructor(...args){super(...(args.length?args:['2026-11-30T14:00:00Z']));}static now(){return Date.parse('2026-11-30T14:00:00Z');}}
 const context={Date:Clock,Intl,URL,Request,Response,TextEncoder,crypto:webcrypto,console,
  createClient:()=>db,Deno:{env:{get:()=> 'test'},serve(fn){handler=fn;}},
  isQuiet:()=>quiet,nextAllowed:d=>d||new Clock(),pushTTL:()=>3600,
  async nativeSend(token,message,tag,expires,ttl,receipt,callback){assert.equal(token,'test-token');assert.equal(receipt,'receipt-1');callback(nativeState==='sent'?200:503);if(nativeState==='sent')sent.push({payload:message,tag,channel:'native'});return nativeState;},
  async sendPushNotification(sub,payload,options,ttl){if(fail)throw Error('Network');sent.push({sub,payload,ttl});return true;}};
 vm.runInNewContext(source+';globalThis.runTribune=run;',context);
 const unauthorized=await handler(new Request('https://example.com',{method:'POST'}));assert.equal(unauthorized.status,401);
 const result=await context.runTribune();await context.runTribune();
 return {result,writes,sent,reads,claims};
}
for(const opts of [{},{kind:'publication',reason:'admin'},{reason:'publication'}]){
 const r=await engine(opts);assert.equal(r.sent.length,1);assert.equal(r.result.accepted,1);
 assert.ok(r.sent[0].payload.url.includes('/application/tribune/?publication=post-1&commentaire=comment-1'));
 assert.ok(r.writes.some(w=>w.values.state==='sent'),'Une acceptation fournisseur clôture sans attendre un ACK');
 assert.ok(r.writes.filter(w=>w.table==='ei_tribune_notifications').every(w=>w.filters.some(([k,v])=>k==='lease_token'&&v==='lease-1')));
}
for(const opts of [{inactive:true},{self:true},{gone:true},{permission:'denied'},{permission:'default'}]){const r=await engine(opts);assert.equal(r.sent.length,0);assert.ok(r.writes.some(w=>w.values.state==='cancelled'));}
{const r=await engine({quiet:true});assert.equal(r.claims,0);assert.equal(r.sent.length,0);}
{const r=await engine({fail:true});assert.equal(r.sent.length,0);assert.ok(r.writes.some(w=>w.values.state==='awaiting'&&w.values.next_attempt==='infinity'),'Une réponse réseau perdue ne permet pas de renvoi');}
console.log('[OK] Moteur Tribune : destinataire actif, auteur exclu, lien direct, réservation unique, reprise réseau, silence et authentification du cron');
console.log('[OK] Aucune lecture ou écriture des alertes/livraisons hippiques');
for(const opts of [{news:true},{news:true,reason:'admin'}]){
 const r=await engine(opts);assert.equal(r.sent.length,1);
 assert.equal(r.sent[0].payload.url,'https://fiches.ecurie-initial.com/application/actualites/?id=42&commentaire=news-comment-1');
 assert.match(r.sent[0].payload.title,/Messages de l’Écurie/);
 assert.ok(!r.reads.includes('publications'),'Une annonce publique ne doit pas dépendre de la Tribune privée');
}
for(const opts of [{news:true,eligible:false},{news:true,publicNews:false},{news:true,self:true}]){
 const r=await engine(opts);assert.equal(r.sent.length,0);assert.ok(r.writes.some(w=>w.values.state==='cancelled'));
}
console.log('[OK] Annonces : lien vers le commentaire, revalidation des participants, préférences et auteur exclu');

{const r=await engine({news:true,native:true});assert.equal(r.sent.length,1);assert.equal(r.sent[0].channel,'native');assert.equal(r.result.accepted,1);assert.ok(r.writes.some(w=>w.table==='ei_push_receipts'&&w.values.native_device_id==='native-1'));assert.match(r.sent[0].payload.url,/actualites/);}
for(const opts of [{nativeEnabled:false},{publicNews:false},{eligible:false},{self:true}]){const r=await engine({news:true,native:true,...opts});assert.equal(r.sent.length,0);assert.ok(r.writes.some(w=>w.values.state==='cancelled'));}
{const r=await engine({news:true,native:true,nativeState:'uncertain'});assert.equal(r.sent.length,0);assert.ok(r.writes.some(w=>w.values.state==='awaiting'));}
console.log('[OK] Store Android : ciblage natif, reçu distinct, droits, silence et absence de renvoi incertain');
