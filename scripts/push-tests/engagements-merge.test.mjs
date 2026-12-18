import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mergeEngagements, samePublishedRace} from '../../docs/chevaux/assets/engagements-merge.js';

const course = {
  date: '2026-12-19', course: 'R9C5', hippodrome: 'Bordeaux', prix: 'Prix du Bouscat', type: 'Plat',
  statut: 'partant', numero: 8, corde: 3, heure: '16:40', verification_pmu_le: '2026-12-18T16:00:00Z',
};

test('a contribution does not hide a different race or an empty list', () => {
  const older = {...course, date: '2026-12-18'};
  assert.deepEqual(mergeEngagements([course], [older]), [course, older]);
  assert.deepEqual(mergeEngagements([course], []), [course]);
});

test('an older contribution cannot undo verified time, bib or draw', () => {
  const older = {...course, course: 'R10C5', hippodrome: 'Bordeaux-Le Bouscat',
    prix: 'Prix du partenaire (Prix du Bouscat)', heure: '16:30', corde: 7, numero: 6,
    verification_pmu_le: '2026-12-18T15:00:00Z', entraineur: 'Entraîneur renseigné'};
  const merged = mergeEngagements([course], [older]);
  assert.deepEqual(merged, [{...course, entraineur: older.entraineur}]);
  assert.deepEqual(mergeEngagements(merged, [older]), merged);
});

test('an official scratch stays visible without a runner bib or draw', () => {
  const [race] = mergeEngagements([course], [{...course, statut: 'forfait'}]);
  assert.equal(race.statut, 'forfait');
  assert.equal(race.numero, undefined);
  assert.equal(race.corde, undefined);
});

test('incompatible meeting identities stay separate and trot never has a draw', () => {
  assert.equal(samePublishedRace(course, {...course, course: 'R9C6'}), false);
  assert.equal(samePublishedRace(course, {...course, type: 'Attelé'}), false);
  assert.equal(samePublishedRace({...course, id_course_geny: '123'}, {...course, id_course_geny: '456'}), false);
  const [race] = mergeEngagements([{...course, type: 'Attelé'}], []);
  assert.equal(race.corde, undefined);
});
