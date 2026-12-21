import {venueKey as pmuVenue,deliveryVenue} from "../../supabase/functions/_shared/hippodromes.ts";
import {compatibleDiscipline,courseDiscipline,courseNumber,courseText as pmuText,
  pmuCandidates,pmuResultCandidates,programmeNumber as pmuNumber,programmeRaces,sameRace,sameStart} from "../../supabase/functions/_shared/course-identity.ts";
// Exécuter le vrai moteur avec base et transport simulés. Aucun réseau réel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {mergeEngagements, samePublishedRace} from "../../docs/chevaux/assets/engagements-merge.js";
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const legacyStart={date:"2026-11-29",hippodrome:"Beaumont-de-Lomagne",course:"R5C5",
  numero:"15",type:"Attelé",prix:"Prix Jean-François Maury"};
const officialStart={...legacyStart,numero:15,type:"Trot attelé",prix:"Prix Weldom Beaumont"};
assert.equal(sameStart(legacyStart,officialStart),true);
assert.equal(sameStart(legacyStart,{...officialStart,numero:16}),false);
assert.equal(sameStart(legacyStart,{...officialStart,course:"R5C6"}),false);
assert.equal(sameStart({...legacyStart,id_course_pmu:"A"},{...officialStart,id_course_pmu:"B"}),false);
assert.equal(mergeEngagements([{...legacyStart,statut:"annule"}],[{...legacyStart,statut:"partant"}])[0].statut,"annule");
const nativeCode=read('../../supabase/functions/push-dispatch/native-fcm.ts');
const nativeAllowlist=nativeCode.slice(nativeCode.indexOf('export function eligibleNativeAlert')).replace(/^export /gm,'');
const code=stripTypeScriptTypes(nativeAllowlist+'\n'+read('../../supabase/functions/push-dispatch/delivery-policy.ts').replace(/^import .*;\n/gm,'').replace(/^export /gm,'')+'\n'+read('../../supabase/functions/push-dispatch/index.ts').replace(/^import [^;]*;\n/gm,''));
const at=Date.parse('2026-12-02T11:00:00Z');
async function scenario({active=true,exterior=false,visitor=false,anonymous=false,permission='granted',gone=false,accepted=true,preference=true,category='public_news',prev=null,acks=[],transport='ok',writeFails=false,receiptFails=false,native=false,nativeApproved=true,nativeAdmin=true,nativeType='associe',nativeBeforeApproval=false,nativeConsent=true,resultDate='2026-12-02',resultClaim=true,rpcError=false,webAndNative=false,displayFailure=null,retryClaim=true,providerFailures=[],providerClaim=true,raceEvent=null,recordedRaces=[],runAt=at}={}){
 class Clock extends Date{constructor(...a){super(...(a.length?a:[runAt]));}static now(){return runAt;}}
 const writes=[],sent=[],logs=[],nativeSent=[],claims=[],recordCalls=[];
 const sub={id:'sub',user_id:anonymous?null:'user',audience:visitor?'visitor':'associate',results:preference,public_news:preference,private_news:preference,scope:'all',created_at:'2026-12-02T09:00:00Z',endpoint:'https://fcm.googleapis.com/fixture',p256dh:'fixture',auth_secret:'fixture',last_error:gone?'push-endpoint-gone':null,client_info:{permission,user_agent:'Android Mobile',worker_version:'20261202-push-v22'}};
 const alert={id:'public_news:fixture',categorie:category,cheval_slug:category==='private_news'?'horse':null,payload:{id:1,titre:'Fixture'},created_at:'2026-12-02T10:01:00Z',expires_at:'2026-12-03T10:00:00Z'};
 const device={id:'native',user_id:'user',enabled:nativeConsent,scope:'all',results:true,token:'fixture-token',created_at:'2026-12-02T09:00:00Z',updated_at:'2026-12-02T09:00:00Z',expires_at:'2026-12-03T10:00:00Z',last_error:null,pilot_authorized_at:nativeApproved?(nativeBeforeApproval?'2026-12-02T10:30:00Z':'2026-12-02T09:30:00Z'):null};
 if(category==='results'){alert.id='results:horse|'+resultDate+'|fixture';alert.cheval_slug='horse';alert.payload={rang:1,nom:'Fixture',hippodrome:'Fixture',date:resultDate,official:true};}
 if(displayFailure)alert.created_at=new Date(at-180000).toISOString();
 const account={user_id:'user',actif:active,type_compte:exterior?'exterieur':nativeType,administrateur:nativeAdmin,notification_scope:'all'};
 const db={async rpc(name,args){
  if(name.startsWith('ei_claim_'))claims.push({name,args});
  if(name==='ei_record_push_race_atomic'){
   recordCalls.push(args);
   return {data:0,error:null};
  }
  const data=name==='ei_claim_result_delivery'?resultClaim:name==='ei_claim_push_display_retry'?retryClaim:name==='ei_claim_provider_retry'?providerClaim:true;
  return {data,error:name==='ei_claim_result_delivery'&&rpcError?{code:'fixture-rpc-error'}:null};
 },from(table){let op='read',values,fields,single=false,start=0,end=Infinity;const filters=[];
  const q={select(f){fields=f;return q;},eq(k,v){filters.push(row=>row[k]===v);return q;},is(){return q;},not(){return q;},gt(){return q;},gte(k,v){filters.push(row=>row[k]!=null&&row[k]>=v);return q;},lte(k,v){filters.push(row=>row[k]!=null&&row[k]<=v);return q;},in(k,v){filters.push(row=>v.includes(row[k]));return q;},order(){return q;},range(first,last){start=first;end=last+1;return q;},limit(n){end=start+n;return q;},maybeSingle(){single=true;return q;},single(){return q;},
   insert(v){op='insert';values=v;return q;},update(v){op='update';values=v;return q;},delete(){op='delete';return q;},upsert(v){op='upsert';values=v;return q;},
   then(resolve,reject){let data=null;
    if(op!=='read'){writes.push({table,op,values});if(table==='ei_push_receipts'&&op==='insert')data={id:'12345678-1234-4234-8234-123456789abc'};if(table==='ei_push_deliveries'&&op==='update'&&fields)data={alert_id:alert.id};}
    else if((table==='ei_push_deliveries'&&fields==='alert_id,subscription_id')||(table==='ei_native_push_deliveries'&&fields==='alert_id,device_id'))data=providerFailures.filter(row=>row.channel===(table==='ei_push_deliveries'?'web':'native')).filter(row=>filters.every(f=>f(row)));
    else if(table==='ei_push_subscriptions')data=single?sub:(native&&!webAndNative?[]:[sub]);
    else if(table==='ei_native_push_devices')data=single?device:(native&&nativeApproved&&nativeConsent?[device]:[]);
    else if(table==='ei_push_races')data=recordedRaces.filter(row=>filters.every(f=>f(row))).slice(start,end);
    else if(table==='ei_push_alerts')data=[alert];
    else if(table==='associes')data=single?(active?account:null):native?(active?[account]:[]):(active&&!anonymous?[{user_id:'user',type_compte:exterior?'exterieur':'associe',administrateur:false}]:[]);
    else if(table==='ei_push_deliveries')data=prev;
    else if(table==='ei_push_receipts'){
     if(fields==='alert_id,subscription_id,native_device_id'){
      data=displayFailure?[{alert_id:alert.id,subscription_id:displayFailure==='web'?'sub':null,
       native_device_id:displayFailure==='native'?'native':null}]:[];
     }else data=acks;
    }
    else data=[];
    const error=(receiptFails&&table==='ei_push_receipts'&&op==='insert')||(writeFails&&table==='ei_push_deliveries'&&op==='update'&&values?.state==='sent')?{code:'fixture-failure'}:null;
    return Promise.resolve({data,count:1,error}).then(resolve,reject);
   }};return q;
 }};
 const context={pmuVenue,deliveryVenue,compatibleDiscipline,courseDiscipline,courseNumber,pmuText,
  pmuCandidates,pmuResultCandidates,pmuNumber,programmeRaces,sameRace,sameStart,mergeEngagements,samePublishedRace,Date:Clock,Intl,URL,Map,Set,Uint8Array,TextEncoder,AbortSignal,crypto:globalThis.crypto,btoa,
  console:{info:s=>logs.push(JSON.parse(s)),log(){},warn(){},error:s=>logs.push(JSON.parse(s))},Deno:{env:{get:k=>k==='FCM_NATIVE_PILOT_ENABLED'?(native?'true':'false'):'fixture'},serve(){}},createClient:()=>db,
  async fetch(url){assert.ok(url.includes('editorial.json')||url.includes('chevaux.json')||url.includes('avant-arrivee.json'),'Source inattendue');return {ok:true,json:async()=>url.includes('editorial.json')
    ?{engagements:raceEvent?{horse:[raceEvent]}:{},performances:{}}
    :{horses:raceEvent?[{slug:'horse',name:'Fixture'}]:[]}};},
  async nativeSend(token,message,tag,expiry,ttl,receiptId){nativeSent.push({token,message,tag,receiptId});return 'sent';},
  async sendPushNotification(sub,payload,vapid,options){sent.push({sub,payload,options});if(transport==='unknown')throw Error('response lost');options.logger?.debug('fixture',{status:transport==='rate-limited'?429:transport==='rejected'?503:accepted?201:410,ttl:3600,endpoint:'do-not-log',body:'do-not-log'});if(transport==='rejected'||transport==='rate-limited')throw Error('provider rejected');return accepted;}
 };
 vm.runInNewContext(code+'\nthis.execute=run;',context);await context.execute();return {writes,sent,logs,nativeSent,claims,recordCalls};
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
assert.equal(rejected.writes.filter(w=>w.table==='ei_push_deliveries'&&w.op==='update').at(-1).values.state,'sending','Un HTTP 503 ne prouve pas une absence de livraison');
const limited=await scenario({transport:'rate-limited'});
const limitedState=limited.writes.filter(w=>w.table==='ei_push_deliveries'&&w.op==='update').at(-1).values;
assert.equal(limitedState.state,'failed');assert.equal(limitedState.provider_status,429);assert.equal(limitedState.retry_after,new Date(at+600000).toISOString());
await assert.rejects(scenario({writeFails:true}));
assert.equal((await scenario({receiptFails:true})).sent.length,0,'Aucun envoi sans création de son accusé');
const known=await scenario({prev:{...sent,state:'failed'},acks:[first]});assert.equal(known.sent.length,0,'Une acceptation prime sur un échec d’écriture ultérieur');
const unproven=await scenario({prev:{...sent,state:'failed'},acks:[]});assert.equal(unproven.sent.length,0,'Aucun renvoi sans preuve de rejet ou d’échec d’affichage');
const retry=await scenario({prev:{...sent,state:'failed'},acks:[{...first,received_at:sent.updated_at,display_error:'display-failed'}]});assert.equal(retry.sent.length,1);assert.equal(retry.sent[0].payload.retry,true,'Toute reprise prouvée est identifiée côté téléphone');
assert.ok((await scenario()).logs.some(l=>l.ttl>3600),'Le journal conserve le TTL demandé même si le fournisseur ne le renvoie pas');
const nativeOK=await scenario({native:true,category:'results'});
assert.equal(nativeOK.nativeSent.length,1,'Appareil Android explicitement autorisé');
assert.equal(nativeOK.sent.length,0,'Aucun envoi Web Push artificiel');
assert.equal(nativeOK.nativeSent[0].receiptId,'12345678-1234-4234-8234-123456789abc','Accusé natif aléatoire transmis au téléphone');
assert.ok(nativeOK.writes.some(w=>w.table==='ei_push_receipts'&&w.values?.category==='native_results'&&w.values.subscription_id===null),'Mesure native distincte sans faux abonnement web');
assert.equal((await scenario({native:true,category:'results',receiptFails:true})).nativeSent.length,0,'Aucun envoi natif non mesurable');
assert.equal((await scenario({native:true,category:'results',nativeAdmin:false})).nativeSent.length,1,'Associé actif non administrateur autorisé');
for(const options of [{nativeApproved:false},{nativeAdmin:false,nativeType:'observateur'},{nativeBeforeApproval:true},{nativeConsent:false},{active:false},{exterior:true},{category:'private_news'}]){
 const result=await scenario({native:true,category:'results',...options});assert.equal(result.nativeSent.length,0,JSON.stringify(options));
}
assert.ok(nativeOK.writes.some(w=>w.table==='ei_native_push_deliveries'&&w.values?.state==='sent'));
console.log('[OK] Android : autorisation explicite, droits associés et administrateurs, consentement, absence de rattrapage et exclusion des messages privés');
console.log('[OK] Vrai moteur : comptes actifs, audiences, refus, préférences, propriété, aucune reprise aveugle/historique, expiration conservée et logs sans secrets');

const both=await scenario({native:true,webAndNative:true,category:'results'});
assert.equal(both.sent.length,1);assert.equal(both.nativeSent.length,1,'Les deux canaux restent indépendants');
assert.deepEqual(both.claims.map(c=>c.args.p_channel).sort(),['native','web']);
assert.equal(both.sent[0].payload.tag,both.nativeSent[0].tag,'Identité logique stable avec classement');
assert.ok(both.sent[0].payload.tag.endsWith('|rank:1'));
for(const native of [true,false]){
 const duplicate=await scenario({category:'results',native,resultClaim:false});
 assert.equal(duplicate.sent.length+duplicate.nativeSent.length,0,'Réservation existante : aucun transport');
 const stale=await scenario({category:'results',native,resultDate:'2026-11-30'});
 assert.equal(stale.sent.length+stale.nativeSent.length,0,'Un résultat périmé ne repart pas');
 assert.equal(stale.claims.length,0);
}
await assert.rejects(scenario({category:'results',rpcError:true}));
console.log('[OK] Vrai moteur : garde SQL obligatoire, péremption avant transport, tags de correction et double canal indépendant');

{
 const options={category:'results',native:true,webAndNative:true,resultClaim:false};
 const retryWeb=await scenario({...options,displayFailure:'web'});
 assert.equal(retryWeb.sent.length,1);
 assert.equal(retryWeb.sent[0].payload.retry,true);
 assert.equal(retryWeb.nativeSent.length,0);
 assert.deepEqual(retryWeb.claims.filter(c=>c.name==='ei_claim_push_display_retry').map(c=>c.args.p_recipient_id),['sub']);
 const retryNative=await scenario({...options,displayFailure:'native'});
 assert.equal(retryNative.sent.length,0);
 assert.equal(retryNative.nativeSent.length,1);
 assert.equal(retryNative.nativeSent[0].tag,retryWeb.sent[0].payload.tag,'La relance réutilise le tag utilisé par le client');
 const blocked=await scenario({...options,displayFailure:'native',retryClaim:false});
 assert.equal(blocked.sent.length+blocked.nativeSent.length,0,'Une réservation déjà prise interdit un nouveau transport');
}
console.log('[OK] Relance du vrai moteur : seul l’appareil en échec, tag conservé, réservation SQL obligatoire');

// Vérifier que seules les réponses 429 explicites, arrivées à échéance et réservées en SQL sont reprises.
{
 const options={category:'results',native:true,webAndNative:true,resultClaim:false};
 const due={alert_id:'results:horse|2026-12-02|fixture',channel:'web',subscription_id:'sub',state:'failed',provider_status:429,attempts:1,retry_after:new Date(at-1000).toISOString()};
 const web=await scenario({...options,providerFailures:[due]});
 assert.equal(web.sent.length,1);assert.equal(web.nativeSent.length,0);assert.equal(web.sent[0].payload.retry,true);
 assert.deepEqual(web.claims.filter(c=>c.name==='ei_claim_provider_retry').map(c=>c.args.p_recipient_id),['sub']);
 const native=await scenario({...options,providerFailures:[{...due,channel:'native',device_id:'native'}]});
 assert.equal(native.sent.length,0);assert.equal(native.nativeSent.length,1);
 for(const row of [{...due,retry_after:new Date(at+1000).toISOString()},{...due,retry_after:null},{...due,provider_status:503},{...due,attempts:2},{...due,state:'sent'}]){
  const blocked=await scenario({...options,providerFailures:[row]});assert.equal(blocked.sent.length+blocked.nativeSent.length,0);assert.equal(blocked.claims.filter(c=>c.name==='ei_claim_provider_retry').length,0);
 }
 const blocked=await scenario({...options,providerFailures:[due],providerClaim:false});assert.equal(blocked.sent.length+blocked.nativeSent.length,0);
}
console.log('[OK] Reprise fournisseur 429 : échéance, nombre de tentatives, canal et réservation SQL');

{
 const raceEvent={date:'2026-12-02',hippodrome:'Fixture',course:'R1C1',statut:'partant',heure:'12:15'};
 const existing={event_key:'horse|2026-12-02|fixture',cheval_slug:'horse',cheval_nom:'Fixture',
  date_course:raceEvent.date,hippodrome:'Fixture',course:'R1C1',statut:'partant',depart:'2026-12-02T12:15:00+01:00'};
 const options={raceEvent,runAt:at+60000};
 const unchanged=await scenario({...options,recordedRaces:[existing]});
 assert.equal(unchanged.recordCalls.length,0);
 assert.ok(unchanged.writes.some(w=>w.table==='ei_push_alerts'&&w.values?.id==='before15:'+existing.event_key));
 const moved=await scenario({...options,recordedRaces:[{...existing,depart:'2026-12-02T12:14:00+01:00'}]});
 assert.equal(moved.recordCalls.length,1);
 assert.equal(moved.recordCalls[0].p_race.depart,'2026-12-02T11:15:00.000Z');
 const historical=await scenario({...options,raceEvent:{...raceEvent,statut:'engage'},
  recordedRaces:[{...existing,event_key:'horse|2026-11-25|fixture',date_course:'2026-11-25'}]});
 assert.equal(historical.recordCalls.length,1);
 assert.equal(historical.recordCalls[0].p_bootstrap,false);
}
console.log('[OK] Courses : aucun appel d’écriture à données égales, rappel conservé et changement horaire enregistré');
