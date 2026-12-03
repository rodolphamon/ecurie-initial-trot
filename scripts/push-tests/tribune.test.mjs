// Exécuter le vrai dispatcher Tribune sans réseau ni utilisateur réel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const source=readFileSync(new URL('../../supabase/functions/tribune-dispatch/index.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
const at=Date.parse('2026-12-03T11:00:00Z');
class Clock extends Date{constructor(...a){super(...(a.length?a:[at]));}static now(){return at;}}
async function scenario({outcome='accepted',attempts=1,writeFailsOnce=false}={}){
 const writes=[],sends=[],logs=[];let failed=false;
 const job={id:'job',lease_token:'lease',event_id:'tribune:publication:123',subscription_id:'sub',post_id:'post',target_user_id:'target',actor_id:'actor',kind:'publication',reason:'admin',attempts,not_before:new Date(at-60000).toISOString()};
 const db={async rpc(){return {data:[job],error:null};},from(table){let values,op='read';
  const q={select(){return q;},eq(){return q;},maybeSingle(){return q;},single(){return q;},insert(v){values=v;op='insert';return q;},update(v){values=v;op='update';return q;},
   then(resolve,reject){let data,error=null;
    if(op==='read')data=table==='associes'?{actif:true,type_compte:'associe'}:table==='ei_push_subscriptions'?{user_id:'target',client_info:{permission:'granted'}}:{id:'post'};
    else {writes.push({table,op,values});data=table==='ei_push_receipts'?{id:'receipt'}:null;if(writeFailsOnce&&!failed&&table==='ei_tribune_notifications'&&values.state==='sent'){failed=true;error={code:'fixture'};}}
    return Promise.resolve({data,error}).then(resolve,reject);}};return q;}};
 const context={Date:Clock,console:{info:s=>logs.push(JSON.parse(s)),warn(){},error(){}},Deno:{env:{get:()=> 'fixture'},serve(){}},createClient:()=>db,isQuiet:()=>false,nextAllowed:d=>d||new Clock(),pushTTL:()=>3600,
  async sendPushNotification(sub,payload,vapid,options){sends.push(payload);if(outcome==='unknown')throw Error('response lost');options.logger.debug('fixture',{status:outcome==='rejected'?503:outcome==='gone'?410:201});if(outcome==='rejected')throw Error('rejected');return outcome!=='gone';}};
 vm.runInNewContext(stripTypeScriptTypes(source)+'\nthis.execute=run;',context);await context.execute();return {writes,sends,logs};
}
const state=r=>r.writes.filter(w=>w.table==='ei_tribune_notifications').at(-1).values;
assert.equal(state(await scenario()).state,'sent');
assert.equal(state(await scenario({writeFailsOnce:true})).state,'sent','Une erreur après acceptation ne reprogramme aucun envoi');
const unknown=state(await scenario({outcome:'unknown'}));assert.equal(unknown.state,'awaiting');assert.equal(unknown.next_attempt,'infinity');
assert.equal(state(await scenario({outcome:'rejected'})).state,'pending');
assert.equal(state(await scenario({outcome:'rejected',attempts:3})).next_attempt,'infinity');
const gone=await scenario({outcome:'gone'});assert.equal(state(gone).state,'gone');assert.ok(gone.writes.some(w=>w.table==='ei_push_subscriptions'&&w.values.last_error==='push-endpoint-gone'));
assert.equal((await scenario({attempts:2})).sends[0].retry,true);
console.log('[OK] Tribune : acceptation définitive, résultat incertain sans renvoi, refus bornés, expiration conservée et reprise identifiée');
