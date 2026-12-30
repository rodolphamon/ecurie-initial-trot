(function(){
'use strict';
const bounded=(work,ms=5000)=>{let timer;return Promise.race([Promise.resolve(work),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Délai de chargement dépassé')),ms)})]).finally(()=>clearTimeout(timer));};
const pageFetch=(url,options={})=>fetch(url,{...options,signal:options.signal||AbortSignal.timeout(6000)});
const $=sel=>document.querySelector(sel),formatEuro=new Intl.NumberFormat('fr-FR'),base=['fiche','resultats'].includes(document.body.dataset.page)?'../':'./';
const esc=v=>String(v===undefined||v===null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const absoluteUrl=u=>{try{let v=new URL(u);return v.protocol==='https:'?v.href:''}catch{return ''}};
const dateFR=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return s||'';let [y,m,d]=s.split('-');return d+'/'+m+'/'+y};
const money=n=>Number.isFinite(n)?formatEuro.format(n)+' €':'—';
const newerContribution=(verified,updated)=>!Date.parse(verified)||Date.parse(updated)>=Date.parse(verified);
const formatValue=n=>Number.isFinite(n)?String(n).replace('.',','):'—';
const currentParis=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).replace(' ','T');
// En courses françaises, l'âge hippique avance le 1er janvier, sans attendre la date anniversaire.
const horseAge=p=>{const born=Number(p.birth_year),now=Number(currentParis().slice(0,4));return Number.isInteger(born)&&born>=1990&&born<=now?now-born:null};
// Affichage du classement : chiffres 1 à 9, puis 0 au-delà ; codes hippiques conservés.
const displayRank=v=>{const raw=String(v||'').trim(),clean=normalizeSearch(raw),m=raw.match(/^(\d+)\s*(?:er|re|e|eme|ème)?$/i);if(m)return Number(m[1])>9?'0':String(Number(m[1]));if(/^(?:np|non partante?)$/.test(clean))return 'NP';if(/^(?:nc|non placee?|non classee?)$/.test(clean))return '0';if(/^(?:da|dai|disqualifiee?)$/.test(clean))return 'DAI';if(/^(?:arr|arretee?)$/.test(clean))return 'ARR';if(/^(?:t|tombee?)$/.test(clean))return 'T';return raw;};
const horseSex=p=>['F','H','M'].includes(p.sex)?p.sex:null;
// Statuts des engagements : toujours afficher le statut enregistré, sans l'inférer.
function engagementStatus(entry,sex){
  const raw=normalizeSearch(entry?.statut||entry?.status||'').replace(/\s+/g,'');
  const kind=({engage:'engage',engagee:'engage',declare:'declare',declaree:'declare',partant:'partant',partante:'partant',forfait:'forfait',annule:'annule',annulee:'annule'})[raw];
  if(!kind)return null;
  const feminine=sex==='F';
  const label=kind==='annule'?'Course annulée':kind==='forfait'?'Forfait':kind==='engage'?(feminine?'Engagée':'Engagé'):kind==='declare'?(feminine?'Déclarée':'Déclaré'):(feminine?'Partante':'Partant');
  return {kind,label};
}
const sexNames={F:'Femelle',H:'Hongre',M:'Mâle'};
// ORYA : casaque de Nathalie à l'affichage, dérogation France Galop demandée. La classification sportive reste Galop.
const silkName=p=>p.id==='orya'&&p.casaque==='galop'?'casaque-orange.svg':p.casaque==='galop'?'casaque-galop.svg':p.casaque==='orange'?'casaque-orange.svg':'casaque-blanche.svg';
const silk=p=>base+'../assets/'+silkName(p);
function photoMarkup(p,style){let img=p.photoUrl||base+'photos/'+p.id+'.jpg?v='+encodeURIComponent(p.photoVersion||'1');return '<div class="'+(style==='hero'?'hero-photo':'horse-card-photo')+'">'+(style==='card'?'<span class="kind">'+esc(p.discipline)+'</span>':'')+'<img class="photo" src="'+img+'" alt="Photo de '+esc(p.name)+'" loading="lazy" onerror="this.hidden=true;this.nextElementSibling.hidden=false;this.parentNode.classList.add(\'no-photo\')" /><img class="silk" hidden src="'+silk(p)+'" alt="Casaque de l’Écurie Initial"/>'+(style==='hero'?'<span class="placeholder-tag" hidden>Photographie à venir</span>':'')+'</div>'}

// Une copie GitHub encore en cache ne doit pas effacer les montes déjà vérifiées.
function mergeArrivalDetails(previous,incoming){
  if(!previous||previous.officiel!==true||incoming.officiel===false
    ||!sameStoredStart(previous,incoming)
    ||displayRank(previous.rang)!==displayRank(incoming.rang)
    ||!Array.isArray(previous.arrivee))return incoming;
  const key=row=>JSON.stringify([row.rang,row.numero,normalizeSearch(row.cheval)]);
  const known=new Map(previous.arrivee.map(row=>[key(row),row]));
  return {...previous,...incoming,arrivee:Array.isArray(incoming.arrivee)&&incoming.arrivee.length
    ?incoming.arrivee.map(row=>({...known.get(key(row)),...row})):previous.arrivee};
}

function sameStoredStart(a,b){
  const venue=v=>{
    const key=normalizeSearch(v).replace(/[^a-z0-9]/g,'');
    if(['cagnes','cagnesmer','cagnessurmer'].includes(key))return 'cagnessurmer';
    if(['bordeaux','bordeauxlebouscat','bordeauxbouscat','lebouscat'].includes(key))return 'bordeaux';
    return ({parislongchamp:'longchamp',parisvincennes:'vincennes',deauvilleclairefontaine:'clairefontaine',
      royanatlantique:'royanlapalmyre',toulouse:'lacepiere',toulouselacepiere:'lacepiere'})[key]||key;
  };
  const number=r=>Number(String(r.course||'').match(/^(?:R\d+)?C(\d+)$/i)?.[1]||r.numero_course);
  const x=number(a),y=number(b);
  return a.date===b.date&&!!venue(a.hippodrome)&&venue(a.hippodrome)===venue(b.hippodrome)
    &&(!x||!y||x===y)&&(!a.numero||!b.numero||Number(a.numero)===Number(b.numero));
}

// Résultats officiels déjà enregistrés par le moteur push, sans attendre GitHub Pages.
async function freshPerformances(editor){
  const merged={...(editor.performances||{})};
  const directJob=fetch('https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/public-race-results',{cache:'no-store',signal:AbortSignal.timeout(4500)}).then(response=>({response}),error=>({error}));
  try{
    const response=await fetch('https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/chevaux/data/editorial.json?v='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(4500)});
    if(response.ok){
      const data=await response.json();
      if(data.engagements && typeof data.engagements==='object' && !Array.isArray(data.engagements)){
        editor.engagements=data.engagements;
      }
      for(const [slug,rows] of Object.entries(data.performances||{})){
        if(!Array.isArray(rows))continue;
        const previous=merged[slug]||[];
        merged[slug]=rows.map(row=>mergeArrivalDetails(previous.find(p=>sameStoredStart(p,row)),row));
        for(const row of previous)if(!merged[slug].some(p=>sameStoredStart(p,row)))merged[slug].push(row);
      }
    }
  }catch(e){console.info('Source GitHub directe indisponible',e)}
  try{
    const item=await directJob;if(item.error)throw item.error;const response=item.response;
    if(!response.ok)throw Error('Résultats directs indisponibles');
    const data=await response.json();
    for(const [slug,rows] of Object.entries(data.performances||{})){
      if(!Array.isArray(rows))continue;
      const list=[...(merged[slug]||[])];
      for(const row of rows){
        const index=list.findIndex(p=>sameStoredStart(p,row));
        if(index<0)list.push(row);
        else if(list[index].officiel!==true&&list[index].statut!=='officiel')list[index]={...list[index],...row};
        else list[index]=mergeArrivalDetails(row,list[index]);
      }
      merged[slug]=list.sort((a,b)=>b.date.localeCompare(a.date));
    }
  }catch(e){console.info('Résultats directs indisponibles, historique conservé',e)}
  return merged;
}
async function loadCourseFields(){
  const local=base+'data/partants-courses.json';
  const remote='https://raw.githubusercontent.com/rodolphamon/ecurie-initial-trot/main/docs/chevaux/data/partants-courses.json';
  for(const url of [remote,local]){
    try{
      const response=await fetch(url+'?v='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(4500)});
      if(response.ok){const data=await response.json();if(Array.isArray(data.courses))return data.courses;}
    }catch(error){console.info('Liste des partants temporairement indisponible',error);}
  }
  return [];
}
function loadCourseFieldAssets(){
  if(window.EICourseField)return Promise.resolve();
  const css=document.createElement('link');
  css.rel='stylesheet';css.href=base+'assets/course-field.css?v=20261211partants5';document.head.appendChild(css);
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=base+'assets/course-field.js?v=20261213courses';
    script.onload=resolve;script.onerror=reject;document.head.appendChild(script);
  });
}
async function pageJSON(path){
  const controller=new AbortController();
  try{
    return await bounded((async()=>{
      const response=await fetch(path,{cache:'no-cache',signal:controller.signal});
      if(!response.ok)throw Error('Impossible de charger '+path);
      return response.json();
    })(),6000);
  }finally{controller.abort();}
}

async function liveHorseData(){
  const controller=new AbortController();
  const mergeUrl=new URL(base+'assets/engagements-merge.js?v=20261230dedup1',document.baseURI).href;
  const mergeJob=bounded(import(mergeUrl),3000).then(module=>module.mergeEngagements).catch(error=>{
    console.warn('Fusion des engagements différée',error);
    return null;
  });
  try{
    const {createClient}=await bounded(import('/application/supabase-client.js'),3500);
    const client=createClient('https://yeecwaaizmvrhwobukfa.supabase.co','sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3');
    const tables=await Promise.all([
      client.from('ei_contributions_engagements').select('cheval_slug,engagements'),
      client.from('ei_contributions_gains').select('cheval_slug,gains,updated_at'),
      client.from('ei_contributions_valeurs').select('cheval_slug,discipline_valeur,valeur'),
      client.from('ei_contributions_records').select('cheval_slug,chrono,updated_at'),
      client.from('ei_statuts_chevaux').select('cheval_slug,au_repos'),
      client.from('ei_effectif_gestion').select('cheval_slug,nom,discipline,casaque,entraineur,lien_officiel,nouveau,actif,date_sortie,annee_naissance,sexe,pere,mere,pere_de_mere'),
      client.from('ei_photos_chevaux').select('cheval_slug,photo_url')
    ].map(async query=>{
      try{
        const result=await bounded(query.abortSignal(controller.signal),4000);
        if(result.error)throw result.error;
        return result;
      }catch(error){
        console.warn('Contribution en direct différée',error);
        return {data:null};
      }
    }));
    return {tables,mergeEngagements:await mergeJob};
  }catch(error){
    console.warn('Contributions en direct indisponibles',error);
    return null;
  }finally{controller.abort();}
}

async function load(onPublished){
  const paths=[base+'data/chevaux.json',base+'data/editorial.json',base+'../data/effectif-trot.json',base+'../data/effectif-galop.json'];
  const [all,editor,trot,galopData]=await Promise.all(paths.map(pageJSON));
  editor.engagements=editor.engagements||{};
  editor.performances=editor.performances||{};
  const gallop=new Map((galopData.horses||[]).map(h=>{
    if(/obstacle/i.test(h.discipline||'')){
      return [h.id,{...h,value_historique_non_ventilee:h.value??null,value_plat:h.value_plat??null,value_obstacle:h.value_obstacle??null}];
    }
    return [h.id,h];
  }));
  const replayIndex=Object.create(null);

  const snapshot=(beforeEntry={},liveRoster=false)=>({
    beforeEntry,
    profiles:all.horses.map(p=>({...p,...(gallop.get(p.id)||{}),trainer:p.trainer,
      sex:p.sex||gallop.get(p.id)?.sex||null,active:p.active,newHorse:p.newHorse,dateSortie:p.dateSortie})),
    editor:{...editor},trot:trot.horses||{},gallop,replayIndex,liveRoster,
    updates:{trot:trot.updated_at,galop:galopData.updated_at}
  });
  if(onPublished)onPublished(snapshot());

  const forHorse=document.body.dataset.page==='fiche';
  const remoteEditor={...editor};
  const freshJob=bounded(freshPerformances(remoteEditor),5000)
    .then(performances=>({performances,engagements:remoteEditor.engagements}))
    .catch(()=>({performances:editor.performances,engagements:editor.engagements}));
  // Les compléments se chargent en parallèle après le premier affichage.
  const [fresh,live,replays,qualifications,beforeEntry,courseFields]=await Promise.all([
    freshJob,
    liveHorseData(),
    pageJSON(base+'../palmares/replays.json').catch(()=>({})),
    pageJSON(base+'data/qualifications.json').catch(()=>({})),
    forHorse?pageJSON(base+'data/avant-arrivee.json').catch(()=>({})):Promise.resolve({}),
    forHorse?bounded(loadCourseFields(),5000).catch(()=>[]):Promise.resolve([]),
    forHorse?bounded(loadCourseFieldAssets(),3000).catch(error=>console.warn('Affichage de la liste des partants indisponible',error)):Promise.resolve()
  ]);
  editor.performances=fresh.performances;
  editor.engagements={...(fresh.engagements||{})};
  editor.courseFields=courseFields;
  editor.qualifications={...(editor.qualifications||{}),...(qualifications.qualifications||{})};
  if(live){
    const {tables:[en,ga,va,re,st,ef,ph],mergeEngagements}=live;
    try{
      const valid=new Set((all.horses||[]).map(h=>h.id));
      const restStatuses=Object.fromEntries((st.data||[]).filter(row=>valid.has(row.cheval_slug)).map(row=>[row.cheval_slug,row.au_repos]));
      for(const p of all.horses||[])if(Object.hasOwn(restStatuses,p.id)){p.status=restStatuses[p.id]?'au repos':'';if(gallop.has(p.id))gallop.set(p.id,{...gallop.get(p.id),status:p.status});}
      // Changements d'effectif : la base historique conserve les chevaux vendus.
      // Les achats récents sont des profils dynamiques, et les entraîneurs sont actualisés ici.
      const known=new Map((all.horses||[]).map(h=>[h.id,h]));
      for(const row of ef.data||[]){
        const old=known.get(row.cheval_slug);
        const update={
          id:row.cheval_slug,name:row.nom,discipline:row.discipline,
          trainer:row.entraineur,casaque:row.casaque,
          horseLink:row.lien_officiel||old?.horseLink||null,
          active:row.actif, newHorse:!old||old.newHorse||row.nouveau,dateSortie:row.date_sortie,
          birth_year:row.annee_naissance??old?.birth_year??null,
          sex:row.sexe||old?.sex||gallop.get(row.cheval_slug)?.sex||null,
          origines:(row.pere||row.mere||row.pere_de_mere||old?.origines)?{
            pere:row.pere??old?.origines?.pere??'',mere:row.mere??old?.origines?.mere??'',
            pere_de_mere:row.pere_de_mere??old?.origines?.pere_de_mere??''}:null
        };
        const current={...old,...update};
        known.set(row.cheval_slug,current);
        valid.add(row.cheval_slug);
        if(row.casaque==='galop'){
          const previous=gallop.get(row.cheval_slug)||{};
          gallop.set(row.cheval_slug,{...previous,trainer:row.entraineur,discipline:row.discipline,birth_year:current.birth_year,origines:current.origines});
        }else if(!trot.horses?.[row.cheval_slug]){
          trot.horses=trot.horses||{};
          trot.horses[row.cheval_slug]={};
        }
      }
      for(const row of ga.data||[]){
        if(!valid.has(row.cheval_slug)||row.gains==null||!Number.isSafeInteger(Number(row.gains))||Number(row.gains)<0)continue;
        const h=gallop.get(row.cheval_slug)||trot.horses?.[row.cheval_slug];
        if(h&&newerContribution(h.gains_verified_at,row.updated_at)){
          h.gains=Number(row.gains);
          h.gains_verified_at=row.updated_at||h.gains_verified_at;
        }
      }
      for(const row of va.data||[]){
        const n=Number(row.valeur);
        if(!valid.has(row.cheval_slug)||!gallop.has(row.cheval_slug)||!Number.isFinite(n))continue;
        const h=gallop.get(row.cheval_slug);
        if(/obstacle/i.test(h.discipline||'')){
          if(row.discipline_valeur==='plat')gallop.set(row.cheval_slug,{...h,value_plat:n,value_historique_non_ventilee:null});
          if(row.discipline_valeur==='obstacle')gallop.set(row.cheval_slug,{...h,value_obstacle:n,value_historique_non_ventilee:null});
        }else if(row.discipline_valeur==='plat'){
          gallop.set(row.cheval_slug,{...h,value:n});
        }
      }
      if(mergeEngagements){
        for(const row of en.data||[])if(valid.has(row.cheval_slug)&&Array.isArray(row.engagements))
          editor.engagements[row.cheval_slug]=mergeEngagements(editor.engagements[row.cheval_slug],row.engagements);
      }
      for(const row of ef.data||[])if(!row.actif)editor.engagements[row.cheval_slug]=[];
      for(const row of ph.data||[]){
        const p=known.get(row.cheval_slug);if(p)known.set(row.cheval_slug,{...p,photoUrl:row.photo_url});
      }
      all.horses=[...known.values()];
      for(const row of re.data||[]){
        if(!valid.has(row.cheval_slug)||!trot.horses?.[row.cheval_slug]||!/^\d{1,2}'[0-5]\d"\d$/.test(row.chrono||''))continue;
        const h=trot.horses[row.cheval_slug];
        if(newerContribution(h.record_verified_at,row.updated_at))h.record=row.chrono;
      }
    }catch(error){
      console.warn('Certaines contributions en direct sont indisponibles',error);
    }
  }
  for(const replay of replays.replays||[]){
    const url=absoluteUrl(replay.url);
    const sourceLetrot=absoluteUrl(replay.lien_replay_original);
    const resultatLetrot=absoluteUrl(replay.lien_letrot_precedent);
    if(!url||!replay.date||!replay.cheval)continue;
    const direct=/\/video\//i.test(url)&&/dailymotion\.com|youtube\.com/i.test(url);
    const replayLetrot=/letrot\.com\/.*replay-courses\//i.test(sourceLetrot||url);
    const ficheLetrot=/letrot\.com\/courses\/\d{4}-\d\d-\d\d\//i.test(resultatLetrot||'');
    replayIndex[replay.date+'|'+normalizeSearch(replay.cheval)]={
      url:direct?url:replayLetrot?(sourceLetrot||url):ficheLetrot?resultatLetrot:url,
      kind:direct?'video':replayLetrot?'letrot':ficheLetrot?'letrot_result':replay.verification_replay_2026_11_16?.statut==='page_course_avec_rubrique_replay'?'replay_page':/equidia\.fr/i.test(url)?'equidia':'course'
    };
  }
  return snapshot(beforeEntry,Array.isArray(live?.tables[5]?.data));
}
const installedApp = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
if(installedApp) document.documentElement.classList.add('ei-app-installed');
function header(){return '<header class="top"><div class="shell top-inner"><a class="wordmark" href="'+base+'index.html"><img class="wordmark-logo" src="'+base+'assets/embleme-ei.png?v=20261201logo" alt="Écurie Initial" width="46" height="46"><span class="wordmark-copy"><span class="wordmark-title">ÉCURIE <span class="wordmark-initial"><span class="wordmark-initial-i">'+(installedApp?'ı':'I')+'</span>NITIAL</span></span><small>PARTAGEONS NOTRE PASSION DEPUIS 2011</small></span></a>'+(installedApp?'<span class="wordmark-slogan"><span class="wordmark-slogan-line">PARTAGEONS NOTRE PASSION</span><span class="wordmark-slogan-date">DEPUIS 2011</span></span>':'<nav class="top-nav"><a href="'+base+'index.html">Nos chevaux</a><a href="'+base+'entraineurs.html">Nos entraîneurs</a><a href="https://www.ecurie-initial.com/nos-chevaux/trotteurs/" target="_blank" rel="noopener noreferrer">Trot</a><a href="https://www.ecurie-initial.com/nos-chevaux/galopeurs/" target="_blank" rel="noopener noreferrer">Galop</a><a href="https://www.ecurie-initial.com/" target="_blank" rel="noopener noreferrer">Site officiel</a></nav>')+'</div></header>'}
function footer(){return '<footer class="footer"><div class="shell">© Écurie Initial · Des chevaux, des associés, une passion commune.</div></footer>'}
function metric(p,data){
 if(p.casaque!=='galop')return data.record||'—';
 if(/obstacle/i.test(p.discipline||''))return 'Plat '+formatValue(data.value_plat)+' / Obstacle '+formatValue(data.value_obstacle);
 return formatValue(data.value);
}
function currentData(p,s){return p.casaque==='galop'?p:(s.trot[p.id]||{})}

/* Recherche souple : accents, fautes de frappe et lettres inversées.
   Les correspondances exactes restent prioritaires. */
function normalizeSearch(value){
 return String(value||'').toLocaleLowerCase('fr').normalize('NFD')
 .replace(/[\u0300-\u036f]/g,'').replace(/œ/g,'oe').replace(/æ/g,'ae')
 .replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
}
function searchDistance(a,b){
 if(a===b)return 0;
 const n=a.length,m=b.length;
 if(!n)return m;
 if(!m)return n;
 let priorPrior=[],prior=Array.from({length:m+1},(_,j)=>j);
 for(let i=1;i<=n;i++){
  const current=[i];
  for(let j=1;j<=m;j++){
   const substitution=a[i-1]===b[j-1]?0:1;
   let cost=Math.min(prior[j]+1,current[j-1]+1,prior[j-1]+substitution);
   if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])cost=Math.min(cost,priorPrior[j-2]+1);
   current.push(cost);
  }
  priorPrior=prior;prior=current;
 }
 return prior[m];
}
function searchScore(p,query){
 if(!query)return 0;
 const fields=[normalizeSearch(p.name),normalizeSearch(p.trainer)];
 if(fields.some(field=>field.includes(query)))return 0;
 const allowance=query.length>=6?2:query.length>=4?1:0;
 if(!allowance)return Infinity;
 const words=query.split(' ');
 let best=Infinity;
 for(const field of fields){
  const tokens=field.split(' ');
  for(let i=0;i+words.length<=tokens.length;i++){
   const candidate=tokens.slice(i,i+words.length).join(' ');
   if(Math.abs(candidate.length-query.length)>allowance)continue;
   best=Math.min(best,searchDistance(query,candidate));
  }
 }
 return best<=allowance?best:Infinity;
}

/* Sept dernières courses, toutes disciplines confondues. Source unique :
   le même editorial.json que les fiches chevaux et l'application. */
// Compléter le résultat depuis la déclaration de la même course, sans écraser les données validées.
// Resolve abbreviated names only against unambiguous full names in the loaded data.
const verifiedProfessionalNames=Object.freeze({
  "sepasquier": "Sébastien Emmanuel PASQUIER",
  "mchampenois": "Mathis CHAMPENOIS",
  "rmarty": "Romain MARTY",
  "alemaitre": "Aurélien LEMAITRE",
  "clecoeuvre": "Clément LECOEUVRE",
  "cdemuro": "Cristian DEMURO",
  "flagadeuc": "François LAGADEUC",
  "ggelormini": "Gabriele GELORMINI",
  "hlebouc": "Hugo LEBOUC",
  "mgrandin": "Marvin GRANDIN",
  "mguyon": "Maxime GUYON",
  "mvelon": "Marie VELON",
  "tbachelot": "Théo BACHELOT",
  "thbriand": "Théo BRIAND",
  "ylebourgeois": "Yoann LEBOURGEOIS",
  "fchappets": "Fabrice CHAPPET",
  "vsaussaye": "Victor SAUSSAYE",
  "eallard": "Emmanuel ALLARD",
  "aangot": "Alexandre ANGOT",
  "abourgointimbert": "Amaury BOURGOIN-TIMBERT",
  "afouassier": "Adrien FOUASSIER",
  "cescuder": "Christophe ESCUDER",
  "fguyaders": "Florian GUYADER",
  "jboisnards": "Joël BOISNARD",
  "jpcarvalho": "Jean-Pierre CARVALHO",
  "chheslouin": "Charley HESLOUIN",
  "pldesaunette": "Pierre-Louis DESAUNETTE",
  "awiels": "Antoine WIELS",
  "imendizabal": "Ioritz MENDIZABAL",
  "mbarzalona": "Mickaël BARZALONA",
  "rlamy": "Robin LAMY",
  "rmangione": "Rosario MANGIONE",
  "sernault": "Sébastien ERNAULT",
  "nraimbeaux": "Nicolas RAIMBEAUX",
  "mfavriaux": "Malone FAVRIAUX",
  "ebouclet": "Eva BOUCLET",
  "ahonore": "Anthony HONORÉ",
  "aandre": "Antonin ANDRÉ",
  "lplommee": "Léonard PLOMMÉE",
  "tblainville": "Thomas BLAINVILLE",
  "agmaillard": "Arnaud Gilles MAILLARD",
  "thbellet": "Théo BELLET",
  "ppacaud": "Patrice PACAUD",
  "lquesnel": "Louis QUESNEL",
  "louquesnel": "Louis QUESNEL",
  "quesnellou": "Louis QUESNEL"
});
function personFormatter(s){
 const index=new Map();
 const key=v=>normalizeSearch(v).replace(/[^a-z0-9]/g,'');
 const add=v=>{
  const m=String(v||'').trim().match(/^([\p{L}][\p{L}'’-]+)\s+(.+)$/u);
  if(!m||m[2].includes('.'))return;
  const k=key(m[1][0]+m[2]), full=m[1]+' '+m[2].toLocaleUpperCase('fr-FR');
  if(!index.has(k))index.set(k,new Map());
  index.get(k).set(key(full),full);
 };
 for(const p of s.profiles||[])add(p.trainer);
 for(const group of [s.editor.performances,s.editor.engagements])
  for(const rows of Object.values(group||{}))for(const row of rows||[])
   for(const f of ['driver','jockey','monte','entraineur'])add(row[f]);
 return v=>{
  const raw=String(v||'').trim();
  if(!raw)return raw;
  const verified=verifiedProfessionalNames[key(raw)];
  if(verified)return verified;
  const m=raw.match(/^([\p{L}])\.\s*(.+)$/u);
  if(m){const matches=index.get(key(m[1]+m[2]));return matches?.size===1?[...matches.values()][0]:raw;}
  const full=raw.match(/^([\p{L}][\p{L}'’-]+)\s+(.+)$/u);
  return full?full[1]+' '+full[2].toLocaleUpperCase('fr-FR'):raw;
 };
}
function resultDetails(s,slug,row){
  const candidates=(s.editor.engagements?.[slug]||[]).filter(e=>
    e&&e.date===row.date&&normalizeSearch(e.hippodrome)===normalizeSearch(row.hippodrome)
    &&['engage','partant','declare'].includes(String(e.statut||'').toLowerCase())
    &&(!row.course||!e.course||String(row.course).toUpperCase()===String(e.course).toUpperCase())
    &&(!row.numero||!e.numero||Number(row.numero)===Number(e.numero)));
  if(candidates.length!==1)return row;
  const e=candidates[0],out={...row};
  for(const key of ['prix','type','type_course','distance','allocation','entraineur','ferrure','surface'])
    if(!out[key]&&e[key])out[key]=e[key];
  if(['partant','declare'].includes(String(e.statut||'').toLowerCase())&&!out.driver&&!out.jockey){
    if(e.driver)out.driver=e.driver;
    else if(e.jockey)out.jockey=e.jockey;
    else if(e.monte)out.driver=e.monte;
  }
  const code=String(out.course||e.course||'').toUpperCase();
  if(!out.video_url&&out.video_source!=='result_page'&&/^R\d+C\d+$/.test(code)){
    out.course_url=out.course_url||'https://www.equidia.fr/courses/'+out.date+'/'+code.replace('C','/C');
    out.video_url=out.course_url;
    out.video_source='equidia_course';
  }
  return out;
}
// L'heure de départ identifie l'ordre des courses, pas l'ordre du catalogue
// ni l'heure de réception de la notification. RnCm est unique pour une date PMU.
function recentRaceMinutes(s,slug,result){
  const minutes=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)?Number(v.slice(0,2))*60+Number(v.slice(3)):null;
  const code=v=>/^R\d+C\d+$/i.test(String(v||''))?String(v).toUpperCase():'';
  const candidates=(s.editor.engagements?.[slug]||[]).filter(e=>{
    if(!e||e.date!==result.date||e.reunion_annulee||!['partant','declare','resultat','officiel'].includes(String(e.statut||'').toLowerCase()))return false;
    if(e.numero!=null&&result.numero!=null&&Number(e.numero)!==Number(result.numero))return false;
    const a=code(e.course),b=code(result.course);
    if(a&&b)return a===b;
    const place=normalizeSearch(result.hippodrome);
    return !!place&&normalizeSearch(e.hippodrome)===place;
  });
  const verified=candidates.length===1?minutes(candidates[0].heure):null;
  return verified??minutes(result.heure)??-1;
}
function compareRecentResults(s,a,b){
  const date=b.result.date.localeCompare(a.result.date);
  if(date)return date;
  const time=recentRaceMinutes(s,b.p.id,b.result)-recentRaceMinutes(s,a.p.id,a.result);
  if(time)return time;
  // Deux chevaux de la même course : le mieux classé apparaît en premier.
  const course=String(a.result.course||'').toUpperCase();
  if(/^R\d+C\d+$/.test(course)&&course===String(b.result.course||'').toUpperCase()){
    const rank=v=>{const r=displayRank(v);return /^[1-9]$/.test(r)?Number(r):10};
    const diff=rank(a.result.rang)-rank(b.result.rang);
    if(diff)return diff;
  }
  return a.p.name.localeCompare(b.p.name,'fr',{sensitivity:'base'});
}
function latestResults(s,expanded=false){
  const today=currentParis().slice(0,10);
  const performances=[];
  for(const p of s.profiles){
    for(const result of s.editor.performances?.[p.id]||[]){
      if(!result||!/^\d{4}-\d{2}-\d{2}$/.test(result.date||'')||result.date>today)continue;
      const rang=normalizeSearch(result.rang);
      // Les non-partants, annulations et qualifications ne sont pas des courses disputées.
      if(!rang||/^(?:np$|non\s*partant|forfait|annul|report|qualifi)/.test(rang))continue;
      performances.push({p,result:resultDetails(s,p.id,result)});
    }
  }
  performances.sort((a,b)=>compareRecentResults(s,a,b));
  const rows=performances.slice(0,20).map(({p,result})=>{
    const rank=displayRank(result.rang);
    const medal=rank==='1'?' gold':rank==='2'?' silver':rank==='3'?' bronze':'';
    const direct=absoluteUrl(result.video_url);
    const course=absoluteUrl(result.course_url);
    const source=absoluteUrl(result.source_url);
    const indexed=s.replayIndex[result.date+'|'+normalizeSearch(p.name)];
    const autoEquidia=result.video_source==='equidia_course' &&
      /^https:\/\/www\.equidia\.fr\/courses\/\d{4}-\d{2}-\d{2}\/R\d+\/C\d+\/?$/i.test(direct);
    // La page Equidia de la course est disponible immédiatement ;
    // ne pas prétendre que la vidéo elle-même est déjà publiée.
    const video=autoEquidia?direct:
      indexed&&indexed.kind!=='course'?indexed.url:
      direct||'';
    const resultUrl=!video?(course||
      (indexed&&indexed.kind==='course'?indexed.url:'')||
      (/\/(?:course|courses|arrivees|arrivee-rapports|rapports)\//i.test(source)?source:'')):'';
    const link=video
      ?'<a class="recent-action" href="'+esc(video)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc('Page vidéo de '+p.name+' du '+dateFR(result.date)+' ; replay selon disponibilité')+'">▶ Vidéo</a>'
      :resultUrl
        ?'<a class="recent-action recent-action-result" href="'+esc(resultUrl)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc('Résultat de '+p.name+' du '+dateFR(result.date))+'">Résultat</a>'
        :'';
    return '<li class="recent-item">'
      +'<div class="recent-content"><a class="recent-horse'+(p.name.length>=17?' recent-horse-long':'')+'" href="'+base+(p.newHorse?'fiche/?cheval='+encodeURIComponent(p.id):encodeURIComponent(p.id)+'/')+'#performances">'+esc(p.name)+'</a>'
      +'<div class="recent-meta"><time datetime="'+esc(result.date)+'" title="'+esc(dateFR(result.date))+'">'+esc(dateFR(result.date).slice(0,6)+dateFR(result.date).slice(-2))+'</time> · '+esc(result.hippodrome||'Hippodrome non renseigné')+'</div></div>'
      +'<img class="recent-silk" src="'+esc(silk(p))+'" alt="Casaque de '+esc(p.name)+'" width="42" height="50" loading="lazy" decoding="async">'
      +'<div class="recent-side"><span class="recent-rank'+medal+(rank.length>4?' recent-rank-long':'')+'">'+esc(rank)+'</span>'+link+'</div>'
      +'</li>';
  }).join('');
  return '<section class="recent-results" aria-labelledby="recent-results-title">'
    +'<div class="recent-heading"><h2 id="recent-results-title">🏁 Nos derniers résultats</h2>' +(!expanded&&performances.length>5?'<button type="button" id="recent-scroll-next" class="recent-scroll-hint" aria-controls="recent-scroll-list" aria-label="Faire défiler les résultats vers le bas"><span class="recent-scroll-arrow" aria-hidden="true">↓</span><span class="recent-scroll-label">Défiler</span></button>':'')+'</div>'
    +(rows?'<ol id="recent-scroll-list" class="recent-list" aria-label="Les 20 dernières performances, faire défiler pour les suivantes" tabindex="0">'+rows+'</ol>':'<p class="recent-empty">Aucun résultat récent enregistré pour le moment.</p>')
    +'</section>';
}

// Adapter chaque nom à la largeur réelle de sa carte, sans couper de lettres.
function fitCatalogueHorseNames(){
  const cards=document.querySelector('#cards');
  if(!cards)return;
  cards.querySelectorAll('.horse-card-line-main h2').forEach(heading=>{
    const name=heading.querySelector('.horse-card-name');
    const icon=heading.querySelector('.card-emoji');
    if(!name||!icon)return;
    heading.style.fontSize='';
    name.style.transform='';
    name.style.transformOrigin='';
    const styles=getComputedStyle(heading);
    const fontSize=parseFloat(styles.fontSize)||14;
    const gap=parseFloat(styles.columnGap)||0;
    const available=heading.clientWidth-icon.getBoundingClientRect().width-gap-2;
    if(available<=0)return;
    const range=document.createRange();
    range.selectNodeContents(name);
    let textWidth=range.getBoundingClientRect().width;
    if(textWidth<=available)return;
    // Réduire uniquement les noms longs ; les noms courts gardent leur taille.
    const fittedSize=Math.max(9,Math.min(fontSize,Math.floor(fontSize*available/textWidth*10)/10));
    heading.style.fontSize=fittedSize+'px';
    textWidth=range.getBoundingClientRect().width;
    // Cas extrême : conserver la ligne entière même sur un téléphone très étroit.
    if(textWidth>available){
      name.style.transformOrigin='left center';
      name.style.transform='scaleX('+Math.min(1,available/textWidth*0.99).toFixed(3)+')';
    }
  });
}
function resultsPage(s){
  const host=$('#app');
  const embedded=window.self!==window.top;
  host.innerHTML=(embedded?'':header())+
    '<main class="shell results-page">'+
      (embedded?'':'<div class="breadcrumb"><a href="https://www.ecurie-initial.com/">Accueil</a> / Derniers résultats</div>')+
      '<h1>Derniers résultats</h1><p class="results-intro">Les 20 dernières performances de l’Écurie Initial, au trot et au galop.</p>'+
      latestResults(s,true)+'</main>'+(embedded?'':footer());
  if(embedded){
    // Les fiches s’ouvrent en dehors du cadre du site, sans imbriquer les pages.
    host.querySelectorAll('.recent-horse').forEach(a=>{a.target='_blank';a.rel='noopener noreferrer'});
  }
}
function queueCatalogueFit(){requestAnimationFrame(fitCatalogueHorseNames);}
function catalog(s){
  const host=$('#app');
  const heldHorse=$('#filter-horse')?.value;
  const heldTrainer=$('#filter-trainer')?.value;
  const heldResultsScroll=$('#recent-scroll-list')?.scrollTop||0;
  const focusedId=document.activeElement?.id;
  const alphabetical=[...s.profiles].filter(p=>p.active!==false).sort((a,b)=>a.name.localeCompare(b.name,'fr',{sensitivity:'base'}));
  // Une seule option par entraîneur, même si plusieurs chevaux sont entraînés par lui.
  const trainers=[...new Set(alphabetical.map(p=>p.trainer).filter(Boolean))]
    .sort((a,b)=>a.localeCompare(b,'fr',{sensitivity:'base'}));
  const horseOptions='<option value="">Tous les chevaux</option>'+
    alphabetical.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
  const trainerOptions='<option value="">Tous les entraîneurs</option>'+
    trainers.map(name=>'<option value="'+esc(name)+'">'+esc(name)+'</option>').join('');
  host.innerHTML=header()+
    '<main class="shell">'+
      '<div class="breadcrumb"><a href="https://www.ecurie-initial.com/">Accueil</a> / Nos chevaux</div>'+
      latestResults(s)+
      '<h2 id="catalog-horses-title" class="catalog-horses-title">🐎 Nos chevaux</h2>'+
      (s.liveRoster?'':'<p class="catalog-data-status" role="status">Effectif publié</p>')+
      '<div class="filter-strip" role="group" aria-label="Filtrer les chevaux">'+
        '<select id="filter-horse" aria-label="Choisir un cheval">'+horseOptions+'</select>'+
        '<select id="filter-trainer" aria-label="Choisir un entraîneur">'+trainerOptions+'</select>'+
      '</div>'+
      '<div class="grid" id="cards"></div>'+
    '</main>'+footer();
  // L'indicateur avance de trois performances par clic sans augmenter
  // la hauteur du bloc. Le défilement tactile reste actif.
  const recentScroll=$('#recent-scroll-list'),scrollButton=$('#recent-scroll-next');
  if(recentScroll&&scrollButton){
    const arrow=scrollButton.querySelector('.recent-scroll-arrow');
    const label=scrollButton.querySelector('.recent-scroll-label');
    const refreshScrollHint=()=>{
      const atEnd=recentScroll.scrollTop>=recentScroll.scrollHeight-recentScroll.clientHeight-3;
      arrow.textContent=atEnd?'↑':'↓';
      label.textContent=atEnd?'Retour':'Défiler';
      scrollButton.setAttribute('aria-label',atEnd?'Revenir aux premiers résultats':'Faire défiler les résultats par groupes de trois');
    };
    scrollButton.addEventListener('click',()=>{
      const atEnd=recentScroll.scrollTop>=recentScroll.scrollHeight-recentScroll.clientHeight-3;
      if(atEnd)recentScroll.scrollTo({top:0,behavior:'smooth'});
      else {
        const rowHeight=recentScroll.querySelector('.recent-item')?.getBoundingClientRect().height || recentScroll.clientHeight/5;
        recentScroll.scrollBy({top:3*rowHeight,behavior:'smooth'});
      }
    });
    recentScroll.addEventListener('scroll',refreshScrollHint,{passive:true});
    recentScroll.scrollTop=heldResultsScroll;
    refreshScrollHint();
  }
  const horseSelect=$('#filter-horse'),trainerSelect=$('#filter-trainer');
  if(alphabetical.some(horse=>horse.id===heldHorse))horseSelect.value=heldHorse;
  if(trainers.includes(heldTrainer))trainerSelect.value=heldTrainer;
  if(focusedId===horseSelect.id||focusedId===trainerSelect.id)
    document.getElementById(focusedId)?.focus({preventScroll:true});
  function redraw(){
    const selectedHorse=horseSelect.value,selectedTrainer=trainerSelect.value;
    const shown=alphabetical.filter(p=>
      (!selectedHorse||p.id===selectedHorse)&&
      (!selectedTrainer||p.trainer===selectedTrainer));
    $('#cards').innerHTML=shown.map(p=>{
      const d=currentData(p,s);
      const key=p.casaque==='galop'?(/obstacle/i.test(p.discipline||'')?'Valeurs':'Valeur'):'Record';
      const value=metric(p,d);
      return '<a class="horse-card" href="'+(p.newHorse?'fiche/?cheval='+encodeURIComponent(p.id):encodeURIComponent(p.id)+'/')+'" aria-label="'+esc('Voir la fiche de '+p.name)+'">'+photoMarkup(p,'card')+
        '<div class="horse-card-body">'+
          '<div class="horse-card-line horse-card-line-main">'+
            '<h2 title="'+esc(p.name)+'"><span class="card-emoji" aria-hidden="true">🐎</span><span class="horse-card-name">'+esc(p.name)+'</span></h2>'+
          '</div>'+
          '<div class="horse-card-line horse-card-line-secondary">'+
            '<span class="horse-card-trainer" title="'+esc('Entraîneur : '+(p.trainer||'Non renseigné'))+'"><span class="card-emoji" aria-hidden="true">🎩</span><span class="horse-card-trainer-name">'+esc(p.trainer||'—')+'</span></span>'+
            '<span class="horse-card-metric" title="'+esc(key+' : '+value)+'" aria-label="'+esc(key+' : '+value)+'">'+esc(value)+'</span>'+
          '</div>'+
        '</div></a>';
    }).join('')||'<p class="empty">Aucun cheval ne correspond à ces critères.</p>';
    requestAnimationFrame(fitCatalogueHorseNames);
  }
  window.addEventListener('resize',queueCatalogueFit);
  horseSelect.addEventListener('change',redraw);
  trainerSelect.addEventListener('change',redraw);
  redraw();
}
function info(label,value){return '<div class="info-item"><span>'+esc(label)+'</span><strong>'+esc(value||'—')+'</strong></div>'}
function stats(label,value,id=''){return '<div class="summary-card"><span>'+esc(label)+'</span><strong'+(id?' id="'+esc(id)+'"':'')+'>'+esc(value||'—')+'</strong></div>'}
function beforeEntryMarkup(rows){
  if(!Array.isArray(rows)||!rows.length)return '';
  return '<ul class="ei-result-list">'+rows.map(x=>
      '<li class="ei-result-card"><div class="ei-result-top"><span class="ei-result-date">'+esc(dateFR(x.date)+' · '+x.hippodrome)+'</span>'
      +'<span class="ei-result-rank">'+esc(x.rang)+(x.rang===1?'er':'e')+' <small>sur '+esc(x.partants)+' partants</small></span></div>'
      +'<div class="ei-result-race">'+esc(x.prix)+'</div>'
      +'<div class="ei-result-meta">'+esc(formatEuro.format(x.distance)+' m · '+x.surface)+'</div>'
      +'<dl class="ei-result-fields"><div><dt>Monte</dt><dd>'+esc(x.jockey)+'</dd></div><div><dt>Entraîneur</dt><dd>'+esc(x.entraineur)+'</dd></div></dl></li>'
    ).join('')+'</ul>';
}
function horse(s){
  const id=document.body.dataset.horse||new URLSearchParams(location.search).get('cheval');
  const p=s.profiles.find(x=>x.id===id);
  if(!p)throw Error('Ce cheval ne figure pas dans l’effectif.');
  const isGalop=p.casaque==='galop';
  const d=currentData(p,s);
  const isRest=p.status==='au repos';
  const age=horseAge(p),ageLabel=age===null?'':age+' '+(age===1?'an':'ans');
  const sex=horseSex(p),identityLabel=[ageLabel,sex].filter(Boolean).join(' · ');
  const identityTitle=[age!==null?'Âge hippique : '+ageLabel:'',sex?'Sexe : '+sexNames[sex]:''].filter(Boolean).join(' · ');
  if(p.active===false)document.title=p.name+' · Ancien cheval de l’Écurie Initial';
  const value=metric(p,d);
  const valueLabel=isGalop?(/obstacle/i.test(p.discipline||'')?'Valeurs handicap plat / obstacle':'Valeur handicap'):'Record';
  const gains=money(d.gains);
  const prior=beforeEntryMarkup(s.beforeEntry?.[id]);
  const perf=(s.editor.performances[id]||[]).filter(x=>x&&!/^(?:np$|non\s*partant|forfait|annul|report)/.test(normalizeSearch(x.rang))).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5).map(x=>resultDetails(s,id,x));
  // Les forfaits restent visibles jusqu'à J-3, puis disparaissent dès J-2.
  const today=currentParis().slice(0,10);
  const limit=new Date(today+'T00:00:00Z');
  limit.setUTCDate(limit.getUTCDate()+2);
  const twoDaysAhead=limit.toISOString().slice(0,10);
  const eng=(s.editor.engagements[id]||[]).filter(x=>
    x?.date && x.date+'T'+(x.heure||'23:59')>=currentParis()
    && (engagementStatus(x,sex)?.kind!=='forfait'||x.date>twoDaysAhead)
  ).sort((a,b)=>(a.date+(a.heure||'23:59')).localeCompare(b.date+(b.heure||'23:59')));
  const tr=perf.length
    ?'<ul class="ei-result-list">'+perf.map((x,index)=>{
      const replay=s.replayIndex[x.date+'|'+normalizeSearch(p.name)];
      const course=absoluteUrl(x.course_url);
      const direct=absoluteUrl(x.video_url);
      const isNonPartant=/^(?:np$|non\s*partant|forfait)/.test(normalizeSearch(x.rang));
      // La fiche Equidia du résultat automatique est disponible comme destination
      // dès l'officialisation, même quand le replay n'est pas encore publié.
      // Ce lien prime sur les anciens liens de palmarès pour cette performance.
      const autoEquidia=x.video_source==='equidia_course'
        && /^https:\/\/www\.equidia\.fr\/courses\/\d{4}-\d{2}-\d{2}\/R\d+\/C\d+\/?$/i.test(direct)
        ?{url:direct,kind:'equidia_auto'}:null;
      const link=isNonPartant?null:(autoEquidia||replay||(direct?{url:direct,kind:/dailymotion\.com|youtube\.com/i.test(direct)?'video':'course'}:null));
      // Libellé et style identiques pour toutes les courses (vidéo directe ou page
      // où le replay sera publié ultérieurement), sans changer la destination.
      const replayAvailable=Boolean(link||course&&!isNonPartant);
      const video=link
        ?'<a class="ei-video-link" href="'+esc(link.url)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc('Replay de '+p.name+' du '+dateFR(x.date)+' — ouvre la page de course, vidéo selon disponibilité')+'">▶ Replay</a>'
        :course&&!isNonPartant&&x.video_source==='result_page'
          ?'<a class="ei-video-link" href="'+esc(course)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc('Résultat de '+p.name+' du '+dateFR(x.date))+'">Résultat</a>'
        :course&&!isNonPartant
          ?'<a class="ei-video-link" href="'+esc(course)+'" target="_blank" rel="noopener noreferrer" aria-label="'+esc('Replay de '+p.name+' du '+dateFR(x.date)+' — page de course')+'">▶ Replay</a>'
          :'<span class="ei-no-video" aria-label="Aucun lien de course disponible">—</span>';
      const rank=displayRank(x.rang);
      const rankText=/^[1-9]$/.test(rank)?rank+(rank==='1'?(p.sex==='F'?'re':'er'):'e'):rank;
      const starters=/^[1-9]$/.test(rank)&&Number.isInteger(x.partants)&&x.partants>=Number(rank)
        ?' <small>sur '+esc(x.partants)+' partants</small>':'';
      const distance=Number.isFinite(x.distance)?formatEuro.format(x.distance)+' m':x.distance;
      const specs=[x.type,distance,x.type_course,x.surface].filter(Boolean).join(' · ');
      const formatPerson=personFormatter(s);
      const people=[['Monte',formatPerson(x.driver||x.jockey)],['Entraîneur',formatPerson(x.entraineur)]];
      const details=[
        ['Réduction kilométrique',!isGalop&&x.reduction_km],
        [isGalop?'Gains obtenus (hors primes)':'Gains obtenus',Number.isFinite(x.allocation_place)&&money(x.allocation_place)],
        ['Ferrure',!isGalop&&x.ferrure],
        ['Allocation de la course',Number.isFinite(x.allocation)&&money(x.allocation)]
      ];
      const fields=items=>items.filter(([,value])=>value).map(([label,value])=>
        '<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('');
      const peopleMarkup=fields(people),detailMarkup=fields(details);
      const arrival=Array.isArray(x.arrivee)&&x.arrivee.length
        ?'<details class="ei-result-details"><summary>Arrivée officielle</summary><p class="ei-result-meta">Chevaux classés</p><div class="ei-arrival-view"><div class="ei-arrival-scroll" id="ei-arrival-scroll-'+index+'" role="region" aria-label="Arrivée officielle, défilement horizontal" tabindex="0"><ol class="ei-arrival-list">'+x.arrivee.map(row=>
          '<li'+(row.numero===x.numero?' class="ei-arrival-current"':'')+'><span>'+esc(row.rang)+(row.rang===1?'er':'e')+'</span><span class="ei-arrival-horse">'+esc(row.cheval)+'</span><span class="ei-arrival-monte">'+esc(row.driver||row.jockey||row.monte||(row.numero===x.numero&&(x.driver||x.jockey))||'—')+'</span></li>').join('')+'</ol></div><input class="ei-arrival-slider" type="range" min="0" max="100" step="any" value="0" aria-label="Faire défiler l’arrivée vers la droite ou la gauche" aria-controls="ei-arrival-scroll-'+index+'" hidden></div></details>':'';
      return '<li class="ei-result-card"><div class="ei-result-top"><span class="ei-result-date">'+esc([dateFR(x.date),x.hippodrome].filter(Boolean).join(' · '))+'</span>'
        +'<span class="ei-result-rank"'+(rank==='0'?' title="Au-delà de la 9e place ou rang exact non renseigné"':'')+'>'+esc(rankText||'—')+starters+'</span></div>'
        +(x.prix?'<div class="ei-result-race">'+esc(x.prix)+'</div>':'')
        +(specs?'<div class="ei-result-meta">'+esc(specs)+'</div>':'')
        +(peopleMarkup?'<dl class="ei-result-fields">'+peopleMarkup+'</dl>':'')
        +(detailMarkup?'<details class="ei-result-details"'+(index===0?' open':'')+'><summary>Détails de la course</summary><dl class="ei-result-fields">'+detailMarkup+'</dl></details>':'')
        +arrival+(replayAvailable?'<div class="ei-result-actions">'+video+'</div>':'')
        +'</li>';
    }).join('')+'</ul>'
    :'<div class="empty">Aucune performance détaillée renseignée pour le moment.</div>';
  // La date et le statut partagent la première colonne : lisible même sur téléphone.
  const hasDeclared=eng.some(x=>['declare','partant'].includes(engagementStatus(x,sex)?.kind));
  const te=eng.length
    ?'<div class="table-wrap" style="container-type:inline-size"><table class="perf-table perf-engagements"><thead><tr><th>Date / Statut</th><th>Hippodrome</th>'+(hasDeclared?'<th>Heure</th>':'')+'<th>Épreuve</th>'+(hasDeclared?'<th>Monte</th>':'')+'</tr></thead><tbody>'+eng.map((x,index)=>{
      const status=engagementStatus(x,sex);
      const declared=status?.kind==='declare'||status?.kind==='partant';
       const ferrure=p.casaque!=='galop'&&declared&&/^(F4|PA|PP|P4|DA|DP|D4|PADP|DAPP)$/.test(x.ferrure||'')?x.ferrure:'';
      const cancelled=x.reunion_annulee||(id==='andresy'&&x.date==='2026-11-18'&&/amiens/i.test(x.hippodrome||''));
      const badge=status?'<span class="ei-engagement-status ei-engagement-status-'+status.kind+'" aria-label="'+esc('Statut : '+status.label)+'">'+esc(status.label)+'</span>':'';
      const field=declared&&!cancelled?window.EICourseField?.markup(x,p,s.editor.courseFields||[],'horse-field-'+index):'';
      const fieldRow=field?'<tr class="ei-engagement-field-row" style="background:#fff"><td colspan="'+(hasDeclared?5:3)+'" style="padding:0"><div style="position:sticky;left:0;width:100%;width:100cqw;box-sizing:border-box;padding:8px 14px 12px;min-width:0">'+(x.numero?'<strong>N° '+esc(x.numero)+'</strong>':'')+field+'</div></td></tr>':'';
      return '<tr style="background:'+(index%2?'#fffaf6':'#fff')+'"><td class="ei-engagement-date-cell"><span class="ei-engagement-date">'+esc(dateFR(x.date))+'</span>'+badge+'</td><td>'+esc(x.hippodrome)+'</td>'
        +(hasDeclared?'<td><span class="rank">'+esc(declared?(x.heure||'—'):'—')+'</span></td>':'')
        +'<td>'+(cancelled?'<strong style="color:#b42318">RÉUNION ANNULÉE</strong> · ':'')+esc([x.course,x.prix||x.type,x.type_course,x.surface,ferrure?'Ferrure : '+ferrure:''].filter(Boolean).join(' · ')||'Course')+'</td>'
        +(hasDeclared?'<td>'+esc(declared?personFormatter(s)(x.driver||x.jockey||x.monte||'—'):'—')+'</td>':'')+'</tr>'+fieldRow;
    }).join('')+'</tbody></table></div>'
    :'<div class="empty">Aucun prochain engagement renseigné.</div>';
  document.title=p.name+' | Écurie Initial';
  $('#app').innerHTML=header()
    +'<main class="shell">'
      +'<div class="breadcrumb"><a href="'+base+'index.html">Nos chevaux</a> / '+esc(p.name)+'</div>'
      +'<div class="hero">'
        +photoMarkup(p,'hero')
        +'<div class="hero-info">'
          +'<div class="hero-title-row">'
            +'<h1>'+esc(p.name)
            +(identityLabel?'<span class="hero-age" title="'+esc(identityTitle)+'" aria-label="'+esc(identityTitle)+'">'+esc(identityLabel)+'</span>':'')
            +'</h1>'
            +'<img class="hero-title-silk" src="'+esc(silk(p))+'" alt="Casaque de '+esc(p.name)+'" loading="lazy" decoding="async">'
          +'</div>'
          +'<div class="hero-meta">'
            +'<span class="orange-line hero-title-rule" aria-hidden="true"></span>'
            +(p.trainer?'<a class="hero-trainer" href="'+esc(base+'entraineurs.html?entraineur='+encodeURIComponent(p.trainer))+'" title="'+esc('Voir la fiche entraîneur de '+p.trainer)+'" style="text-decoration:underline;text-underline-offset:3px"><span aria-hidden="true">🎩</span> <span class="hero-trainer-name">'+esc(p.trainer)+'</span></a>':'<span class="hero-trainer"><span aria-hidden="true">🎩</span> <span class="hero-trainer-name">—</span></span>')

            +(isRest?'<span class="tag rest">Au repos</span>':'')
          +'</div>'
        +'</div>'
      +'</div>'
      +'<div class="summary">'+stats(valueLabel,value)+stats('Gains en carrière',gains,'career-gains')+'</div>'
      +(isGalop&&/obstacle/i.test(p.discipline||'')&&p.value_historique_non_ventilee!=null
        ?'<p style="font-size:12px;color:#76675d;margin-top:6px">Valeur historique non ventilée : '+esc(formatValue(p.value_historique_non_ventilee))+' (plat ou obstacle non précisé).</p>'
        :'')
      +(p.origines?'<section class="section"><h2 class="section-title">Origines</h2><div class="paper info-grid">'+(p.birth_year?info('Année de naissance',String(p.birth_year)):'')+info('Père',p.origines.pere)+info('Mère',p.origines.mere)+info('Père de mère',p.origines.pere_de_mere)+'</div></section>':'')
      +'<section class="section" id="performances">'
        +'<h2 class="section-title">Dernières performances</h2>'
        +'<div class="paper">'+(perf.length||!prior?tr:'')+prior+'</div>'
      +'</section>'
      +(s.editor.qualifications&&s.editor.qualifications[id]&&absoluteUrl(s.editor.qualifications[id].url)
        ?'<section class="section"><h2 class="section-title">Qualification</h2><div class="paper ei-qualification"><span class="ei-qualification-label">'+esc(s.editor.qualifications[id].hippodrome)+' · '+esc(dateFR(s.editor.qualifications[id].date))+' · lot n°'+esc(s.editor.qualifications[id].lot)+(s.editor.qualifications[id].chrono?' · '+esc(s.editor.qualifications[id].chrono):'')+'</span><a class="ei-video-link" href="'+esc(absoluteUrl(s.editor.qualifications[id].url))+'" target="_blank" rel="noopener noreferrer" aria-label="Voir la qualification de '+esc(p.name)+'">▶ Replay</a></div></section>'
        :'')
      +'<section class="section">'
        +'<h2 class="section-title">'+(eng.length===1?'Prochain engagement':'Prochains engagements')+'</h2>'
        +'<div class="paper">'+te+'</div>'
      +'</section>'
      +'<div class="bottom-actions">'
        +'<a class="action primary" href="'+base+'index.html">← Tous nos chevaux</a>'
        +'<a class="action secondary" href="https://www.ecurie-initial.com/">Site de l’Écurie Initial</a>'
      +'</div>'
    +'</main>'+footer();
}

async function loadTrainerDirectory(){
   const data=await pageJSON(base+'data/chevaux.json');
   return {profiles:data.horses||[]};
 }
 async function trainersPage(s){
 // Contourner le cache CDN des archives sportives, indépendamment du compteur officiel.
 const historyVersion=Math.floor(Date.now()/60000);
 const historyUrl=file=>base+'../palmares/'+file+'?v='+historyVersion;
 const historyJobs=['index.html','victoires-a-ajouter.json','podiums.json'].map(file=>pageFetch(historyUrl(file),{cache:'no-store'}).then(response=>({response}),error=>({error})));
 const selected=new URLSearchParams(location.search).get('entraineur');
 const directory=!selected,cacheKey='ei-trainer-portraits-v1';
 let published=[],profileFailed=false;
 if(directory){try{const cached=JSON.parse(localStorage.getItem(cacheKey)||'null');if(Array.isArray(cached))published=cached.filter(row=>typeof row?.entraineur_nom==='string'&&typeof row?.contenu?.portrait==='string');}catch(e){console.info('Cache portraits indisponible',e);}}
 const dbJob=bounded(import('/application/supabase-client.js'),6000).then(({createClient})=>createClient('https://yeecwaaizmvrhwobukfa.supabase.co','sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3'));
 const portraitRequest=new AbortController();
 const publishedJob=bounded((async()=>{
     const db=await dbJob;
     if(portraitRequest.signal.aborted)return null;
     const request=async query=>{
       const {data,error}=await query.abortSignal(portraitRequest.signal);
       if(error)throw error;
       return data||[];
     };
     if(directory){
       const rows=await request(db.from('ei_fiches_entraineurs_publiques').select('entraineur_nom,portrait:contenu->>portrait'));
       const result=rows.map(row=>({entraineur_nom:row.entraineur_nom,contenu:{portrait:row.portrait||''}}));
       try{localStorage.setItem(cacheKey,JSON.stringify(result));}catch(e){console.info('Cache portraits indisponible',e);}
       return result;
     }
     let rows=await request(db.from('ei_fiches_entraineurs_publiques').select('entraineur_nom,contenu').eq('entraineur_nom',selected));
     if(!rows.length){
       const names=await request(db.from('ei_fiches_entraineurs_publiques').select('entraineur_nom'));
       const match=names.find(row=>trainerKey(row.entraineur_nom)===trainerKey(selected));
       if(match)rows=await request(db.from('ei_fiches_entraineurs_publiques').select('entraineur_nom,contenu').eq('entraineur_nom',match.entraineur_nom));
     }
     return rows;
 })(),6000).catch(e=>{
   console.warn('Fiches entraîneurs temporairement indisponibles',e);
   profileFailed=true;
   return null;
 }).finally(()=>portraitRequest.abort());
 const liveProfilesJob=directory?dbJob.then(async db=>{
   const {data,error}=await db.from('ei_effectif_gestion').select('cheval_slug,entraineur,actif').abortSignal(AbortSignal.timeout(5000));
   if(error)throw error;
   const known=new Map(s.profiles.map(p=>[p.id,p]));
   for(const row of data||[])known.set(row.cheval_slug,{...known.get(row.cheval_slug),id:row.cheval_slug,trainer:row.entraineur,active:row.actif});
   return [...known.values()];
 }).catch(e=>{console.warn('Effectif en direct indisponible',e);return null;}):Promise.resolve(null);
 let wins=null,placed=null;
 const trainerAliases=Object.freeze({bmarie:'brunomarie',gpannier:'gillespannier',chheslouin:'charleyheslouin',mdaougabel:'mathieudaougabel',vhebert:'vincenthebert',lbarassin:'laurentbarassin',mhanquier:'michelhanquier',aripollrigo:'antonioripollrigo',pldesaunette:'pierrelouisdesaunette'});
 const trainerKey=n=>{const k=normalizeSearch(n||'').replace(/[^a-z0-9]/g,'');return trainerAliases[k]||k;};
 const trainerWins=n=>wins?.filter(v=>trainerKey(v.entraineur)===trainerKey(n));
 const distinctRaces=rows=>{
   const unique=new Map();
   for(const v of rows){
     if(v.date&&v.cheval&&v.hippodrome)unique.set(normalizeSearch([v.date,v.cheval,v.hippodrome].join('|')),v);
   }
   return [...unique.values()];
 };
 const readHistory=async(index,format)=>{
   const {response,error}=await historyJobs[index];
   if(error)throw error;
   if(!response.ok)throw Error('Palmarès indisponible');
   return response[format]();
 };
 const winsJob=Promise.all([readHistory(0,'text'),readHistory(1,'json')]).then(([html,extra])=>{
   const match=html.match(/const results\s*=\s*(\[.*?\]);/s);
   if(!match)throw Error('Historique indisponible');
   wins=distinctRaces([...JSON.parse(match[1]),...(extra.victoires||[])].filter(v=>!v.classement||v.classement===1));
 }).catch(error=>console.warn('Victoires indisponibles',error));
 const placedJob=readHistory(2,'json').then(data=>{
   if(!Array.isArray(data.podiums))throw Error('Historique des places indisponible');
   placed=distinctRaces(data.podiums.filter(v=>[2,3].includes(Number(v.classement))));
 }).catch(error=>console.warn('Places indisponibles',error));
 // Retrouver l'entraîneur historique dans le palmarès partagé, jamais dans l'effectif actuel.
 const historyKey=(date,horse,venue,rank)=>[date,...[horse,venue].map(v=>normalizeSearch(v||'').replace(/[^a-z0-9]/g,'')),String(rank)].join('|');
 const historicalTrainers=new Map();
 const historyJob=Promise.all([winsJob,placedJob]).then(()=>{
   if(directory)return;
   for(const v of [...(wins||[]).map(v=>({...v,classement:1})),...(placed||[])]){
     if(!v.entraineur)continue;
     const key=historyKey(v.date,v.cheval,v.hippodrome,v.classement);
     const previous=historicalTrainers.get(key);
     if(previous===undefined)historicalTrainers.set(key,v.entraineur);
     else if(trainerKey(previous)!==trainerKey(v.entraineur))historicalTrainers.set(key,'');
   }
 });
  const trainerResult=(p,row)=>{
    const x=resultDetails(s,p.id,row);
    if(x.entraineur)return x;
    const match=String(x.rang||'').trim().match(/^(\d+)\s*(?:er|re|e|eme|ème)?$/i);
    const entraineur=match&&historicalTrainers.get(historyKey(x.date,p.name,x.hippodrome,Number(match[1])));
    return entraineur?{...x,entraineur}:x;
  };
  const trainerPodiums=n=>{const victories=trainerWins(n);if(!victories||!placed)return null;const unique=new Set([...victories,...placed.filter(v=>trainerKey(v.entraineur)===trainerKey(n))].map(v=>normalizeSearch([v.date,v.cheval,v.hippodrome].join('|'))));return unique.size;};
 const trainerHeading=(title,subtitle="")=>'<h2 class="tr-section-heading"><span class="tr-section-title">'+esc(title)+'</span>'+(subtitle?'<span class="tr-section-subtitle">'+esc(subtitle)+'</span>':'')+'</h2>';
 const highlights=n=>{
   const list=trainerWins(n);
   if(!list)return '<p>Palmarès momentanément indisponible.</p>';
   if(!list.length)return '';
   // Une sélection éditoriale, non un classement officiel des courses.
   const nameKey=v=>normalizeSearch(v).replace(/[^a-z0-9]/g,'');
   const officialLabel=v=>{
     const info=normalizeSearch([v.note,v.course,v.categorie,v.groupe].filter(Boolean).join(' '));
     const group=info.match(/\bgroupe\s*(iii|ii|i|[123])\b/i);
     if(group)return 'Groupe '+({'1':'I','2':'II','3':'III'}[group[1]]||group[1].toUpperCase());
     return /\bquinte\b/i.test(info)?'Quinté+':'';
   };
   const venueScore=v=>{
     const h=nameKey(v.hippodrome);
     if(/vincennes|longchamp|auteuil/.test(h))return 2;
     if(/enghien|chantilly|deauville|saintcloud|cagnessurmer/.test(h))return 1;
     return 0;
   };
   const priority=v=>{
     const prestige=({'Groupe I':60,'Groupe II':50,'Groupe III':40,'Quinté+':30})[officialLabel(v)];
     if(prestige)return prestige;
     const info=normalizeSearch([v.course,v.categorie].join(' '));
     if(/\breclamer\b/.test(info))return -10+venueScore(v);
     if(/coupe d europe des amateurs/.test(info))return 25;
     const cat=info.match(/\bcourse ([a-g])\b/);
     return (cat?14-'abcdefg'.indexOf(cat[1])*2:0)+venueScore(v);
   };
   const sorted=[...list].sort((a,b)=>priority(b)-priority(a)||b.date.localeCompare(a.date));
   const raceKey=v=>normalizeSearch([v.date,v.cheval,v.hippodrome].join('|'));
   let manual=[];try{const stored=published.find(x=>trainerKey(x.entraineur_nom)===trainerKey(n))?.contenu?.succes_marquants;const parsed=Array.isArray(stored)?stored:JSON.parse(stored||'[]');if(Array.isArray(parsed))manual=parsed;}catch(e){}
   const selected=[],seen=new Set();
   const add=v=>{if(v&&!selected.includes(v)){selected.push(v);seen.add(nameKey(v.cheval));}};
   for(const v of sorted)if(officialLabel(v))add(v);
   for(const key of manual)add(sorted.find(v=>raceKey(v)===key));
   for(const v of sorted)if(selected.length<5&&!seen.has(nameKey(v.cheval)))add(v);
   for(const v of sorted)if(selected.length<5)add(v);
   selected.sort((a,b)=>priority(b)-priority(a)||b.date.localeCompare(a.date));
   if(!selected.length)return '';
   const courseName=v=>String(v.course||'').replace(/\s*[–—-]\s*(?:Groupe\s*(?:III|II|I|[123])|Quinté\+?)\s*$/i,'');
   const category=v=>officialLabel(v)||String(v.categorie||'');
   return trainerHeading("Plus beaux succès","Avec les chevaux de l’Écurie Initial")+'<div class="paper tr-honours">'+selected.map(v=>'<div class="tr-race-row"><span class="tr-honour-icon" aria-hidden="true">🏆</span><div class="tr-race-copy"><strong>'+esc(v.cheval)+'</strong>'+(courseName(v)?'<span class="tr-race-meta">'+esc(courseName(v))+'</span>':'')+'<span class="tr-race-meta">'+esc(dateFR(v.date))+' · '+esc(v.hippodrome)+(category(v)&&!officialLabel(v)?' · '+esc(category(v)):'')+'</span></div>'+(officialLabel(v)?'<span class="tr-race-badge tr-race-gold">'+esc(officialLabel(v))+'</span>':'')+'</div>').join('')+'</div>';

 };
 if(!directory){
   const [rows]=await Promise.all([publishedJob,historyJob]);
   published=rows||[];
 }
 const safeUrl=v=>{try{const u=new URL(v);return u.protocol==='https:'?u.href:''}catch{return ''}};
 const imageUrl=v=>typeof v==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v)?v:safeUrl(v);

 const teamSection=p=>{
  const people=[...new Set(String(p.collaborateurs||'').split(/\n/).map(v=>v.trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'fr',{sensitivity:'base'})||a.localeCompare(b,'fr'));
  if(!people.length)return '';
  let pictures=new Map();try{const raw=typeof p.collaborateurs_photos==='string'?JSON.parse(p.collaborateurs_photos||'[]'):p.collaborateurs_photos;pictures=new Map(Array.isArray(raw)?raw.filter(x=>Array.isArray(x)&&x.length===2):[]);}catch(e){}
  return '<section class="tr-panel tr-team"><h2>À ses côtés</h2><div class="tr-team-grid">'+people.map(person=>{const photo=imageUrl(pictures.get(person));return '<div class="tr-team-person">'+(photo?'<img class="tr-team-photo" loading="lazy" src="'+esc(photo)+'" alt="Portrait de '+esc(person)+'">':'<div class="tr-team-photo tr-team-placeholder" role="img" aria-label="Photo non disponible"><svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></svg></div>')+'<span class="tr-team-name">'+esc(person)+'</span></div>';}).join('')+'</div></section>';
 };
 const installationsVideo=url=>{
   if(!url)return '';
   const source=new URL(url);
   const youtubeId=source.hostname==='youtu.be'?source.pathname.slice(1):
     (['www.youtube.com','youtube.com','m.youtube.com'].includes(source.hostname)&&source.pathname==='/watch'?source.searchParams.get('v'):'');
   if(/^[A-Za-z0-9_-]{11}$/.test(youtubeId||'')){
     return '<iframe class="tr-installations-video" style="aspect-ratio:16/9;border:0" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen title="Vidéo des installations" src="https://www.youtube-nocookie.com/embed/'+youtubeId+'"></iframe>'
       +'<a class="tr-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Voir sur YouTube</a>';
   }
   return '<video class="tr-installations-video" controls playsinline preload="none" src="'+esc(url)+'" aria-label="Vidéo des installations"></video>';
 };
 const profile=n=>{const p=published.find(x=>trainerKey(x.entraineur_nom)===trainerKey(n))?.contenu||{},list=trainerWins(n),portrait=imageUrl(p.portrait),photos=String(p.photos||'').split(/\n/).filter(imageUrl),video=safeUrl(p.video_installations);const stat=(v,label)=>'<div class="tr-stat"><strong>'+esc(String(v))+'</strong><span>'+esc(label)+'</span></div>';
 const hasCareer=p.victoires_carriere!==undefined&&p.victoires_carriere!==null&&p.victoires_carriere!=='';
 return '<section class="tr-hero"><div class="tr-identity">'+(portrait?'<img class="tr-portrait" src="'+esc(portrait)+'" alt="Portrait de '+esc(n)+'">':'<div class="tr-portrait tr-portrait-placeholder" aria-label="Portrait non disponible">👤</div>')+'<div class="tr-intro"><h1>'+esc(n)+'</h1>'+(p.localisation?'<p class="tr-location">'+esc(p.localisation)+'</p>':'')+(p.annee?'<p class="tr-since">Installé depuis '+esc(String(p.annee))+'</p>':'')+'</div></div>'+(hasCareer?'<div class="tr-career"><strong>'+esc(String(p.victoires_carriere))+'</strong><span>Victoires en carrière</span></div>':'')+'</section><section class="tr-record" aria-label="Palmarès avec les chevaux de l’Écurie Initial"><h2>Avec les chevaux de l’Écurie Initial</h2><div class="tr-stats">'+stat(list?.length??'—','Victoires')+stat(trainerPodiums(n)??'—','Podiums')+'</div></section>'+(p.presentation?'<section class="tr-panel"><h2>Présentation &amp; parcours</h2><div class="tr-bio">'+esc(p.presentation)+'</div></section>':'')+teamSection(p)+([p.site,...String(p.reseaux||'').split(/\n/)].filter(safeUrl).map(u=>'<a class="tr-link" href="'+esc(safeUrl(u))+'" rel="noopener noreferrer">'+esc(new URL(u).hostname)+'</a>').join(''))+(photos.length||video?'<section class="tr-panel"><h2>Les installations</h2>'+installationsVideo(video)+'<div class="tr-gallery">'+photos.map((u,i)=>'<button type="button" class="tr-photo" aria-label="Agrandir la photo '+(i+1)+'"><img loading="lazy" src="'+esc(u)+'" alt="Installations '+(i+1)+'"></button>').join('')+'</div></section>':'');};
 const groups=new Map();
 const rebuildGroups=()=>{
   groups.clear();
   for(const p of s.profiles.filter(p=>p.active!==false&&p.trainer)){if(!groups.has(p.trainer))groups.set(p.trainer,[]);groups.get(p.trainer).push(p);}
   for(const row of published)if(![...groups.keys()].some(n=>trainerKey(n)===trainerKey(row.entraineur_nom)))groups.set(row.entraineur_nom,[]);
 };
 rebuildGroups();
 const link=p=>base+(p.newHorse?'fiche/?cheval='+encodeURIComponent(p.id):encodeURIComponent(p.id)+'/');
 const trainerLink=n=>base+'entraineurs.html?entraineur='+encodeURIComponent(n);
 const renderCards=()=>{
   const trainerRanking=new Map([...groups.keys()].map(n=>[n,{wins:trainerWins(n)?.length??-1,podiums:trainerPodiums(n)??-1}]));
   const names=[...groups.keys()].sort((a,b)=>{const x=trainerRanking.get(a),y=trainerRanking.get(b);return y.wins-x.wins||y.podiums-x.podiums||a.localeCompare(b,'fr');});
   return names.map(n=>{const p=published.find(x=>trainerKey(x.entraineur_nom)===trainerKey(n))?.contenu||{},portrait=imageUrl(p.portrait),v=trainerWins(n),podiums=trainerPodiums(n);return '<a class="paper tr-list-card" href="'+esc(trainerLink(n))+'"><div class="tr-list-copy"><strong>'+esc(n)+'</strong><div class="tr-list-metric">🏆 Victoires : <b>'+esc(v?String(v.length):'—')+'</b></div><div class="tr-list-metric">🥇 Podiums : <b>'+esc(podiums===null?'—':String(podiums))+'</b></div></div>'+(portrait?'<img class="tr-list-photo" loading="lazy" decoding="async" src="'+esc(portrait)+'" alt="Portrait de '+esc(n)+'">':'<span class="tr-list-photo tr-list-placeholder" aria-label="Portrait non disponible">👤</span>')+'</a>';}).join('');
 };
 let detail='';
 if(selected&&(groups.has(selected)||[...groups.keys()].some(n=>trainerKey(n)===trainerKey(selected))||s.profiles.some(p=>trainerKey(p.trainer)===trainerKey(selected)))){
 const horses=(groups.get(selected)||[...groups].find(([n])=>trainerKey(n)===trainerKey(selected))?.[1]||[]).sort((a,b)=>a.name.localeCompare(b.name,'fr'));
 const rows=(key)=>horses.flatMap(p=>(s.editor[key]?.[p.id]||[]).map(x=>({p,x})));
 const upcoming=rows('engagements').filter(({p,x})=>x.date>=currentParis().slice(0,10)&&!x.reunion_annulee&&!(s.editor.performances?.[p.id]||[]).some(result=>result.date===x.date&&normalizeSearch(result.hippodrome)===normalizeSearch(x.hippodrome)&&normalizeSearch(result.rang)&&!/^(?:qualifi|report)/.test(normalizeSearch(result.rang)))&&!['forfait','elimine','eliminee','nonpartant','nonpartante','annule','annulee'].includes(normalizeSearch(x.statut||x.status||'').replace(/\s+/g,''))).sort((a,b)=>a.x.date.localeCompare(b.x.date));
 const recent=s.profiles.flatMap(p=>(s.editor.performances?.[p.id]||[]).map(x=>({p,x}))).filter(({x})=>x&&/^\d{4}-\d{2}-\d{2}$/.test(x.date||'')&&x.date<=currentParis().slice(0,10)&&normalizeSearch(x.rang)&&!/^(?:np$|non\s*partant|forfait|annul|report|qualifi)/.test(normalizeSearch(x.rang))).map(({p,x})=>({p,x:trainerResult(p,x)})).filter(({x})=>x.entraineur&&trainerKey(x.entraineur)===trainerKey(selected)).sort((a,b)=>(b.x.date+(b.x.heure||'')).localeCompare(a.x.date+(a.x.heure||''))).slice(0,10);
 const raceRows=(items,result)=>{
   if(!items.length)return '<p class="tr-race-empty">Aucune donnée vérifiée disponible.</p>';
   const row=({p,x})=>{
     const status=engagementStatus(x,p.sex);
     const raw=String(x.rang??'').trim(),m=raw.match(/^(\d+)\s*(?:er|re|e|eme|ème)?$/i);
     const rank=m?Number(m[1]):null;
     const label=result?(rank===1?'1'+(p.sex==='F'?'re':'er'):rank>1?rank+'e':displayRank(raw)):(status?.label||x.statut||x.status||'');
     const kind=result?(rank===1?'gold':rank===2?'silver':rank===3?'bronze':'neutral'):(status?.kind||'neutral');
     return '<a class="tr-race-row" href="'+esc(link(p)+(result?'#performances':''))+'"><div class="tr-race-copy"><strong>'+esc(p.name)+'</strong><span class="tr-race-meta">'+esc(dateFR(x.date))+' · '+esc(x.hippodrome)+(x.heure?' · '+esc(x.heure):'')+'</span></div><span class="tr-race-badge tr-race-'+esc(kind)+'">'+esc(label)+'</span></a>';
   };
   const content=items.map(row).join('');
   if(items.length<=5)return content;
   return '<div class="tr-race-view"><div class="tr-race-scroll" tabindex="0" role="region" aria-label="'+esc(result?'Derniers résultats : faire défiler verticalement':'Prochains engagements : faire défiler verticalement')+'">'+content+'</div><div class="tr-race-track" aria-hidden="true"><span></span></div></div>';
 };
 detail='<p><a href="'+base+'entraineurs.html">← Tous les entraîneurs</a></p>'+profile(selected)+(profileFailed?'<p role="status">La fiche détaillée est temporairement indisponible. <a href="'+esc(trainerLink(selected))+'">Réessayer</a></p>':'')+highlights(selected)+trainerHeading("Chevaux de l’Écurie Initial",[...new Set(horses.map(p=>p.discipline).filter(Boolean))].join(" · "))+'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px">'+horses.map(p=>'<a class="horse-card" href="'+esc(link(p))+'">'+photoMarkup(p,'card')+'<div style="padding:12px"><strong>'+esc(p.name)+'</strong></div></a>').join('')+'</div>'+trainerHeading("Prochains engagements","Avec l’Écurie Initial")+'<div class="paper">'+raceRows(upcoming,false)+'</div>'+trainerHeading("Derniers résultats","Avec l’Écurie Initial")+'<div class="paper">'+raceRows(recent,true)+'</div>';
 }
 $('#app').innerHTML=header()+'<main class="shell'+(detail?'':' tr-directory')+'" style="padding-top:'+(detail?'24':'14')+'px;padding-bottom:32px">'+(detail||'<div class="tr-directory-intro"><a class="tr-link" href="/application/equipe/">← Équipe Initial</a><h1>Nos entraîneurs</h1><p><span class="tr-directory-lead">Victoires et podiums</span><span class="tr-directory-context">Avec les chevaux de l’Écurie&nbsp;Initial.</span></p></div><div id="tr-directory-cards" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px">'+renderCards()+'</div>')+'</main>'+footer();
 if(directory){
   const refreshCards=()=>{const grid=$('#tr-directory-cards');if(!grid)return;rebuildGroups();const markup=renderCards();grid.innerHTML=markup;};
   void historyJob.then(refreshCards);
   void publishedJob.then(rows=>{if(rows!==null){published=rows;refreshCards();}});
   void liveProfilesJob.then(rows=>{if(rows!==null){s.profiles=rows;refreshCards();}});
   // Actualiser la page lors du retour au premier plan après une absence prolongée.
   const openedAt=Date.now();
   const resume=()=>{if(!document.hidden&&Date.now()-openedAt>300000)location.reload();};
   document.addEventListener('visibilitychange',resume);
   window.addEventListener('pageshow',event=>{if(event.persisted)resume();});
   return;
 }
 for(const view of document.querySelectorAll('.tr-race-view')){
   const scroller=view.querySelector('.tr-race-scroll'),track=view.querySelector('.tr-race-track'),thumb=track.querySelector('span');
   const sync=()=>{
     const max=scroller.scrollHeight-scroller.clientHeight;
     const ratio=scroller.clientHeight/Math.max(1,scroller.scrollHeight);
     const height=Math.min(track.clientHeight,Math.max(20,track.clientHeight*ratio));
     thumb.style.height=height+'px';
     thumb.style.transform='translateY('+(max>0?(track.clientHeight-height)*scroller.scrollTop/max:0)+'px)';
     track.hidden=max<=1;
   };
   const resize=()=>{
     const height=Array.from(scroller.children).slice(0,5).reduce((sum,row)=>sum+row.offsetHeight,0);
     if(height>0&&scroller.style.maxHeight!==height+'px')scroller.style.maxHeight=height+'px';
     sync();
   };
   scroller.addEventListener('scroll',sync,{passive:true});
   if(typeof ResizeObserver!=='undefined'){const observer=new ResizeObserver(resize);observer.observe(view);for(const row of Array.from(scroller.children).slice(0,5))observer.observe(row);}
   resize();
 }
 const dialog=document.createElement('dialog');dialog.className='tr-lightbox';dialog.innerHTML='<button type="button" aria-label="Fermer">×</button><img alt="Photo agrandie">';document.body.append(dialog);dialog.querySelector('button').onclick=()=>dialog.close();dialog.onclick=e=>{if(e.target===dialog)dialog.close()};document.querySelectorAll('.tr-photo').forEach(b=>b.onclick=()=>{dialog.querySelector('img').src=b.querySelector('img').src;dialog.showModal()});
}

function initArrivalScroll(){
  for(const view of document.querySelectorAll('.ei-arrival-view')){
    const scroller=view.querySelector('.ei-arrival-scroll');
    const slider=view.querySelector('.ei-arrival-slider');
    const sync=()=>{
      const maximum=scroller.scrollWidth-scroller.clientWidth;
      slider.hidden=maximum<=1;
      slider.value=maximum>0?String(100*scroller.scrollLeft/maximum):'0';
    };
    scroller.addEventListener('scroll',sync,{passive:true});
    slider.addEventListener('input',()=>{
      scroller.scrollLeft=(scroller.scrollWidth-scroller.clientWidth)*Number(slider.value)/100;
    });
    view.closest('details')?.addEventListener('toggle',sync);
    new ResizeObserver(sync).observe(scroller);
    sync();
  }
}


/* Barre commune, conservée dans le catalogue et les fiches de tous les chevaux. */
const eiNavScript=document.createElement('script');
eiNavScript.src=base+'../application/nav.js?v=20261209androidnav2';
document.body.appendChild(eiNavScript);

// Les gains peuvent être actualisés après le résultat, indépendamment de celui-ci.
// Lire le cumul absolu enregistré : ne jamais ajouter de nouveau l'allocation.
function updateCareerGains(target,row,horseId,verifiedAt){
  if(!target||!row||row.cheval_slug!==horseId||row.gains===null||row.gains===undefined||row.gains==='')return false;
  const amount=Number(row.gains);
  if(!Number.isSafeInteger(amount)||amount<0||(Date.parse(verifiedAt)&&!(Date.parse(row.updated_at)>=Date.parse(verifiedAt))))return false;
  target.textContent=money(amount);
  return true;
}
function watchCareerGains(state){
  const horseId=document.body.dataset.horse||new URLSearchParams(location.search).get('cheval');
  if(!horseId||!document.getElementById('career-gains'))return;
  const profile=state.profiles.find(p=>p.id===horseId);
  let verifiedAt=profile&&currentData(profile,state).gains_verified_at;
  let checking=false,lastChecked=0;
  async function check(force=false){
    if(document.hidden||checking||(!force&&Date.now()-lastChecked<30000))return;
    checking=true;lastChecked=Date.now();
    try{
      const {createClient}=await bounded(import('/application/supabase-client.js'),4000);
      const client=createClient('https://yeecwaaizmvrhwobukfa.supabase.co','sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3');
      const {data,error}=await bounded(client.from('ei_contributions_gains').select('cheval_slug,gains,updated_at').eq('cheval_slug',horseId).maybeSingle(),5000);
      if(!error&&updateCareerGains(document.getElementById('career-gains'),data,horseId,verifiedAt))
        verifiedAt=data.updated_at||verifiedAt;
    }catch(error){console.info('Actualisation des gains différée',error)}
    finally{checking=false}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check(true)});
  window.addEventListener('pageshow',()=>{void check(true)});
  window.addEventListener('focus',()=>{void check()});
  window.addEventListener('online',()=>{void check(true)});
  setInterval(()=>{void check()},60000);
  void check(true);
}

// En PWA, un écran conservé en mémoire ne doit pas garder les anciens résultats.
function watchFreshResults(state){
  const initialResults=JSON.stringify(state.editor.performances||{});
  const horseId=document.body.dataset.horse||new URLSearchParams(location.search).get('cheval');
  const initialEngagements=JSON.stringify(state.editor.engagements?.[horseId]||[]);
  const initialFields=JSON.stringify((state.editor.courseFields||[]).filter(c=>c.cheval_slug===horseId));
  let checking=false,lastChecked=Date.now();
  async function check(force=false){
    if(document.hidden||checking||(!force&&Date.now()-lastChecked<45000))return;
    checking=true;lastChecked=Date.now();
    try{
      const response=await fetch(base+'data/editorial.json?v='+Date.now(),{cache:'no-store'});
      if(!response.ok)throw Error('Contrôle des résultats indisponible');
      const fresh=await response.json();
      const latest=await freshPerformances(fresh);
      if(JSON.stringify(latest)!==initialResults){location.reload();return;}
      if(document.body.dataset.page==='fiche'&&horseId){
        const {createClient}=await bounded(import('/application/supabase-client.js'),4000);
        const client=createClient('https://yeecwaaizmvrhwobukfa.supabase.co','sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3');
        const {data,error}=await client.from('ei_contributions_engagements').select('engagements').eq('cheval_slug',horseId).maybeSingle();
        const {mergeEngagements}=await bounded(import(new URL(base+'assets/engagements-merge.js?v=20261230dedup1',document.baseURI).href),3000);
        if(!error&&JSON.stringify(mergeEngagements(fresh.engagements?.[horseId],data?.engagements))!==initialEngagements){location.reload();return;}
        const fields=await loadCourseFields();
        if(fields.length&&JSON.stringify(fields.filter(c=>c.cheval_slug===horseId))!==initialFields)location.reload();
      }
    }catch(error){console.info('Vérification des derniers résultats différée',error)}
    finally{checking=false}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check(true)});
  window.addEventListener('pageshow',event=>{if(event.persisted)void check(true)});
  window.addEventListener('focus',()=>{void check()});
  window.addEventListener('online',()=>{void check(true)});
  setInterval(()=>{void check()},60000);
}
const page=document.body.dataset.page;
const isTrainerDirectory=page==='entraineurs'&&!new URLSearchParams(location.search).get('entraineur');
const preview=page==='catalogue'?catalog:page==='resultats'?resultsPage:null;
let displayed;
function renderPublished(state){
  preview(state);
  displayed=state;
}
(isTrainerDirectory?loadTrainerDirectory():load(preview?renderPublished:null)).then(async s=>{
  if(page==='fiche'){
    horse(s);
    watchCareerGains(s);
    initArrivalScroll();
    window.EICourseField?.init(document);
    if(location.hash==='#performances')$('#performances')?.scrollIntoView();
  }else if(page==='resultats')resultsPage(s);
  else if(page==='entraineurs')await trainersPage(s);
  else catalog(s);
  if(!isTrainerDirectory)watchFreshResults(s);
}).catch(err=>{
  console.error(err);
  if(displayed){watchFreshResults(displayed);return;}
  $('#app').innerHTML=header()+'<main class="shell"><div class="error"><h1>Informations temporairement indisponibles</h1><p>Le catalogue n’a pas pu être chargé.</p><button type="button" id="retry-catalogue">Réessayer</button></div></main>'+footer();
  $('#retry-catalogue').addEventListener('click',()=>location.reload());
});
})();
