/* Audience interne : compteurs agrégés sans identité ; visiteurs/visites distincts sur accord. */
(async function(){
"use strict";
if(window.self!==window.top||window.__eiAudienceLoaded)return;
window.__eiAudienceLoaded=true;
const script=document.currentScript;if(!script)return;
const base=new URL('./',script.src),site=new URL('../',base);
const path=location.pathname.replace(/index\.html$/,'');
const relative=path.startsWith(base.pathname)?path.slice(base.pathname.length):null;
const publicPath=path.startsWith(site.pathname)?path.slice(site.pathname.length):'';
let section=null;
if(relative!==null){
 if(!relative&&new URLSearchParams(location.search).get('espace')!=='associes')section='accueil';
 else if(relative==='bd/')section='bd';
 else if(relative==='actualites/')section='actualites';
 else if(relative==='notre-histoire/')section='histoire';
 else if(['contact/','devenir-associe/'].includes(relative))section='contact';
}else if(publicPath.startsWith('calendrier/'))section='avent';
else if(publicPath.startsWith('chevaux/'))section='chevaux';
else if(publicPath.startsWith('engagements/'))section='partants';
else if(publicPath.startsWith('palmares/'))section='podiums';
if(!section||new URLSearchParams(location.search).has('preview'))return;
const endpoint='https://yeecwaaizmvrhwobukfa.supabase.co/rest/v1/rpc/ei_audience_record';
const key='sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3';
const pref='ei-audience-choice-v1',identity='ei-audience-id-v1',session='ei-audience-visit-v1';
const read=k=>{try{return JSON.parse(localStorage.getItem(k))}catch{return null}};
const save=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch{return false}};
const erase=k=>{try{localStorage.removeItem(k)}catch{}};
let connected=false;
try{
 const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
 const db=createClient('https://yeecwaaizmvrhwobukfa.supabase.co',key);
 const {data}=await db.auth.getSession();connected=!!data?.session?.user;
}catch{}
function identifiers(){
 if(read(pref)!=='yes'||!crypto.randomUUID)return {};
 const now=Date.now();let id=read(identity),visit=read(session);
 if(!id?.id||now-id.created>=90*86400000){id={id:crypto.randomUUID(),created:now};erase(session);visit=null;if(!save(identity,id))return {}}
 if(!visit?.id||now-visit.last>=30*60000)visit={id:crypto.randomUUID(),last:now};
 visit.last=now;if(!save(session,visit))return {};
 return {p_visiteur:id.id,p_visite:visit.id};
}
async function record(view){
 if(read(pref)==='no')return;
 const ids=identifiers();if(!view&&!ids.p_visiteur)return;
 try{await fetch(endpoint,{method:'POST',headers:{apikey:key,'Content-Type':'application/json'},body:JSON.stringify({p_rubrique:section,p_connecte:connected,p_vue:view,...ids}),keepalive:true,referrerPolicy:'no-referrer',credentials:'omit'});}catch{}
}
let sent=false;
function onVisible(){if(!sent&&!document.hidden){sent=true;record(true)}}
document.addEventListener('visibilitychange',onVisible);onVisible();
const mount=()=>{
 if(document.getElementById('ei-audience-preferences'))return;
 const details=document.createElement('details');details.id='ei-audience-preferences';details.style.cssText='max-width:680px;margin:12px auto 110px;padding:8px 14px;font:13px/1.5 Arial,sans-serif;color:inherit;position:relative;text-align:center';
 const summary=document.createElement('summary');summary.textContent='Confidentialité · fréquentation';summary.style.cursor='pointer';details.append(summary);
 const message=document.createElement('p');message.textContent='Nous comptons les pages publiques consultées, par rubrique, sans nom, compte, ni adresse IP dans nos statistiques. Avec votre accord, un identifiant aléatoire sur cet appareil (90 jours maximum) permet aussi d’estimer les visiteurs et visites distincts. Aucune publicité ni suivi intersite. Refuser désactive la mesure sur cet appareil. Vous pouvez modifier votre choix ici.';details.append(message);
 const status=document.createElement('p');status.setAttribute('role','status');details.append(status);
 const actions=document.createElement('div');actions.style.cssText='display:flex;justify-content:center;gap:8px;flex-wrap:wrap';
 function draw(){const c=read(pref);status.textContent=c==='yes'?'Mesure des visiteurs autorisée.':c==='no'?'Mesure désactivée.':'Seules les pages vues sont comptées sans identifiant.';}
 for(const [label,value] of [['Autoriser','yes'],['Refuser','no']]){
 const b=document.createElement('button');b.type='button';b.textContent=label;b.style.cssText='background:#fff;color:#25211e;border:1px solid #9a806a;border-radius:8px;padding:8px 16px;cursor:pointer;font:inherit';
 b.onclick=()=>{if(!save(pref,value)){status.textContent='Choix non enregistré sur cet appareil.';return;}if(value==='no'){erase(identity);erase(session)}else if(sent)record(false);else onVisible();draw();details.open=false;};actions.append(b);}
 details.append(actions);draw();details.open=read(pref)===null;
 const main=document.querySelector('main')||document.body;main.append(details);
};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
