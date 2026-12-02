import { createClient } from "npm:@supabase/supabase-js@2";
const sb=createClient(Deno.env.get("SUPABASE_URL")||"",Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",{auth:{persistSession:false,autoRefreshToken:false}});
const allowed=new Set(["https://fiches.ecurie-initial.com","https://rodolphamon.github.io"]);
const headers=(origin:string|null)=>({
 "Access-Control-Allow-Origin":allowed.has(origin||"")?origin!:"https://fiches.ecurie-initial.com",
 "Access-Control-Allow-Methods":"POST,OPTIONS",
 "Access-Control-Allow-Headers":"Content-Type",
 "Vary":"Origin",
 "Cache-Control":"no-store",
});
Deno.serve(async req=>{
 const origin=req.headers.get("origin");
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:headers(origin)});
 if(req.method!=="POST" || (origin && !allowed.has(origin)))return Response.json({error:"Non autorisé"},{status:403,headers:headers(origin)});
 try{
   const {id,status,at,error,receivedAt,workerVersion,originalShownAt}=await req.json();
   if(typeof id!=="string"|| !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
     ||!["received","shown","error","duplicate"].includes(status))return Response.json({error:"Données invalides"},{status:400,headers:headers(origin)});
   // Un client ne peut modifier que les horodatages d'un accusé existant.
   // Les notifications périmées n'acceptent plus de télémétrie.
   const {data:receipt,error:readError}=await sb.from("ei_push_receipts")
     .select("id,created_at,received_at,shown_at,display_error").eq("id",id).maybeSingle();
   if(readError)throw readError;
   if(!receipt || Date.now()-Date.parse(receipt.created_at)>7*86400000)return Response.json({ok:false},{status:404,headers:headers(origin)});
   // Conserver l'heure réelle après une remontée différée, dans la fenêtre
   // de vie de cet accusé. Ne jamais antidater avant la création de l'envoi.
   const created=Date.parse(receipt.created_at), now=Date.now();
   const validTime=(value:unknown):string|null=>{
     if(typeof value!=="string")return null;
     const t=Date.parse(value);
     return Number.isFinite(t)&&t>=created-120000&&t<=now+120000
       ?new Date(Math.max(created,Math.min(t,now))).toISOString():null;
   };
   const measuredAt=validTime(at)||new Date(now).toISOString();
   // Chaque colonne est écrite indépendamment, sans écraser un premier accusé
   // déjà confirmé par une requête concurrente ou un nouvel essai du téléphone.
   async function setOnce(column:string,value:string){
     const {error:updateError}=await sb.from("ei_push_receipts").update({[column]:value}).eq("id",id).is(column,null);
     if(updateError)throw updateError;
   }
   // Écritures indépendantes en parallèle : aucune chaîne de 5 à 7 allers-retours
   // réseau avant de répondre au worker, dont la durée de vie est limitée.
   const writes:Promise<void>[]=[];
   // Une ancienne notification retrouvée ne permet pas de déduire son worker.
   // Laisser la colonne libre pour un éventuel accusé initial encore en attente.
   if(typeof workerVersion==="string"&&workerVersion!=="unknown"&&/^[a-z0-9-]{1,64}$/i.test(workerVersion))writes.push(setOnce("worker_version",workerVersion));
   if(status==="received"){
     writes.push(setOnce("received_at",measuredAt),setOnce("received_reported_at",new Date(now).toISOString()));
   }
   if(status!=="received"){
     const originalReceived=validTime(receivedAt);
     if(originalReceived&&Date.parse(originalReceived)<=Date.parse(measuredAt))
       writes.push(setOnce("received_at",originalReceived));
     // Un ACK d'erreur ou de doublon prouve aussi l'exécution du worker.
     // Son heure est une borne de réception si l'heure initiale est absente.
     else writes.push(setOnce("received_at",measuredAt));
     writes.push(setOnce("received_reported_at",new Date(now).toISOString()));
   }
   if(status==="shown"){
     writes.push(setOnce("shown_at",measuredAt),setOnce("shown_reported_at",new Date(now).toISOString()));
   }
   if(status==="duplicate"){
     writes.push(setOnce("duplicate_at",measuredAt));
     const original=Date.parse(String(originalShownAt||""));
     if(Number.isFinite(original)&&original>=now-7*86400000&&original<=now)
       writes.push(setOnce("original_shown_at",new Date(original).toISOString()));
   }
   if(status==="error")writes.push(setOnce("display_error",String(error||"Erreur affichage").slice(0,90)));
   const results=await Promise.allSettled(writes);
   if(results.some(r=>r.status==='rejected'))throw Error('Écriture ACK incomplète');
   return Response.json({ok:true},{headers:headers(origin)});
 }catch(e){
   console.error("Push receipt",e instanceof Error?e.name:"unknown");
   return Response.json({error:"Enregistrement indisponible"},{status:500,headers:headers(origin)});
 }
});
