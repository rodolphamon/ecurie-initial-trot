import {createClient} from 'npm:@supabase/supabase-js@2';
import {sendPushNotification} from 'npm:@mmmike/web-push@1.5.0/send';
import {nativeSend} from './native-fcm.ts';
const env=(k:string)=>Deno.env.get(k)||'';
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false}});
function quiet(d=new Date()){const x=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);return x<'08:00'||x>='22:30';}
async function checked(q:any){const {data,error}=await q;if(error)throw error;return data;}
async function allowed(j:any){
 const u=await db.auth.admin.getUserById(j.recipient_id);if(u.error)throw u.error;if(!u.data.user?.email_confirmed_at||Date.parse(u.data.user.banned_until||'')>Date.now())return false;
 const a=await checked(db.from('associes').select('actif').eq('user_id',j.recipient_id).maybeSingle());
 if(!a?.actif)return false;
 if(j.kind==='message'){const m=await checked(db.from('ei_team_messages').select('recipient_user_id,read_at').eq('id',j.event_id).maybeSingle());const t=await checked(db.from('ei_team_recipients').select('active').eq('user_id',j.recipient_id).eq('active',true).limit(1));return !!m&&!m.read_at&&m.recipient_user_id===j.recipient_id&&t.length>0;}
 const r=await checked(db.from('ei_team_message_replies').select('message_id,author_user_id,read_at').eq('id',j.event_id).maybeSingle());if(!r||r.read_at)return false;
 const m=await checked(db.from('ei_team_messages').select('sender_user_id,recipient_user_id').eq('id',r.message_id).maybeSingle());return !!m&&((m.sender_user_id===r.author_user_id&&m.recipient_user_id===j.recipient_id)||(m.recipient_user_id===r.author_user_id&&m.sender_user_id===j.recipient_id));
}
async function run(){
 if(quiet())return {quiet:true};
 const jobs=await checked(db.from('ei_team_notification_outbox').select('*').eq('state','pending').lte('not_before',new Date().toISOString()).order('not_before').limit(20));
 let sent=0,failed=0;
 for(const j of jobs){
 if(quiet())break;
 if(await allowed(j)){
 const web=await checked(db.from('ei_push_subscriptions').select('*').eq('user_id',j.recipient_id).eq('confirmed',true).eq('private_news',true));
 const native=env('FCM_NATIVE_PILOT_ENABLED')==='false'?[]:await checked(db.from('ei_native_push_devices').select('*').eq('user_id',j.recipient_id).eq('enabled',true).eq('private_news',true).not('pilot_authorized_at','is',null).is('last_error',null).gt('expires_at',new Date().toISOString()));
 for(const [channel,devices] of [['web',web],['native',native]] as const)for(const d of devices){
 if(quiet())return {sent,failed,quiet:true};
 if(!await allowed(j))break;
 if(channel==='web'&&(d.last_error==='push-endpoint-gone'||['denied','default'].includes(d.client_info?.permission)))continue;
 const claim={kind:j.kind,event_id:j.event_id,channel,device_id:d.id};
 const {error}=await db.from('ei_team_notification_deliveries').insert(claim);if(error){if(error.code==='23505')continue;throw error;}
 let state='uncertain';
 try{
 const message={title:'✉️ Team Initial · Message privé',body:'Vous avez reçu un nouveau message dans votre boîte privée.',url:'https://fiches.ecurie-initial.com/application/team-initial/'};
 if(quiet()){state='cancelled';}else if(channel==='web'){state=await sendPushNotification({endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth_secret}},{...message,tag:j.event_id},{publicKey:env('PUSH_VAPID_PUBLIC_KEY'),privateKey:env('PUSH_VAPID_PRIVATE_KEY'),subject:'mailto:contact@ecurie-initial.com'},{ttl:0,urgency:'high',timeoutMs:8000})?'sent':'gone';}else{state=await nativeSend(d.token,message,j.event_id,new Date(Date.now()+30000).toISOString(),1);}
 }catch{state='uncertain';}
 await checked(db.from('ei_team_notification_deliveries').update({state}).match(claim));if(state==='sent')sent++;else failed++;
 }
 }
 await checked(db.from('ei_team_notification_outbox').update({state:'processed',processed_at:new Date().toISOString()}).eq('kind',j.kind).eq('event_id',j.event_id));
 }
 return {jobs:jobs.length,sent,failed};
}
Deno.serve(async req=>{const token=req.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];if(req.method!=='POST'||!token)return Response.json({error:'unauthorized'},{status:401});const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(x=>x.toString(16).padStart(2,'0')).join('');if(hash!=='b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc')return Response.json({error:'unauthorized'},{status:401});try{return Response.json(await run());}catch{console.error('Team dispatch failed');return Response.json({error:'dispatch failed'},{status:500});}});
