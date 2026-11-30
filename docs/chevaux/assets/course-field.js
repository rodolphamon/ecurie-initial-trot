(function(){
'use strict';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const venue=value=>({'PARISLONGCHAMP':'LONGCHAMP','PARIS LONGCHAMP':'LONGCHAMP','DEAUVILLE CLAIREFONTAINE':'CLAIREFONTAINE','ROYAN ATLANTIQUE':'ROYAN LA PALMYRE','TOULOUSE':'LA CEPIERE','TOULOUSE LA CEPIERE':'LA CEPIERE'}[norm(value)]||norm(value));
function markup(event,horse,courses,id){
  if(!['declare','partant'].includes(event.statut)||event.reunion_annulee)return '';
  const includesHorse=rows=>Array.isArray(rows)&&rows.length>0&&rows.some(p=>norm(p.cheval)===norm(horse.name)
    &&(!event.numero||Number(event.numero)===Number(p.numero)));
  const matches=courses.filter(c=>c.cheval_slug===horse.id&&c.date===event.date
    &&venue(c.hippodrome)===venue(event.hippodrome)
    &&(!event.course||String(event.course).toUpperCase()===c.course||
      (/^C\d+$/.test(c.course)&&String(event.course).toUpperCase().endsWith(c.course)&&norm(c.prix)===norm(event.prix)))
    &&includesHorse(c.partants));
  const course=includesHorse(event.partants)?{partants:event.partants,provisoire:false}:matches.length===1?matches[0]:null;
  const opened=new URLSearchParams(location.search).get('partants')===event.date;
  const galop=/plat|obstacle|haies|steeple|cross|galop/i.test(String(event.type||event.discipline||'')) || course?.partants.some(p=>p.corde!=null);
  const showWeight=galop&&course?.partants.some(p=>p.poids!=null&&p.poids!=='');
  const weight=p=>p.poids==null||p.poids===''?'—':String(p.poids).replace('.',',')+(String(p.poids).includes('kg')?'':' kg');
  const rows=course?course.partants.map(p=>'<tr'+(norm(p.cheval)===norm(horse.name)?' class="ei-field-current"':p.non_partant?' class="ei-field-non-partant"':'')+'><td>'+esc(p.numero)+'</td><td>'+esc(p.cheval)+(p.non_partant?' · Non partant':'')+'</td>'+(galop?'<td>'+esc(p.corde??'—')+'</td>':'')+'<td>'+esc(p.driver||p.jockey||'—')+'</td>'+(showWeight?'<td>'+esc(weight(p))+'</td>':'')+'</tr>').join(''):'';
  return '<details class="ei-course-field"'+(opened?' open':'')+'><summary>Partants de la course</summary>'+(course
    ?(course.provisoire?'<p class="ei-field-waiting">Liste en cours de finalisation.</p>':'')+'<div class="ei-field-scroll" id="'+esc(id)+'" role="region" aria-label="Liste des partants, défilement horizontal" tabindex="0"><table class="ei-field-table"><thead class="'+(galop?'ei-field-head-visible':'ei-field-head')+'"><tr><th>'+(galop?'N° tapis':'Numéro')+'</th><th>Cheval</th>'+(galop?'<th>Corde</th>':'')+'<th>'+(galop?'Jockey':'Monte')+'</th>'+(showWeight?'<th>Poids</th>':'')+'</tr></thead><tbody>'+rows+'</tbody></table></div><input class="ei-field-slider" type="range" min="0" max="100" step="any" value="0" aria-label="Faire défiler les partants vers la droite ou la gauche" aria-controls="'+esc(id)+'" hidden>'
    :'<p class="ei-field-waiting">Liste officielle à venir.</p>')+'</details>';
}
let jumped=false;
function init(root=document){
  for(const view of root.querySelectorAll('.ei-course-field')){
    if(view.dataset.initialized)continue;
    view.dataset.initialized='true';
    const scroller=view.querySelector('.ei-field-scroll'),slider=view.querySelector('.ei-field-slider');
    if(!scroller||!slider)continue;
    const sync=()=>{const max=scroller.scrollWidth-scroller.clientWidth;slider.hidden=max<=1;slider.value=max>0?String(100*scroller.scrollLeft/max):'0';};
    scroller.addEventListener('scroll',sync,{passive:true});
    slider.addEventListener('input',()=>{scroller.scrollLeft=(scroller.scrollWidth-scroller.clientWidth)*Number(slider.value)/100;});
    view.addEventListener('toggle',sync);
    new ResizeObserver(sync).observe(scroller);
    sync();
    if(view.open&&new URLSearchParams(location.search).get('partants')&&!jumped){
      jumped=true;
      requestAnimationFrame(()=>view.scrollIntoView({block:'start'}));
    }
  }
}
window.EICourseField={markup,init};
})();
