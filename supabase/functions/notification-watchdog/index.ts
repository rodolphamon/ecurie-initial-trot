import {sendPushNotification} from "npm:@mmmike/web-push@1.5.0/send";
import {nativeSend} from "./native-fcm.ts";
import {transportTTL} from "./delivery-policy.ts";
const env=(k:string)=>Deno.env.get(k)||"";
const hash="b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc";
const base=env("SUPABASE_URL"),key=env("SUPABASE_SERVICE_ROLE_KEY");
const headers={apikey:key,authorization:"Bearer "+key,"content-type":"application/json"};
async function request(path:string,body?:unknown){const r=await fetch(base+path,{headers,method:body===undefined?"GET":"POST",...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(6000),redirect:"error"});if(!r.ok)throw Error("internal request failed");return r.json();}
function quiet(){const t=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Paris",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(Date.now());return t<"08:00"||t>="22:30";}
Deno.serve(async req=>{
 try{
  const token=req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if(req.method!=="POST"||!token)return Response.json({error:"unauthorized"},{status:401});
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
  let diff=0;for(let i=0;i<digest.length;i++)diff|=digest[i]^parseInt(hash.slice(2*i,2*i+2),16);
  if(diff)return Response.json({error:"unauthorized"},{status:401});
  const b=await req.json();
  if(b.probe===true)return Response.json({version:"1.0.0",probe:true,transport_calls:0});
  if(quiet())return Response.json({state:"quiet"});
  if(typeof b.ticket!=="string"||!/^[-a-f0-9]{36}$/.test(b.ticket))return Response.json({error:"invalid"},{status:400});
  const claim=await request("/rest/v1/rpc/ei_notification_watchdog_claim",{p_ticket:b.ticket});
  if(!claim?.manager||!claim?.reason)return Response.json({state:"no_claim"});
  const manager=claim.manager;
  const account=await request("/auth/v1/admin/users/"+manager);
  if(account.id!==manager||!account.email_confirmed_at||Date.parse(account.banned_until)>Date.now())return Response.json({state:"blocked"});
  const adminActive=async()=>{const [a]=await request("/rest/v1/associes?select=user_id&user_id=eq."+manager+"&actif=is.true&administrateur=is.true&limit=1");return a?.user_id===manager;};
  if(!await adminActive())return Response.json({state:"blocked"});
  const filter="user_id=eq."+manager+"&private_news=is.true&last_error=is.null&order=updated_at.desc&limit=1";
  const message={title:"Écurie Initial · Surveillance notifications",body:claim.reason,url:"https://fiches.ecurie-initial.com/application/"};
  const expiry=new Date(Date.now()+15*60000).toISOString();
  const ttl=()=>transportTTL(expiry,"",Date.now());
  if(env("FCM_NATIVE_PILOT_ENABLED")!=="false"){
   const [d]=await request("/rest/v1/ei_native_push_devices?select=user_id,token&enabled=is.true&confirmed=is.true&pilot_authorized_at=not.is.null&expires_at=gt."+encodeURIComponent(new Date().toISOString())+"&"+filter);
   if(d?.user_id===manager&&await adminActive()&&!quiet()&&ttl()>30){
    const state=await nativeSend(d.token,message,b.ticket,expiry,ttl());
    if(state!=="gone")return Response.json({state:state==="sent"?"accepted_android":"failed"});
   }
  }
  const [w]=await request("/rest/v1/ei_push_subscriptions?select=user_id,endpoint,p256dh,auth_secret,client_info&confirmed=is.true&"+filter);
  if(w?.user_id!==manager||["denied","default"].includes(w.client_info?.permission)||!await adminActive()||quiet()||ttl()<=30)return Response.json({state:"unavailable"});
  const dest=new URL(w.endpoint);
  if(dest.protocol!=="https:"||!["fcm.googleapis.com","web.push.apple.com","updates.push.services.mozilla.com"].includes(dest.host))return Response.json({state:"blocked"});
  const sent=await sendPushNotification({endpoint:w.endpoint,keys:{p256dh:w.p256dh,auth:w.auth_secret}},{...message,tag:b.ticket,expires_at:expiry},{publicKey:env("PUSH_VAPID_PUBLIC_KEY"),privateKey:env("PUSH_VAPID_PRIVATE_KEY"),subject:"mailto:contact@ecurie-initial.com"},{ttl:ttl(),urgency:"high",timeoutMs:6500});
  return Response.json({state:sent?"accepted_web":"gone"});
 }catch{return Response.json({state:"uncertain"},{status:503});}
});