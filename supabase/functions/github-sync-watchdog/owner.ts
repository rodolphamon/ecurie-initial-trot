import {sendPushNotification} from "npm:@mmmike/web-push@1.5.0/send";
import {nativeSend} from "../team-notification-dispatch/native-fcm.ts";
import {transportTTL} from "../team-notification-dispatch/delivery-policy.ts";
import {db,env} from "./db.ts";
import {quiet} from "./alerts.ts";

// The recipient is pinned by the database. Never broadcast or use an address supplied by HTTP.
export async function owner(manager:string,body:string) {
  if(!/^[a-f0-9-]{36}$/.test(manager)||quiet(Date.now()))return "blocked";
  const key=env("SUPABASE_SERVICE_ROLE_KEY");
  const user=await fetch(env("SUPABASE_URL")+"/auth/v1/admin/users/"+manager,{
    headers:{apikey:key,authorization:"Bearer "+key},signal:AbortSignal.timeout(4500),redirect:"error"});
  if(!user.ok)return "blocked";
  const account=await user.json();
  if(account.id!==manager||!account.email_confirmed_at||Date.parse(account.banned_until)>Date.now())return "blocked";
  const scoped="user_id=eq."+manager;
  const [admin]=await db("associes?select=user_id&"+scoped+"&administrateur=is.true&actif=is.true");
  if(admin?.user_id!==manager)return "blocked";
  const message={title:"Écurie Initial · Surveillance GitHub",body,url:"https://github.com/rodolphamon/ecurie-initial-trot/actions"};
  const tag="ei-github-watchdog";
  const expires=new Date(Date.now()+15*60000).toISOString();
  const ttl=()=>transportTTL(expires,"",Date.now());
  const filter=scoped+"&private_news=is.true&last_error=is.null&order=updated_at.desc&limit=1";
  if(env("FCM_NATIVE_PILOT_ENABLED")!=="false"){
    const [d]=await db("ei_native_push_devices?select=user_id,token&enabled=is.true&pilot_authorized_at=not.is.null&expires_at=gt."+
      encodeURIComponent(new Date().toISOString())+"&"+filter);
    if(d?.user_id===manager&&ttl()>30){
      const sent=await nativeSend(d.token,message,tag,expires,ttl());
      if(sent==="sent")return "android";
    }
  }
  const [w]=await db("ei_push_subscriptions?select=user_id,endpoint,p256dh,auth_secret,client_info&confirmed=is.true&"+filter);
  if(w?.user_id!==manager||["denied","default"].includes(w.client_info?.permission)||ttl()<=30)return "unavailable";
  const dest=new URL(w.endpoint);
  if(dest.protocol!=="https:"||!["fcm.googleapis.com","web.push.apple.com","updates.push.services.mozilla.com"].includes(dest.host))return "blocked";
  const payload={...message,tag,expires_at:expires};
  const accepted=await sendPushNotification({endpoint:w.endpoint,keys:{p256dh:w.p256dh,auth:w.auth_secret}},
    payload,
    {publicKey:env("PUSH_VAPID_PUBLIC_KEY"),privateKey:env("PUSH_VAPID_PRIVATE_KEY"),subject:"mailto:contact@ecurie-initial.com"},
    {ttl:ttl(),urgency:"high",timeoutMs:6500});
  return accepted?"web":"unconfirmed";
}
