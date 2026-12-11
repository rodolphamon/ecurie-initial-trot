import { createClient } from "npm:@supabase/supabase-js@2";
const origins=new Set(["https://fiches.ecurie-initial.com","https://rodolphamon.github.io"]);
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
Deno.serve(async(req)=>{
 const origin=req.headers.get("origin");
 const headers={"Access-Control-Allow-Origin":origins.has(origin||"")?origin!:"https://fiches.ecurie-initial.com","Access-Control-Allow-Methods":"POST,OPTIONS","Access-Control-Allow-Headers":"Content-Type,Authorization,apikey,x-client-info","Vary":"Origin","Cache-Control":"no-store","Content-Type":"application/json; charset=utf-8"};
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(origin&&!origins.has(origin))return reply({error:"Origine non autorisée."},403);
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"Méthode non autorisée."},405);
 try{
  const jwt=req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if(!jwt)return reply({error:"Connexion administrateur requise."},401);
  const {data:auth,error:authError}=await db.auth.getUser(jwt);
  if(authError||!auth.user)return reply({error:"Connexion administrateur requise."},401);
  const {data:admin,error:roleError}=await db.from("associes").select("actif,administrateur").eq("user_id",auth.user.id).maybeSingle();
  if(roleError||admin?.actif!==true||admin?.administrateur!==true)return reply({error:"Réservé à l’administration."},403);
  const since=new Date(Date.now()-7*86400000).toISOString();
  const {data:receipts,error}=await db.from("ei_push_receipts").select("subscription_id,native_device_id,category,accepted_at,received_at,shown_at,display_error,created_at").gte("created_at",since).order("created_at",{ascending:false}).limit(35);
  if(error)throw error;
  const ids=[...new Set((receipts||[]).map(r=>r.subscription_id).filter(Boolean))];
  let subscriptions:any[]=[];
  if(ids.length){const q=await db.from("ei_push_subscriptions").select("id,user_id,client_info").in("id",ids);if(q.error)throw q.error;subscriptions=q.data||[];}
  const nativeIds=[...new Set((receipts||[]).map(r=>r.native_device_id).filter(Boolean))];
  if(nativeIds.length){const q=await db.from("ei_native_push_devices").select("id,user_id").in("id",nativeIds);if(q.error)throw q.error;subscriptions.push(...(q.data||[]));}
  const users=[...new Set(subscriptions.map(s=>s.user_id).filter(Boolean))];
  let members:any[]=[];
  if(users.length){const q=await db.from("associes").select("user_id,nom_affiche").in("user_id",users);if(q.error)throw q.error;members=q.data||[];}
  const subs=new Map(subscriptions.map(s=>[s.id,s])),names=new Map(members.map(m=>[m.user_id,m.nom_affiche]));
  const rows=(receipts||[]).map(r=>{
   const native=!!r.native_device_id; const s=subs.get(r.native_device_id||r.subscription_id),ua=String(s?.client_info?.user_agent||"");
   const platform=/Android/i.test(ua)?"Android":/iPhone|iPad|iPod/i.test(ua)?"iOS":/Windows/i.test(ua)?"Windows":/Macintosh/i.test(ua)?"Mac":"Appareil";
   return {account:s?(names.get(s.user_id)||(s.user_id?"Compte non identifié":"Visiteur")):"Inscription introuvable",device:(native?"Android APK":platform+" · Web")+" "+String(r.native_device_id||r.subscription_id||"").slice(0,8),category:(({"results":"Résultat","public_news":"Annonce publique","private_news":"Information privée","general_news":"Message général","before15":"Rappel départ","confirmed":"Partant","daily":"Partants du jour","withdrawn":"Non-partant","private_comment":"Commentaire"} as Record<string,string>)[r.category.replace(/^native_/,"")]||r.category),created_at:r.created_at,accepted_at:r.accepted_at,received_at:r.received_at,shown_at:r.shown_at,display_error:r.display_error?"Erreur signalée":null,latency_seconds:r.accepted_at&&r.received_at?Math.round(Date.parse(r.received_at)-Date.parse(r.accepted_at))/1000:null};
  });
  return reply({rows});
 }catch(e){console.error("Rapport de délais indisponible",e instanceof Error?e.name:"query");return reply({error:"Mesures indisponibles pour le moment."},500);}
});