import {venueKey as venue} from "../_shared/hippodromes.ts";
import {courseDiscipline,courseNumber,courseTitle} from "../_shared/course-identity.ts";
// Secondary public result source. No account, predictions or generated analysis
// is read. Only a completed SportsEvent and its explicit official result table.
const normal=(v:unknown)=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const text=(v:string)=>v.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<[^>]*>/g,' ')
 .replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&#0?39;|&apos;/gi,"'").replace(/&quot;/gi,'"').replace(/\s+/g,' ').replace(/[☆★]/g,'').trim();

const cell=(row:string,cls:string)=>{
 const re=new RegExp('<(?:td|div)\\b[^>]*class=["\\\'][^"\\\']*\\b'+cls+'\\b[^"\\\']*["\\\'][^>]*>([\\s\\S]*?)</(?:td|div)>','i');
 return text(row.match(re)?.[1]||'');
};
function matchingTitle(actual:unknown,event:Record<string,any>){
 const [title,group]=courseTitle(actual),[expected,expectedGroup]=courseTitle(event.prix);
 return !!title&&title===expected&&(group===expectedGroup||
   (courseNumber(event)!==null&&(!group||!expectedGroup)));
}
export function orneCourseCandidates(html:string,event:Record<string,any>):string[]{
 if(typeof html!=='string'||html.length>1500000||!normal(event.prix)||!normal(event.hippodrome))return [];
 const number=courseNumber(event),found=new Set<string>();
 for(const section of html.split(/<div\s+class=["']hippo["']\s*>/i).slice(1)){
  const place=cell(section,'hippo-name');if(venue(place)!==venue(event.hippodrome))continue;
  const table=section.match(/<table\b[^>]*class=["']ct["'][^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if(!table)continue;
  for(const row of table.match(/<tr\b[\s\S]*?<\/tr>/gi)||[]){
   const id=row.match(/course\.php\?id=(\d+)/)?.[1];
   if(!id||!matchingTitle(cell(row,'lib-name'),event))continue;
   if(number&&Number(cell(row,'td-num'))!==number)continue;
   found.add('https://www.ornecourses.com/course.php?id='+id);
  }
 }
 return [...found];
}
export function ornePublishedPerformance(html:string,url:string,event:Record<string,any>,horseName:string,now=Date.now()):Record<string,any>|null{
 if(typeof html!=='string'||html.length>1500000||!/^https:\/\/www\.ornecourses\.com\/course\.php\?id=\d+$/.test(url))return null;
 const jsons=[...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
 const events=[];
 for(const match of jsons){try{const d=JSON.parse(match[1]);if(d?.['@type']==='SportsEvent')events.push(d);}catch{}}
 if(events.length!==1)return null;
 const d=events[0],start=Date.parse(d.startDate);
 if(d.eventStatus!=='https://schema.org/EventCompleted'||!Number.isFinite(start)||start>now
  ||String(d.startDate).slice(0,10)!==event.date||venue(d.location?.name)!==venue(event.hippodrome)
  ||!matchingTitle(d.name,event)||d.url!==url)return null;
 // A forecast, photo-finish drawing or generated commentary is never a result.
 const official=html.match(/<h2\b[^>]*>\s*R[ée]sultats officiels[\s\S]*?<\/h2>[\s\S]*?<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
 if(!official)return null;
 const headers=[...official.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(m=>normal(text(m[1])));
 if(headers[0]!=='PL'||headers[1]!=='N'||headers[2]!=='CHEVAL')return null;
 const trot=['ATTELE','MONTE','TROT'].includes(courseDiscipline(event.type||event.discipline));
 const incidents:Record<string,string>={T:'T',TOMBE:'T',TOMBEE:'T',ARRETE:'A',ARRETEE:'A',
   ...(trot?{DAI:'DAI',DA:'DAI',DISQUALIFIE:'DAI',DISQUALIFIEE:'DAI'}:{})};
 const rows:Record<string,any>[]=[],seen=new Set<number>();let own:Record<string,any>|null=null;
 for(const row of official.match(/<tr\b[\s\S]*?<\/tr>/gi)||[]){
  const values=[...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>text(m[1]));
  if(!values.length)continue;
  const bib=Number(values[1]),name=values[2];
  if(!Number.isSafeInteger(bib)||bib<1||bib>99||seen.has(bib)||!name||name.length>120)return null;
  seen.add(bib);
  const rank=/^\d{1,2}$/.test(values[0])?Number(values[0]):null;
  if(rank!==null&&(rank<1||rank>99))return null;
  const parsed={rang:rank,incident:incidents[normal(values[0])],numero:bib,cheval:name,
    driver:values[3]||undefined,entraineur:values[4]||undefined};
  if(bib===Number(event.numero)&&normal(name)===normal(horseName))own=parsed;
  if(rank!==null)rows.push(parsed);
 }
 // "Arr", an absent runner or an unranked row does not prove a DAI, T or NP.
 if(!own||(own.rang===null&&!own.incident)||rows.length<3)return null;
 if(rows.some(r=>r.rang>seen.size))return null;
 const expected=Array.isArray(event.partants)?event.partants.filter((p:any)=>p?.non_partant!==true).length:0;
 if(expected&&seen.size<expected)return null;
 const out:Record<string,any>={date:event.date,hippodrome:event.hippodrome,prix:event.prix,course:event.course,
  numero:own.numero,rang:own.incident||(own.rang>9?'0':String(own.rang)),
  ...(own.rang!==null?{classement_reel:own.rang}:{}),
  officiel:true,statut:'officiel',source_url:url,source_description:'OrneCourses — tableau des résultats officiels',
  arrivee:rows.map(r=>({rang:r.rang,numero:r.numero,cheval:r.cheval,...(r.driver?{driver:r.driver}:{})}))};
 for(const key of ['driver','jockey','entraineur','type','distance','surface','ferrure'])if(event[key]!=null)out[key]=event[key];
 if(!out.driver&&!out.jockey&&own.driver)out.driver=own.driver;
 if(!out.entraineur&&own.entraineur)out.entraineur=own.entraineur;
 return out;
}
