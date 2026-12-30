const stages = new Map([['ENGAGE', 0], ['ENGAGEE', 0], ['PARTANT PROBABLE', 1],
  ['PARTANTE PROBABLE', 1], ['DECLARE', 2], ['DECLAREE', 2], ['PARTANT', 3], ['PARTANTE', 3]]);
const withdrawn = new Set(['FORFAIT', 'ELIMINE', 'ELIMINEE', 'NON PARTANT', 'NON PARTANTE', 'NP', 'ANNULE', 'ANNULEE']);
const references = ['id_course_pmu', 'id_course_france_galop', 'id_course_geny', 'id_course_letrot'];
const aliases = {
  BORDEAUXLEBOUSCAT: 'BORDEAUX', BORDEAUXBOUSCAT: 'BORDEAUX', LEBOUSCAT: 'BORDEAUX', BOUSCAT: 'BORDEAUX',
  CAGNES: 'CAGNESSURMER', CAGNESMER: 'CAGNESSURMER', PARISLONGCHAMP: 'LONGCHAMP',
  DEAUVILLECLAIREFONTAINE: 'CLAIREFONTAINE', ROYANATLANTIQUE: 'ROYANLAPALMYRE',
  LACEPIERE: 'TOULOUSE', TOULOUSELACEPIERE: 'TOULOUSE', PARISVINCENNES: 'VINCENNES',
};

const normal = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const venue = value => {
  const key = normal(value).replace(/^HIPPODROME (?:DE|DU|DES) /, '').replaceAll(' ', '');
  return aliases[key] ?? key;
};
const number = race => Number(String(race.course ?? '').trim().match(/^(?:R\d+)?C(\d+)$/i)?.[1] ?? race.numero_course) || 0;
const group = title => normal(title).match(/ (?:GR|GROUPE) ([A-Z])$/)?.[1];
const alternative = title => normal(String(title ?? '').match(/\(([^()]+)\)\s*$/)?.[1]);
const finiteTime = value => Date.parse(value) || 0;

function discipline(race) {
  const name = normal(race.type || race.discipline).replace(/^(?:GALOP|TROT) /, '');
  if (/^(?:HAIES?|STEEPLE|CROSS)/.test(name)) return 'OBSTACLE';
  return name;
}

export function samePublishedRace(left, right) {
  if (!left.date || left.date !== right.date || !venue(left.hippodrome) || venue(left.hippodrome) !== venue(right.hippodrome)) return false;
  const a = discipline(left), b = discipline(right);
  if (a && b && a !== b && ![a, b].includes('TROT') && ![a, b].includes('GALOP')) return false;
  if (['ATTELE', 'MONTE', 'TROT'].includes(a) && ['PLAT', 'OBSTACLE', 'GALOP'].includes(b) ||
      ['ATTELE', 'MONTE', 'TROT'].includes(b) && ['PLAT', 'OBSTACLE', 'GALOP'].includes(a)) return false;
  const ids = references.filter(key => left[key] && right[key]);
  if (ids.some(key => String(left[key]) !== String(right[key]))) return false;
  if (group(left.prix) && group(right.prix) && group(left.prix) !== group(right.prix)) return false;
  const c = number(left), d = number(right);
  const correctedCode = left.course_declaree && left.course_declaree === right.course ||
    right.course_declaree && right.course_declaree === left.course;
  if (c && d && c !== d && !correctedCode) return false;
  if (ids.length) return true;
  const x = normal(left.prix), y = normal(right.prix);
  if (!x || !y) return Boolean(c && d && c === d);
  if (x === y || alternative(left.prix) === y || alternative(right.prix) === x) return true;
  const suffix = / (?:GR|GROUPE) [A-Z]$/;
  return Boolean(c && d && c === d && x.replace(suffix, '') === y.replace(suffix, ''));
}

function keepReference(base, patch) {
  if (base.reunion_annulee || base.officiel === true && patch.officiel !== true) return true;
  if (patch.reunion_annulee || patch.officiel === true && base.officiel !== true) return false;
  const a = normal(base.statut), b = normal(patch.statut);
  if (withdrawn.has(a) !== withdrawn.has(b)) return withdrawn.has(a);
  const rankA = stages.get(a) ?? -1, rankB = stages.get(b) ?? -1;
  if (rankA !== rankB) return rankA > rankB;
  const verifiedAt = row => Math.max(...['verification_pmu_le', 'verification_officielle_le',
    'non_partant_verifie_le', 'saisi_ecurie_le'].map(key => finiteTime(row[key])));
  return verifiedAt(base) > verifiedAt(patch);
}

function clean(row) {
  const race = {...row};
  if (['FORFAIT', 'ELIMINE', 'ELIMINEE'].includes(normal(race.statut))) {
    for (const key of ['numero', 'corde', 'monte', 'jockey', 'driver', 'ferrure']) delete race[key];
  }
  if (['ATTELE', 'MONTE', 'TROT'].includes(discipline(race))) delete race.corde;
  return race;
}

export function mergeEngagements(reference, contribution) {
  const merged = (Array.isArray(reference) ? reference : []).filter(row => row?.date).map(clean);
  for (const patch of Array.isArray(contribution) ? contribution : []) {
    if (!patch?.date) continue;
    const matches = merged.map((race, index) => race && samePublishedRace(race, patch) ? index : -1)
      .filter(index => index >= 0);
    if (!matches.length) {
      merged.push(clean(patch));
    } else if (matches.length === 1) {
      const index = matches[0], base = merged[index];
      const [lower, preferred] = keepReference(base, patch) ? [patch, base] : [base, patch];
      const present = Object.fromEntries(Object.entries(preferred).filter(([, value]) =>
        value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length)));
      merged[index] = clean({...lower, ...present});
    }
  }
  // A horse can have several entries on one day, but only one definitive start.
  // A split handicap may have a completely different title/identifier.
  // Do not copy obsolete race details into the confirmed card.
  const confirmedDates = new Set(merged.filter(race => stages.get(normal(race.statut)) === 3).map(race => race.date));
  return merged.filter(race => {
    const rank = stages.get(normal(race.statut ?? 'engage'));
    return !(confirmedDates.has(race.date) && rank !== undefined && rank < 3);
  });
}
