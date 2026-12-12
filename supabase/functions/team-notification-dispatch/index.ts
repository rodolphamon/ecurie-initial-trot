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
 const started=Date.now(); let sent=0,failed=0,jobs=0;
 for(let i=0;i<20&&Date.now()-started<35000&&!quiet();i++){
  const claims=await checked(db.rpc('ei_team_claim_notification'));
  const j=claims?.[0];if(!j)break;jobs++;
  const lease={kind:j.kind,event_id:j.event_id,lease_token:j.lease_token};
  let complete=false;
  try{
   if(!await allowed(j)){complete=true;continue;}
   const web=await checked(db.from('ei_push_subscriptions').select('id').eq('user_id',j.recipient_id).eq('confirmed',true).eq('private_news',true));
   const native=env('FCM_NATIVE_PILOT_ENABLED')==='false'?[]:await checked(db.from('ei_native_push_devices').select('id').eq('user_id',j.recipient_id).eq('enabled',true).eq('private_news',true).not('pilot_authorized_at','is',null).is('last_error',null).gt('expires_at',new Date().toISOString()));
   let deferred=false;
   for(const [channel,devices] of [['web',web],['native',native]] as const){
    for(const entry of devices){
     if(quiet()||Date.now()-started>=35000){deferred=true;break;}
     if(!await allowed(j)){complete=true;break;}
     const d=await checked(channel==='web'?
      db.from('ei_push_subscriptions').select('id,user_id,endpoint,p256dh,auth_secret,last_error,client_info').eq('id',entry.id).eq('user_id',j.recipient_id).eq('confirmed',true).eq('private_news',true).maybeSingle():
      db.from('ei_native_push_devices').select('id,user_id,token').eq('id',entry.id).eq('user_id',j.recipient_id).eq('enabled',true).eq('private_news',true).not('pilot_authorized_at','is',null).is('last_error',null).gt('expires_at',new Date().toISOString()).maybeSingle());
     if(!d||channel==='web'&&(d.last_error==='push-endpoint-gone'||['denied','default'].includes(d.client_info?.permission)))continue;
     const own=await checked(db.from('ei_team_notification_outbox').select('event_id').match(lease).eq('state','pending').gt('lease_until',new Date().toISOString()).maybeSingle());
     if(!own){deferred=true;break;}
     const claim={kind:j.kind,event_id:j.event_id,channel,device_id:d.id};
     const {error}=await db.from('ei_team_notification_deliveries').insert(claim);
     if(error){
      if(error.code!=='23505')throw error;
      // Only a reservation proven cancelled before any transport can be reopened.
      const reopened=await checked(db.from('ei_team_notification_deliveries').update({state:'sending'}).match(claim).eq('state','cancelled').select('event_id').maybeSingle());
      if(!reopened)continue;
     }
     let state='uncertain';
     try{
      const message={title:'✉️ Team Initial · Message privé',body:'Vous avez reçu un nouveau message dans votre boîte privée.',url:'https://fiches.ecurie-initial.com/application/team-initial/'};
      if(quiet()||!await allowed(j)){state='cancelled';deferred=true;}
      else if(quiet()){state='cancelled';deferred=true;}
      else if(channel==='web'){state=await sendPushNotification({endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth_secret}},{...message,tag:j.event_id},{publicKey:env('PUSH_VAPID_PUBLIC_KEY'),privateKey:env('PUSH_VAPID_PRIVATE_KEY'),subject:'mailto:contact@ecurie-initial.com'},{ttl:0,urgency:'high',timeoutMs:8000})?'sent':'gone';}
      else{state=await nativeSend(d.token,message,j.event_id,new Date(Date.now()+30000).toISOString(),1);}
     }catch{state='uncertain';}
     await checked(db.from('ei_team_notification_deliveries').update({state}).match(claim).eq('state','sending'));
     if(state==='sent')sent++;else if(state!=='cancelled')failed++;
     if(deferred)break;
    }
    if(deferred||complete)break;
   }
   if(!deferred)complete=true;
  }finally{
   await checked(db.from('ei_team_notification_outbox').update(complete?{state:'processed',processed_at:new Date().toISOString(),lease_token:null,lease_until:null}:{lease_token:null,lease_until:null}).match(lease));
  }
  if(!complete)break;
 }
 return {jobs,sent,failed,queue_version:3};
}
Deno.serve(async req=>{const token=req.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];if(req.method!=='POST'||!token)return Response.json({error:'unauthorized'},{status:401});const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))).map(x=>x.toString(16).padStart(2,'0')).join('');if(hash!=='b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc')return Response.json({error:'unauthorized'},{status:401});try{const body=await req.json().catch(()=>({}));if(body?.watchdog_probe===true)return Response.json({queue_version:3,quiet_winter:quiet(new Date('2026-12-12T21:30:00Z')),open_winter:!quiet(new Date('2026-12-12T07:00:00Z')),quiet_summer:quiet(new Date('2027-07-12T20:30:00Z')),open_summer:!quiet(new Date('2027-07-12T06:00:00Z')),transport_calls:0});return Response.json(await run());}catch{console.error('Team dispatch failed');return Response.json({error:'dispatch failed'},{status:500});}});
