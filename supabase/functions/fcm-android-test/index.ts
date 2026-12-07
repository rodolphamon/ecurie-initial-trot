// Isolated FCM Android test. No production dispatch or stored device token.
import { createClient } from "npm:@supabase/supabase-js@2";
const origin = "https://fiches.ecurie-initial.com";
const headers = {"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Cache-Control":"no-store","Vary":"Origin","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
const project="ecurie-initial";
const expectedEmail="ecurie-initial-fcm@ecurie-initial.iam.gserviceaccount.com";
const encoder=new TextEncoder();
const base64url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
const encode=(value:unknown)=>base64url(encoder.encode(JSON.stringify(value)));
async function googleToken():Promise<string>{
  const raw=Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
  if(!raw) throw new Error("SECRET_MISSING");
  let sa;
  try {sa=JSON.parse(raw)}catch{throw new Error("SECRET_INVALID")}
  if(sa.type!=="service_account"||sa.project_id!==project||sa.client_email!==expectedEmail||typeof sa.private_key!=="string")throw new Error("SECRET_INVALID");
  const pem=sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
  const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const now=Math.floor(Date.now()/1000);
  const claims=encode({alg:"RS256",typ:"JWT"})+"."+encode({iss:sa.client_email,scope:"https://www.googleapis.com/auth/firebase.messaging",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600});
  const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,encoder.encode(claims));
  const result=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:claims+"."+base64url(new Uint8Array(signature))}),signal:AbortSignal.timeout(15000)});
  const data=await result.json();
  if(!result.ok||typeof data.access_token!=="string")throw new Error("GOOGLE_AUTH_FAILED");
  return data.access_token;
}
const recent=new Map<string,number>();
Deno.serve(async req=>{
  if(req.headers.get("origin") && req.headers.get("origin")!==origin)return reply({error:"Origine interdite."},403);
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
  if(req.method!=="POST")return reply({error:"Méthode interdite."},405);
  try{
    const jwt=req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if(!jwt)return reply({error:"Connectez-vous à votre compte administrateur."},401);
    const {data:auth,error:authError}=await db.auth.getUser(jwt);
    if(authError||!auth.user)return reply({error:"Connexion requise."},401);
    const {data:admin,error}=await db.from("associes").select("actif,administrateur").eq("user_id",auth.user.id).maybeSingle();
    if(error||admin?.actif!==true||admin?.administrateur!==true)return reply({error:"Accès administrateur uniquement."},403);
    const body=await req.json();
    if(body.action==="check"){await googleToken();return reply({ok:true,message:"Authentification Google réussie. L’envoi FCM reste à tester."});}
    if(body.action!=="send"||body.confirm!==true||typeof body.token!=="string"||!/^[-A-Za-z0-9_:]{40,4096}$/.test(body.token))return reply({error:"Identifiant Firebase invalide ou confirmation manquante."},400);
    const parts=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Paris",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date()).map(p=>[p.type,p.value]));
    const h=Number(parts.hour),m=Number(parts.minute);
    if(h<8||h>22||(h===22&&m>=30))return reply({error:"Tests suspendus de 22h30 à 8h00."},403);
    if(Date.now()-(recent.get(auth.user.id)||0)<60000)return reply({error:"Un test par minute sur cette instance."},429);
    recent.set(auth.user.id,Date.now());
    const access=await googleToken();
    const res=await fetch("https://fcm.googleapis.com/v1/projects/"+project+"/messages:send",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+access},body:JSON.stringify({message:{token:body.token,notification:{title:"Écurie Initial 🏇",body:"Test Android natif – notification Firebase."},android:{priority:"HIGH",ttl:"120s",notification:{channel_id:"ei_native_test"}}}}),signal:AbortSignal.timeout(15000)});
    const result=await res.json();
    if(!res.ok){
      const known=["UNREGISTERED","SENDER_ID_MISMATCH","INVALID_ARGUMENT","UNAVAILABLE","QUOTA_EXCEEDED","THIRD_PARTY_AUTH_ERROR","PERMISSION_DENIED","UNAUTHENTICATED"];
      const fcmCode=result.error?.details?.find((x:{errorCode?:string})=>known.includes(x.errorCode||""))?.errorCode;
      const status=known.includes(result.error?.status)?result.error.status:"FCM_ERROR";
      return reply({error:"Firebase a refusé le test ("+(fcmCode||status)+", HTTP "+res.status+")."},502);
    }
    return reply({ok:true,message:"Firebase a accepté le message. Vérifiez sa réception sur le téléphone."});
  }catch(e){const safe=e instanceof Error?e.message:"";return reply({error:safe==="SECRET_MISSING"?"Secret Firebase absent.":safe==="SECRET_INVALID"?"Configuration du compte de service invalide.":safe==="GOOGLE_AUTH_FAILED"?"Google a refusé l’authentification du compte de service.":"Le service de test a rencontré une erreur."},503);}
});