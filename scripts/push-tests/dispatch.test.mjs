// Exécuter le vrai moteur avec base et transport simulés. Aucun réseau réel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const code=stripTypeScriptTypes(read('../../supabase/functions/push-dispatch/delivery-policy.ts').replace(/^export /gm,'')+'\n'+read('../../supabase/functions/push-dispatch/index.ts').replace(/^import .*;\n/gm,''));
const at=Date.parse('2026-12-02T11:00:00Z');
class Clock extends Date{constructor(...a){super(...(a.length?a:[at]));}static now(){return at;}}
async function scenario({active=true,exterior=false,visitor=false,anonymous=false,permission='granted',gone=false,accepted=true,preference=true,category='public_news',prev=null,acks=[],transport='ok',writeFails=false,receiptFails=false}={}){
 const writes=[],sent=[],logs=[];
 const sub={id:'sub',user_id:anonymous?null:'user',audience:visitor?'visitor':'associate',public_news:preference,private_news:preference,scope:'all',created_at:'2026-12-02T09:00:00Z',endpoint:'https://fcm.googleapis.com/fixture',p256dh:'fixture',auth_secret:'fixture',last_error:gone?'push-endpoint-gone':null,client_info:{permission,user_agent:'Android Mobile',worker_version:'20261202-push-v22'}};
 const alert={id:'public_news:fixture',categorie:category,cheval_slug:category==='private_news'?'horse':null,payload:{id:1,titre:'Fixture'},created_at:'2026-12-02T10:01:00Z',expires_at:'2026-12-03T10:00:00Z'};
 const db={async rpc(){return {data:true,error:null};},from(table){let op='read',values,fields;
  const q={select(f){fields=f;return q;},eq(){return q;},is(){return q;},gt(){return q;},in(){return q;},order(){return q;},limit(){return q;},maybeSingle(){return q;},single(){return q;},
   insert(v){op='insert';values=v;return q;},update(v){op='update';values=v;return q;},delete(){op='delete';return q;},upsert(v){op='upsert';values=v;return q;},
   then(resolve,reject){let data=null;
    if(op!=='read'){writes.push({table,op,values});if(table==='ei_push_receipts'&&op==='insert')data={id:'12345678-1234-4234-8234-123456789abc'};if(table==='ei_push_deliveries'&&op==='update'&&fields)data={alert_id:alert.id};}
    else if(table==='ei_push_subscriptions')data=[sub];
    else if(table==='ei_push_alerts')data=[alert];
    else if(table==='associes')data=active&&!anonymous?[{user_id:'user',type_compte:exterior?'exterieur':'associe',administrateur:false}]:[];
    else if(table==='ei_push_deliveries')data=prev;
    else if(table==='ei_push_receipts')data=acks;
    else data=[];
    const error=(receiptFails&&table==='ei_push_receipts'&&op==='insert')||(writeFails&&table==='ei_push_deliveries'&&op==='update'&&values?.state==='sent')?{code:'fixture-failure'}:null;
    return Promise.resolve({data,count:1,error}).then(resolve,reject);
   }};return q;
 }};
 const context={Date:Clock,Intl,URL,Map,Set,Uint8Array,TextEncoder,AbortSignal,crypto:globalThis.crypto,btoa,
  console:{info:s=>logs.push(JSON.parse(s)),log(){},warn(){},error:s=>logs.push(JSON.parse(s))},Deno:{env:{get:()=> 'fixture'},serve(){}},createClient:()=>db,
  async fetch(url){assert.ok(url.includes('editorial.json')||url.includes('chevaux.json'),'Source inattendue');return {ok:true,json:async()=>url.includes('editorial.json')?{engagements:{},performances:{}}:{horses:[]}};},
  async sendPushNotification(sub,payload,vapid,options){sent.push({sub,payload,options});if(transport==='unknown')throw Error('response lost');options.logger?.debug('fixture',{status:transport==='rejected'?503:accepted?201:410,ttl:3600,endpoint:'do-not-log',body:'do-not-log'});if(transport==='rejected')throw Error('provider rejected');return accepted;}
 };
 vm.runInNewContext(code+'\nthis.execute=run;',context);await context.execute();return {writes,sent,logs};
}
for(const options of [{},{visitor:true,exterior:true},{visitor:true,anonymous:true}])assert.equal((await scenario(options)).sent.length,1);
for(const options of [{active:false},{visitor:true,active:false},{exterior:true},{permission:'denied'},{permission:'default'},{gone:true},{preference:false},{category:'private_news'}]){
 const r=await scenario(options);assert.equal(r.sent.length,0,JSON.stringify(options));assert.equal(r.writes.filter(w=>w.table==='ei_push_receipts').length,0);
}
const old={state:'failed',attempts:1,updated_at:'2026-12-02T09:00:00Z'};
assert.equal((await scenario({prev:old})).sent.length,0,'Aucune reprise historique');
const sent={state:'sent',attempts:1,updated_at:'2026-12-02T10:30:00Z'};
const first={created_at:sent.updated_at,accepted_at:sent.updated_at,retry_safe:true};
assert.equal((await scenario({prev:sent,acks:[first]})).sent.length,0,'Pas de renvoi sans accusé');
assert.equal((await scenario({prev:sent,acks:[{...first,received_at:sent.updated_at,display_error:'display-failed'}]})).sent.length,1);
const r=await scenario({accepted:false});assert.equal(r.sent.length,1);assert.equal(r.writes.some(w=>w.op==='delete'),false);
assert.ok(r.writes.some(w=>w.table==='ei_push_subscriptions'&&w.values?.last_error==='push-endpoint-gone'));
assert.ok(r.logs.some(l=>l.status===410));assert.equal(JSON.stringify(r.logs).includes('do-not-log'),false);
const unknown=await scenario({transport:'unknown'});
assert.equal(unknown.writes.filter(w=>w.table==='ei_push_deliveries'&&w.op==='update').at(-1).values.state,'sending','Une réponse perdue ne permet pas de renvoi');
const rejected=await scenario({transport:'rejected'});
assert.equal(rejected.writes.filter(w=>w.table==='ei_push_deliveries'&&w.op==='update').at(-1).values.state,'failed','Un rejet HTTP explicite reste reprenable');
await assert.rejects(scenario({writeFails:true}));
assert.equal((await scenario({receiptFails:true})).sent.length,0,'Aucun envoi sans création de son accusé');
const known=await scenario({prev:{...sent,state:'failed'},acks:[first]});assert.equal(known.sent.length,0,'Une acceptation prime sur un échec d’écriture ultérieur');
const retry=await scenario({prev:{...sent,state:'failed'},acks:[]});assert.equal(retry.sent[0].payload.retry,true,'Toute reprise est identifiée côté téléphone');
assert.ok((await scenario()).logs.some(l=>l.ttl>3600),'Le journal conserve le TTL demandé même si le fournisseur ne le renvoie pas');
console.log('[OK] Vrai moteur : comptes actifs, audiences, refus, préférences, propriété, aucune reprise aveugle/historique, expiration conservée et logs sans secrets');
