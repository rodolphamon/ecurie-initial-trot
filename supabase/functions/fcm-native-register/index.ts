// Administrator-only, voluntary, time-limited pilot for public race notifications.
import {createClient} from "npm:@supabase/supabase-js@2";
const origin="https://fiches.ecurie-initial.com";
const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Cache-Control":"no-store","Vary":"Origin","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
const validToken=(s:unknown):s is string=>typeof s==="string"&&/^[-A-Za-z0-9_:]{40,4096}$/.test(s);
const allowed=["confirmed","daily","before15","results","withdrawn"] as const;
Deno.serve(async req=>{
 if(req.headers.get("origin")&&req.headers.get("origin")!==origin)return reply({error:"Origine interdite."},403);
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"Méthode interdite."},405);
 try{
  const jwt=req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if(!jwt)return reply({error:"Connexion requise."},401);
  const {data:auth,error:authError}=await db.auth.getUser(jwt);
  if(authError||!auth.user)return reply({error:"Connexion requise."},401);
  const user=auth.user.id;
  const {data:admin,error:adminError}=await db.from("associes").select("actif,administrateur,type_compte,notification_scope").eq("user_id",user).maybeSingle();
  if(adminError||admin?.actif!==true||admin?.administrateur!==true||admin?.type_compte==="exterieur")return reply({error:"Test réservé aux administrateurs actifs."},403);
  const body=await req.json();
  if(!validToken(body.token))return reply({error:"Téléphone non reconnu."},400);
  const {data:device,error:readError}=await db.from("ei_native_push_devices").select("id,user_id,enabled,scope,confirmed,daily,before15,results,withdrawn,expires_at,last_error").eq("token",body.token).maybeSingle();
  if(readError)throw readError;
  if(device&&device.user_id!==user)return reply({error:"Ce téléphone est lié à un autre compte. Réinitialisez son inscription Android."},409);
  if(body.action==="status"){
   if(!device)return reply({active:false});
   const {id,user_id,enabled,expires_at,last_error,...preferences}=device;
   return reply({active:enabled===true&&Date.parse(expires_at)>Date.now()&&!last_error,preferences,expires_at});
  }
  if(body.action==="disable"){
   if(device){const {error}=await db.from("ei_native_push_devices").update({enabled:false,updated_at:new Date().toISOString()}).eq("id",device.id).eq("user_id",user);if(error)throw error;}
   return reply({active:false});
  }
  if(body.action!=="register"||body.consent!==true)return reply({error:"Consentement requis."},400);
  const p=body.preferences||{};
  if(!allowed.some(k=>p[k]===true))return reply({error:"Choisissez au moins une alerte."},400);
  const now=new Date().toISOString();
  const values={enabled:true,scope:admin.notification_scope==="all"?"all":"mine",...Object.fromEntries(allowed.map(k=>[k,p[k]===true])),updated_at:now,expires_at:new Date(Date.now()+7*86400000).toISOString(),last_error:null};
  // Re-enabling a device must not replay old alerts. Preserve created_at only on a live update.
  const write=device
   ?await db.from("ei_native_push_devices").update({...values,...(!device.enabled||Date.parse(device.expires_at)<=Date.now()?{created_at:now}:{})}).eq("id",device.id).eq("user_id",user)
   :await db.from("ei_native_push_devices").insert({user_id:user,token:body.token,created_at:now,...values});
  if(write.error)throw write.error;
  return reply({active:true,expires_at:values.expires_at});
 }catch{return reply({error:"Inscription Android indisponible."},503);}
});