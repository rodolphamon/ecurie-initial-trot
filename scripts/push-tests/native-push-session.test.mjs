import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../../docs/application/native-push-session.js',import.meta.url),'utf8').replace(/^export /gm,'');
const memory=new Map();
const context={URL,localStorage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v)}};
vm.runInNewContext(source+'\nthis.api={nativeConsent,setNativeConsent,hasActiveChoices,restoreConsentedNativePush,nativeRestoreReturn};',context);
const {nativeConsent,setNativeConsent,hasActiveChoices,restoreConsentedNativePush:restore,nativeRestoreReturn}=context.api;
assert.equal(nativeConsent('alice'),null);
setNativeConsent('alice',true);setNativeConsent('bob',false);
assert.equal(nativeConsent('alice'),'enabled');assert.equal(nativeConsent('bob'),'disabled');assert.equal(nativeConsent('other'),null);
const prefs={active:true,preferences:{results:true,scope:'mine'}};
assert.equal(hasActiveChoices(prefs),true);assert.equal(hasActiveChoices({active:true,preferences:{scope:'mine'}}),false);
async function simulate({consent='enabled',permission=true,locked=true,status=prefs,lookupError=false,current=true,resumeOK=true,tokenError=null}={}){
 const actions=[];
 const native=async action=>{
  actions.push(action);
  if(action==='status')return {enabled:permission};
  if(action==='token'){if(tokenError)throw Object.assign(new Error('token'),{code:tokenError});if(locked)throw Object.assign(new Error('suspended'),{code:'NOT_ACTIVATED'});return {token:'current-token'};}
  if(action==='activate')return {token:'current-token'};
  if(action==='resume')return {type:resumeOK?'resumed':'unknown'};
  if(action==='suspend')return {type:'suspended'};
 };
 const result=await restore({consent,native,lookup:async t=>{actions.push('lookup');assert.equal(t,'current-token');if(lookupError)throw new Error('ownership or server check failed');return status;},stillCurrent:async()=>current});
 return {result,actions};
}
let r=await simulate();assert.equal(r.result.restored,true);assert.equal(r.result.status,prefs);assert.deepEqual(r.actions,['status','token','activate','lookup','resume']);
r=await simulate({locked:false});assert.equal(r.result.restored,true);assert.deepEqual(r.actions,['status','token','lookup','resume']);
for(const consent of [null,'disabled']){r=await simulate({consent});assert.equal(r.result.restored,false);assert.deepEqual(r.actions,[]);}
r=await simulate({permission:false});assert.equal(r.result.restored,false);assert.deepEqual(r.actions,['status','suspend']);
r=await simulate({lookupError:true});assert.equal(r.result.restored,false);assert.deepEqual(r.actions,['status','token','activate','lookup','suspend']);
r=await simulate({status:{active:false,preferences:{results:true}}});assert.equal(r.result.restored,false);assert.equal(r.actions.at(-1),'suspend');assert.ok(!r.actions.includes('resume'));
r=await simulate({status:{active:true,preferences:{scope:'mine'}}});assert.equal(r.result.restored,false);assert.ok(!r.actions.includes('resume'));
r=await simulate({current:false});assert.equal(r.result.restored,false);assert.ok(!r.actions.includes('activate'));assert.ok(!r.actions.includes('resume'));
r=await simulate({locked:false,current:false});assert.equal(r.result.restored,false);assert.ok(!r.actions.includes('resume'));
r=await simulate({resumeOK:false});assert.equal(r.result.restored,false);assert.equal(r.actions.at(-1),'suspend');
r=await simulate({tokenError:'NETWORK'});assert.equal(r.result.restored,false);assert.ok(!r.actions.includes('activate'));assert.equal(r.actions.at(-1),'suspend');
const origin='https://fiches.ecurie-initial.com';
assert.equal(nativeRestoreReturn('/application/tribune/',origin),origin+'/application/tribune/');
assert.equal(nativeRestoreReturn('https://elsewhere.invalid/application/',origin),origin+'/application/?espace=associes');
assert.equal(nativeRestoreReturn('/admin',origin),origin+'/application/?espace=associes');
console.log('[OK] Android : consentement par compte, reprise sécurisée, refus et erreurs sans réactivation, retour interne uniquement.');
