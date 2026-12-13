import {venueKey as venue} from "../../supabase/functions/_shared/hippodromes.ts";
import {courseDiscipline,courseNumber,courseTitle} from "../../supabase/functions/_shared/course-identity.ts";
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const source=readFileSync(new URL('../../supabase/functions/push-dispatch/complementary-results.ts',import.meta.url),'utf8');
const context={Date,venue,courseDiscipline,courseNumber,courseTitle};vm.runInNewContext(stripTypeScriptTypes(source.replace(/^import .*;\n/gm,'')).replace(/^export /gm,'')+'\nthis.find=orneCourseCandidates;this.parse=ornePublishedPerformance;',context);
const event={date:'2026-12-07',hippodrome:'Bordeaux',prix:'Prix Audit',course:'R8C2',numero:9};
const url='https://www.ornecourses.com/course.php?id=1234';
const programme=`<div class="hippo"><div class="hippo-name">LE BOUSCAT</div><table class="ct"><tr onclick="location.href='course.php?id=1234'"><td class="td-num"><span>2</span></td><td><div class="lib-name">PRIX AUDIT</div></td></tr></table></div>`;
const data={'@type':'SportsEvent',name:'PRIX AUDIT',startDate:'2026-12-07T13:40:00+01:00',eventStatus:'https://schema.org/EventCompleted',url,location:{name:'LE BOUSCAT'}};
const rows=[...Array(12)].map((_,i)=>`<tr><td>${i+1}</td><td>${i===11?9:i>=8?i+2:i+1}</td><td>${i===11?'CHEVAL AUDIT':'AUTRE '+i}</td><td>A. Auditeur</td><td>B. Auditeur</td></tr>`).join('');
const html=(meta=data,body=rows,label='Résultats officiels')=>`<script type="application/ld+json">${JSON.stringify(meta)}</script><h2>${label}</h2><table><thead><tr><th>Pl.</th><th>N°</th><th>Cheval</th><th>Driver</th><th>Entraîneur</th></tr></thead><tbody>${body}</tbody></table>`;
const parse=(raw=html(),e=event,name='CHEVAL AUDIT')=>context.parse(raw,url,e,name,Date.parse('2026-12-07T16:00:00Z'));
assert.deepEqual([...context.find(programme,event)],[url]);
assert.equal(context.find(programme,{...event,course:'R8C3'}).length,0);
assert.equal(context.find(programme,{...event,hippodrome:'Vincennes'}).length,0);
assert.equal(context.find(programme,{...event,prix:'Autre prix'}).length,0);
assert.deepEqual([...context.find(programme.replace("PRIX AUDIT","PRIX AUDIT (GROUPE A)"),{...event,course:'R9C2'})],[url]);
assert.equal(context.find(programme.replace("PRIX AUDIT","PRIX AUDIT (GROUPE A)"),{...event,prix:"PRIX AUDIT (GR B)"}).length,0);
const result=parse();assert.equal(result.rang,'0');assert.equal(result.classement_reel,12);assert.equal(result.numero,9);assert.equal(result.arrivee.length,12);
assert.equal(parse(html({...data,eventStatus:'https://schema.org/EventScheduled'})),null,'Aucun pronostic ou état provisoire');
assert.equal(parse(html(data,rows,'Analyse générée automatiquement')),null,'Aucune interprétation d’analyse');
assert.equal(parse(html({...data,startDate:'2026-12-06T13:40:00+01:00'})),null,'Date exacte');
assert.equal(parse(html({...data,location:{name:'Vincennes'}})),null,'Hippodrome exact');
assert.equal(parse(html({...data,name:'Autre prix'})),null,'Prix exact');
assert.equal(parse(html(),event,'HOMONYME'),null,'Nom et numéro conjointement');
assert.equal(parse(html(),{...event,numero:10}),null,'Pas de résultat d’un autre cheval');
assert.equal(parse(html(data,rows.replace('<td>12</td><td>9</td>','<td>Arr</td><td>9</td>'))),null,'Arr ne prouve ni DAI, ni T, ni non-partant');
const withDai=html(data,rows.replace('<td>12</td><td>9</td>','<td>DAI</td><td>9</td>'));
assert.equal(parse(withDai,{...event,type:'Attelé'}).rang,'DAI');
assert.equal(parse(withDai,{...event,type:'Plat'}),null);
assert.equal(parse(html(data,rows+rows)),null,'Numéros dupliqués refusés');
assert.equal(parse(html(),{...event,partants:Array(16).fill({})}),null,'Liste incomplète refusée');
assert.equal(context.parse(html(),'https://other.example/course.php?id=1234',event,'CHEVAL AUDIT'),null,'Origine limitée');
// Exercise the actual scheduled producer with a fake DB and bounded HTML fetches.
const dispatcher=readFileSync(new URL('../../supabase/functions/push-dispatch/index.ts',import.meta.url),'utf8');
const producer=dispatcher.slice(dispatcher.indexOf('async function complementaryOfficialAlerts('),dispatcher.indexOf('// Précontrôle avant les départs.'));
async function produce({existing=false,statut='partant',age=80,body=html(),number=9}={}){
 const requests=[],saved=[];const now=Date.parse(data.startDate)+age*60000;
 const fake={Date,Map,Error,AbortSignal,console:{info(){},warn(){}},CONFIRMED:new Set(['partant']),
  orneCourseCandidates:context.find,ornePublishedPerformance:context.parse,
  cancelledRace:()=>false,pmuNumber:v=>Number.isInteger(Number(v))&&Number(v)>0,
  parisDeparture:(date,time)=>date+'T'+time+':00+01:00',esc:v=>String(v),iso:v=>new Date(v).toISOString(),displayRank:v=>v,
  sb:{from(){return {select(){return this;},eq(){return this;},async maybeSingle(){return {data:existing?{payload:{official:true}}:null,error:null};}};}},
  fetch:async target=>{requests.push(target);return {ok:true,headers:{get:()=> 'text/html'},text:async()=>target.includes('course.php')?body:programme};},
  saveAlert:async a=>saved.push(a)};
 vm.runInNewContext(stripTypeScriptTypes(producer)+'\nthis.produce=complementaryOfficialAlerts;',fake);
 await fake.produce({engagements:{audit:[{...event,heure:'13:40',statut,numero:number}]}},{audit:'CHEVAL AUDIT'},now);
 return {requests,saved};
}
const produced=await produce();assert.equal(produced.saved.length,1);assert.equal(produced.requests.length,2);
assert.equal(produced.saved[0].id,'results:audit|2026-12-07|bordeaux');
assert.equal(produced.saved[0].payload.performance.classement_reel,12);
assert.equal((await produce({existing:true})).requests.length,0,'Résultat déjà officiel : aucune répétition');
for(const options of [{statut:'forfait'},{statut:'engage'},{age:10},{age:750}])assert.equal((await produce(options)).requests.length,0,JSON.stringify(options));
assert.equal((await produce({number:10})).saved.length,0,'Le moteur ne diffuse pas une arrivée mal appariée');
assert.equal((await produce({body:html({...data,eventStatus:'https://schema.org/EventScheduled'})})).saved.length,0);
console.log('[OK] Source PMH et vrai producteur : identité/date/numéro, classement réel, aucune prédiction, DAI déduite ou répétition');
