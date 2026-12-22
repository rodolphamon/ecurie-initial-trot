// Restore an existing, server-authorized Android subscription after a session change.
// A per-account local consent marker is only a hint: the server must still confirm
// the current Firebase token, ownership, active status and preferences before unlock.
const prefix='ei.native.push.consent.v1:';
const choices=['confirmed','daily','before15','results','withdrawn','private_news','general_news','public_news'];
export function isNativePushV3(){return !!window.EINativePush&&/EcurieInitialNative\/3/.test(navigator.userAgent);}
export function nativeConsent(userId){
 if(!userId)return null;
 try{return localStorage.getItem(prefix+userId);}catch{return null;}
}
export function setNativeConsent(userId,enabled){
 if(!userId)return;
 try{localStorage.setItem(prefix+userId,enabled?'enabled':'disabled');}catch{}
}
export function hasActiveChoices(status){
 return status?.active===true&&choices.some(k=>status.preferences?.[k]===true);
}
export function nativeRequest(action,timeout=4000){
 const bridge=window.EINativePush;
 if(!bridge)return Promise.reject(Error('Android indisponible.'));
 const expected={token:'token',status:'status',activate:'token',resume:'resumed',suspend:'suspended'}[action];
 return new Promise((resolve,reject)=>{
  const previous=bridge.onmessage;
  let timer;
  const finish=(error,result)=>{clearTimeout(timer);if(bridge.onmessage===handler)bridge.onmessage=previous||null;error?reject(error):resolve(result);};
  const handler=e=>{
   let m;try{m=JSON.parse(e.data);}catch{return;}
   if(m.type==='error')finish(Object.assign(Error('Android : '+m.code),{code:m.code}));
   else if(m.type===expected)finish(null,m);
  };
  timer=setTimeout(()=>finish(Error('Android ne répond pas.')),timeout);
  bridge.onmessage=handler;
  try{bridge.postMessage(action);}catch(e){finish(e);}
 });
}
export async function readNativeToken(){
 if(!isNativePushV3())return null;
 try{const r=await nativeRequest('token');return typeof r.token==='string'?r.token:null;}catch{return null;}
}
export async function lookupNativePush(db,userId,token){
 if(!userId||typeof token!=='string')throw Error('Inscription Android inconnue.');
 const {data:{session}}=await db.auth.getSession();
 if(session?.user?.id!==userId||!session.access_token)throw Error('Session modifiée.');
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
 try{
  const response=await fetch('https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/fcm-native-register',{
   method:'POST',headers:{apikey:'sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3',Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
   body:JSON.stringify({action:'status',token}),cache:'no-store',signal:controller.signal});
  if(!response.ok)throw Error('Inscription Android non vérifiée.');
  return await response.json();
 }finally{clearTimeout(timer);}
}
export async function rememberVerifiedNativeConsent(db,userId,token){
 if(!isNativePushV3()||!userId||nativeConsent(userId)!==null||!token)return;
 try{if(hasActiveChoices(await lookupNativePush(db,userId,token)))setNativeConsent(userId,true);}catch{}
}
export async function rememberBeforeSuspend(db){
 if(!isNativePushV3())return;
 try{
  const {data:{session}}=await db.auth.getSession();
  if(session?.user?.id&&nativeConsent(session.user.id)===null)
   await rememberVerifiedNativeConsent(db,session.user.id,await readNativeToken());
 }catch{}
}
// Pure, dependency-injected flow. Never register new consent or change preferences.
export async function restoreConsentedNativePush({consent,native,lookup,stillCurrent}){
 if(consent!=='enabled')return {restored:false,reason:'no-consent'};
 let resumed=false;
 try{
  const permission=await native('status');
  if(permission?.enabled!==true)return {restored:false,reason:'permission'};
  let token;
  try{token=(await native('token')).token;}
  catch(e){
   if(e?.code!=='NOT_ACTIVATED')throw e;
   if(!await stillCurrent())throw Error('Session modifiée.');
   // Android v3 has no separate no-prompt prepare action. Only call activate
   // after confirming Android permission and previously recorded consent.
   token=(await native('activate')).token;
  }
  const status=await lookup(token);
  if(!hasActiveChoices(status))return {restored:false,reason:'not-active'};
  if(!await stillCurrent())throw Error('Session modifiée.');
  const result=await native('resume');
  if(result?.type!=='resumed')throw Error('Reprise non confirmée.');
  resumed=true;
  return {restored:true,status,token};
 }catch{return {restored:false,reason:'unverified'};}
 finally{if(!resumed){try{await native('suspend');}catch{}}}
}
export function nativeRestoreReturn(raw,origin){
 try{
  const target=new URL(raw||'/application/?espace=associes',origin);
  if(target.origin===origin&&['/application/','/application/tribune/','/application/actualites/'].includes(target.pathname))return target.href;
 }catch{}
 return new URL('/application/?espace=associes',origin).href;
}
