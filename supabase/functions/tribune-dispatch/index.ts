// File indépendante : ne lit ni ne modifie les alertes ou livraisons hippiques.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPushNotification } from 'npm:@mmmike/web-push@1.5.0/send';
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
  try{
   // Recontrôle des droits au dernier moment, après la réservation.
   const [{data:account,error:ae},{data:sub,error:se},{data:post,error:pe}]=await Promise.all([
    db.from('associes').select('actif,type_compte').eq('user_id',job.target_user_id).maybeSingle(),
    db.from('ei_push_subscriptions').select('user_id,endpoint,p256dh,auth_secret,last_error,client_info').eq('id',job.subscription_id).maybeSingle(),
    db.from('publications').select('id').eq('id',job.post_id).maybeSingle()
   ]);
   if(ae||se||pe)throw Error('Contrôle des droits indisponible');
   if(sub?.last_error==='push-endpoint-gone'||['denied','default'].includes(sub?.client_info?.permission)){
    await save({state:'cancelled'});continue;
   }
   if(!post||!account?.actif||!['associe','exterieur','observateur'].includes(account.type_compte)||!sub||sub.user_id!==job.target_user_id||job.actor_id===job.target_user_id){await save({state:'cancelled'});continue;}
   const next=nextAllowed();
   if(isQuiet()||Date.parse(job.not_before)>Date.now()){
    await save({state:'pending',not_before:next.toISOString(),next_attempt:next.toISOString()});continue;
   }
   const {data:receipt,error:re}=await db.from('ei_push_receipts').insert({subscription_id:job.subscription_id,alert_id:job.event_id,category:'tribune'}).select('id').single();if(re)throw re;
   const title=job.kind==='publication'?'💬 Nouvelle publication · Tribune':'💬 Nouveau commentaire · Tribune';
   const body=job.reason==='commentaire'?'Une personne a répondu à votre commentaire.':job.reason==='publication'?'Une personne a répondu à votre publication.':job.kind==='publication'?'Une nouvelle publication est disponible dans la Tribune.':'Un nouveau commentaire est disponible dans la Tribune.';
   const url='https://fiches.ecurie-initial.com/application/tribune/?publication='+encodeURIComponent(job.post_id)+(job.comment_id?'&commentaire='+encodeURIComponent(job.comment_id):'');
   if(isQuiet()){
    const next=nextAllowed();await save({state:'pending',not_before:next.toISOString(),next_attempt:next.toISOString()});continue;
   }
   const sent=await sendPushNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth_secret}},
    {title,body,url,tag:job.event_id,receipt_id:receipt.id,expires_at:new Date(Date.now()+pushTTL()*1000).toISOString()},vapid,{urgency:'high',ttl:pushTTL(),timeoutMs:8000});
   if(!sent){await save({state:'gone',last_error:'Abonnement expiré'});continue;}
   const {error:ack}=await db.from('ei_push_receipts').update({accepted_at:new Date().toISOString()}).eq('id',receipt.id);if(ack)console.warn('Tribune receipt pending');
   // La réception affichée termine la livraison lors du prochain passage.
   // Une coupure ou un téléphone hors ligne laisse l'événement dans la file.
   const retry=nextAllowed(new Date(Date.now()+Math.min(6*3600,300*2**Math.min(job.attempts-1,7))*1000));
   await save({state:'awaiting',next_attempt:retry.toISOString(),last_error:null});accepted++;
  }catch(_){
   failed++;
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
