import {venueKey as pmuVenue} from "../_shared/hippodromes.ts";
import {compatibleDiscipline,courseDiscipline,courseNumber,courseText as pmuText} from "../_shared/course-identity.ts";
import {pmuCandidates,pmuResultCandidates,programmeNumber as pmuNumber,programmeRaces,sameRace,sameStart} from "../_shared/course-identity.ts";
// Écurie Initial — moteur Push. Exécution CRON toutes les minutes (Europe/Paris).
// Aucun envoi sans abonnement volontaire ; aucune notification de simple engagement.
// Résultat officiel : exige "officiel": true sur la performance vérifiée.
import { createClient } from "npm:@supabase/supabase-js@2";
import { pmuPerformance } from "./pmu-performance.ts";
import { sendPushNotification } from "npm:@mmmike/web-push@1.5.0/send";
import {shouldRetry,transportTTL,collapseTopic,mobileWithDedupe,RELIABILITY_START,resultVenue,resultDeadline} from "./delivery-policy.ts";
import {nativeSend,eligibleNativeAlert} from "./native-fcm.ts";
import {orneCourseCandidates,ornePublishedPerformance} from "./complementary-results.ts";
import {mergeEngagements, samePublishedRace} from "../../../docs/chevaux/assets/engagements-merge.js";

const env = (k: string) => Deno.env.get(k) || "";
const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const APP = "https://fiches.ecurie-initial.com";
const PILOT_LAUNCH_AT = Date.parse("2026-11-30T23:00:00Z");
// Les commits de GitHub Actions ne déclenchent pas toujours une reconstruction Pages.
// La source brute garantit au moteur Push la dernière performance vérifiée.
const editorialUrl = "https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/chevaux/data/editorial.json";
const horsesUrl = APP + "/chevaux/data/chevaux.json";
const NON_PARTANT = new Set(["non-partant", "np"]);
// Seul le statut explicitement validé « Partant confirmé » déclenche les alertes.
// « declare » peut résulter d’une simple déclaration de monte, sans partant officiel.
const CONFIRMED = new Set(["partant"]);
type Event = { numero?: unknown; partants?: any[]; type?: string; discipline?: string; date: string; hippodrome?: string; heure?: string; statut?: string; prix?: string; course?: string; numero_course?: unknown; reunion?: number; corde?: number; course_declaree?: string; reunion_annulee?: boolean };
// La réunion d'Amiens du 18/11 est annulée. Le partant reste visible dans l'app,
// mais ne doit jamais générer de rappel ni de recherche automatique de résultat.
const cancelledRace = (slug: string, e: Event): boolean =>
  e.reunion_annulee===true || (slug==="andresy" && e.date==="2026-11-18" && /amiens/i.test(String(e.hippodrome||"")));
type Race = { event_key: string; cheval_slug: string; cheval_nom: string; date_course: string; hippodrome: string; course: string|null; statut: string; depart: string|null };
type ManagedHorse = {cheval_slug:string;nom:string;sexe?:string;actif:boolean;date_sortie?:string};
type Alert = { id: string; categorie: string; cheval_slug: string|null; payload: Record<string, unknown>; expires_at: string };
function parisNow(d: Date) {
  const fmt=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const parts=Object.fromEntries(fmt.formatToParts(d).map(x=>[x.type,x.value]));
  return { date: parts.year+"-"+parts.month+"-"+parts.day, hour:Number(parts.hour), minute:Number(parts.minute) };
}
// Silence des notifications entre 22 h 30 et 8 h 00 (heure de Paris, été/hiver).
function isSilentPeriodParis(date: Date = new Date()): boolean {
  const {hour,minute}=parisNow(date);
  return hour < 8 || hour > 22 || (hour === 22 && minute >= 30);
}
function parisDeparture(date: string, heure?: string): string|null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(heure||"")) return null;
  const dt = new Date(date+"T12:00:00Z");
  const tz = new Intl.DateTimeFormat("en-US",{timeZone:"Europe/Paris",timeZoneName:"shortOffset"}).formatToParts(dt).find(x=>x.type==="timeZoneName")?.value||"GMT+1";
  const match=tz.match(/GMT([+-])(\d{1,2})/);
  const off=match ? (match[1]==="+"?1:-1)*Number(match[2]):1;
  return new Date(Date.parse(date+"T"+heure+":00Z")-off*3600000).toISOString();
}
// Conserver les mots et les emoji entiers dans les aperçus des annonces.
function newsPreview(value:unknown, limit:number):string {
  const full=String(value??"").trim();
  if(full.length<=limit)return full;
  const prefix=full.slice(0,limit-1);
  const words=/\s/u.test(full[limit-1])?prefix:prefix.replace(/\S+$/u,"");
  const clean=words.trimEnd().replace(/[\s,;:…–—-]+$/u,"");
  if(!clean)return "…";
  return /[.!?]$/u.test(clean)?clean:clean+"…";
}
const esc=(s:unknown)=>String(s||"").slice(0,240);
// Résultats : chiffres 1 à 9, puis 0 au-delà ; codes hippiques conservés.
const displayRank=(value:unknown):string=>{
  const raw=esc(value).trim(),m=raw.match(/^(\d+)\s*(?:er|re|e|eme|ème)?$/i);
  const plain=raw.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return m?(Number(m[1])>9?"0":String(Number(m[1]))):/^(?:np|non[\s-]*partante?)$/.test(plain)?"NP":/^(?:nc|non placee?|non classee?)$/.test(plain)?"0":/^(?:da|dai|disqualifiee?)$/.test(plain)?"DAI":/^(?:arr|arretee?)$/.test(plain)?"ARR":/^(?:t|tombee?)$/.test(plain)?"T":raw;
};
// Libellé de notification uniquement : le classement stocké reste inchangé.
const notificationRank=(value:unknown,sex:unknown):{label:string,icon:string}=>{
  const rank=displayRank(value), female=String(sex||"").toUpperCase()==="F";
  if(rank==="1")return {label:female?"1re":"1er",icon:"🥇"};
  if(/^[2-9]$/.test(rank))return {label:rank+"ème",icon:rank==="2"?"🥈":rank==="3"?"🥉":"🏇"};
  const labels:Record<string,string>={"0":female?"Non placée":"Non placé","DAI":female?"Disqualifiée":"Disqualifié","NP":female?"Non partante":"Non partant","ARR":female?"Arrêtée":"Arrêté","T":female?"Tombée":"Tombé"};
  return {label:labels[rank]||rank,icon:"🏇"};
};
// Annonce lisible, en reprenant exclusivement l'hippodrome et l'heure déclarés.
function annonceCourse(nom:unknown, hippodrome:unknown, heure:unknown, jour:string):string {
  const horse=esc(nom).trim();
  const venue=esc(hippodrome).trim();
  const hour=esc(heure).trim();
  const m=hour.match(/^(\d{1,2}):(\d{2})$/);
  const quand=m?" à "+Number(m[1])+"h"+m[2]:"";
  const ou=venue && venue!=="Hippodrome à confirmer"?" à "+venue:"";
  return horse+" court "+jour+quand+ou+".";
}
function jourCourse(date:unknown, aujourdHui:string):string {
  const course=esc(date);
  if(course===aujourdHui)return "aujourd’hui";
  const demain=new Date(Date.parse(aujourdHui+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  if(course===demain)return "demain";
  return /^\d{4}-\d{2}-\d{2}$/.test(course)
    ? "le "+course.slice(8,10)+"/"+course.slice(5,7)+"/"+course.slice(0,4)
    : "à une date à confirmer";
}
function resumePartants(partants:{nom:string;hippodrome?:string;heure?:string}[]):string {
  const max=220;
  const annonces=partants.map(p=>annonceCourse(p.nom,p.hippodrome,p.heure,"aujourd’hui"));
  const complet=annonces.join(" ");
  if(complet.length<=max)return complet;
  const noms=partants.map(p=>esc(p.nom).trim());
  const horaires=partants.map((p,i)=>{
    const m=esc(p.heure).trim().match(/^(\d{1,2}):(\d{2})$/);
    return noms[i]+(m?" ("+Number(m[1])+"h"+m[2]+")":"");
  });
  const compact=horaires.join(" · ");
  if(compact.length<=max)return compact;
  const nomsSeuls=noms.join(" · ");
  if(nomsSeuls.length<=max)return nomsSeuls;
  // Never silently omit a horse: count the actual number not listed.
  for(let n=noms.length-1;n>=0;n--){
    const reste=noms.length-n;
    const prefixe=noms.slice(0,n).join(" · ");
    const suffixe=(prefixe?" · +":"")+reste+(prefixe?" autre":"")+" partant"+(reste>1?"s":"")+". Voir la liste complète.";
    if((prefixe+suffixe).length<=max)return prefixe+suffixe;
  }
  return partants.length+" partants aujourd’hui. Voir la liste complète.";
}
const key=(slug:string,e:Event)=>[slug,e.date,esc(e.hippodrome).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()].join("|");
const withdrawalAlertId=(eventKey:string)=>"withdrawn:non-partant:"+eventKey;
const withdrawalOwner=(member:boolean,associate:boolean,owned:ReadonlySet<string>,slug:string|null)=>
  member&&associate&&!!slug&&owned.has(slug);
async function saveAlert(row: Alert) {
  if(row.categorie==="results"&&!row.id.startsWith("admin-test:")){
    const deadline=Math.min(Date.parse(row.expires_at),resultDeadline(row.payload));
    // Conserver les performances publiques même périmées ; seule la livraison
    // expire. Une correction ne recrée ni created_at ni une nouvelle durée de vie.
    row.expires_at=new Date(Number.isFinite(deadline)?deadline:Date.now()-1).toISOString();
    const {data:existing,error:readError}=await sb.from("ei_push_alerts").select("id,payload,expires_at").eq("id",row.id).maybeSingle();
    if(readError)throw readError;
    if(existing?.id){
      const payload={...existing.payload,...row.payload,
        ...(row.payload.performance?{performance:{...existing.payload?.performance as any,...row.payload.performance as any}}:{})};
      const expires_at=new Date(Math.min(Date.parse(existing.expires_at),Date.parse(row.expires_at))).toISOString();
      if(JSON.stringify(payload)!==JSON.stringify(existing.payload)||Date.parse(expires_at)!==Date.parse(existing.expires_at)){
        const {error}=await sb.from("ei_push_alerts").update({payload,expires_at}).eq("id",row.id);
        if(error)throw error;
      }
      return;
    }
  }
  const {error}=await sb.from("ei_push_alerts").upsert(row,{onConflict:"id",ignoreDuplicates:true});
  if(error)throw error;
}
async function getJSON(url:string) {
  const r=await fetch(url,{headers:{"Cache-Control":"no-cache"},cache:"no-store",signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error("Source JSON indisponible ("+r.status+")");
  return r.json();
}
const iso=(n:number)=>new Date(n).toISOString();
// Secours temps réel : GitHub Actions peut décaler ses cron de plus de 30 min.
// Le cron Supabase (chaque minute) recherche indépendamment les arrivées PMU
// définitives à partir de H+12 min, uniquement pour les chevaux/n°/courses
// déclarés. Aucune place non classée n'est déduite.
const PMU_PROGRAM = "https://online.turfinfo.api.pmu.fr/rest/client/1";
async function pmuJSON(url:string) {
  const response=await fetch(url,{
    cache:"no-store",signal:AbortSignal.timeout(3500),
    headers:{"Accept":"application/json","Origin":"https://www.pmu.fr",
      "User-Agent":"EcurieInitial-PushOfficialResults/1.0 (contact@ecurie-initial.com)"},
  });
  if(!response.ok)throw Error("PMU HTTP "+response.status);
  return response.json();
}
// Résultats uniquement : ne change pas le précontrôle des partants.
const RESULT_PMU_BASES=[PMU_PROGRAM,"https://offline.turfinfo.api.pmu.fr/rest/client/7"];
async function resultPMUJSON(url:string){
 const response=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(6000),
  headers:{"Accept":"application/json","Origin":"https://www.pmu.fr","User-Agent":"EcurieInitial-PushOfficialResults/1.1 (contact@ecurie-initial.com)"}});
 if(!response.ok)throw Error("HTTP "+response.status+" "+url);
 return await response.json();
}
async function pmuOfficialAlerts(
  editorial:Record<string,any>, horseNames:Record<string,string>, now:number,
):Promise<number> {
  const targets: {slug:string;event:Event & {numero?:unknown};depart:number;bib:number;id:string}[]=[];
  for(const [slug,entries] of Object.entries(editorial.engagements||{})){
    if(!Array.isArray(entries) || !horseNames[slug])continue;
    for(const event of entries as (Event & {numero?:unknown})[]){
      if(!event || cancelledRace(slug,event) || !CONFIRMED.has(String(event.statut||"").toLowerCase()))continue;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(event.date||""))continue;
      const bib=pmuNumber(event.numero),departure=parisDeparture(event.date,event.heure);
      if(!bib || !departure || !event.hippodrome || !(courseNumber(event)||event.prix))continue;
      const depart=Date.parse(departure),age=now-depart;
      if(age<12*60000 || age>12*3600000)continue;
      if(age>3*3600000 && new Date(now).getUTCMinutes()%5!==0)continue;
      // Les résultats déjà publiés par GitHub sont traités ci-dessous.
      const already=(editorial.performances?.[slug]||[]).some((p:Record<string,unknown>)=>
        (p.officiel===true||p.statut==="officiel")&&(sameStart(p,event)||
          (!courseNumber(p)&&!p.prix&&p.date===event.date&&pmuVenue(p.hippodrome)===pmuVenue(event.hippodrome))));
      if(already)continue;
      targets.push({slug,event,depart,bib,
        id:"results:"+slug+"|"+event.date+"|"+esc(event.hippodrome).toLowerCase()});
    }
  }
  // Les plus récentes d'abord, pour ne pas laisser une course non classée
  // monopoliser les requêtes. Les autres sont reprises à la minute suivante.
  targets.sort((a,b)=>b.depart-a.depart);
  const programmeCache=new Map<string,any>();
  let added=0;
  const offset=targets.length>4?(Math.floor(now/60000)*4)%targets.length:0;
  const batch=targets.slice(offset).concat(targets.slice(0,offset)).slice(0,4);
  for(const item of batch){
    try{
      const {data:exists,error:existsError}=await sb.from("ei_push_alerts")
        .select("id,payload").eq("id",item.id).maybeSingle();
      if(existsError)throw existsError;
      if(exists?.payload?.official===true && exists.payload.source==="PMU - arrivée définitive"
        && (exists.payload.rang==="DAI" || exists.payload.performance?.arrivee?.length))continue;
      const day=item.event.date;
      const ymd=day.slice(8,10)+day.slice(5,7)+day.slice(0,4);
      let performance:Record<string,any>|null=null,code="",sourceBase="";
      for(const base of RESULT_PMU_BASES){
        try{
          const cacheKey=base+"|"+day;
          let payload=programmeCache.get(cacheKey);
          if(!payload){payload=await resultPMUJSON(base+"/programme/"+ymd);programmeCache.set(cacheKey,payload);}
          const candidates=pmuResultCandidates(payload,item.event);
          if(!candidates.length)throw Error("no matching race (title/id/venue/discipline)");
          const verified:{code:string;race:Record<string,any>;rows:Record<string,any>[]}[]=[];
          for(const candidate of candidates){
            const path=base+"/programme/"+ymd+"/"+candidate.code.replace("C","/C");
            const {participants:rows}=await resultPMUJSON(path+"/participants");
            if(!Array.isArray(rows))throw Error("invalid participants "+candidate.code);
            const matching=rows.filter(p=>pmuText(p?.nom)===pmuText(horseNames[item.slug]));
            if(matching.length===1&&pmuNumber(matching[0].numPmu)===item.bib)
              verified.push({code:candidate.code,race:candidate.race,rows});
          }
          if(verified.length!==1)throw Error("runner/course matches="+verified.length+" candidates="+candidates.length);
          const v=verified[0];let race=v.race;
          performance=pmuPerformance({...item.event,course:v.code},race,v.rows,item.bib,horseNames[item.slug]);
          if(!performance){
            const detail=await resultPMUJSON(base+"/programme/"+ymd+"/"+v.code.replace("C","/C"));
            const r=String(v.code).match(/^R(\d+)C(\d+)$/);
            if(!r||!pmuNumber(race.numSocieteMere)||pmuNumber(detail.numSocieteMere)!==pmuNumber(race.numSocieteMere)||
              pmuNumber(detail.numReunion)!==Number(r[1])||pmuNumber(detail.numOrdre)!==Number(r[2])||
              pmuText(detail.discipline)!==pmuText(race.discipline)||pmuText(detail.libelle)!==pmuText(race.libelle))
              throw Error("course detail identity mismatch "+v.code);
            race={...race,...detail};
            performance=pmuPerformance({...item.event,course:v.code},race,v.rows,item.bib,horseNames[item.slug]);
          }
          if(!performance)throw Error("performance rejected: definitive="+String(race.arriveeDefinitive)+" arrival="+JSON.stringify(race.ordreArrivee??null)+" bib="+item.bib);
          // Conserver le nom canonique pour la synchronisation avec l'engagement.
          performance.prix=item.event.prix||performance.prix;
          const selected=candidates.find(c=>c.code===v.code);
          if(selected?.venueCode&&pmuNumber(race.numSocieteMere))performance.id_course_pmu=[day,selected.venueCode,race.numSocieteMere].join("|");
          else if((item.event as any).id_course_pmu)performance.id_course_pmu=(item.event as any).id_course_pmu;
          performance.source_description+="; "+base+"; "+String(race.libelle||"");
          code=v.code;sourceBase=base;break;
        }catch(error){console.warn(JSON.stringify({event:"pmu-result-rejected",horse:item.slug,date:day,source:base,reason:error instanceof Error?error.message:String(error)}));}
      }
      if(!performance)continue;
      const alert:Alert={id:item.id,categorie:"results",cheval_slug:item.slug,payload:{
        nom:horseNames[item.slug],hippodrome:item.event.hippodrome,
        date:day,race_departure:iso(item.depart),rang:displayRank(performance.rang),official:true,pilotTest:false,
        source:"PMU - arrivée définitive",performance,
      },expires_at:iso(now+36*3600_000)};
      await saveAlert(alert);
      console.log("[PMU-PUSH] Arrivée officielle vérifiée : "+item.slug+
        " "+code+" n°"+item.bib+" "+performance.rang+" via "+sourceBase);
      added++;
    }catch(error){
      console.warn("[PMU-PUSH] Vérification différée : "+item.slug+" "+
        (error instanceof Error?error.message:"erreur de source"));
    }
  }
  return added;
}

// Source complémentaire pour les PMH absents du PMU. Une page de pronostics,
// une ligne "Arr" ou une arrivée sans identité complète ne suffit jamais.
async function complementaryOfficialAlerts(editorial:Record<string,any>,horseNames:Record<string,string>,now:number):Promise<number>{
 const targets:{slug:string,event:Record<string,any>,depart:number,id:string}[]=[];
 for(const [slug,events] of Object.entries(editorial.engagements||{})){
  if(!horseNames[slug]||!Array.isArray(events))continue;
  for(const e of events){
   if(!e||cancelledRace(slug,e)||!CONFIRMED.has(String(e.statut||'').toLowerCase())||!pmuNumber(e.numero)||!e.prix)continue;
   const date=parisDeparture(e.date,e.heure),depart=date?Date.parse(date):NaN,age=now-depart;
   if(!Number.isFinite(depart)||age<12*60000||age>12*3600000)continue;
   if(age>3600000&&new Date(now).getUTCMinutes()%5!==0)continue;
   targets.push({slug,event:e,depart,id:'results:'+slug+'|'+e.date+'|'+esc(e.hippodrome).toLowerCase()});
  }
 }
 targets.sort((a,b)=>b.depart-a.depart);let added=0;
 const offset=targets.length>2?(Math.floor(now/60000)*2)%targets.length:0;
 const programmes=new Map<string,string>();
 async function html(url:string){
  const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(3500),headers:{'User-Agent':'EcurieInitial-ResultCheck/1.0 (contact@ecurie-initial.com)'}});
  if(!response.ok||!response.headers.get('content-type')?.includes('text/html'))throw Error('Complementary source unavailable');
  const value=await response.text();if(value.length>1500000)throw Error('Complementary response too large');return value;
 }
 for(const item of targets.slice(offset).concat(targets.slice(0,offset)).slice(0,2)){
  try{
   const {data:existing,error}=await sb.from('ei_push_alerts').select('id,payload').eq('id',item.id).maybeSingle();if(error)throw error;
   if(existing?.payload?.official===true)continue;
   let programme=programmes.get(item.event.date);
   if(!programme){programme=await html('https://www.ornecourses.com/?date='+encodeURIComponent(item.event.date));programmes.set(item.event.date,programme);}
   const candidates=orneCourseCandidates(programme,item.event);if(candidates.length!==1)continue;
   const performance=ornePublishedPerformance(await html(candidates[0]),candidates[0],item.event,horseNames[item.slug],now);
   if(!performance)continue;
   const alert:Alert={id:item.id,categorie:'results',cheval_slug:item.slug,payload:{nom:horseNames[item.slug],hippodrome:item.event.hippodrome,
    date:item.event.date,race_departure:iso(item.depart),rang:displayRank(performance.rang),official:true,pilotTest:false,source:'OrneCourses — résultats officiels publiés',performance},expires_at:iso(now+36*3600_000)};
   await saveAlert(alert);added++;
   console.info(JSON.stringify({event:'complementary-result-verified',horse:item.slug,date:item.event.date,rank:performance.rang}));
  }catch(error){console.warn('[PMH] Vérification différée : '+item.slug+' '+(error instanceof Error?error.name:'source indisponible'));}
 }
 return added;
}

// Précontrôle avant les départs. Une fois toutes les 15 min : retrouver
// l'unique cheval dans les participants du programme PMU, et non déduire
// le code RnCm du seul numéro de course. Les corrections sont appliquées
// aux engagements Supabase (source prioritaire dans ce moteur).
function pmuRaceStart(race:Record<string,unknown>):number|null {
  for(const field of ["heureDepart","heureDepartTheorique","heureDepartInitiale"]){
    const t=race[field];
    if(typeof t==="number" && t>1_500_000_000_000 && t<2_500_000_000_000)return t;
  }
  return null;
}
function projectField(rows:any[],previous:any[]=[],discipline=""):any[]|null {
  if(!Array.isArray(rows)||rows.length<1||rows.length>100)return null;
  if(!Array.isArray(previous))previous=[];
  const galop=!/ATTELE|MONTE|TROT/.test(pmuText(discipline))&&(/plat|galop|haie|obstacle|steeple|cross/i.test(discipline)
    || previous.some(p=>p?.jockey||p?.corde!=null)
    || rows.some(p=>pmuNumber(p?.handicapPoids)!==null&&Number(p.handicapPoids)>=100&&Number(p.handicapPoids)<=1000));
  const person=(value:unknown,old:unknown)=>{
    if(typeof value!=="string"||!value.trim())return old;
    const a=pmuText(value),b=pmuText(old);
    if(a===b||(/^[A-Z] /.test(a)&&a[0]===b[0]&&a.slice(2)===b.slice(b.indexOf(" ")+1)))return old;
    return value;
  };
  const seen=new Set<number>();
  const out:any[]=[];
  for(const p of rows){
    const numero=pmuNumber(p?.numPmu);
    if(numero===null||numero<=0||seen.has(numero)||typeof p?.nom!=="string"||!p.nom.trim())return null;
    seen.add(numero);
    const old=previous.find(x=>x?.numero===numero&&pmuText(x.cheval)===pmuText(p.nom));
    const row:Record<string,any>={...old,numero,cheval:p.nom};
    const who=person(p.jockey||p.driver,galop?(old?.jockey||old?.driver):(old?.driver||old?.jockey));
    // PMU emploie aussi « driver » au galop. Conserver un champ canonique
    // empêche le robot SQL et le précontrôle de réécrire la même monte.
    delete row.driver;delete row.jockey;
    if(who)row[galop?"jockey":"driver"]=who;
    if(!galop)delete row.corde;
    if(galop){
      const corde=pmuNumber(p.placeCorde),poids=pmuNumber(p.handicapPoids);
      if(corde!==null&&corde>0)row.corde=corde;
      if(poids!==null&&poids>=100&&poids<=1000)row.poids=poids/10;
    }
    row.non_partant=p.statut==="NON_PARTANT";
    out.push(row);
  }
  // Ne pas effacer un concurrent quand la source publie une liste tronquée.
  if(previous.some(p=>!out.some(n=>n.numero===p?.numero&&pmuText(n.cheval)===pmuText(p?.cheval))))return null;
  return out.sort((a,b)=>a.numero-b.numero);
}
function containsRunner(rows:unknown,name:string,bib:unknown):boolean{
  if(!Array.isArray(rows)||!rows.length)return false;
  const seen=new Set<number>();
  if(!rows.every(p=>p&&typeof p.cheval==="string"&&p.cheval.trim()&&Number.isSafeInteger(p.numero)&&p.numero>0&&!seen.has(p.numero)&&seen.add(p.numero)))return false;
  return rows.some(p=>pmuText(p.cheval)===pmuText(name)&&(!bib||Number(bib)===p.numero));
}

async function pmuPreflight(
  editorial:Record<string,any>,horseNames:Record<string,string>,
  overrides:Record<string,any>[],now:number,referenceEngagements:Record<string,any>=editorial.engagements||{},
):Promise<number>{
  // Le cron tourne chaque minute, mais les fiches et listes PMU sont lues
  // toutes les 15 min dès que le partant est confirmé, même sans heure connue.
  if(new Date(now).getUTCMinutes()%15!==0)return 0;
  const clock=parisNow(new Date(now));
  const twoDaysAhead=new Date(Date.parse(clock.date+"T00:00:00Z")+2*86400_000).toISOString().slice(0,10);
  const targets:{slug:string;evt:Event & {numero?:unknown};departure:number}[]=[];
  for(const [slug,rows] of Object.entries(editorial.engagements||{})){
    if(!horseNames[slug]||!Array.isArray(rows))continue;
    for(const row of rows){
      const evt=row as Event;
      if(!evt || cancelledRace(slug,evt) || !CONFIRMED.has(String(evt.statut||"").toLowerCase())
        || !/^\d{4}-\d{2}-\d{2}$/.test(evt.date||"") || !evt.hippodrome)continue;
      const departureString=parisDeparture(evt.date,evt.heure);
      if(evt.date<clock.date||(evt.date===twoDaysAhead&&clock.hour<14))continue;
      // Pour un départ non renseigné, utiliser la date uniquement pour le tri.
      const departure=departureString?Date.parse(departureString):Date.parse(evt.date+"T12:00:00Z");
      if(departureString && departure<now-15*60000)continue;
      targets.push({slug,evt,departure});
    }
  }
  const cache=new Map<string,any>();
  const refreshContribution=async(slug:string)=>{
    const {data,error}=await sb.from("ei_contributions_engagements")
      .select("cheval_slug,engagements,updated_at").eq("cheval_slug",slug).maybeSingle();
    if(error)throw error;
    editorial.engagements[slug]=mergeEngagements(referenceEngagements[slug],data?.engagements);
    const index=overrides.findIndex(x=>x.cheval_slug===slug);
    if(data){if(index>=0)overrides[index]=data;else overrides.push(data);}
  };
  let confirmed=0;
  // Les horaires manquants passent d'abord, puis rotation des lots pour éviter
  // qu'un partant non couvert par PMU bloque les autres à chaque passage.
  targets.sort((a,b)=>Number(!!a.evt.heure)-Number(!!b.evt.heure)||a.departure-b.departure);
  const missing=targets.filter(t=>!t.evt.heure), known=targets.filter(t=>!!t.evt.heure);
  const rotate=(list:typeof targets,n:number)=>{
    if(!list.length)return [];
    const offset=(Math.floor(now/900000)*n)%list.length;
    return list.slice(offset).concat(list.slice(0,offset)).slice(0,n);
  };
  const batch=rotate(missing,known.length?4:8);
  batch.push(...rotate(known,8-batch.length));
  for(const item of batch){
    const {slug,evt,departure}=item;
    const targetName=pmuText(horseNames[slug]);
    const expectedCode=String(evt.course||"").toUpperCase();
    const expectedBib=pmuNumber(evt.numero);
    const hasHour=!!parisDeparture(evt.date,evt.heure);
    const remainingMinutes=hasHour?(departure-now)/60000:Infinity;
    try{
      const day=evt.date,ymd=day.slice(8,10)+day.slice(5,7)+day.slice(0,4);
      let programme=cache.get(day);
      if(!programme){
        programme=await pmuJSON(PMU_PROGRAM+"/programme/"+ymd);
        cache.set(day,programme);
      }
      let candidates=pmuCandidates(programme,evt);
      // Les anciennes déclarations sans prix ni référence exploitable
      // demandent une heure officielle à cinq minutes près.
      if(!evt.prix && hasHour){
        const close=programmeRaces(programme).filter(({venue,race})=>{
          const start=pmuRaceStart(race);
          return pmuVenue(venue)===pmuVenue(evt.hippodrome)&&compatibleDiscipline(evt,{type:race.discipline})
            &&start!==null&&Math.abs(start-departure)<=5*60000;
        });
        if(close.length)candidates=close;
      }
      if(!candidates.length)continue;
      const matches:{code:string;bib:number;start:number|null;nonPartant:boolean;partants:any[]|null;corde:number|null}[]=[];
      let unavailable=false;
      for(const candidate of candidates){
        try{
          const participants=await pmuJSON(PMU_PROGRAM+"/programme/"+ymd+"/"
            +candidate.code.slice(0,candidate.code.indexOf("C"))+"/"
            +candidate.code.slice(candidate.code.indexOf("C"))+"/participants");
          if(!Array.isArray(participants?.participants)||!participants.participants.length){
            unavailable=true;break;
          }
          const same=participants.participants.filter((p:any)=>pmuText(p?.nom)===targetName);
          const bib=pmuNumber(same[0]?.numPmu);
          if(same.length===1&&bib&&["PARTANT","NON_PARTANT"].includes(same[0].statut)){
            const discipline=courseDiscipline(candidate.race.discipline);
            matches.push({
              code:candidate.code,bib,start:pmuRaceStart(candidate.race),
              nonPartant:same[0].statut==="NON_PARTANT",
              partants:projectField(participants.participants,evt.partants,discipline),
              corde:["PLAT","OBSTACLE"].includes(discipline)?pmuNumber(same[0].placeCorde):null,
            });
          }
        }catch(err){
          unavailable=true;
          console.warn("[AVANT-COURSE] Partants indisponibles "+slug+" "+candidate.code+" "
            +(err instanceof Error?err.name:"PMU"));
          break;
        }
      }
      if(unavailable)continue;
      if(matches.length!==1){
        if(remainingMinutes>=0&&remainingMinutes<=90){
          await saveAlert({id:"preflight:"+slug+"|"+day+"|"+pmuText(evt.hippodrome),
            categorie:"preflight_warning",cheval_slug:slug,
            payload:{nom:horseNames[slug],hippodrome:evt.hippodrome,date:day,
              heure:evt.heure,detail:matches.length===0
                ?"Course ou numéro non vérifié sur PMU"
                :"Correspondance multiple sur PMU"},
            expires_at:iso(departure)});
        }
        console.warn("[AVANT-COURSE] À vérifier "+slug+" "+day+" "
          +(matches.length===0?"absent":"ambigu"));
        continue;
      }
      const match=matches[0];
      const matchClock=match.start===null?null:parisNow(new Date(match.start));
      const verifiedHour=matchClock?.date===day?String(matchClock.hour).padStart(2,"0")+":"+String(matchClock.minute).padStart(2,"0"):null;
      confirmed++;
      const signature=(rows:any[]|undefined)=>JSON.stringify((rows||[]).map(p=>
        [p.numero,p.cheval,p.driver||"",p.jockey||"",!!p.non_partant,p.corde??null,p.poids??null,p.ferrure??null]));
      const fieldChanged=!!match.partants && signature(match.partants)!==signature(evt.partants);
      const cordeChanged=!!match.corde&&match.corde!==pmuNumber(evt.corde);
      if(match.code===expectedCode && match.bib===expectedBib&&!match.nonPartant&&(!verifiedHour||verifiedHour===evt.heure)&&!fieldChanged&&!cordeChanged)continue;
      const change={course:match.code,numero:match.bib,numero_course:courseNumber({course:match.code}),
        reunion:Number(match.code.match(/^R(\d+)/)?.[1]),
        source_pmu:PMU_PROGRAM+"/programme/"+ymd+"/"+match.code.replace("C","/C")+"/participants",
        verification_pmu_le:iso(now),
        ...(expectedCode&&expectedCode!==match.code?{course_declaree:evt.course_declaree||evt.course}:{}),
        ...(cordeChanged?{corde:match.corde}:{}),...(match.partants?{partants:match.partants,partants_source:PMU_PROGRAM+"/programme/"+ymd+"/"+match.code.replace("C","/C")+"/participants"}:{}),...(verifiedHour?{heure:verifiedHour,heure_source:PMU_PROGRAM+"/programme/"+ymd+"/"+match.code.replace("C","/C")} : {}),...(match.nonPartant?{
        statut:"non-partant",non_partant_verifie_le:iso(now),
        non_partant_source:PMU_PROGRAM+"/programme/"+ymd+"/"+match.code.replace("C","/C")+"/participants",
      }:{})};
      const override=overrides.find((x:any)=>x.cheval_slug===slug);
      if(override && Array.isArray(override.engagements)){
        // Ne modifier que le partant précis et conserver tous les autres
        // champs ou participations saisis par le contributeur.
        const same=override.engagements.filter((e:any)=>e&&samePublishedRace(e,evt));
        if(same.length>1)continue;
        const updated=same.length
          ?override.engagements.map((e:any)=>e===same[0]?{...e,...evt,...change}:e)
          :[...override.engagements,{...evt,...change}];
        let update=sb.from("ei_contributions_engagements")
          .update({engagements:updated,updated_at:iso(now)}).eq("cheval_slug",slug);
        if(override.updated_at)update=update.eq("updated_at",override.updated_at);
        const {data:saved,error}=await update.select("updated_at");
        if(error)throw error;
        if(!saved?.length){
          console.warn("[AVANT-COURSE] Saisie concurrente conservée "+slug);
          await refreshContribution(slug);
          continue;
        }
        override.engagements=updated;
        override.updated_at=saved[0].updated_at;
        editorial.engagements[slug]=mergeEngagements(referenceEngagements[slug],updated);
        console.log("[AVANT-COURSE] "+(match.nonPartant?"NON-PARTANT PMU ":"CORRIGÉ Supabase ")+slug+" "+
          (expectedCode||"-")+" n°"+(expectedBib||"-")+" -> "+
          match.code+" n°"+match.bib);
      }else{
        if(fieldChanged || cordeChanged || match.nonPartant || (verifiedHour && verifiedHour!==evt.heure)){
          const updated=editorial.engagements[slug].map((e:any)=>e===evt?{...e,...change}:e);
          const {error}=await sb.from("ei_contributions_engagements")
            .insert({cheval_slug:slug,engagements:updated});
          if(error?.code==="23505"){
            await refreshContribution(slug);
            continue;
          }
          if(error)throw error;
          editorial.engagements[slug]=updated;
          overrides.push({cheval_slug:slug,engagements:updated});
          console.log("[AVANT-COURSE] "+(match.nonPartant?"NON-PARTANT":"HORAIRE PMU")+" enregistré "+slug);
          continue;
        }
        // Le fichier GitHub sera corrigé par le précontrôle horaire.
        // Dans ce cycle, l'alerte officielle peut déjà utiliser le bon code.
        evt.course=match.code;
        evt.numero=match.bib;
        console.log("[AVANT-COURSE] Correspondance mémoire "+slug+" "+
          match.code+" n°"+match.bib);
      }
    }catch(err){
      console.warn("[AVANT-COURSE] Source provisoirement indisponible "+
        slug+" "+(err instanceof Error?err.name:"erreur PMU"));
    }
  }
  return confirmed;
}

async function fetchRecordedRaces(firstDate:string) {
  const pageSize=250;
  const recorded=new Map<string,Race>();
  for(let offset=0;;offset+=pageSize){
    const {data,error}=await sb.from("ei_push_races")
      .select("event_key,cheval_slug,cheval_nom,date_course,hippodrome,course,statut,depart")
      .gte("date_course",firstDate).order("event_key").range(offset,offset+pageSize-1);
    if(error)throw error;
    const rows=data||[];
    for(const row of rows)recorded.set(row.event_key,row as Race);
    if(rows.length<pageSize)return recorded;
  }
}

function sameRecordedRace(row:Race,old:Race) {
  return row.cheval_slug===old.cheval_slug&&row.cheval_nom===old.cheval_nom
    &&row.date_course===old.date_course&&row.hippodrome===old.hippodrome
    &&row.course===old.course&&row.statut===old.statut
    &&(row.depart===old.depart
      ||(row.depart!==null&&old.depart!==null&&Date.parse(row.depart)===Date.parse(old.depart)));
}

async function run() {
  const now=Date.now(), clock=parisNow(new Date(now)), nextHour=now+3600_000;
  const launchState = await sb.rpc("ei_lancement_ouvert");
  if(launchState.error)console.warn("Contrôle ouverture publique indisponible",launchState.error.code);
  const prelaunch = now < PILOT_LAUNCH_AT && launchState.data !== true;
  const errors:string[]=[];
  const [ed,horses,history,roster]=await Promise.all([
    getJSON(editorialUrl),getJSON(horsesUrl),
    getJSON(editorialUrl.replace("editorial.json","avant-arrivee.json")).catch(()=>{
      errors.push("historique_acquisition_indisponible");return {};
    }),
    sb.from("ei_effectif_gestion").select("cheval_slug,nom,sexe,actif,date_sortie"),
  ]);
  if(roster.error)errors.push("effectif_supabase_indisponible");
  const horseNames:Record<string,string>={};
  const horseSexes:Record<string,string>={};
  const src=horses.horses||horses;
  if(Array.isArray(src)){
    for(const h of src){const slug=h.slug||h.id; if(slug){horseNames[slug]=h.name||h.nom||slug;horseSexes[slug]=String(h.sex||h.sexe||"");}}
  }else if(src&&typeof src==="object")for(const [slug,h] of Object.entries(src)){
    if(h&&typeof h==="object"){horseNames[slug]=(h as any).name||(h as any).nom||slug;horseSexes[slug]=String((h as any).sex||(h as any).sexe||"");}
  }
  const managed=new Map(((roster.data||[]) as ManagedHorse[]).map(row=>[row.cheval_slug,row] as const));
  const prior=new Map<string,string>(Object.entries(history).map(([slug,rows])=>[slug,Array.isArray(rows)
    ? rows.reduce((date,row)=>typeof row?.date==="string"&&row.date>date?row.date:date,"") : ""]));
  for(const [slug,row] of managed){
    if(!row.actif){delete horseNames[slug];delete horseSexes[slug];continue;}
    horseNames[slug]=row.nom||horseNames[slug]||slug;
    horseSexes[slug]=row.sexe||horseSexes[slug]||"";
  }
  function belongsToStable(slug:string,event:Event) {
    return event.date>(prior.get(slug)||"") && event.date<=(managed.get(slug)?.date_sortie||"9999-12-31");
  }
  function filterRoster(engagements:Record<string,any>) {
    for(const [slug,rows] of Object.entries(engagements))
      if(Array.isArray(rows))engagements[slug]=rows.filter(e=>e&&horseNames[slug]&&belongsToStable(slug,e));
    return engagements;
  }
  const {data:overrides,error:overridesError}=await sb
    .from("ei_contributions_engagements").select("cheval_slug,engagements,updated_at");
  if(overridesError)throw overridesError;
  const referenceEngagements=filterRoster({...ed.engagements});
  ed.engagements={...referenceEngagements};
  for(const row of overrides||[]){
    if(Object.prototype.hasOwnProperty.call(horseNames,row.cheval_slug)&&Array.isArray(row.engagements))
      ed.engagements[row.cheval_slug]=mergeEngagements(referenceEngagements[row.cheval_slug],row.engagements);
  }
  filterRoster(ed.engagements);
  // Vérifier les inscriptions PMU avant l'heure du départ et corriger
  // leurs codes dans la source Supabase seulement après identité unique.
  const preflight=await pmuPreflight(ed,horseNames,(overrides||[]) as Record<string,any>[],now,referenceEngagements);
  filterRoster(ed.engagements);
  const counts={races:0,race_record_calls:0,unchanged_races:0,alerts:0,attempts:0,sent:0,roster_count:Object.keys(horseNames).length,preflight,errors};
  const recordedRaces=await fetchRecordedRaces(iso(now-24*3600_000).slice(0,10));
  let bootstrap=false;
  if(recordedRaces.size===0){
    // Historical rows still count for bootstrap even when the active window is empty.
    const {data,error}=await sb.from("ei_push_races").select("event_key").limit(1);
    if(error)throw error;
    bootstrap=!data?.length;
  }
  const races:Race[]=[];
  let staticFields:any[]|null=null;
  async function readyField(e:Event,slug:string,name:string):Promise<boolean>{
    if(containsRunner(e.partants,name,e.numero))return true;
    if(staticFields===null){
      try{
        const data=await getJSON(editorialUrl.replace("editorial.json","partants-courses.json"));
        staticFields=Array.isArray(data.courses)?data.courses:[];
      }catch{staticFields=[];}
    }
    const matches=(staticFields||[]).filter(c=>c.cheval_slug===slug&&sameRace(c,e)&&containsRunner(c.partants,name,e.numero));
    return matches.length===1;
  }
  for (const [slug,events] of Object.entries(ed.engagements||{})) {
    if (!Array.isArray(events)) continue;
    for (const evt of events) {
      const e=evt as Event;
      if(cancelledRace(slug,e))continue;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(e.date||""))continue;
      if(e.date<clock.date && Date.parse(e.date+"T23:59:00Z")<now-24*3600_000)continue;
      const row:Race={
        event_key:key(slug,e),cheval_slug:slug,cheval_nom:horseNames[slug]||slug.replace(/-/g," ").toUpperCase(),
        date_course:e.date,hippodrome:esc(e.hippodrome)||"Hippodrome à confirmer",
        course:esc(e.course||e.prix)||null,statut:esc(e.statut).toLowerCase()||"engage",
        depart:parisDeparture(e.date,e.heure)
      };
      races.push(row);
      const old=recordedRaces.get(row.event_key);
      // Garder la transition en attente tant que la liste n'est pas affichable.
      // Ne pas écraser l'ancien statut : la prochaine exécution réessaiera.
      if(!bootstrap&&CONFIRMED.has(row.statut)&&!CONFIRMED.has(old?.statut||"")&&row.date_course>=clock.date
        &&!await readyField(e,slug,row.cheval_nom)){
        console.warn("[PARTANTS] Confirmation en attente de la liste "+slug+" "+e.date);
        continue;
      }
      if(old&&sameRecordedRace(row,old)){
        counts.unchanged_races++;
      }else{
        // La transaction PostgreSQL protège le changement de statut et la création de l'alerte.
        const {data:created,error:saveError}=await sb.rpc("ei_record_push_race_atomic",{p_race:row,p_bootstrap:bootstrap,p_heure:e.heure||""});
        if(saveError)throw saveError;
        recordedRaces.set(row.event_key,row);
        counts.race_record_calls++;
        counts.alerts+=Number(created||0);
      }
      counts.races++;
      // Le rappel reste évalué à chaque passage, même si la course était déjà enregistrée.
      if(CONFIRMED.has(row.statut)&&row.depart){
        const diff=(Date.parse(row.depart)-now)/60000;
        if(diff>=0&&diff<=15){
          await saveAlert({id:"before15:"+row.event_key,categorie:"before15",cheval_slug:slug,payload:{nom:row.cheval_nom,hippodrome:row.hippodrome,heure:e.heure,diff:Math.ceil(diff)},expires_at:row.depart});counts.alerts++;
        }
      }
    }
  }
  // Le push ne dépend plus exclusivement des déclenchements GitHub Actions.
  // Ce contrôle ne modifie pas editorial.json et n'envoie que des classements
  // dont le PMU a confirmé l'arrivée définitive et l'identité du cheval.
  counts.alerts += await pmuOfficialAlerts(ed,horseNames,now);
  counts.alerts += await complementaryOfficialAlerts(ed,horseNames,now);
  // Résultats : déclencher uniquement après vérification explicite et dans les 48 h.
  for(const [slug,rows] of Object.entries(ed.performances||{})){
    if(!Array.isArray(rows))continue;
    for(const perf of rows){
      const p=perf as Record<string,unknown>;
      if(!belongsToStable(slug,perf as Event))continue;
      if(displayRank(p.rang||p.classement)==="NP")continue;
      if(slug==="andresy" && p.date==="2026-11-18" && /amiens/i.test(String(p.hippodrome||"")))continue;
      const official=p.officiel===true||p.statut==="officiel";
      const pilotValidated=prelaunch && p.valide_ecurie===true && p.notif_testeurs===true;
      if(!official && !pilotValidated)continue;
      const date=esc(p.date);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Date.parse(date+"T00:00:00Z")<now-48*3600_000)continue;
      const pKey=[slug,date,esc(p.hippodrome).toLowerCase()].join("|");
      await saveAlert({id:"results:"+pKey,categorie:"results",cheval_slug:slug,payload:{
        nom:horseNames[slug]||slug.replace(/-/g," ").toUpperCase(),
        hippodrome:esc(p.hippodrome),rang:displayRank(p.rang||p.classement||"Résultat disponible"),date,
        official,pilotTest:pilotValidated,performance:official?p:undefined,
        race_departure:(ed.engagements?.[slug]||[]).filter((e:Event)=>sameStart(e,p)).map((e:Event)=>parisDeparture(e.date,e.heure)).find(Boolean)
      },expires_at:iso(now+36*3600_000)});counts.alerts++;
    }
  }
  // Une seule synthèse de 10 h par appareil, seulement s'il existe des partants.
  if(clock.hour===10&&clock.minute<=30){
    const todays=races.filter(x=>x.date_course===clock.date&&CONFIRMED.has(x.statut));
    if(todays.length){
      await saveAlert({id:"daily:"+clock.date,categorie:"daily",cheval_slug:null,
        payload:{date:clock.date,partants:todays.map(x=>({slug:x.cheval_slug,nom:x.cheval_nom,hippodrome:x.hippodrome,heure:x.depart?new Intl.DateTimeFormat("fr-FR",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Paris"}).format(new Date(x.depart)):""}))},
        expires_at:iso(now+(60-clock.minute)*60000)});counts.alerts++;
    }
  }
  // La collecte des événements continue toute la nuit ; seules les livraisons sont différées.
  // Les alertes expirées ne seront pas rattrapées à 8 h.
  if(isSilentPeriodParis()){
    console.log("[PUSH] Envois suspendus de 22h30 à 08h00 (Europe/Paris).");
    return {...counts,quietHours:true};
  }
  // Livraison : ne jamais envoyer à un appareil nouvellement abonné une vieille alerte.
  const {data:alerts,error:alertsErr}=await sb.from("ei_push_alerts").select("*")
    .gt("expires_at",iso(now)).order("created_at",{ascending:true}).limit(100);
  if(alertsErr)throw alertsErr;
  const recentRaceIds=(alerts||[]).filter(a=>eligibleNativeAlert(a.categorie,a.id.startsWith("admin-test:"))
    && Date.parse(a.created_at)>=now-30*60000).map(a=>a.id);
  const displayFailures=new Set<string>();
  if(recentRaceIds.length){
    const {data:failures,error}=await sb.from("ei_push_receipts").select("alert_id,subscription_id,native_device_id")
      .in("alert_id",recentRaceIds).eq("display_error","display-failed").is("shown_at",null).is("duplicate_at",null)
      .eq("retry_safe",true).in("worker_version",["20261209-push-v26","native-1.0.9"]).limit(1000);
    if(error)console.warn("Course display retries unavailable",error.code);
    else for(const f of failures||[]){
      if(f.subscription_id)displayFailures.add(JSON.stringify([f.alert_id,"web",f.subscription_id]));
      if(f.native_device_id)displayFailures.add(JSON.stringify([f.alert_id,"native",f.native_device_id]));
    }
  }
  // Only fresh explicit provider refusals are candidates for a bounded retry.
  const providerRetries=new Set<string>();
  const liveIds=(alerts||[]).filter(a=>!a.id.startsWith("admin-test:")).map(a=>a.id);
  if(liveIds.length){
    for(const [ch,table,column] of [["web","ei_push_deliveries","subscription_id"],["native","ei_native_push_deliveries","device_id"]] as const){
      const {data,error}=await sb.from(table).select("alert_id,"+column).in("alert_id",liveIds).eq("state","failed").eq("provider_status",429).eq("attempts",1).lte("retry_after",iso(now)).limit(200);
      if(error)console.warn("Provider retry lookup unavailable",error.code);
      else for(const row of (data||[]) as any[])providerRetries.add(JSON.stringify([row.alert_id,ch,row[column]]));
    }
  }
  const {data:webSubs,error:subsErr}=await sb.from("ei_push_subscriptions").select("*").limit(1000);
  if(subsErr)throw subsErr;
  const subs=(webSubs||[]).map(s=>({...s,transport:"web"}));
  // Native devices: read every eligible device in small, deterministic pages.
  // Keep the existing opt-in, expiry and emergency-stop checks.
  if(env("FCM_NATIVE_PILOT_ENABLED")!=="false"){
    const pageSize=50;
    let afterId:string|undefined;
    while(true){
      let query=sb.from("ei_native_push_devices").select("*").eq("enabled",true).is("last_error",null).not("pilot_authorized_at","is",null).gt("expires_at",iso(now)).order("id",{ascending:true}).limit(pageSize);
      if(afterId)query=query.gt("id",afterId);
      const {data:native,error:nativeError}=await query;
      if(nativeError){
        console.warn("Native device page unavailable",nativeError.code);
        break;
      }
      if(!native?.length)break;
      const nextId=native[native.length-1].id;
      if(!nextId||(afterId&&nextId<=afterId)){
        console.warn("Native device pagination cursor did not advance");
        break;
      }
      for(const n of native)subs.push({...n,transport:"native",audience:"associate",client_info:{permission:"granted"}});
      afterId=nextId;
      if(native.length<pageSize)break;
    }
  }
  const userIds=[...new Set((subs||[]).map(s=>s.user_id).filter(Boolean))];
  const active=new Set<string>();
  const associates=new Set<string>();
  const activeAccounts=new Set<string>();
  const activeExteriorAccounts=new Set<string>();
  const exteriorPilots=new Set<string>();
  const activeTrainers=new Set<string>();
  const pilots=new Set<string>();
  const admins=new Set<string>();
  const holdings=new Map<string,Set<string>>();
  const nativeAccountScopes=new Map<string,string>();
  // Bound membership lookup URL and response sizes as the device pool grows.
  for(let offset=0;offset<userIds.length;offset+=100){
    const batchUserIds=userIds.slice(offset,offset+100);
    const {data:members,error:memErr}=await sb.from("associes")
      .select("user_id,nom_affiche,administrateur,type_compte,notification_scope").eq("actif",true).in("user_id",batchUserIds);
    if(memErr)throw memErr;
    if((alerts||[]).some(a=>a.categorie==="private_comment")){
      const {data:trainers,error:trainerError}=await sb.from("ei_entraineurs").select("user_id").eq("actif",true).in("user_id",batchUserIds);
      if(trainerError)console.warn("Contrôle des entraîneurs indisponible",trainerError.code);
      else for(const t of trainers||[])if((members||[]).some(m=>m.user_id===t.user_id))activeTrainers.add(t.user_id);
    }
    const launchOpen=!prelaunch;
    if(!launchOpen){
      const {data:rows,error:pilotError}=await sb.from("ei_lancement_pilotes")
        .select("user_id").in("user_id",batchUserIds);
      if(!pilotError){for(const x of rows||[])pilots.add(x.user_id)}
      else if(pilotError.code==="42P01"||pilotError.code==="PGRST205"){
        // Transition avant activation des règles SQL : seuls les comptes pilotes connus.
        const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"")
          .toLowerCase().trim().replace(/\s+/g," ");
        for(const m of members||[]){
          if(m.administrateur||["adrien delgery","eric schott","nicolas barre"].includes(norm(m.nom_affiche||"")))
            pilots.add(m.user_id);
        }
      }else throw pilotError;
    }
    // Aligner les destinataires Push sur les droits d'accès anticipé réels.
    const earlyContributors=new Set<string>();
    if(!launchOpen){
      const {data:contributors,error:contributorError}=await sb.from("ei_contributeurs")
        .select("user_id").eq("actif",true).eq("acces_avant_ouverture",true).in("user_id",batchUserIds);
      if(contributorError)throw contributorError;
      for(const c of contributors||[])earlyContributors.add(c.user_id);
    }
    for(const m of members||[]){
      nativeAccountScopes.set(m.user_id,m.notification_scope==="all"?"all":"mine");
      if(m.type_compte==="exterieur"){activeExteriorAccounts.add(m.user_id);if(pilots.has(m.user_id))exteriorPilots.add(m.user_id);}
      if(m.type_compte==="associe")associates.add(m.user_id);
      if(m.type_compte!=="exterieur")activeAccounts.add(m.user_id);
      // Les membres extérieurs utilisent exclusivement les abonnements publics.
      if(m.type_compte!=="exterieur" &&
         (launchOpen||["associe","observateur","presse"].includes(m.type_compte)||pilots.has(m.user_id)||earlyContributors.has(m.user_id)))active.add(m.user_id);
      if(m.type_compte!=="exterieur"&&m.administrateur===true)admins.add(m.user_id);
    }
    const {data:parts,error:partsErr}=await sb.from("participations_chevaux").select("user_id,cheval_slug").in("user_id",batchUserIds).limit(10000);
    if(partsErr)throw partsErr;
    for(const p of parts||[]){if(!holdings.has(p.user_id))holdings.set(p.user_id,new Set());holdings.get(p.user_id)!.add(p.cheval_slug)}
  }
  const vapid={publicKey:env("PUSH_VAPID_PUBLIC_KEY"),privateKey:env("PUSH_VAPID_PRIVATE_KEY"),subject:"mailto:contact@ecurie-initial.com"};
  if(!vapid.publicKey||!vapid.privateKey)throw Error("VAPID absent");
  const currentRaceStates=new Map(races.map(x=>[x.event_key,x.statut]));
  const commentAlerts=(alerts||[]).some(a=>a.categorie==="private_comment");
  const launchForComments=commentAlerts?await sb.rpc("ei_lancement_ouvert"):null;
  for(const alert of alerts||[]){
    const isComment=alert.categorie==="private_comment";
    const commentTarget=alert.payload?.target_user_id;
    const commentKind=alert.payload?.kind;
    const commentPost=String(alert.payload?.post_id||"");
    if(isComment && (!alert.id.startsWith("private_comment:") || typeof commentTarget!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(commentTarget) || !["trainer","horse","general"].includes(String(commentKind)) || !/^\d+$/.test(commentPost)))continue;
    // Les tests administrateur suivent la vraie file de résultats, avec un seul
    // compte destinataire. Un test incomplet ou mal formé ne doit jamais diffuser.
    const diagnostic=alert.id.startsWith("admin-test:");
    const raceDelivery=eligibleNativeAlert(alert.categorie,diagnostic);
    const diagnosticChannel=alert.payload?.diagnostic_channel;
    const nativeDiagnostic=diagnostic && ["native","both"].includes(diagnosticChannel);
    const groupNative=!diagnostic && ["public_news","general_news"].includes(alert.categorie) && Date.parse(alert.created_at)>=Date.parse("2026-12-10T09:29:59Z");
    const trainerNative=!diagnostic && alert.categorie==="private_news" && alert.id.startsWith("trainer_news:") && Date.parse(alert.created_at)>=Date.parse("2026-12-09T20:45:00Z");
    // Open native delivery for ordinary horse publications, starting with the
    // real ON LOCKDOWN publication of 12 December; do not replay older news.
    const publicationNative=!diagnostic && alert.categorie==="private_news" && /^private_news:\d+$/.test(alert.id) && Date.parse(alert.created_at)>=Date.parse("2026-12-12T15:26:05Z");
    const horsePrivateNative=trainerNative||publicationNative;
    if(!diagnostic && alert.categorie==="results" && displayRank(alert.payload?.rang)==="NP")continue;
    const actualResult=!diagnostic&&alert.categorie==="results";
    if(actualResult){
      const departure=races.find(r=>r.cheval_slug===alert.cheval_slug&&r.date_course===alert.payload.date&&resultVenue(r.hippodrome)===resultVenue(alert.payload.hippodrome))?.depart;
      if(departure)alert.payload.race_departure=departure;
      const deadline=Math.min(Date.parse(alert.expires_at),resultDeadline(alert.payload));
      if(!Number.isFinite(deadline)||deadline<=Date.now())continue;
      alert.expires_at=iso(deadline);
    }
    const resultTag=actualResult?"results:"+alert.cheval_slug+"|"+alert.payload.date+"|"+resultVenue(alert.payload.hippodrome)+"|rank:"+displayRank(alert.payload.rang):alert.id;
    const diagnosticTarget=alert.payload?.diagnostic_target_user_id;
    const targetedPartant=diagnostic && alert.payload?.diagnostic_partant===true;
    const targetSub=alert.payload?.diagnostic_subscription_id;
    if(targetedPartant && !["00a1571d-d18e-4793-a880-fd4c20124f82","6d94f16d-ae95-47f2-8667-4132fd892e59"].includes(targetSub))continue;
    if(diagnostic){
      const notBefore=Date.parse(String(alert.payload?.not_before||""));
      if(alert.categorie!=="results"||alert.cheval_slug!==null||
         typeof diagnosticTarget!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(diagnosticTarget)||
         !Number.isFinite(notBefore)||Date.now()<notBefore)continue;
    }else if(diagnosticTarget!==undefined)continue;
    // Un forfait annule les rappels et confirmations encore dans la file d'envoi.
    if(alert.categorie==="confirmed"||alert.categorie==="before15"){
      // Ne jamais réexpédier les anciennes fausses alertes « confirmed: ».
      // Seules les nouvelles confirmations explicites sont distribuées.
      if(alert.categorie==="confirmed" && !alert.id.startsWith("confirmed-final:"))continue;
      const raceKey=alert.categorie==="confirmed"
        ?alert.id.slice("confirmed-final:".length)
        :alert.id.slice("before15:".length);
      if(!CONFIRMED.has(currentRaceStates.get(raceKey)||""))continue;
    }
    if(alert.categorie==="withdrawn"){
      // Écarte les anciennes notifications incorrectes sans historique de statut
      // et les alertes devenues obsolètes après une nouvelle modification.
      const alertKey=String(alert.payload?.event_key||"");
      const expectedStatus=String(alert.payload?.statut||"");
      if(!alertKey||!NON_PARTANT.has(expectedStatus)||
         currentRaceStates.get(alertKey)!==expectedStatus)continue;
    }
    // Lecture groupée par alerte : les états terminaux n'ont pas besoin
    // d'être relus pour chaque téléphone. En cas d'erreur ou de limite,
    // revenir au chemin individuel. Les réservations atomiques sont conservées.
    let webDeliverySnapshot:Map<string,any>|null|undefined;
    let nativeDeliverySnapshot:Set<string>|null|undefined;
    let shownReceiptSnapshot:Set<string>|null|undefined;
    for(const sub of subs||[]){
      if(sub.transport==="native"){
        if((!associates.has(sub.user_id)&&!admins.has(sub.user_id))||(!raceDelivery&&!horsePrivateNative&&!groupNative&&!nativeDiagnostic)||!sub.pilot_authorized_at||Date.parse(alert.created_at)<Date.parse(sub.pilot_authorized_at))continue;
        sub.scope=nativeAccountScopes.get(sub.user_id)||"mine";
        if(horsePrivateNative&&sub.private_news!==true)continue;
      }
      // Garder les preuves d'un endpoint expiré sans le contacter à nouveau.
      if(sub.last_error==='push-endpoint-gone')continue;
      if(['denied','default'].includes(sub.client_info?.permission))continue;
      if(diagnostic&&sub.user_id!==diagnosticTarget)continue;
      if(diagnostic && (diagnosticChannel===undefined ? sub.transport!=="web" : !["web","native","both"].includes(diagnosticChannel) || (diagnosticChannel!=="both" && diagnosticChannel!==sub.transport)))continue;
      if(targetedPartant && sub.id!==targetSub)continue;
      if(Date.parse(sub.created_at)>Date.parse(alert.created_at))continue;
      // Un compte désactivé ne doit pas contourner son retrait via son abonnement public.
      // Les visiteurs anonymes conservent les seules alertes publiques autorisées.
      if(sub.audience==="visitor" && sub.user_id &&
         !activeAccounts.has(sub.user_id) && !activeExteriorAccounts.has(sub.user_id))continue;
      const member=sub.audience==="associate" && !!sub.user_id && active.has(sub.user_id);
      // Diagnostic nominatif: compte actif et audience cohérente, jamais de visiteur anonyme.
      if(diagnostic && !(member || (sub.audience==="visitor" && activeExteriorAccounts.has(sub.user_id))))continue;
      if(isComment){
        if(sub.user_id!==commentTarget)continue;
        if(commentKind==="trainer"){if(!activeTrainers.has(sub.user_id))continue;}
        else if(sub.audience!=="associate" || !(member || (launchForComments?.data===true && activeAccounts.has(sub.user_id))))continue;
      }else if(sub.audience==="associate"&&!member)continue;
      // Avant le lancement, les annonces publiques sont réservées aux seuls
      // comptes de la liste officielle des pilotes, jamais aux visiteurs
      // ni aux contributeurs admis uniquement pour travailler en préouverture.
      // Après le 1er décembre, les abonnés publics retrouvent leur accès normal.
      // Les membres extérieurs admis suivent les alertes de courses publiques
      // qu'ils ont choisies, y compris la synthèse de 10 h et les résultats.
      const exteriorPilotRace=["daily","before15","results"].includes(alert.categorie)
        && sub.audience==="visitor" && !!sub.user_id && exteriorPilots.has(sub.user_id);
      if(!isComment && prelaunch && !exteriorPilotRace && (!member || (alert.categorie==="public_news" && !pilots.has(sub.user_id))))continue;
      // Anomalies avant course : exclusivement l'administrateur,
      // jamais les associés ordinaires ou les visiteurs.
      const adminWarning=alert.categorie==="preflight_warning";
      if(isComment){
        if(commentKind==="general"?sub.general_news!==true:sub.private_news!==true)continue;
      }else if(adminWarning){
        if(!member || !admins.has(sub.user_id) || sub.results!==true)continue;
      }else if((alert.categorie==="general_news" ? sub.general_news!==true : !sub[alert.categorie]))continue;
      const owned=member ? holdings.get(sub.user_id)||new Set<string>() : new Set<string>();
      if(isComment){
        // Destinataire nominatif déjà contrôlé, sans filtre de copropriété.
      }else if(adminWarning){
        // Une alerte technique d'administration ne dépend pas de la
        // propriété du cheval ni du filtre « mes chevaux ».
      }else if(alert.categorie==="general_news"){
        // Message privé destiné à tous les associés actifs, sans filtre cheval.
        if(!member)continue;
      }else if(alert.categorie==="private_news"){
        // Priorité absolue à la copropriété : aucune exception liée au choix "tous".
        // Ni visiteurs, ni associés d'un autre cheval ne doivent recevoir l'alerte.
        if(!member || !alert.cheval_slug || !owned.has(alert.cheval_slug))continue;
      }else if(alert.categorie==="withdrawn"){
        // Les retraits concernent uniquement les véritables détenteurs du cheval,
        // même si l'abonné a choisi de suivre toutes les courses de l'écurie.
        if(!withdrawalOwner(member,associates.has(sub.user_id),owned,alert.cheval_slug))continue;
      }else{
        const pilotResult=prelaunch && alert.categorie==="results" && alert.payload?.pilotTest===true;
        if(alert.cheval_slug && member && sub.scope==="mine" && !owned.has(alert.cheval_slug) && !pilotResult)continue;
        if(alert.cheval_slug && !member && !["results","before15"].includes(alert.categorie))continue;
      }
      let message:{title:string,body:string,url:string}|null=null;
      const p=alert.payload||{};
      if(isComment){
        message={title:"💬 Nouveau commentaire · Écurie Initial",body:"Une réponse à votre publication est disponible.",url:commentKind==="trainer"?APP+"/application/espace-entraineurs/?publication="+encodeURIComponent(commentPost):APP+"/application/mes-chevaux/?"+(commentKind==="general"?"general":"info")+"="+encodeURIComponent(commentPost)+"#nouvelles-privees"};
      }else if(alert.categorie==="preflight_warning"){
        message={title:"⚠️ Partant à vérifier · "+esc(p.nom),
          body:esc(p.detail)+" : "+esc(p.hippodrome)+" à "+esc(p.heure),
          url:APP+"/application/administration/"};
      }else if(alert.categorie==="daily"){
        const ps=(Array.isArray(p.partants)?p.partants:[]) as {slug:string;nom:string;hippodrome:string;heure:string}[];
        const chosen=member&&sub.scope==="mine"?ps.filter(x=>owned.has(x.slug)):ps;
        if(!chosen.length)continue;
        message={title:chosen.length===1?"🐎 Partant du jour · Écurie Initial":"🐎 Partants du jour · Écurie Initial",
          body:resumePartants(chosen),
          url:APP+"/engagements/"};
      }else if(alert.categorie==="confirmed"){
        message={title:"🐎 Prochain partant",
          body:annonceCourse(p.nom,p.hippodrome,p.heure,jourCourse(p.date,clock.date)),
          url:APP+"/chevaux/"+alert.cheval_slug+"/?partants="+encodeURIComponent(esc(p.date))};
      }else if(alert.categorie==="withdrawn"){
        const status=String(p.statut||"");
        const venue=esc(p.hippodrome);
        if(NON_PARTANT.has(status)){
          message={title:"🚫 Non-partant · "+esc(p.nom),
            body:esc(p.nom)+" ne prendra finalement pas le départ à "+venue+".",
            url:APP+"/engagements/?cheval="+encodeURIComponent(alert.cheval_slug||"")
              +"&date="+encodeURIComponent(esc(p.date))+"&statut=non-partant"};
        }
      }else if(alert.categorie==="before15"){
        const minutes=Math.max(1,Math.ceil((Date.parse(alert.expires_at)-Date.now())/60000));
        message={title:"⏰ Départ imminent · "+esc(p.nom),body:esc(p.hippodrome)+" · environ "+minutes+" min avant le départ.",url:APP+"/engagements/"};
      }else if(alert.categorie==="results"){
        const rank=notificationRank(p.rang,horseSexes[alert.cheval_slug||""]);
        message=diagnostic
          ?{title:"🧪 Test automatique · Écurie Initial",body:"Vérification du circuit des résultats automatiques.",url:APP+"/application/"}
          :{title:rank.icon+(p.official===true?" Résultat officiel · ":" Résultat de l’écurie · ")+esc(p.nom),body:rank.label+" à "+esc(p.hippodrome),url:APP+"/chevaux/"+alert.cheval_slug+"/"};
      }else if(alert.categorie==="public_news"){
        message={
          title:"📣 "+(newsPreview(p.titre,85)||"Message de l’Écurie"),
          body:newsPreview(p.contenu,190),
          url:APP+"/application/actualites/?id="+encodeURIComponent(String(p.id))
        };
      }else if(alert.categorie==="general_news"){
        message={
          title:"📣 Nouveau message · Écurie Initial",
          body:"Un message de l’écurie est disponible dans votre espace associé.",
          url:APP+"/application/mes-chevaux/?general="+encodeURIComponent(esc(p.id))+"#nouvelles-privees"
        };
      }else if(alert.categorie==="private_news"){
        if(alert.id.startsWith("trainer_news:")){
          message={
            title:"🐎 "+esc(p.nom),
            body:"Votre entraîneur vous donne des nouvelles de votre cheval. "+(p.media_type==="video"?"🎥 Une vidéo est disponible.":p.media_type==="audio"?"🎙️ Un message vocal est disponible.":p.media_type==="image"?"📷 Une photo est disponible.":""),
            url:APP+"/application/mes-chevaux/?entraineur="+encodeURIComponent(esc(p.id))+"#nouvelles-privees"
          };
        }else{
          message={
            title:"🔒 Nouvelle information · "+esc(p.nom),
            body:"Une publication privée concernant ce cheval est disponible dans votre espace associé.",
            url:APP+"/application/mes-chevaux/?info="+encodeURIComponent(esc(p.id))+"#nouvelles-privees"
          };
        }
      }
      if(targetedPartant)message={title:"🧪 TEST · Prochain partant",body:annonceCourse("LUCKY DES GAUDINES","Beaumont-de-Lomagne","",jourCourse("2026-11-29",clock.date)),url:APP+"/chevaux/lucky-des-gaudines/?partants=2026-11-29"};
      if(!message)continue;
      // Garder une marge avant le prochain cron; les destinataires restants
      // restent dans la file et seront réservés au passage suivant.
      if(Date.now()-now>40000)return {...counts,deferredBudget:true};
      // Le traitement peut chevaucher 22h30 : vérifier à nouveau avant chaque appareil.
      if(isSilentPeriodParis())return {...counts,quietHours:true};
      const channel=sub.transport==="native"?"native":"web";
      const claimArgs={p_alert_id:alert.id,p_channel:channel,p_recipient_id:sub.id};
      let firstResult=false;
      // SQL réserve atomiquement l'événement et son classement par canal/appareil,
      // en reprenant les preuves historiques même si le libellé/ID a changé.
      if(actualResult){
        const {data:claimed,error:claimError}=await sb.rpc("ei_claim_result_delivery",claimArgs);
        if(claimError)throw claimError;
        firstResult=claimed===true;
      }
      let displayRetry=false;
      if(raceDelivery&&!firstResult&&displayFailures.has(JSON.stringify([alert.id,channel,sub.id]))
        && transportTTL(alert.expires_at,alert.categorie)>=30){
        const {data:claimed,error:retryError}=await sb.rpc("ei_claim_push_display_retry",claimArgs);
        if(retryError)console.warn("Course display retry could not be claimed",retryError.code);
        displayRetry=claimed===true;
      }
      let providerRetry=false;
      if(!firstResult&&!displayRetry&&providerRetries.has(JSON.stringify([alert.id,channel,sub.id]))&&transportTTL(alert.expires_at,alert.categorie)>=30){
        // Re-check the current web device settings before reserving an automatic retry.
        if(channel==="web"){
          const {data:current,error}=await sb.from("ei_push_subscriptions").select("id,user_id,updated_at,scope,audience,confirmed,daily,before15,results,withdrawn,private_news,general_news,public_news,last_error,client_info").eq("id",sub.id).maybeSingle();
          const pref=alert.categorie==="private_comment"?(commentKind==="general"?"general_news":"private_news"):alert.categorie==="preflight_warning"?"results":alert.categorie;
          const preference=(["confirmed","daily","before15","results","withdrawn","private_news","general_news","public_news"] as const).find(key=>key===pref);
          if(error||!current||current.user_id!==sub.user_id||current.updated_at!==sub.updated_at||current.scope!==sub.scope||current.audience!==sub.audience||current.last_error==="push-endpoint-gone"||["denied","default"].includes(current.client_info?.permission)||(!preference||current[preference]!==true))continue;
          if(sub.user_id){
            const {data:account,error:accountError}=await sb.from("associes").select("actif,administrateur,type_compte").eq("user_id",sub.user_id).maybeSingle();
            if(accountError||account?.actif!==true||((member||isComment)&&account.type_compte==="exterieur")||(adminWarning&&!account.administrateur))continue;
            if(alert.cheval_slug&&(alert.categorie==="private_news"||alert.categorie==="withdrawn"||member&&sub.scope==="mine")){
              const {data:holding,error:holdingError}=await sb.from("participations_chevaux").select("cheval_slug").eq("user_id",sub.user_id).eq("cheval_slug",alert.cheval_slug).limit(1);
              if(holdingError||!holding?.length||(alert.categorie==="withdrawn"&&account.type_compte!=="associe"))continue;
            }
          }
        }
        const {data:claimed,error}=await sb.rpc("ei_claim_provider_retry",claimArgs);
        if(error)console.warn("Provider retry claim unavailable",error.code);
        providerRetry=claimed===true;
      }
      if(actualResult&&!firstResult&&!displayRetry&&!providerRetry)continue;
      if(channel==="native"){
        // Réservation indépendante du Web. La relance SQL n'accepte qu'un échec explicite.
        if(!firstResult&&!displayRetry&&!providerRetry){
          if(nativeDeliverySnapshot===undefined){
            const {data,error}=await sb.from("ei_native_push_deliveries").select("device_id").eq("alert_id",alert.id).limit(1000);
            nativeDeliverySnapshot=!error&&data&&data.length<1000?new Set(data.map(x=>x.device_id)):null;
          }
          if(nativeDeliverySnapshot?.has(sub.id))continue;
          // Une insertion concurrente est ignorée, mais seul un INSERT réel
          // autorise le transport : un conflit ne peut jamais renvoyer le push.
          const {data:claimed,error:claimError}=await sb.from("ei_native_push_deliveries").upsert({alert_id:alert.id,device_id:sub.id,state:"sending"},{onConflict:"alert_id,device_id",ignoreDuplicates:true}).select("device_id").maybeSingle();
          if(claimError){if(claimError.code!=="23505")console.warn("Native claim failed",claimError.code);continue;}
          if(!claimed)continue;
          nativeDeliverySnapshot?.add(sub.id);
        }
        let state:"sent"|"gone"|"failed"|"uncertain"="uncertain";
        let providerStatus:number|null=null,retryAfter:string|null=null;
        try{
          // Recheck current consent, account and time immediately before transport.
          const {data:current,error:currentError}=await sb.from("ei_native_push_devices").select("token,enabled,expires_at,user_id,updated_at,last_error,pilot_authorized_at,private_news,general_news,public_news,results").eq("id",sub.id).maybeSingle();
          const {data:account,error:accountError}=await sb.from("associes").select("actif,administrateur,type_compte,notification_scope").eq("user_id",sub.user_id).maybeSingle();
          const ttl=transportTTL(alert.expires_at,alert.categorie);
          if(currentError||accountError||!current?.enabled||current.last_error||current.user_id!==sub.user_id||current.updated_at!==sub.updated_at||!current.pilot_authorized_at||current.pilot_authorized_at!==sub.pilot_authorized_at||Date.parse(alert.created_at)<Date.parse(current.pilot_authorized_at)||Date.parse(current.expires_at)<=Date.now()||account?.actif!==true||(account?.administrateur!==true&&account?.type_compte!=="associe")||account?.type_compte==="exterieur"||(account?.notification_scope==="all"?"all":"mine")!==sub.scope||ttl<1||isSilentPeriodParis()){state="failed";}
          else {
            if(nativeDiagnostic && current.results!==true)throw Error("Diagnostic consent unavailable");
            if(groupNative && (alert.categorie==="general_news"?current.general_news:current.public_news)!==true)throw Error("Group notification authorization unavailable");
            if(groupNative && alert.categorie==="general_news")message={title:"Écurie Initial",body:"Un nouveau message est disponible dans votre espace associé.",url:APP+"/application/mes-chevaux/#nouvelles-privees"};
            if(horsePrivateNative){
              const {data:ownership,error:ownershipError}=await sb.from("participations_chevaux").select("cheval_slug").eq("user_id",sub.user_id).eq("cheval_slug",alert.cheval_slug).limit(1);
              
              if(ownershipError||!ownership?.length||current?.private_news!==true)throw Error("Private notification authorization unavailable");
              message={title:"Écurie Initial",body:trainerNative?"Un nouveau message de votre entraîneur est disponible.":"Une nouvelle information privée est disponible dans votre espace associé.",url:APP+"/application/mes-chevaux/#nouvelles-privees"};
            }
            const {data:receipt,error:receiptError}=await sb.from("ei_push_receipts")
              .insert({subscription_id:null,native_device_id:sub.id,alert_id:alert.id,
                category:"native_"+alert.categorie,retry_safe:true}).select("id").single();
            if(receiptError||!receipt?.id)throw Error("Native receipt unavailable");
            const {error:linkError}=await sb.from("ei_native_push_deliveries").update({receipt_id:receipt.id})
              .eq("alert_id",alert.id).eq("device_id",sub.id).eq("state","sending");
            if(linkError)throw Error("Native receipt link unavailable");
            counts.attempts++;state=await nativeSend(current.token,message,resultTag,alert.expires_at,ttl,receipt.id,(status,header)=>{
              providerStatus=status;
              if(status===429){
                const delay=header&&/^\d+$/.test(header)?Number(header)*1000:header?Date.parse(header)-Date.now():0;
                retryAfter=iso(Date.now()+Math.max(180000,Number.isFinite(delay)?delay:0));
              }
            });
            if(state==="sent"){
              counts.sent++;
              const {error:acceptedError}=await sb.from("ei_push_receipts").update({accepted_at:iso(Date.now())}).eq("id",receipt.id);
              if(acceptedError)console.warn("Native acceptance receipt not stored",acceptedError.code);
            }
          }
        }catch{state="uncertain";}
        const {error:nativeWriteError}=await sb.from("ei_native_push_deliveries").update({state,updated_at:iso(Date.now()),provider_status:providerStatus,retry_after:retryAfter}).eq("alert_id",alert.id).eq("device_id",sub.id);
        if(nativeWriteError)console.warn("Native delivery state not stored",nativeWriteError.code);
        if(state==="gone")await sb.from("ei_native_push_devices").update({enabled:false,last_error:"fcm-unregistered"}).eq("id",sub.id).eq("updated_at",sub.updated_at);
        continue;
      }
      let prev:any=null;
      if(!actualResult&&!displayRetry&&!providerRetry){
      if(webDeliverySnapshot===undefined){
        const {data,error}=await sb.from("ei_push_deliveries").select("subscription_id,state,attempts,updated_at").eq("alert_id",alert.id).limit(1000);
        webDeliverySnapshot=!error&&data&&data.length<1000?new Map(data.map(x=>[x.subscription_id,x])):null;
      }
      const cached=webDeliverySnapshot?.get(sub.id);
      if(cached){
        if(Date.parse(cached.updated_at)<RELIABILITY_START||cached.state==="gone")continue;
        if(cached.state==="sent"){
          if(diagnostic||raceDelivery||!mobileWithDedupe(sub)||cached.attempts>=3)continue;
          if(shownReceiptSnapshot===undefined){
            const {data,error}=await sb.from("ei_push_receipts").select("subscription_id").eq("alert_id",alert.id).not("subscription_id","is",null).or("shown_at.not.is.null,duplicate_at.not.is.null").limit(1000);
            shownReceiptSnapshot=!error&&data&&data.length<1000?new Set(data.map(x=>x.subscription_id)):null;
          }
          // shouldRetry refuse déjà toute relance si un affichage/doublon
          // est prouvé. Les cas non conclusifs gardent les lectures fraîches.
          if(shownReceiptSnapshot?.has(sub.id))continue;
        }
      }
      if(webDeliverySnapshot&& !cached){
        prev=null; // L'INSERT unique reste l'arbitre en cas de concurrence.
      }else{
        const {data:previous,error:prevErr}=await sb.from("ei_push_deliveries")
          .select("state,attempts,updated_at").eq("alert_id",alert.id).eq("subscription_id",sub.id).maybeSingle();
        if(prevErr)throw prevErr;
        prev=previous;
      }
      // Ce correctif n'est pas une campagne de rattrapage des anciennes alertes,
      // y compris celles dont le transport avait échoué avant son déploiement.
      if(prev && Date.parse(prev.updated_at)<RELIABILITY_START)continue;
      // Reprise bornée, uniquement sur les mobiles équipés de la déduplication.
      // Aucune reprise historique ni diagnostic, aucune modification d'abonnement.
      let retryUnacknowledged=false;
      const staleSending=prev?.state==="sending"&&Date.now()-Date.parse(prev.updated_at)>=120000;
      if((prev?.state==="sent"||prev?.state==="failed"||staleSending) && !diagnostic
        && !(prev?.state==="sent"&&(raceDelivery||!mobileWithDedupe(sub)||prev.attempts>=3))){
        const {data:acks,error:ackError}=await sb.from("ei_push_receipts")
          .select("created_at,accepted_at,received_at,shown_at,duplicate_at,display_error,retry_safe").eq("alert_id",alert.id).eq("subscription_id",sub.id);
        if(ackError)throw ackError;
        retryUnacknowledged=!raceDelivery&&shouldRetry(alert,sub,prev,acks||[],Date.now());
        // Une fonction interrompue après acceptation ne doit pas laisser une
        // réservation éternelle. Clôturer sans réémettre si l'accusé existe.
        if((staleSending||prev?.state==="failed") && acks?.some(x=>x.accepted_at||x.received_at||x.shown_at) && !retryUnacknowledged){
          const {error:closeError}=await sb.from("ei_push_deliveries").update({state:"sent"}).eq("alert_id",alert.id).eq("subscription_id",sub.id).eq("state",prev.state).eq("attempts",prev.attempts);
          if(closeError)throw closeError;
          continue;
        }
      }
      if(prev && !retryUnacknowledged)continue; // Unknown failures are never retried blindly.
      if(prev){
        const {data:claimed,error:e}=await sb.from("ei_push_deliveries").update({state:"sending",attempts:prev.attempts+1,updated_at:iso(now)})
          .eq("alert_id",alert.id).eq("subscription_id",sub.id).eq("state",prev.state).eq("attempts",prev.attempts).select("alert_id").maybeSingle();
        if(e)throw e;
        if(!claimed)continue;
      }else{
        const {error:e}=await sb.from("ei_push_deliveries").insert({alert_id:alert.id,subscription_id:sub.id,state:"sending"});
        if(e){if(e.code==="23505")continue;throw e}
      }
      }
      counts.attempts++;
      let providerStatus:number|null=null,providerAccepted=false,transportStarted=false;
      try{
        // Les notifications de courses et d'actualité doivent être prioritaires sur
        // les téléphones en veille : éviter les retards liés au mode économie d'énergie.
        // Les rappels 15 min expirent rapidement pour ne pas apparaître après la course.
        const pushOptions={urgency:"high" as const,timeoutMs:8000,
          topic:await collapseTopic(resultTag),ttl:transportTTL(alert.expires_at,alert.categorie),
          // Ne conserver aucun endpoint, clé, corps ou URL fournisseur dans les logs.
          logger:{debug:(_message:string,data?:Record<string,unknown>)=>{
            if(typeof data?.status==="number")providerStatus=data.status;
            console.info(JSON.stringify({
            event:"push-provider-response",subscription_id:sub.id,alert_id:alert.id,
            category:alert.categorie,status:data?.status,ttl:pushOptions.ttl,
            permission:sub.client_info?.permission||"unknown",audience:sub.audience,
            account_active:member||activeExteriorAccounts.has(sub.user_id),
          }));}}};
        // Un identifiant aléatoire distinct par appareil et par tentative permet
        // de mesurer la réception réelle sans divulguer l'abonnement Push.
        const {data:receipt,error:receiptError}=await sb.from("ei_push_receipts")
          .insert({subscription_id:sub.id,alert_id:alert.id,category:alert.categorie,retry_safe:mobileWithDedupe(sub)})
          .select("id").single();
        if(receiptError)throw receiptError;
        const measuredMessage={...message,tag:targetedPartant?String(alert.payload.diagnostic_tag||alert.id):resultTag,
          expires_at:alert.expires_at,retry:displayRetry||providerRetry||!!prev,...(actualResult?{result_date:alert.payload.date,race_departure:alert.payload.race_departure}:{}),...(receipt?.id?{receipt_id:receipt.id}:{})};
        // Contrôle final juste avant l'appel au fournisseur Push. Libérer la réservation
        // si l'heure de silence a commencé pendant les opérations en base.
        if(isSilentPeriodParis() || transportTTL(alert.expires_at,alert.categorie)<1){
          if(receipt?.id){
            const {error:receiptDeleteError}=await sb.from("ei_push_receipts").delete().eq("id",receipt.id);
            if(receiptDeleteError)throw receiptDeleteError;
          }
          const release=providerRetry||firstResult ? sb.from("ei_push_deliveries").update({state:"failed",provider_status:null,retry_after:null,updated_at:iso(Date.now())}) : prev ? sb.from("ei_push_deliveries").update({state:prev.state,attempts:prev.attempts,updated_at:prev.updated_at}) : sb.from("ei_push_deliveries").delete();
          const {error:releaseError}=await release.eq("alert_id",alert.id).eq("subscription_id",sub.id).eq("state","sending");
          if(releaseError)throw releaseError;
          counts.attempts--;
          return {...counts,quietHours:true};
        }
        // Recalcul après les accès base: aucune durée résiduelle ne franchit 22h30.
        pushOptions.ttl=transportTTL(alert.expires_at,alert.categorie);
        transportStarted=true;
        const delivered=await sendPushNotification(
          {endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth_secret}},
          measuredMessage,vapid,pushOptions
        );
        providerAccepted=delivered;
        if(receipt?.id && delivered){
          const {error:trackError}=await sb.from("ei_push_receipts")
            .update({accepted_at:new Date().toISOString()}).eq("id",receipt.id);
          if(trackError)console.warn("Accusé Push accepté non daté",trackError.code);
        }
        if(!delivered){
          // La bibliothèque renvoie false uniquement pour HTTP 404/410.
          // Ne pas effacer l'identité des accusés via ON DELETE SET NULL.
          const {error:goneError}=await sb.from("ei_push_subscriptions")
            .update({last_error:"push-endpoint-gone"}).eq("id",sub.id);
          if(goneError)throw goneError;
          console.info(JSON.stringify({event:"push-subscription-inactive",subscription_id:sub.id,reason:"provider-404-or-410"}));
        }else counts.sent++;
        const {error:deliveryError}=await sb.from("ei_push_deliveries").update({state:delivered?"sent":"gone",updated_at:iso(Date.now()),provider_status:providerStatus,retry_after:null}).eq("alert_id",alert.id).eq("subscription_id",sub.id);
        if(deliveryError)throw deliveryError;
      }catch(e){
        // Une réponse perdue ne prouve pas un rejet. Garder la réservation
        // incertaine sans renvoi ; un ACK ultérieur la clôturera normalement.
        const accepted=providerAccepted||(providerStatus!==null&&providerStatus>=200&&providerStatus<300);
        const gone=providerStatus===404||providerStatus===410;
        const uncertain=transportStarted&&(providerStatus===null||providerStatus>=500)&&!accepted;
        const state=accepted?"sent":gone?"gone":uncertain?"sending":"failed";
        const reason=accepted?"post-acceptance-write-failed":gone?"push-endpoint-gone":uncertain?"push-outcome-unknown":"push-rejected-or-not-started";
        console.error(JSON.stringify({event:"push-delivery-error",subscription_id:sub.id,alert_id:alert.id,status:providerStatus,state,reason}));
        const retryAfter=state==="failed"&&providerStatus===429?iso(Date.now()+10*60000):null;
        const {error:stateError}=await sb.from("ei_push_deliveries").update({state,updated_at:iso(Date.now()),provider_status:providerStatus,retry_after:retryAfter}).eq("alert_id",alert.id).eq("subscription_id",sub.id);
        if(stateError)throw stateError;
        if(!accepted)await sb.from("ei_push_subscriptions").update({last_error:reason}).eq("id",sub.id);
      }
    }
  }
  return counts;
}
// Vérification du secret de pg_cron, conservé chiffré dans Supabase Vault.
// Seule son empreinte SHA-256 est conservée dans le code (secret aléatoire 256 bits).
// En cas de rotation du secret Vault, actualiser son empreinte avant de relancer le cron.
const JOB_SECRET_HASH = "b8f2b6f0fb720da44ff95398f5feeef97cc56bfb4b5b29474c2b202a802845cc";
async function authorizedCron(req: Request): Promise<boolean> {
  if(req.method!=="POST")return false;
  const token = req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if(!token)return false;
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
  let mismatch=0;
  for(let i=0;i<digest.length;i++)mismatch|=digest[i]^parseInt(JOB_SECRET_HASH.slice(2*i,2*i+2),16);
  return mismatch===0;
}
Deno.serve(async req=>{
  if(!(await authorizedCron(req)))
    return Response.json({error:"Non autorisé"},{status:401});
  const body=await req.json().catch(()=>({}));
  if(body?.watchdog_probe===true)return Response.json({ok:true,atomic_race:true,provider_retry:true,transport_calls:0});
  const id=crypto.randomUUID(), started=iso(Date.now());
  async function record(state:string,counts:Record<string,unknown>){
    const {data,error}=await sb.rpc("ei_record_push_cycle",{
      p_cycle:id,p_started:started,p_finished:iso(Date.now()),p_status:state,p_counts:counts,
    });
    if(error)throw error;
    return data;
  }
  try{
    const out=await run();
    const status=out.errors.length||"deferredBudget" in out?"partial":"success";
    const proof=await record(status,out);
    return Response.json({ok:true,cycle_id:id,status:proof?.status??status,...out});
  }catch(e){
    console.error("Push dispatch error",e);
    await record("failure",{errors:["cycle_interrompu"]}).catch(()=>{});
    return Response.json({error:"Traitement impossible",cycle_id:id,status:"failure"},{status:500});
  }
});
