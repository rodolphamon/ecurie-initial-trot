// Régression : le secours PMU publie le détail avant le départ de la notification.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
async function load(path){
  return import(new URL(path,import.meta.url).href);
}
const {pmuPerformance,pmuAllocation}=await load('../supabase/functions/push-dispatch/pmu-performance.ts');
const {publicPerformance}=await load('../supabase/functions/public-race-results/projection.ts');
const event={date:'2026-11-26',hippodrome:'Mauquenchy',course:'R4C4',driver:'Sébastien OLIVIER',ferrure:'F4',surface:'Sable',type_course:'Course E'};
const race={arriveeDefinitive:true,ordreArrivee:[[14],[13],[12]],discipline:'ATTELE',distance:2850,
  libelle:'Prix de test',nombreDeclaresPartants:15,montantTotalOffert:21000,montantOffert3eme:2940};
const runners=[{numPmu:14,nom:'PREMIERE',driver:'A. DRIVER'},{numPmu:13,nom:'DEUXIEME',driver:'B. DRIVER'},
  {numPmu:12,nom:'MOONDANCE OKINA',driver:'S. OLIVIER',entraineur:'B. MARIE',handicapDistance:2875,reductionKilometrique:77400}];
const performance=pmuPerformance(event,race,runners,12,'MOONDANCE OKINA');
assert.equal(performance.rang,'3');
assert.equal(performance.distance,2875,'Distance propre au cheval, avec recul');
assert.equal(performance.reduction_km,'1′17″4');
assert.equal(performance.allocation,21000);
assert.equal(performance.allocation_place,2940);
assert.equal(performance.driver,'Sébastien OLIVIER');
assert.equal(performance.arrivee[2].driver,'Sébastien OLIVIER');
const payload={date:event.date,hippodrome:event.hippodrome,rang:'3',performance,private_email:'secret',user_id:'secret'};
const projected=publicPerformance(payload);
assert.equal(projected.arrivee.length,3);
assert.equal(projected.partants,15);
assert.equal(projected.ferrure,'F4');
assert.equal(projected.course_url,'https://www.equidia.fr/courses/2026-11-26/R4/C4');
assert.equal(projected.private_email,undefined);
assert.equal(projected.user_id,undefined);
const pmhPerformance={...performance,rang:'0',classement_reel:12,
 source_url:'https://www.ornecourses.com/course.php?id=1234',
 source_description:'OrneCourses — tableau des résultats officiels'};
const pmhPublic=publicPerformance({...payload,rang:'0',performance:pmhPerformance});
assert.equal(pmhPublic.course_url,pmhPerformance.source_url);
assert.equal(pmhPublic.video_url,undefined,'Aucun replay Equidia inventé pour une course PMH');
assert.equal(pmhPublic.video_source,'result_page');
assert.equal(pmhPublic.classement_reel,12);
assert.equal(publicPerformance({...payload,rang:'0',performance:{...pmhPerformance,source_url:'https://evil.example/course'}}).source_url,undefined,'Source publique limitée');
assert.equal(publicPerformance({...payload,performance:{...performance,date:'2026-11-25'}}).arrivee,undefined);
assert.equal(publicPerformance({...payload,rang:'2'}).arrivee,undefined,'Pas de détail attaché à un autre classement');
assert.equal(pmuPerformance(event,{...race,arriveeDefinitive:false},runners,12,'MOONDANCE OKINA'),null);
assert.equal(pmuPerformance(event,race,runners,12,'AUTRE CHEVAL'),null);
assert.equal(pmuPerformance(event,race,runners.slice(1),12,'MOONDANCE OKINA'),null,'Aucune arrivée inventée si un participant manque');
const tied=pmuPerformance(event,{...race,ordreArrivee:[[12,14],[13]]},runners,12,'MOONDANCE OKINA');
assert.deepEqual(tied.arrivee.map(r=>r.rang),[1,1,3]);
assert.equal(tied.allocation_place,undefined,'Pas de barème individuel appliqué aux ex aequo');
const incidentRunners=runners.map(r=>r.numPmu===12?{...r,incident:'DISQUALIFIE'}:r);
const incidentRace={...race,ordreArrivee:[[14],[13]]};
const disqualified=pmuPerformance(event,incidentRace,incidentRunners,12,'MOONDANCE OKINA');
assert.equal(disqualified.rang,'DAI');
assert.equal(disqualified.allocation_place,0);
assert.equal(disqualified.reduction_km,undefined,'Pas de chrono classé inventé pour un DAI');
assert.equal(pmuPerformance(event,incidentRace,runners,12,'MOONDANCE OKINA'),null,'Absent du classement ne signifie pas DAI');
assert.equal(pmuPerformance(event,incidentRace,incidentRunners.map(r=>({...r,statut:'NON_PARTANT'})),12,'MOONDANCE OKINA'),null,'Un NP ne devient pas DAI');
assert.equal(pmuPerformance(event,{...incidentRace,discipline:'PLAT'},incidentRunners,12,'MOONDANCE OKINA'),null,'Disqualification trot seulement');
console.log('[OK] Détails PMU, identité, recul, ex aequo, projection publique sans donnée privée');

// Même contrat pour les deux producteurs : vrais montants aux 6e/7e places,
// zéro hors des places payées, aucune estimation si le barème ne correspond pas.
const allocationCases=[
  ['ATTELE',40000,[18000,10000,5600,3200,2000],6,800],
  ['MONTE',40000,[18000,10000,5600,3200,2000],7,400],
  ['ATTELE',40000,[18000,10000,5600,3200,2000],8,0],
  ['PLAT',17300,[8650,3287,2422,1557,692],6,432],
  ['PLAT',17300,[8650,3288,2422,1557,692],7,259],
  ['HAIE',21000,[9660,4830,2730,1890,945],7,315],
  ['STEEPLE_CHASE',100000,[45000,22000,13000,9000,5000],6,3500],
  ['PLAT',8000,[4000,1600,1200,800,400],6,0],
  ['PLAT',17300,[8650,3287,2422,1557,null],6,null],
  ['PLAT',17300,[8600,3200,2400,1500,600],7,null],
  ['ATTELE',40000,[18000,10000,5600,3200,2000],0,null],
].map(([discipline,total,amounts,rank,expected])=>({race:{discipline,montantTotalOffert:total,
  ...Object.fromEntries(['1er','2eme','3eme','4eme','5eme'].map((suffix,i)=>['montantOffert'+suffix,amounts[i]]))},rank,expected}));
for(const c of allocationCases)assert.equal(pmuAllocation(c.race,c.rank),c.expected,JSON.stringify(c));
const eightRunners=Array.from({length:8},(_,i)=>({numPmu:i+1,nom:'CHEVAL '+(i+1)}));
const eightRace={...allocationCases[0].race,arriveeDefinitive:true,ordreArrivee:eightRunners.map(r=>[r.numPmu])};
const sixth=pmuPerformance(event,eightRace,eightRunners,6,'CHEVAL 6');
assert.equal(sixth.allocation_place,800);
const eighth=pmuPerformance(event,eightRace,eightRunners,8,'CHEVAL 8');
assert.equal(eighth.allocation_place,0);
assert.equal(publicPerformance({...eighth,performance:eighth}).allocation_place,0,'Le zéro vérifié reste public');
const tiedSixth=pmuPerformance(event,{...eightRace,ordreArrivee:[[1],[2],[3],[4],[5],[6,7],[8]]},eightRunners,6,'CHEVAL 6');
assert.equal(tiedSixth.allocation_place,undefined,'Le complément ne doit pas inventer un gain ex aequo');
execFileSync('python',['-c',`
import json,sys
sys.path.insert(0,'scripts')
from monitor_pmu_results import allocation_at_rank,add_official_details
cases=json.load(sys.stdin)
for c in cases:
    assert allocation_at_rank(c['race'],c['rank'])==c['expected'], c
race={**cases[0]['race'],'ordreArrivee':[[1],[2],[3],[4],[5],[6],[7],[8]]}
perf={}
add_official_details(perf,race,{'numPmu':8},8)
assert perf['allocation_place']==0
perf={'allocation_place':0}
add_official_details(perf,race,{'numPmu':6},6)
assert perf['allocation_place']==0
`],{cwd:fileURLToPath(new URL('..',import.meta.url)),input:JSON.stringify(allocationCases),stdio:['pipe','pipe','pipe']});
console.log('[OK] Gains 6e/7e, arrondis, zéro, barèmes incomplets et ex aequo dans les deux producteurs');

const app=readFileSync(new URL('../docs/chevaux/assets/app.js',import.meta.url),'utf8');
const context={console,URL,AbortSignal,fetch:async url=>({ok:true,json:async()=>url.includes('raw.githubusercontent')
  ?{performances:{test:[{date:event.date,hippodrome:event.hippodrome,rang:'3e',officiel:true,driver:'Monte déjà vérifiée'}]}}
  :{performances:{test:[projected]}}})};
const normalize=app.slice(app.indexOf('function normalizeSearch('),app.indexOf('function searchDistance('));
const display=app.slice(app.indexOf('const displayRank='),app.indexOf('const horseSex='));
const fresh=app.slice(app.indexOf('function mergeArrivalDetails('),app.indexOf('async function loadCourseFields('));
vm.runInNewContext(normalize+display+fresh+';globalThis.fresh=freshPerformances;',context);
vm.runInNewContext(';globalThis.rank=displayRank;',context);
for(const [input,expected] of [['NP','NP'],['Non-partant','NP'],['DA','DAI'],['DAI','DAI'],['NC','0'],['non placé','0'],['12e','0'],['2e','2']])assert.equal(context.rank(input),expected);
console.log('[OK] Classements : NP reste non-partant, DA devient DAI, les non-classés et rangs au-delà de 9 restent à zéro');
const merged=await context.fresh({performances:{}});
assert.equal(merged.test.length,1);
assert.equal(merged.test[0].driver,'Monte déjà vérifiée','Préserver les valeurs déjà vérifiées');
assert.equal(merged.test[0].arrivee.length,3,'Compléter aussi un résultat déjà officiel');
console.log('[OK] Arrivée enrichie malgré une copie GitHub déjà officielle ou en cache');

// Vérifier l'intégration des deux producteurs et l'ordre avant sauvegarde/livraison.
const dispatch=readFileSync(new URL('../supabase/functions/push-dispatch/index.ts',import.meta.url),'utf8');
const pmu=dispatch.slice(dispatch.indexOf('const RESULT_PMU_BASES='),dispatch.indexOf('// Précontrôle avant les départs.'));
const identity=await load('../supabase/functions/_shared/course-identity.ts');
const pmuVenue=(await load('../supabase/functions/_shared/hippodromes.ts')).venueKey;
const alerts=new Map(), pmuQueries=[];
const producer={...identity,pmuVenue,pmuPerformance,pmuNumber:identity.programmeNumber,pmuText:identity.courseText,
  Date,Map,console:{log(){},warn(){}},CONFIRMED:new Set(['partant']),cancelledRace:()=>false,esc:String,
  displayRank:String,iso:value=>new Date(value).toISOString(),
  parisDeparture:()=>event.date+'T17:50:00Z',PMU_PROGRAM:'https://pmu.invalid',
  AbortSignal,
  async fetch(url){
    pmuQueries.push(url);
    // Le même producteur utilise désormais fetch directement pour le secours résultats.
    if(url.endsWith('/R10/C4/participants'))return {ok:true,json:async()=>({participants:runners})};
    assert.ok(url.endsWith('/programme/26112026'));
    return {ok:true,json:async()=>({reunions:[{numOfficiel:10,hippodrome:{libelleCourt:'MAUQUENCHY'},courses:[{...race,numOrdre:4}]}]})};
  },
  sb:{from(){return {select(){return this;},eq(_,id){return {async maybeSingle(){return {data:alerts.get(id)};}};}};}},
  async saveAlert(alert){alerts.set(alert.id,alert);},
};
vm.runInNewContext(stripTypeScriptTypes(pmu)+'\nthis.scan=pmuOfficialAlerts;',producer);
const declarations={engagements:{test:[{...event,course:'R9C4',statut:'partant',numero:12,heure:'18:50'}]}};
const checkAt=Date.parse(event.date+'T18:07:00Z');
assert.equal(await producer.scan(declarations,{test:'MOONDANCE OKINA'},checkAt),1);
assert.equal([...alerts.values()][0].payload.performance.course,'R10C4');
assert.equal([...alerts.values()][0].payload.performance.allocation_place,2940);
assert.equal([...alerts.values()][0].payload.performance.reduction_km,'1′17″4');
assert.ok(pmuQueries[1].endsWith('/R10/C4/participants'));
assert.equal(await producer.scan(declarations,{test:'MOONDANCE OKINA'},checkAt+60000),0);
assert.equal(alerts.size,1);
assert.ok(dispatch.includes('performance:official?p:undefined'));
console.log('[OK] Un résultat PMU sans alerte est enregistré avec gains et chrono, malgré un numéro de réunion divergent, une seule fois');

// Le secours offline doit être essayé quand online échoue, sans double notification.
alerts.clear();pmuQueries.length=0;
const availableFetch=producer.fetch;
producer.fetch=async url=>{
  if(url.startsWith('https://pmu.invalid')){pmuQueries.push(url);return {ok:false,status:503};}
  return availableFetch(url);
};
assert.equal(await producer.scan(declarations,{test:'MOONDANCE OKINA'},checkAt),1);
assert.ok(pmuQueries.some(url=>url.startsWith('https://offline.turfinfo.api.pmu.fr/rest/client/7')));
assert.equal(alerts.size,1);
assert.equal(await producer.scan(declarations,{test:'MOONDANCE OKINA'},checkAt+60000),0);
producer.fetch=availableFetch;


context.fetch=async url=>({ok:true,json:async()=>({performances:{mona:[...(url.includes('raw.githubusercontent')?[{date:'2026-12-07',hippodrome:'Bordeaux-Le Bouscat',rang:'0',officiel:true,reduction_km:'1:17.3'}]:[{date:'2026-12-07',hippodrome:'Bordeaux-Le Bouscat',rang:'0',officiel:true},{date:'2026-12-07',hippodrome:'Bordeaux',rang:'0',officiel:true}])]}})});
const unique=await context.fresh({performances:{mona:[{date:'2026-12-07',hippodrome:'Bordeaux',rang:'0',officiel:true}]}});
assert.equal(unique.mona.length,1,'Même course sous deux libellés : une seule ligne sur la fiche');
assert.equal(unique.mona[0].reduction_km,'1:17.3','Détail vérifié préservé');
console.log('[OK] Fiche : alias Bordeaux/Le Bouscat fusionnés sans supprimer les preuves historiques');

// Régression accueil : deux résultats officiels à la même date, mais pas à la même heure.
const homeSource=readFileSync(new URL('../docs/application/index.html',import.meta.url),'utf8');
const homeContext={};
vm.runInNewContext(homeSource.slice(homeSource.indexOf('function homePerformanceMinutes('),homeSource.indexOf('let homeDashboardLoading='))+'\nthis.compare=compareHomePerformances;this.minutes=homePerformanceMinutes;',homeContext);
const evening=[
 {slug:'le-roi-leon',p:{date:'2026-12-12',hippodrome:'Deauville',course:'R4C8',numero:2,officiel:true,rang:'4'}},
 {slug:'myrtille-marboula',p:{date:'2026-12-12',hippodrome:'Cagnes-sur-Mer',course:'R5C8',numero:7,officiel:true,rang:'5'}},
 {slug:'saturday-night',p:{date:'2026-12-12',hippodrome:'Deauville',course:'R4C8',numero:13,officiel:true,rang:'5'}}
];
const schedule={
 'le-roi-leon':[{date:'2026-12-12',hippodrome:'Deauville',course:'R4C8',numero:2,statut:'partant',heure:'19:46'}],
 'myrtille-marboula':[{date:'2026-12-12',hippodrome:'Cagnes/Mer',course:'R5C8',numero:7,statut:'partant',heure:'21:02'}],
 'saturday-night':[{date:'2026-12-12',hippodrome:'Deauville',course:'R4C8',numero:13,statut:'partant',heure:'19:46'}]
};
assert.equal([...evening].sort((a,b)=>homeContext.compare(a,b,schedule,{}))[0].slug,'myrtille-marboula','La dernière performance est celle de la course la plus tardive');
assert.equal([...evening].reverse().sort((a,b)=>homeContext.compare(a,b,schedule,{}))[0].slug,'myrtille-marboula','Indépendant de l’ordre du catalogue');
assert.equal(homeContext.minutes(evening[1],{},schedule),1262,'Repli sur les engagements de référence');
assert.equal(homeContext.minutes(evening[1],{'myrtille-marboula':[{...schedule['myrtille-marboula'][0],course:'R9C8'}]},{}),1262);
assert.equal(homeContext.minutes(evening[1],{'myrtille-marboula':[{...schedule['myrtille-marboula'][0],course:'R5C7'}]},{}),-1,'Ne pas reprendre l’heure d’une autre course');
assert.ok(homeContext.compare(evening[1],{...evening[0],p:{...evening[0].p,date:'2026-12-13'}},schedule,{})>0,'La date reste prioritaire');
assert.ok(homeSource.includes('past.sort((a,b)=>compareHomePerformances(a,b,editorial.engagements,referenceEngagements))'));
console.log('[OK] Accueil : dernière performance par date et heure, indépendamment de l’ordre du catalogue');

// Carte d'accueil : aucune ellipse sur le cheval, noms uniformes sans prénom inventé.
vm.runInNewContext(homeSource.slice(homeSource.indexOf('function homePersonNames('),homeSource.indexOf('let homeDashboardLoading='))+'\nthis.names=homePersonNames;',homeContext);
const people=(...args)=>JSON.parse(JSON.stringify(homeContext.names(...args)));
assert.deepEqual(people('Bruno MARIE','B. MARIE',[],['Bruno MARIE']),{rider:'Bruno MARIE',trainer:'Bruno MARIE'});
assert.deepEqual(people('Antoine HAMELIN','G.PANNIER',[],['Gilles PANNIER']),{rider:'Antoine HAMELIN',trainer:'Gilles PANNIER'});
assert.deepEqual(people('Antoine HAMELIN','G.PANNIER'),{rider:'A. HAMELIN',trainer:'G. PANNIER'});
assert.deepEqual(people('A. HAMELIN','Gilles PANNIER',['Autre HAMELIN','Antoine HAMELIN']),{rider:'A. HAMELIN',trainer:'G. PANNIER'});
assert.ok(homeSource.includes('grid-column:1/-1;grid-row:2;text-align:center'));
assert.ok(homeSource.includes('white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere'));
assert.ok(homeSource.includes('textContent=names.rider')&&homeSource.includes('textContent=names.trainer'));
console.log('[OK] Accueil : cheval entier centré, professionnels uniformisés, sans inventer de prénom');

// Liste et page des derniers résultats : chronologie réelle de la journée.
const chronologyContext={};
vm.runInNewContext(normalize+display+app.slice(app.indexOf('function recentRaceMinutes('),app.indexOf('function latestResults('))+'\nthis.compare=compareRecentResults;this.minutes=recentRaceMinutes;',chronologyContext);
const chronos=[
 ['le-roi-leon','LE ROI LEON','Deauville','R4C8',2,'4','19:46'],
 ['myrtille-marboula','MYRTILLE MARBOULA','Cagnes-sur-Mer','R5C8',7,'5','21:02'],
 ['on-lockdown','ON LOCKDOWN','Deauville','R4C5',10,'0','17:53'],
 ['saturday-night','SATURDAY NIGHT','Deauville','R4C8',13,'5','19:46'],
 ['victoria-secret','VICTORIA SECRET','Deauville','R4C1',4,'0','15:32']
];
const chronologyState={editor:{engagements:Object.fromEntries(chronos.map(([id,name,venue,course,numero,rang,heure])=>[id,[{date:'2026-12-12',hippodrome:id==='myrtille-marboula'?'Cagnes/Mer':venue,course,numero,heure,statut:'partant'}]]))}};
const chronologyRows=chronos.map(([id,name,hippodrome,course,numero,rang])=>({p:{id,name},result:{date:'2026-12-12',hippodrome,course,numero,rang}}));
const expectedChronology=['myrtille-marboula','le-roi-leon','saturday-night','on-lockdown','victoria-secret'];
assert.deepEqual([...chronologyRows].sort((a,b)=>chronologyContext.compare(chronologyState,a,b)).map(r=>r.p.id),expectedChronology);
assert.deepEqual([...chronologyRows].reverse().sort((a,b)=>chronologyContext.compare(chronologyState,a,b)).map(r=>r.p.id),expectedChronology);
assert.equal(chronologyContext.minutes(chronologyState,'myrtille-marboula',{...chronologyRows[1].result,course:'R5C7'}),-1);
assert.ok(app.includes('performances.sort((a,b)=>compareRecentResults(s,a,b))'));
console.log('[OK] Derniers résultats : heure de course décroissante, même course par classement');

// Gains de carrière : lecture du cumul absolu et mise à jour sans recharger la fiche.
const gainContext={money:n=>String(n)+' €'};
vm.runInNewContext(app.slice(app.indexOf('function updateCareerGains('),app.indexOf('function watchCareerGains('))+'\nthis.update=updateCareerGains;',gainContext);
const careerTarget={textContent:'72115 €'};
assert.equal(gainContext.update(careerTarget,{cheval_slug:'myrtille-marboula',gains:73415},'myrtille-marboula'),true);
assert.equal(careerTarget.textContent,'73415 €');
assert.equal(gainContext.update(careerTarget,{cheval_slug:'myrtille-marboula',gains:73415},'myrtille-marboula'),true);
assert.equal(careerTarget.textContent,'73415 €','Deux lectures du même cumul ne doublent pas les gains');
for(const row of [null,{cheval_slug:'other',gains:1},{cheval_slug:'myrtille-marboula',gains:null},{cheval_slug:'myrtille-marboula',gains:-1}]){
  assert.equal(gainContext.update(careerTarget,row,'myrtille-marboula'),false);
  assert.equal(careerTarget.textContent,'73415 €');
}
assert.ok(app.includes("stats('Gains en carrière',gains,'career-gains')"));
assert.ok(app.includes('horse(s);watchCareerGains(s);'));
assert.equal(gainContext.update(careerTarget,{cheval_slug:'myrtille-marboula',gains:72115,updated_at:'2026-12-12T10:00:00Z'},
  'myrtille-marboula','2026-12-12T22:00:00Z'),false);
assert.equal(careerTarget.textContent,'73415 €');
console.log('[OK] Gains de carrière : cumul absolu actualisé séparément et aucune addition répétée');
