import {venueKey as pmuVenue,deliveryVenue} from "../supabase/functions/_shared/hippodromes.ts";
import {compatibleDiscipline,courseDiscipline,courseNumber,courseText as pmuText,
  pmuCandidates,pmuResultCandidates,programmeNumber as pmuNumber,programmeRaces,sameRace,sameStart} from "../supabase/functions/_shared/course-identity.ts";
// Tests isolés : aucune requête réseau et aucun envoi Push.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {mergeEngagements, samePublishedRace} from '../docs/chevaux/assets/engagements-merge.js';

const filename=new URL('../supabase/functions/push-dispatch/index.ts',import.meta.url);
const policy=readFileSync(new URL('../supabase/functions/push-dispatch/delivery-policy.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const native=readFileSync(new URL('../supabase/functions/push-dispatch/native-fcm.ts',import.meta.url),'utf8');
const nativePolicy=native.slice(native.indexOf('export function eligibleNativeAlert')).replace(/^export /gm,'');
const source=policy+'\n'+nativePolicy+'\n'+readFileSync(filename,'utf8').replace(/^import .*;\n/gm,'');
const javascript=stripTypeScriptTypes(source,{mode:'strip'});
const own={nom:'MOONDANCE OKINA',numPmu:12,statut:'NON_PARTANT'};
const event={date:'2026-11-26',hippodrome:'Mauquenchy',heure:'18:50',course:'R4C4',numero:12,statut:'partant'};
const start=Date.parse('2026-11-26T17:50:00Z');
const before=Date.parse('2026-11-26T17:45:00Z');
const names={'moondance-okina':'MOONDANCE OKINA'};

function runtime({entries=[own],conflict=false,ambiguous=false,discipline}={}){
  const writes=[],alerts=[],requests=[];
  const programme={reunions:[{numOfficiel:4,hippodrome:{libelleCourt:'MAUQUENCHY'},courses:[
    {numOrdre:4,heureDepart:start,discipline},...(ambiguous?[{numOrdre:5,heureDepart:start,discipline}]:[])
  ]}]};
  const db={from(table){
    assert.ok(['ei_contributions_engagements','ei_push_alerts'].includes(table),'Table inattendue : '+table);
    let values,operation;const filters=[];
    const query={
      update(row){values=row;operation='update';return query;},
      eq(key,value){filters.push([key,value]);return query;},
      select(){
        if(!operation)return query;
        if(conflict)return {data:[],error:null};
        writes.push({values,operation,filters});
        return {data:[{updated_at:'2026-11-26T17:45:00Z'}],error:null};
      },
      async maybeSingle(){return {data:{cheval_slug:'moondance-okina',engagements:[{...event,prix:'Saisie récente'}],updated_at:'2026-11-26T17:44:59Z'},error:null};},
      async insert(row){writes.push({values:row,operation:'insert'});return {error:null};},
      async upsert(row){alerts.push(row);return {error:null};},
    };return query;
  }};
  const context={pmuVenue,deliveryVenue,compatibleDiscipline,courseDiscipline,courseNumber,pmuText,
    pmuCandidates,pmuResultCandidates,pmuNumber,programmeRaces,sameRace,sameStart,mergeEngagements,samePublishedRace,Date,Intl,Map,Set,URL,TextEncoder,Uint8Array,AbortSignal,Response,
    crypto:globalThis.crypto,btoa,console:{log(){},warn(){},error(){}},
    Deno:{env:{get(){return '';}},serve(){}},
    createClient(){return db;},
    async sendPushNotification(){throw Error('Tout envoi réel est interdit dans ce test');},
    async fetch(url){
      assert.ok(url.startsWith('https://online.turfinfo.api.pmu.fr/'),'Réseau non simulé : '+url);
      requests.push(url);
      return {ok:true,status:200,async json(){return url.endsWith('/participants')?{participants:entries}:programme;}};
    },
  };
  vm.createContext(context);
  vm.runInContext(javascript+'\nthis.testHooks={pmuPreflight,withdrawalOwner,withdrawalAlertId,key,isSilentPeriodParis};',context);
  return {hooks:context.testHooks,writes,alerts,requests};
}

function fixture(){
  const entries=[{...event},{date:'2026-12-09',hippodrome:'Lyon',statut:'engage',prix:'À conserver'}];
  return {editorial:{engagements:{'moondance-okina':structuredClone(entries)}},
    overrides:[{cheval_slug:'moondance-okina',engagements:structuredClone(entries),updated_at:'2026-11-26T10:00:00Z'}]};
}

{
  const entries=[{...own,statut:'PARTANT',driver:'D.PROVOST',placeCorde:11,handicapPoids:555}];
  const r=runtime({entries,discipline:"PLAT"}),f=fixture();
  const rich=[{numero:12,cheval:own.nom,jockey:'Dorian PROVOST',corde:11,poids:55.5,note_manuelle:'Conserver'}];
  for(const rows of [f.editorial.engagements['moondance-okina'],f.overrides[0].engagements])
    Object.assign(rows[0],{partants:structuredClone(rich),corde:11});
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,0,'Une monte PMU abrégée dans driver ne remplace pas le jockey complet ni la liste enrichie');

  entries[0].driver='A.LEMAITRE';
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,1,'Une vraie modification de monte reste enregistrée');
  const p=f.editorial.engagements['moondance-okina'][0].partants[0];
  assert.equal(p.jockey,'A.LEMAITRE');assert.equal(p.driver,undefined);
  assert.equal(p.corde,11);assert.equal(p.poids,55.5);assert.equal(p.note_manuelle,'Conserver');
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,1,'Le second passage reste idempotent après fusion');
  console.log('[OK] Précontrôle : jockey canonique, nom complet, corde/poids/champs manuels conservés, vraie modification et second passage idempotent');
}
{
  const rows=[{...own,statut:"PARTANT",placeCorde:11}];
  for(const discipline of ["PLAT","ATTELE"]){
    const r=runtime({entries:rows,discipline}),f=fixture();
    await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
    const checked=f.editorial.engagements["moondance-okina"][0];
    assert.equal(checked.numero,12);
    assert.equal(checked.corde,discipline==="PLAT"?11:undefined);
    assert.equal(checked.partants[0].corde,discipline==="PLAT"?11:undefined);
  }
}

{
  const r=runtime({entries:[{...own,statut:'PARTANT'}]}),f=fixture();
  const rich=[{numero:12,cheval:own.nom,driver:'D.PROVOST',ferrure:'D4'},
    {numero:5,cheval:'AUTRE CHEVAL',driver:'A.LEMAITRE',note_manuelle:'Conserver'}];
  for(const rows of [f.editorial.engagements['moondance-okina'],f.overrides[0].engagements])rows[0].partants=structuredClone(rich);
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,0,'Une liste PMU tronquée ne supprime pas les concurrents ni la ferrure');
  assert.equal(f.editorial.engagements['moondance-okina'][0].partants.length,2);
  assert.equal(f.editorial.engagements['moondance-okina'][0].partants[0].ferrure,'D4');
}

{
  const r=runtime(),f=fixture();
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,1);
  assert.equal(f.editorial.engagements['moondance-okina'][0].statut,'non-partant');
  assert.match(f.editorial.engagements['moondance-okina'][0].non_partant_source,/R4\/C4\/participants$/);
  assert.equal(f.editorial.engagements['moondance-okina'][1].prix,'À conserver');
  assert.ok(r.writes[0].filters.some(([key])=>key==='updated_at'));
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,1,'Le retrait ne doit être traité qu’une fois');
  console.log('[OK] Non-partant PMU à H-5, statut actualisé, autres engagements conservés et second passage sans doublon');
}
{
  const r=runtime(),f=fixture();
  f.overrides[0].engagements.shift();
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,1);
  assert.equal(r.writes[0].values.engagements.length,2);
  assert.equal(r.writes[0].values.engagements[1].statut,'non-partant');
  assert.equal(r.writes[0].values.engagements[0].prix,'À conserver');
  assert.equal(r.alerts.length,0);
}
for(const entries of [
  [{...own,statut:'PARTANT'},{nom:'AUTRE CHEVAL',numPmu:5,statut:'NON_PARTANT'}],
  [{...own,nom:'AUTRE CHEVAL'}],
]){
  const r=runtime({entries}),f=fixture();
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  // Une liste de partants peut maintenant être actualisée sans retrait.
  const isOwn=entries.some(p=>p.nom===own.nom);
  assert.equal(r.writes.length,isOwn?1:0);
  assert.equal(f.editorial.engagements['moondance-okina'][0].statut,'partant');
  if(isOwn){assert.ok(f.editorial.engagements['moondance-okina'][0].partants.some(p=>p.cheval==='AUTRE CHEVAL'&&p.non_partant));}
}
for(const options of [{ambiguous:true},{conflict:true}]){
  const r=runtime(options),f=fixture();
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.writes.length,0);
  assert.equal(f.editorial.engagements['moondance-okina'][0].statut,'partant');
  if(options.conflict)assert.equal(f.editorial.engagements['moondance-okina'][0].prix,'Saisie récente');
}
{
  const r=runtime(),f=fixture();
  await r.hooks.pmuPreflight(f.editorial,names,[],before);
  assert.equal(r.writes[0].operation,'insert');
  assert.equal(f.editorial.engagements['moondance-okina'][0].statut,'non-partant');
}
{
  const r=runtime(),f=fixture();
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,Date.parse('2026-11-26T18:00:00Z'));
  assert.equal(r.writes.length,1,'Un retrait confirmé à H+10 doit rester détectable');
}
{
  const r=runtime(),f=fixture();f.editorial.engagements['moondance-okina'][0].reunion_annulee=true;
  await r.hooks.pmuPreflight(f.editorial,names,f.overrides,before);
  assert.equal(r.requests.length,0);
}
console.log('[OK] Aucun faux retrait : autre cheval, partant maintenu, course ambiguë, saisie concurrente et réunion annulée');
{
  const {hooks:h}=runtime(),holdings=new Set(['moondance-okina']);
  assert.equal(h.withdrawalOwner(true,true,holdings,'moondance-okina'),true);
  assert.equal(h.withdrawalOwner(true,true,holdings,'nostalgie-dairpet'),false);
  assert.equal(h.withdrawalOwner(true,false,holdings,'moondance-okina'),false);
  assert.equal(h.withdrawalOwner(false,true,holdings,'moondance-okina'),false);
  const id=h.withdrawalAlertId(h.key('moondance-okina',event));
  assert.equal(id,h.withdrawalAlertId(h.key('moondance-okina',{...event,statut:'np'})));
  assert.equal(h.isSilentPeriodParis(new Date('2026-11-26T21:29:00Z')),false);
  assert.equal(h.isSilentPeriodParis(new Date('2026-11-26T21:30:00Z')),true);
  assert.equal(h.isSilentPeriodParis(new Date('2026-11-27T06:59:00Z')),true);
  assert.equal(h.isSilentPeriodParis(new Date('2026-11-27T07:00:00Z')),false);
}
console.log('[OK] Détenteurs associés uniquement, identifiant unique par course et silence 22h30–08h00');

function fixtureRace(slug,event){
  const venue=event.hippodrome.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  return {event_key:[slug,event.date,venue].join('|'),cheval_slug:slug,cheval_nom:slug.replaceAll('-',' ').toUpperCase(),
    date_course:event.date,hippodrome:event.hippodrome,course:event.course||event.prix||null,
    statut:event.statut,depart:event.heure?new Date(event.date+'T'+event.heure+':00+01:00').toISOString():null};
}

// Exécuter aussi le vrai moteur complet avec une base et un fournisseur Push
// entièrement simulés, pour contrôler le filtrage et la réservation anti-doublon.
async function dispatchScenario({quiet=false,diagnostic=false,resultsEnabled=true,malformed=false,comment=false,commentEnabled=true}={}){
  let clock=Date.parse(quiet?'2026-12-01T21:30:00Z':'2026-12-01T10:01:00Z');
  const date=quiet?'2026-12-02':'2026-12-01';
  const editorial={engagements:{'moondance-okina':[{...event,date,statut:diagnostic||comment?'engage':'non-partant'}]},performances:{}};
  const alerts=new Map(),races=new Map(),deliveries=new Set(),sent=[];
  const priorRace=fixtureRace('moondance-okina',{...event,date,statut:'partant'});
  races.set(priorRace.event_key,priorRace);
  const ownerUser='11111111-1111-4111-8111-111111111111';
  const trainerUser='22222222-2222-4222-8222-222222222222';
  const userId=id=>id==='owner'?ownerUser:id==='visitor'?trainerUser:id;
  if(comment)alerts.set('private_comment:test',{id:'private_comment:test',categorie:'private_comment',cheval_slug:'moondance-okina',created_at:new Date(clock).toISOString(),expires_at:new Date(clock+48*3600000).toISOString(),payload:{target_user_id:malformed?'':trainerUser,kind:'trainer',post_id:1}});
  if(diagnostic)alerts.set('admin-test:11111111-1111-4111-8111-111111111111',{
    id:'admin-test:11111111-1111-4111-8111-111111111111',categorie:'results',cheval_slug:null,
    created_at:new Date(clock).toISOString(),expires_at:new Date(clock+360000).toISOString(),
    payload:{diagnostic_target_user_id:malformed?'':ownerUser,not_before:new Date(clock+90000).toISOString()},
  });
  const ids=['owner','other','observer','visitor'];
  const subscriptions=ids.map(id=>({id,user_id:userId(id),audience:id==='visitor'?'visitor':'associate',
    scope:'all',withdrawn:true,results:resultsEnabled,private_news:commentEnabled,created_at:'2026-11-01T00:00:00Z',endpoint:'https://push.example/'+id}));
  const members=ids.map(id=>({user_id:userId(id),type_compte:id==='observer'?'observateur':id==='visitor'?'exterieur':'associe'}));
  const participations=ids.map(id=>({user_id:userId(id),cheval_slug:id==='other'?'nostalgie-dairpet':'moondance-okina'}));
  class ClockDate extends Date{constructor(value){super(value??clock);}static now(){return clock;}}
  function from(table){
    let operation='select',value,one=false,firstDay='',start=0,end=Infinity;const filters=[];
    const query={
      select(){return query;},
      gte(k,v){if(k==='date_course')firstDay=v;return query;},
      range(first,last){start=first;end=last+1;return query;},
      eq(k,v){filters.push([k,v]);return query;},
      in(){return query;},gt(){return query;},lte(){return query;},is(){return query;},order(){return query;},limit(n){end=start+n;return query;},
      maybeSingle(){one=true;return query;},single(){one=true;return query;},
      upsert(v){operation='upsert';value=v;return query;},
      insert(v){operation='insert';value=v;return query;},
      update(v){operation='update';value=v;return query;},
      delete(){operation='delete';return query;},
      then(resolve,reject){return Promise.resolve().then(execute).then(resolve,reject);},
    };
    function execute(){
      if(table==='ei_contributions_engagements'||table==='ei_effectif_gestion')return {data:[],error:null};
      if(table==='ei_push_races')return {data:[...races.values()].filter(r=>r.date_course>=firstDay)
        .sort((a,b)=>a.event_key.localeCompare(b.event_key)).slice(start,end),error:null};
      if(table==='ei_push_alerts'){
        if(operation==='upsert'){
          if(!alerts.has(value.id))alerts.set(value.id,{...value,created_at:new Date(clock).toISOString()});
          return {error:null};
        }
        return {data:[...alerts.values()].filter(a=>Date.parse(a.expires_at)>clock),error:null};
      }
      if(table==='ei_push_subscriptions')return {data:subscriptions,error:null};
      if(table==='associes')return {data:members,error:null};
      if(table==='ei_entraineurs')return {data:[{user_id:trainerUser}],error:null};
      if(table==='participations_chevaux')return {data:participations,error:null};
      if(table==='ei_native_push_deliveries')return {data:[],error:null};
        if(table==='ei_push_deliveries'){
        if(operation==='insert'){
          const id=value.alert_id+'|'+value.subscription_id;
          if(deliveries.has(id))return {error:{code:'23505'}};
          deliveries.add(id);
        }
        return {data:null,error:null};
      }
      if(table==='ei_push_receipts')return {data:one?{id:'00000000-0000-4000-8000-000000000001'}:null,error:null};
      throw Error('Accès base non simulé : '+table);
    }
    return query;
  }
  const context={pmuVenue,deliveryVenue,compatibleDiscipline,courseDiscipline,courseNumber,pmuText,pmuCandidates,pmuResultCandidates,pmuNumber,programmeRaces,sameRace,sameStart,mergeEngagements,samePublishedRace,Date:ClockDate,Intl,Map,Set,URL,TextEncoder,Uint8Array,AbortSignal,Response,
    crypto:globalThis.crypto,btoa,console:{log(){},warn(){},error(){}},
    Deno:{env:{get:key=>key==='FCM_NATIVE_PILOT_ENABLED'?'false':key.includes('VAPID')?'test-only':''},serve(){}},
    createClient:()=>({from,rpc:async(name,args)=>{
      if(name==='ei_record_push_race_atomic'){
        const row=args.p_race,old=races.get(row.event_key)?.statut||'partant';
        races.set(row.event_key,{...row});
        if(args.p_bootstrap||old!=='partant'||!['np','non-partant'].includes(row.statut))return {data:0,error:null};
        const id='withdrawn:non-partant:'+row.event_key;
        if(alerts.has(id))return {data:0,error:null};
        alerts.set(id,{id,categorie:'withdrawn',cheval_slug:row.cheval_slug,created_at:new Date(clock).toISOString(),expires_at:new Date(clock+12*3600000).toISOString(),payload:{nom:row.cheval_nom,hippodrome:row.hippodrome,date:row.date_course,heure:args.p_heure,course:row.course,statut:row.statut,event_key:row.event_key}});
        return {data:1,error:null};
      }
      assert.equal(name,'ei_lancement_ouvert');return {data:true,error:null};}}),
    sendPushNotification:async(sub,message,_vapid,options)=>{sent.push({sub,message,options});return true;},
    fetch:async(url)=>{
      if(url.includes('editorial.json'))return {ok:true,json:async()=>structuredClone(editorial)};
      if(url.includes('chevaux.json'))return {ok:true,json:async()=>({horses:[{id:'moondance-okina',name:'MOONDANCE OKINA'}]})};
      if(url.includes('avant-arrivee.json'))return {ok:true,json:async()=>({})};
      throw Error('Aucun accès réseau réel autorisé : '+url);
    },
  };
  vm.createContext(context);vm.runInContext(javascript+'\nthis.dispatch=run;',context);
  await context.dispatch();
  assert.equal(alerts.size,1);
  if(comment){
    assert.equal(sent.length,commentEnabled&&!malformed?1:0,'Seul le destinataire entraîneur actif ayant accepté les réponses doit recevoir le commentaire');
    if(sent.length){assert.equal(sent[0].sub.endpoint,'https://push.example/visitor');assert.match(sent[0].message.title,/Nouveau commentaire/);assert.match(sent[0].message.url,/espace-entraineurs\/\?publication=1/);await context.dispatch();assert.equal(sent.length,1,'Pas de doublon de commentaire');}
    return;
  }
  if(diagnostic){
    assert.equal(sent.length,0,'Le test attend au moins 90 secondes');
    clock+=120000;
    await context.dispatch();
    assert.equal(sent.length,resultsEnabled&&!malformed?1:0,'Préférence désactivée et ciblage invalide ne doivent rien envoyer');
    if(sent.length){
      assert.equal(sent[0].sub.endpoint,'https://push.example/owner','Un seul compte doit recevoir le test');
      assert.match(sent[0].message.title,/Test automatique/);
      assert.equal(sent[0].options.urgency,'high');
      await context.dispatch();assert.equal(sent.length,1,'Le cron suivant ne doit pas renvoyer le test');
    }
    return;
  }
  if(quiet){
    assert.equal(sent.length,0,'Aucun envoi pendant la plage de silence');
    clock=Date.parse('2026-12-02T07:00:00Z');
    await context.dispatch();
  }
  assert.equal(sent.length,1);
  assert.equal(sent[0].sub.endpoint,'https://push.example/owner','Seul le détenteur associé doit recevoir le Push');
  assert.match(sent[0].message.title,/Non-partant/);
  assert.match(sent[0].message.url,/cheval=moondance-okina.*statut=non-partant/);
  assert.equal(sent[0].options.urgency,'high');
  assert.equal(sent[0].message.tag,[...alerts.values()][0].id);
  assert.ok(sent[0].options.ttl>0&&sent[0].options.ttl<=Math.floor((Date.parse([...alerts.values()][0].expires_at)-clock)/1000),
    'La notification doit expirer au plus tard avec l’alerte ou avant le silence nocturne');
  await context.dispatch();
  assert.equal(sent.length,1,'Le même appareil ne doit pas recevoir de doublon');
}
await dispatchScenario();
await dispatchScenario({quiet:true});
console.log('[OK] Moteur complet : 1 détenteur livré, autres associés et observateurs exclus, report à 8h et aucun doublon');
await dispatchScenario({diagnostic:true});
await dispatchScenario({diagnostic:true,resultsEnabled:false});
await dispatchScenario({diagnostic:true,malformed:true});
console.log('[OK] Test par le vrai moteur : délai de 90 secondes, ciblage d’un seul compte, préférence respectée et aucun doublon');
await dispatchScenario({comment:true});
await dispatchScenario({comment:true,commentEnabled:false});
await dispatchScenario({comment:true,malformed:true});
console.log('[OK] Commentaires privés : ciblage nominatif entraîneur, refus respecté et aucun doublon');


// Le récapitulatif de 10 h doit suivre les choix de chaque appareil, y compris
// les membres extérieurs actifs admis avant l'ouverture générale.
async function morningScenario(category='daily',launchOpen=false,rank='1'){
  const clock=Date.parse(category==='before15'?'2026-11-29T12:50:00+01:00':'2026-11-29T10:00:00+01:00');
  const specs=[
    {id:'both',scope:'mine',owned:['lucky-des-gaudines','memphis-belle']},
    {id:'one',scope:'mine',owned:['lucky-des-gaudines']},
    {id:'other',scope:'mine',owned:['other-horse']},
    {id:'all',scope:'all'},
    {id:'exterior',scope:'all',exterior:true},
    {id:'disabled',scope:'all',daily:false},
    {id:'not-pilot',scope:'all',exterior:true,pilot:false},
    {id:'inactive',scope:'all',exterior:true,active:false},
    {id:'anonymous',scope:'all',exterior:true,user:null},
    {id:'inactive-associate',scope:'all',active:false},
    {id:'non-pilot-associate',scope:'all',pilot:false},
    {id:'new-device',scope:'all',created:new Date(clock+1000).toISOString()},
  ];
  const subscriptions=specs.map(s=>({id:s.id,user_id:s.user===null?null:s.id,
    audience:s.exterior?'visitor':'associate',scope:s.scope,daily:s.daily!==false,
    before15:true,results:true,private_news:true,public_news:true,
    created_at:s.created||'2026-11-28T12:00:00Z',endpoint:'https://push.example/'+s.id}));
  const members=specs.filter(s=>s.active!==false&&s.user!==null)
    .map(s=>({user_id:s.id,type_compte:s.exterior?'exterieur':'associe'}));
  const pilots=specs.filter(s=>s.pilot!==false&&s.user!==null).map(s=>({user_id:s.id}));
  const participations=specs.flatMap(s=>(s.owned||[]).map(slug=>({user_id:s.id,cheval_slug:slug})));
  const editorial={engagements:{
    'lucky-des-gaudines':[{date:'2026-11-29',hippodrome:'Beaumont-de-Lomagne',heure:'13:05',statut:'partant'}],
    'memphis-belle':[{date:'2026-11-29',hippodrome:'Reims',heure:'13:30',statut:'partant'},
      {date:'2026-11-29',hippodrome:'Châteaubriant',statut:'forfait'}],
    'other-horse':[{date:'2026-11-29',hippodrome:'Vincennes',statut:'declare'}],
  },performances:{}};
  const alerts=new Map(),deliveries=new Map(),sent=[];
  const races=Object.entries(editorial.engagements).flatMap(([slug,events])=>events.map(e=>fixtureRace(slug,e)));
  if(category!=='daily'&&category!=='before15')alerts.set('fixture:'+category,{
    id:'fixture:'+category,categorie:category,cheval_slug:'lucky-des-gaudines',
    created_at:new Date(clock).toISOString(),expires_at:new Date(clock+3600000).toISOString(),
    payload:{nom:'LUCKY DES GAUDINES',date:'2026-11-29',official:true,rang:rank,hippodrome:'Beaumont-de-Lomagne'},
  });
  class ClockDate extends Date{constructor(value){super(value??clock);}static now(){return clock;}}
  function from(table){
    let operation='select',value,one=false,firstDay='',start=0,end=Infinity;const filters=[];
    const query={
      select(){return query;},
      gte(k,v){if(k==='date_course')firstDay=v;return query;},
      range(first,last){start=first;end=last+1;return query;},
      eq(k,v){filters.push([k,v]);return query;},in(){return query;},
      gt(){return query;},lte(){return query;},is(){return query;},order(){return query;},limit(n){end=start+n;return query;},
      maybeSingle(){one=true;return query;},single(){one=true;return query;},
      upsert(v){operation='upsert';value=v;return query;},
      insert(v){operation='insert';value=v;return query;},
      update(v){operation='update';value=v;return query;},
      then(resolve,reject){return Promise.resolve().then(()=>{
        if(table==='ei_contributions_engagements'||table==='ei_effectif_gestion')return {data:[],error:null};
        if(table==='ei_push_races')return {data:races.filter(r=>r.date_course>=firstDay)
          .sort((a,b)=>a.event_key.localeCompare(b.event_key)).slice(start,end),error:null};
        if(table==='ei_push_alerts'){
          if(operation==='upsert'){
            if(!alerts.has(value.id))alerts.set(value.id,{...value,created_at:new Date(clock).toISOString()});
            return {error:null};
          }
          return {data:[...alerts.values()],error:null};
        }
        if(table==='ei_push_subscriptions')return {data:subscriptions,error:null};
        if(table==='associes')return {data:members,error:null};
        if(table==='ei_lancement_pilotes')return {data:pilots,error:null};
        if(table==='ei_contributeurs')return {data:[],error:null};
        if(table==='participations_chevaux')return {data:participations,error:null};
        if(table==='ei_push_receipts')return {data:one?{id:'fixture-receipt'}:[{accepted_at:new Date(clock).toISOString(),shown_at:new Date(clock).toISOString()}],error:null};
        if(table==='ei_native_push_deliveries')return {data:[],error:null};
        if(table==='ei_push_deliveries'){
          const id=operation==='insert'?value.alert_id+'|'+value.subscription_id:
            filters.find(([k])=>k==='alert_id')?.[1]+'|'+filters.find(([k])=>k==='subscription_id')?.[1];
          const previous=deliveries.get(id);
          if(operation==='insert'){
            if(previous)return {error:{code:'23505'}};
            deliveries.set(id,{attempts:1,updated_at:new Date(clock).toISOString(),...value});
          }else if(operation==='update')deliveries.set(id,{...previous,...value});
          return {data:previous||null,error:null};
        }
        throw Error('Table non simulée : '+table);
      }).then(resolve,reject);},
    };return query;
  }
  const context={pmuVenue,deliveryVenue,compatibleDiscipline,courseDiscipline,courseNumber,pmuText,pmuCandidates,pmuResultCandidates,pmuNumber,programmeRaces,sameRace,sameStart,mergeEngagements,samePublishedRace,Date:ClockDate,Intl,Map,Set,URL,TextEncoder,Uint8Array,AbortSignal,Response,
    crypto:globalThis.crypto,btoa,console:{log(){},warn(){},error(){}},
    Deno:{env:{get:key=>key==='FCM_NATIVE_PILOT_ENABLED'?'false':key.includes('VAPID')?'test-only':''},serve(){}},
    createClient:()=>({from,rpc:async(name,args)=>{
      if(name==='ei_record_push_race_atomic'){assert.ok(args.p_race.event_key);return {data:0,error:null};}
      if(name==='ei_claim_result_delivery'){const key=args.p_alert_id+'|'+args.p_channel+'|'+args.p_recipient_id;if(deliveries.has(key))return {data:false,error:null};deliveries.set(key,{state:'sending'});return {data:true,error:null};}
      assert.equal(name,'ei_lancement_ouvert');return {data:launchOpen,error:null};}}),
    sendPushNotification:async(sub,message)=>{sent.push({sub,message});return true;},
    fetch:async(url)=>{
      if(url.includes('editorial.json'))return {ok:true,json:async()=>structuredClone(editorial)};
      if(url.includes('avant-arrivee.json'))return {ok:true,json:async()=>({})};
      if(url.includes('chevaux.json'))return {ok:true,json:async()=>({horses:[
        {id:'lucky-des-gaudines',name:'LUCKY DES GAUDINES'},
        {id:'memphis-belle',name:'MEMPHIS BELLE'},{id:'other-horse',name:'OTHER HORSE'}]})};
      if(url.startsWith('https://online.turfinfo.api.pmu.fr/'))return {ok:true,status:200,json:async()=>({reunions:[]})};
      throw Error('Réseau réel interdit : '+url);
    },
  };
  vm.createContext(context);vm.runInContext(javascript+'\nthis.dispatch=run;',context);
  await context.dispatch();
  const relevant=sent.filter(x=>x.message.tag===(category==='daily'?'daily:2026-11-29':category==='before15'?'before15:lucky-des-gaudines|2026-11-29|beaumont-de-lomagne':category==='results'?'results:lucky-des-gaudines|2026-11-29|beaumontdelomagne|rank:'+rank:'fixture:'+category));
  const expected=category==='daily'?['all','both','exterior','one']:
    category==='private_news'?['both','one']:['all','both','disabled','exterior','one'];
  if(category!=='private_news')expected.push('non-pilot-associate');
  if(launchOpen&&category!=='private_news')expected.push('not-pilot','anonymous');
  expected.sort();
  if(category==='results'&&rank==='NP')expected.length=0;
  assert.deepEqual(relevant.map(x=>x.sub.endpoint.split('/').at(-1)).sort(),expected,
    category+' : choix respectés, extérieurs actifs admis, anonymes et comptes non admis exclus');
  if(category==='daily'){
    const alert=alerts.get('daily:2026-11-29');
    assert.equal(alert.payload.partants.length,2,'Les forfaits et simples déclarés sont exclus');
    const one=relevant.find(x=>x.sub.endpoint.endsWith('/one')).message;
    assert.match(one.body,/LUCKY DES GAUDINES/);
    assert.doesNotMatch(one.body,/MEMPHIS BELLE|Châteaubriant|Vincennes/);
    assert.match(relevant.find(x=>x.sub.endpoint.endsWith('/all')).message.body,/MEMPHIS BELLE/);
  }
  const firstCount=sent.length;
  await context.dispatch();
  assert.equal(sent.length,firstCount,'Aucun doublon au cron suivant');
}
await morningScenario();
await morningScenario('before15');
await morningScenario('results');
await morningScenario('private_news');
for(const category of ['daily','before15','results','private_news'])await morningScenario(category,true);
await morningScenario('results',true,'NP');
await morningScenario('results',false,'NP');
console.log('[OK] Aucun envoi de résultat pour un non-partant NP, avant et après ouverture');
console.log('[OK] Ouverture anticipée : RPC serveur, comptes non pilotes et visiteurs publics admis, comptes inactifs et données privées exclus');
console.log('[OK] Synthèse de 10 h avant ouverture : partants seuls, tous/mes chevaux, extérieurs admis, préférences, comptes actifs, confidentialité et aucun doublon');


