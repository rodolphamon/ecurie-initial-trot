import {isQuiet,pushTTL} from "./time.ts";
function transportTTL(expiresAt:string,_category:string,now:number){return isQuiet(new Date(now))?0:Math.max(0,Math.min(pushTTL(new Date(now)),Math.floor((Date.parse(expiresAt)-now)/1000)));}
// Firebase transport for the isolated course pilot. No private payloads, no replay.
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

let cachedToken:{value:string;expires:number}|null=null;
export async function nativeSend(token:string,message:{title:string;body:string;url:string},tag:string,expiresAt:string,ttl:number,receiptId?:string,onResponse?:(status:number,retryAfter:string|null)=>void){
 if(!cachedToken||cachedToken.expires<Date.now())cachedToken={value:await googleToken(),expires:Date.now()+45*60000};
 ttl=Math.min(ttl,transportTTL(expiresAt,"",Date.now()));
 if(ttl<1)return "failed" as const;
 const res=await fetch("https://fcm.googleapis.com/v1/projects/"+project+"/messages:send",{
  method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+cachedToken.value},
  body:JSON.stringify({message:{token,data:{mode:"race",title:message.title,body:message.body,url:message.url,tag,expires_ms:String(Date.parse(expiresAt)),...(receiptId?{receipt_id:receiptId}:{})},android:{priority:"HIGH",ttl:ttl+"s"}}}),
  signal:AbortSignal.timeout(8000)
 });
 onResponse?.(res.status,res.headers.get("Retry-After"));
 if(res.ok)return "sent" as const;
 const detail=await res.json().catch(()=>({}));
 const gone=detail.error?.details?.some((d:{errorCode?:string})=>d.errorCode==="UNREGISTERED");
 if(res.status===401)cachedToken=null;
 return gone?"gone" as const:res.status>=500?"uncertain" as const:"failed" as const;
}
export function eligibleNativeAlert(category:string,diagnostic:boolean):boolean{
 return !diagnostic&&["confirmed","daily","before15","results","withdrawn"].includes(category);
}
