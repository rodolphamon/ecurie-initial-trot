import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
const origins=new Set(["https://fiches.ecurie-initial.com","https://app.ecurie-initial.com","https://rodolphamon.github.io"]);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
Deno.serve(async req=>{
 const origin=req.headers.get("origin")||"";
 const headers={"Access-Control-Allow-Origin":origins.has(origin)?origin:"https://fiches.ecurie-initial.com","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin","Content-Type":"application/json","Cache-Control":"no-store"};
 const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
 if(req.method==="OPTIONS")return new Response(null,{headers});
 if(req.method!=="POST"||!origins.has(origin))return reply(403,{error:"Origine non autorisée."});
 try{
  const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if(!token)return reply(401,{error:"Connexion requise."});
  const url=Deno.env.get("SUPABASE_URL")!;
  const auth=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await auth.auth.getUser(token);
  if(authError||!user)return reply(401,{error:"Session invalide."});
  const admin=createClient(url,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:me,error:roleError}=await admin.from("associes").select("actif,administrateur").eq("user_id",user.id).maybeSingle();
  const body=await req.json();
  if(body.action==="self_status"){
    if(roleError||!me?.actif)return reply(403,{error:"Compte actif requis."});
    // Retourne uniquement le statut du compte authentifié, jamais les données d'un autre membre.
    const {data,error}=await admin.from("ei_push_subscriptions").select("id").eq("user_id",user.id).or("confirmed.eq.true,daily.eq.true,before15.eq.true,results.eq.true,withdrawn.eq.true,private_news.eq.true,general_news.eq.true,public_news.eq.true").limit(1);
    if(error)return reply(503,{error:"Statut des notifications indisponible."});
    return reply(200,{notifications_activees:(data||[]).length>0});
  }
  if(roleError||!me?.actif||!me.administrateur)return reply(403,{error:"Accès administrateur requis."});
  if(!Array.isArray(body.user_ids)||body.user_ids.length<1||body.user_ids.length>200||body.user_ids.some((id:unknown)=>typeof id!=="string"||!uuid.test(id)))return reply(400,{error:"Sélection invalide."});
  const ids=[...new Set<string>(body.user_ids)];
  const {data:members,error:memberError}=await admin.from("associes").select("user_id").in("user_id",ids).eq("actif",true).eq("administrateur",false);
  if(memberError)return reply(503,{error:"Impossible de vérifier les comptes."});
  const activeIds=(members||[]).map(m=>m.user_id);
  if(!activeIds.length)return reply(200,{emails:[]});
  const enabled=new Set<string>();
  for(let start=0;;start+=1000){
    const {data,error}=await admin.from("ei_push_subscriptions").select("user_id").in("user_id",activeIds).or("confirmed.eq.true,daily.eq.true,before15.eq.true,results.eq.true,withdrawn.eq.true,private_news.eq.true,general_news.eq.true,public_news.eq.true").order("id").range(start,start+999);
    if(error)return reply(503,{error:"Impossible de vérifier les notifications. Aucune relance préparée."});
    for(const row of data||[])enabled.add(row.user_id);
    if((data||[]).length<1000)break;
  }
  const target=new Set(activeIds.filter(id=>!enabled.has(id)));
  const emails=new Set<string>();
  for(let page=1;target.size&&page<=100;page++){
    const {data,error}=await admin.auth.admin.listUsers({page,perPage:1000});
    if(error)return reply(503,{error:"Impossible de vérifier les inscriptions."});
    for(const u of data.users||[]){
      if(!target.delete(u.id))continue;
      const email=u.email?.trim();
      if((u.last_sign_in_at||u.email_confirmed_at||u.confirmed_at)&&email&&email.length<=254&&/^[^\s@,;<>?&#]+@[^\s@,;<>?&#]+\.[^\s@,;<>?&#]+$/.test(email))emails.add(email.toLowerCase());
    }
    if((data.users||[]).length<1000)break;
  }
  return reply(200,{emails:[...emails].sort()});
 }catch{return reply(500,{error:"Préparation impossible."});}
});
