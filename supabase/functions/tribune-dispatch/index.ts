// File indépendante : ne lit ni ne modifie les alertes ou livraisons hippiques.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPushNotification } from 'npm:@mmmike/web-push@1.5.0/send';
import {nativeSend} from './native-fcm.ts';
import {isQuiet,nextAllowed,pushTTL} from './time.ts';
const env=(k:string)=>Deno.env.get(k)||'';
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
// Même authentification Vault que le cron existant ; aucune clé publiée.
const JOB_SECRET_HASH='b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc';
async function authorized(req:Request){
 if(req.method!=='POST')return false;
 const token=req.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];if(!token)return false;
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
 return [...digest].map(b=>b.toString(16).padStart(2,'0')).join('')===JOB_SECRET_HASH;
}
async function run(){
 if(isQuiet())return {quiet:true};
 const {data:jobs,error}=await db.rpc('ei_claim_tribune_notifications',{batch_size:30});if(error)throw error;
 const vapid={publicKey:env('PUSH_VAPID_PUBLIC_KEY'),privateKey:env('PUSH_VAPID_PRIVATE_KEY'),subject:'mailto:contact@ecurie-initial.com'};
 if(!vapid.publicKey||!vapid.privateKey)throw Error('VAPID absent');
 let accepted=0,failed=0;
 for(const job of jobs||[]){
  const save=async(values:Record<string,unknown>)=>{
   const {error}=await db.from('ei_tribune_notifications').update({...values,updated_at:new Date().toISOString()})
    .eq('id',job.id).eq('state','sending').eq('lease_token',job.lease_token);if(error)throw error;
  };
  let transportStarted=false,providerAccepted=false,providerStatus:number|null=null;
  try{
   // Recontrôle des droits au dernier moment, après la réservation.
   const [{data:account,error:ae},{data:sub,error:se},{data:post,error:pe}]=await Promise.all([
    db.from('associes').select('actif,type_compte').eq('user_id',job.target_user_id).maybeSingle(),
    job.native_device_id ? db.from('ei_native_push_devices').select('user_id,token,enabled,expires_at,last_error,pilot_authorized_at,public_news').eq('id',job.native_device_id).maybeSingle() : db.from('ei_push_subscriptions').select('user_id,endpoint,p256dh,auth_secret,last_error,client_info,public_news').eq('id',job.subscription_id).maybeSingle(),
    job.annonce_id!=null
     ?db.rpc('ei_public_news_notification_allowed',{news_id:job.annonce_id,news_comment_id:job.annonce_comment_id,target_id:job.target_user_id})
     :db.from('publications').select('id').eq('id',job.post_id).maybeSingle()
   ]);
   if(ae||se||pe)throw Error('Contrôle des droits indisponible');
   if(sub?.last_error==='push-endpoint-gone'||['denied','default'].includes(sub?.client_info?.permission)){
    await save({state:'cancelled'});continue;
   }
   if(job.native_device_id && (env('FCM_NATIVE_PILOT_ENABLED')==='false'||job.annonce_id==null||!sub?.enabled||!sub.pilot_authorized_at||sub.last_error||Date.parse(sub.expires_at)<=Date.now()||!sub.token)){await save({state:'cancelled'});continue;}
   if(!post||!account?.actif||!['associe','exterieur','observateur'].includes(account.type_compte)||!sub||sub.user_id!==job.target_user_id||job.actor_id===job.target_user_id||(job.annonce_id!=null&&!sub.public_news)){await save({state:'cancelled'});continue;}
   const next=nextAllowed();
   if(isQuiet()||Date.parse(job.not_before)>Date.now()){
    await save({state:'pending',not_before:next.toISOString(),next_attempt:next.toISOString()});continue;
   }
   const {data:receipt,error:re}=await db.from('ei_push_receipts').insert({...(job.native_device_id?{native_device_id:job.native_device_id}:{subscription_id:job.subscription_id}),alert_id:job.event_id,category:'tribune'}).select('id').single();if(re)throw re;
   const publicNews=job.annonce_id!=null;
   const title=publicNews?'💬 Nouveau commentaire · Messages de l’Écurie':job.kind==='publication'?'💬 Nouvelle publication · Tribune':'💬 Nouveau commentaire · Tribune';
   const body=publicNews?(job.reason==='admin'?'Une personne a commenté une annonce de l’Écurie.':'Un nouveau commentaire dans la discussion à laquelle vous participez.'):job.reason==='commentaire'?'Une personne a répondu à votre commentaire.':job.reason==='publication'?'Une personne a répondu à votre publication.':job.kind==='publication'?'Une nouvelle publication est disponible dans la Tribune.':'Un nouveau commentaire est disponible dans la Tribune.';
   const url=publicNews
    ?'https://fiches.ecurie-initial.com/application/actualites/?id='+encodeURIComponent(job.annonce_id)+'&commentaire='+encodeURIComponent(job.annonce_comment_id)
    :'https://fiches.ecurie-initial.com/application/tribune/?publication='+encodeURIComponent(job.post_id)+(job.comment_id?'&commentaire='+encodeURIComponent(job.comment_id):'');
   if(isQuiet()){
    const next=nextAllowed();await save({state:'pending',not_before:next.toISOString(),next_attempt:next.toISOString()});continue;
   }
   const ttl=pushTTL();
   const payload={title,body,url,tag:job.event_id,receipt_id:receipt.id,retry:job.attempts>1,expires_at:new Date(Date.now()+ttl*1000).toISOString()};
   if(job.native_device_id){
    const {data:current,error:ce}=await db.from('ei_native_push_devices').select('token,enabled,public_news,expires_at,last_error,pilot_authorized_at,user_id').eq('id',job.native_device_id).maybeSingle();
    const {data:allowed,error:le}=await db.rpc('ei_public_news_notification_allowed',{news_id:job.annonce_id,news_comment_id:job.annonce_comment_id,target_id:job.target_user_id});
    if(ce||le)throw Error('Native authorization unavailable');
    if(!allowed||!current?.enabled||!current.public_news||current.last_error||!current.pilot_authorized_at||current.user_id!==job.target_user_id||Date.parse(current.expires_at)<=Date.now()){await save({state:'cancelled'});continue;}
    if(isQuiet()){const next=nextAllowed();await save({state:'pending',not_before:next.toISOString(),next_attempt:next.toISOString()});continue;}
    transportStarted=true;
    const state=await nativeSend(current.token,{title,body,url},job.event_id,payload.expires_at,ttl,receipt.id,(status)=>{providerStatus=status;});
    if(state==='sent'){providerAccepted=true;await db.from('ei_push_receipts').update({accepted_at:new Date().toISOString()}).eq('id',receipt.id);await save({state:'sent',last_error:null});accepted++;continue;}
    if(state==='gone'){await db.from('ei_native_push_devices').update({last_error:'fcm-unregistered'}).eq('id',job.native_device_id).eq('token',current.token);await save({state:'gone',last_error:'fcm-unregistered'});continue;}
    if(state==='uncertain')providerStatus=null;
    throw Error('Native transport not accepted');
   }
   transportStarted=true;
   const sent=await sendPushNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth_secret}},
    payload,vapid,{urgency:'high',ttl,timeoutMs:8000,
     logger:{debug:(_message:string,data?:Record<string,unknown>)=>{
      if(typeof data?.status==='number')providerStatus=data.status;
      console.info(JSON.stringify({event:'push-provider-response',category:'tribune',alert_id:job.event_id,subscription_id:job.subscription_id,status:providerStatus,ttl}));
     }}});
   providerAccepted=sent;
   if(!sent){
    const {error:goneError}=await db.from('ei_push_subscriptions').update({last_error:'push-endpoint-gone'}).eq('id',job.subscription_id);if(goneError)throw goneError;
    await save({state:'gone',last_error:'push-endpoint-gone'});continue;
   }
   const {error:ack}=await db.from('ei_push_receipts').update({accepted_at:new Date().toISOString()}).eq('id',receipt.id);if(ack)console.warn('Tribune receipt pending');
   // L'acceptation fournisseur suffit pour interdire tout second envoi.
   await save({state:'sent',last_error:null});accepted++;
  }catch(_){
   failed++;
   const accepted=providerAccepted||(providerStatus!==null&&providerStatus>=200&&providerStatus<300);
   const uncertain=transportStarted&&providerStatus===null&&!accepted;
   const gone=providerStatus===404||providerStatus===410;
   if(accepted){await save({state:'sent',last_error:'post-acceptance-write-failed'});continue;}
   if(gone){await save({state:'gone',last_error:'push-endpoint-gone'});continue;}
   if(uncertain||job.attempts>=3){
    await save({state:'awaiting',next_attempt:'infinity',last_error:uncertain?'push-outcome-unknown':'push-retries-exhausted'});continue;
   }
   const retry=nextAllowed(new Date(Date.now()+Math.min(3600,60*2**Math.min(job.attempts,6))*1000));
   await save({state:'pending',next_attempt:retry.toISOString(),last_error:'Envoi à reprendre'});
  }
 }
 return {claimed:jobs?.length||0,accepted,failed};
}
Deno.serve(async req=>{
 if(!(await authorized(req)))return Response.json({error:'Non autorisé'},{status:401});
 try{return Response.json({ok:true,...await run()});}
 catch(_){console.error('Tribune dispatch failed');return Response.json({error:'Traitement à reprendre'},{status:500});}
});
