// Exécute la fonction de production avec DB et transport simulés : aucun Push réel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createECDH, webcrypto} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';

const source=readFileSync(new URL('../../supabase/functions/notifications/index.ts',import.meta.url),'utf8')
 .replace(/^import .*;\n/gm,'');
const compiled=stripTypeScriptTypes(source);
const token='a'.repeat(64),wrongToken='b'.repeat(64);
const tokenHash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
const endpoint='https://fcm.googleapis.com/fcm/send/fixture';
const subscription={id:'11111111-2222-4333-8444-555555555555',endpoint,token_hash:tokenHash,p256dh:'public-fixture',auth_secret:'auth-fixture'};
const pair=createECDH('prime256v1');pair.generateKeys();
const settings={SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',
 PUSH_VAPID_PUBLIC_KEY:pair.getPublicKey().toString('base64url'),PUSH_VAPID_PRIVATE_KEY:pair.getPrivateKey().toString('base64url')};
const start=Date.parse('2026-12-06T20:25:00Z');
function fixture({clock=start,sendResult=true,sendError=false,rows=[]}={}){
 const state={clock,rows:[...rows],sent:[],reads:[],acceptanceWrites:0};
 function query(table){
  let op='select',values,filters=[];
  const q={select(){return q},eq(k,v){filters.push(r=>r[k]===v);return q},gte(k,v){filters.push(r=>r[k]>=v);return q},limit(){return q},
   insert(v){op='insert';values=v;return q},update(v){op='update';values=v;return q},
   async maybeSingle(){return run(true)},then(resolve,reject){return Promise.resolve(run(false)).then(resolve,reject)}};
  function run(single){
   state.reads.push(table);
   if(table==='ei_push_subscriptions'){
    assert.equal(op,'select','Le test ne modifie pas les préférences');
    const matches=filters.every(f=>f(subscription));return {data:matches?subscription:null,error:null};
   }
   if(table==='ei_push_receipts'){
    if(op==='insert'){
     if(state.rows.some(r=>r.id===values.id))return {data:null,error:{code:'23505'}};
     state.rows.push({...values});return {data:null,error:null};
    }
    const matches=state.rows.filter(r=>filters.every(f=>f(r)));
    if(op==='update'){matches.forEach(r=>Object.assign(r,values));state.acceptanceWrites++;return {data:null,error:null}}
    return {data:single?(matches[0]??null):matches,error:null};
   }
   if(table==='associes')return {data:null,error:null};
   throw Error('Accès inattendu à '+table);
  }
  return q;
 }
 function runtime(){
  let handler;
  class Clock extends Date{constructor(...a){super(...(a.length?a:[state.clock]));}static now(){return state.clock}}
  const context={Date:Clock,Intl,URL,Request,Response,TextEncoder,Uint8Array,crypto:webcrypto,atob,btoa,
   console:{error(){}},createClient:()=>({from:query,auth:{getUser:async()=>({data:{user:null},error:null})}}),
   sendPushNotification:async(...args)=>{state.sent.push(args);if(sendError)throw Error('fixture');return sendResult},
   Deno:{env:{get:k=>settings[k]},serve:fn=>{handler=fn}}};
  vm.runInNewContext(compiled,context);return handler;
 }
 const call=async(body={},options={})=>{
  const handler=options.handler||runtime();
  const res=await handler(new Request('https://fixture.invalid/notifications',{method:'POST',headers:{'Content-Type':'application/json',Origin:options.origin||'https://fiches.ecurie-initial.com'},
   body:JSON.stringify({action:'device_test',confirm:true,deviceToken:token,endpoint,...body})}));
  return {status:res.status,body:await res.json()};
 };
 return {state,call,runtime};
}

{
 const {state,call}=fixture();const result=await call({userId:'other-user',title:'arbitrary',subscription:{endpoint:'https://evil.invalid'}});
 assert.equal(result.status,200);assert.equal(result.body.accepted,true);assert.equal(result.body.shown,undefined);
 assert.equal(state.sent.length,1);const [target,payload,,options]=state.sent[0];
 assert.equal(target.endpoint,endpoint);assert.equal(target.keys.auth,'auth-fixture');
 assert.equal(payload.title,'🔔 Test Écurie Initial');assert.equal(payload.body,'Le test est bien arrivé sur ce téléphone.');
 assert.match(payload.receipt_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(payload.tag,'device-test:'+payload.receipt_id);assert.equal(options.ttl,300);
 assert.equal(state.rows[0].subscription_id,subscription.id);assert.ok(state.rows[0].accepted_at);
 assert.ok(!state.reads.includes('associes'),'Un visiteur sans compte peut tester');
 assert.ok(!state.reads.includes('ei_push_alerts'),'Aucune diffusion globale');
 const retry=await call();assert.equal(retry.status,429);assert.equal(state.sent.length,1,'Limite conservée entre instances');
 state.clock+=120001;assert.equal((await call()).status,200);assert.equal(state.sent.length,2);
}
for(const [body,status] of [[{confirm:false},400],[{confirm:undefined},400],[{deviceToken:'bad'},400],[{deviceToken:wrongToken},404],
 [{endpoint:'https://fcm.googleapis.com/fcm/send/other'},404],[{endpoint:'https://evil.invalid'},400],[{action:'test'},403],[{action:'admin_send_test'},403]]){
 const {state,call}=fixture();assert.equal((await call(body)).status,status);assert.equal(state.sent.length,0);
}
{
 const {state,call}=fixture();assert.equal((await call({}, {origin:'https://evil.invalid'})).status,403);assert.equal(state.sent.length,0);
}
for(const clock of ['2026-12-06T21:30:00Z','2026-12-07T06:59:59Z']){
 const {state,call}=fixture({clock:Date.parse(clock)});assert.equal((await call()).status,409);assert.equal(state.sent.length,0);assert.equal(state.rows.length,0);
}
{
 const {state,call}=fixture();const results=await Promise.all([call(),call()]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);assert.equal(state.sent.length,1,'Double appui sur deux instances : un seul envoi');
}
for(const [options,status] of [[{sendResult:false},410],[{sendError:true},502]]){
 const {state,call}=fixture(options);assert.equal((await call()).status,status);assert.equal(state.rows[0].accepted_at,undefined);
 assert.equal((await call()).status,429,'Un échec de transport ne permet pas de boucler les tests');
}
console.log('[OK] Test sans compte : ciblage unique, secret appareil, accord, refus admin, heures silencieuses, concurrence, limite durable, accusé et erreurs');

// Vérifie le vrai gestionnaire du bouton dans la page, sans navigateur ni serveur.
const html=readFileSync(new URL('../../docs/application/notifications/index.html',import.meta.url),'utf8');
assert.match(html,/<button[^>]+id="deviceTest"[^>]+hidden>Tester sur ce téléphone/);
const handlerSource=html.slice(html.indexOf("$('deviceTest').onclick=async()=>{"),html.indexOf("$('repair').onclick=async()=>{"));
const elements=Object.fromEntries(['deviceTest','disable','repair'].map(id=>[id,{disabled:false}]));
const requests=[],messages=[];const page={activating:false,repairState:null,preferencesActive:true,subscription:{endpoint},
 $:id=>elements[id],preferenceWrites:Promise.resolve(),deviceToken:()=>token,message:(...a)=>messages.push(a),
 callServer:async body=>{requests.push(body);return {accepted:true}}};
vm.runInNewContext(handlerSource,page);
assert.equal(requests.length,0,'Aucun envoi avant le clic');
await elements.deviceTest.onclick();assert.equal(requests.length,1);assert.equal(requests[0].action,'device_test');assert.equal(requests[0].confirm,true);
assert.equal(requests[0].endpoint,endpoint);assert.equal(elements.deviceTest.disabled,false);
assert.match(messages.at(-1)[0],/Test accepté/);assert.doesNotMatch(messages.at(-1)[0],/réception confirmée/i);
page.preferencesActive=false;await elements.deviceTest.onclick();assert.equal(requests.length,1);
console.log('[OK] Bouton : clic explicite, appareil courant, activation requise, état rétabli et confirmation honnête');
