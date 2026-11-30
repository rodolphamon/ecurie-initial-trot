import assert from 'node:assert/strict';
import {normalizeEngagement, supportsShoeing} from '../docs/application/contribution/engagement-rules.js';

const original = {date:'2026-12-04',hippodrome:'Mauquenchy',prix:'Prix test',statut:'engage',ferrure:'F4',numero:4,source_description:'Source conservée'};
assert.equal(normalizeEngagement(original).ferrure,undefined);
assert.equal(original.ferrure,'F4','Ne pas modifier les données d’origine avant publication');
for (const statut of ['engage','forfait','elimine','non-partant','qualification',undefined]) {
  assert.equal(normalizeEngagement({...original,statut}).ferrure,undefined);
  assert.equal(supportsShoeing({...original,statut}),false);
}
for (const statut of ['declare','partant']) {
  assert.equal(normalizeEngagement({...original,statut,ferrure:' pa '}).ferrure,'PA');
  assert.equal(normalizeEngagement({...original,statut,ferrure:undefined}).ferrure,undefined,'Aucune ferrure inventée');
  assert.equal(normalizeEngagement({...original,statut},true).ferrure,undefined,'Pas de ferrure au galop');
}
for (const statut of ['forfait','elimine']) {
  const clean=normalizeEngagement({...original,statut,jockey:'A',driver:'B',monte:'C'});
  for (const key of ['jockey','driver','monte']) assert.equal(clean[key],undefined);
  assert.equal(clean.date,original.date);assert.equal(clean.numero,4);assert.equal(clean.source_description,original.source_description);
}
assert.equal(normalizeEngagement({...original,statut:'partant',monte:'Monte confirmée'}).driver,'Monte confirmée');
assert.equal(normalizeEngagement({...original,statut:'partant',monte:'Jockey confirmé',corde:11},true).jockey,'Jockey confirmé');
assert.equal(normalizeEngagement({...original,statut:'partant',corde:11},true).corde,11);
console.log('[OK] Saisie : ferrure aux seuls stades déclaré/partant, aucune valeur inventée, monte retirée sur forfait/éliminé et autres champs conservés');
