import { venueKey } from "./hippodromes.ts";

type RaceRef = {
  date?: unknown; hippodrome?: unknown; type?: unknown; discipline?: unknown;
  course?: unknown; numero_course?: unknown; prix?: unknown; numero?: unknown;
  id_course_pmu?: unknown; id_course_letrot?: unknown; id_course_france_galop?: unknown;
  id_course_geny?: unknown;
};

export const courseText = (value: unknown) => String(value || "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

export function programmeNumber(value: unknown): number | null {
  const n = typeof value === "number" || (typeof value === "string" && /^\d{1,3}$/.test(value.trim())) ?
    Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function courseNumber(row: RaceRef) {
  const code = String(row.course || "").trim().match(/^(?:R\d+)?C(\d+)$/i);
  return programmeNumber(code?.[1]) || programmeNumber(row.numero_course);
}

export function courseTitle(value: unknown) {
  const text = courseText(value);
  const group = text.match(/ (?:GR|GROUPE) ([A-Z])$/);
  return group ? [text.slice(0, group.index), group[1]] : [text, ""];
}

export function courseDiscipline(value: unknown) {
  const name = courseText(value).replace(/^(?:TROT|GALOP) /, "");
  if (["HAIE", "HAIES", "STEEPLE CHASE", "STEEPLECHASE", "STEEPLE", "CROSS", "CROSS COUNTRY"].includes(name)) return "OBSTACLE";
  return ["ATTELE", "MONTE", "PLAT", "OBSTACLE", "TROT", "GALOP"].includes(name) ? name : "";
}

export function compatibleDiscipline(left: RaceRef, right: RaceRef) {
  const a = courseDiscipline(left.type || left.discipline), b = courseDiscipline(right.type || right.discipline);
  if (!a || !b || a === b) return true;
  if ([a, b].includes("TROT")) return [a, b].some(value => ["ATTELE", "MONTE"].includes(value));
  if ([a, b].includes("GALOP")) return [a, b].some(value => ["PLAT", "OBSTACLE"].includes(value));
  return false;
}

export function sameRace(left: RaceRef, right: RaceRef) {
  if (!left.date || left.date !== right.date || !venueKey(left.hippodrome) ||
      venueKey(left.hippodrome) !== venueKey(right.hippodrome) || !compatibleDiscipline(left, right)) return false;
  const a = courseNumber(left), b = courseNumber(right);
  if (a && b && a !== b) return false;
  let sameId = false;
  for (const key of ["id_course_pmu", "id_course_letrot", "id_course_france_galop", "id_course_geny"] as const) {
    if (left[key] && right[key]) {
      if (String(left[key]) !== String(right[key])) return false;
      sameId = true;
    }
  }
  const [first, groupA] = courseTitle(left.prix), [second, groupB] = courseTitle(right.prix);
  if (first && second) {
    // Des groupes explicitement différents restent incompatibles, même si une
    // référence fournisseur a été mal saisie. Les noms commerciaux ne sont pas des identifiants.
    if (groupA && groupB && groupA !== groupB) return false;
    if (sameId) return true;
    const alias = (v: unknown) => courseText(String(v || "").match(/\(([^()]+)\)\s*$/)?.[1]);
    const aliasMatch = !groupA && !groupB &&
      (alias(left.prix) === second || alias(right.prix) === first);
    if (first !== second && !aliasMatch) return false;
    return groupA === groupB || Boolean(a && b);
  }
  return Boolean(a && b) || sameId;
}

export function sameStart(left: RaceRef, right: RaceRef) {
  const a = programmeNumber(left.numero), b = programmeNumber(right.numero);
  if (a && b && a !== b) return false;
  if (sameRace(left, right)) return true;
  const code = String(left.course || "").trim().toUpperCase();
  const [, groupA] = courseTitle(left.prix), [, groupB] = courseTitle(right.prix);
  return Boolean(a && b && /^R\d+C\d+$/.test(code) && code === String(right.course || "").trim().toUpperCase() &&
    courseDiscipline(left.type || left.discipline) && courseDiscipline(right.type || right.discipline) &&
    !(groupA && groupB && groupA !== groupB) &&
    sameRace({...left, prix: undefined}, {...right, prix: undefined}));
}

type PMUCandidate = { code: string; venue: string; venueCode?: string; venueLabels?: string[]; race: Record<string, any> };
export function programmeRaces(programme: any): PMUCandidate[] {
  const meetings = programme?.programme?.reunions ?? programme?.reunions;
  if (!Array.isArray(meetings)) return [];
  const found: PMUCandidate[] = [];
  for (const meeting of meetings) {
    const r = programmeNumber(meeting?.numOfficiel) || programmeNumber(meeting?.numReunion) ||
      programmeNumber(meeting?.numOrdre);
    const place = meeting?.hippodrome;
    const venue = typeof place === "string" ? place :
      place?.libelleCourt || place?.libelleLong || place?.libelle || place?.nom;
    if (!r || !venue || !Array.isArray(meeting.courses)) continue;
    for (const race of meeting.courses) {
      const c = programmeNumber(race?.numOrdre) || programmeNumber(race?.numCourse);
      if (c) found.push({ code: "R" + r + "C" + c, venue, venueCode: place?.code, venueLabels: typeof place === "string" ? [place] : [place?.libelleCourt, place?.libelleLong, place?.libelle, place?.nom].filter((v): v is string => typeof v === "string" && !!v.trim()), race });
    }
  }
  return found;
}

export function pmuCandidates(programme: any, event: RaceRef) {
  return programmeRaces(programme).filter(({ code, venue, venueCode, venueLabels, race }) => sameRace(event, {
    date: event.date, course: code, hippodrome: (venueLabels || []).find(v => venueKey(v) === venueKey(event.hippodrome)) || venue, type: race.discipline,
    id_course_pmu: venueCode && programmeNumber(race.numSocieteMere) ?
      [event.date, venueCode, race.numSocieteMere].join("|") : undefined,
    prix: race.libelle || race.libelleLong || race.nomPrix || race.libelleCourt,
  }));
}

export function pmuResultCandidates(programme: any, event: RaceRef) {
  const known = pmuCandidates(programme, event);
  if (known.length) return known;
  const number = courseNumber(event);
  if (!number || !courseDiscipline(event.type || event.discipline)) return [];
  const [, group] = courseTitle(event.prix);
  return programmeRaces(programme).filter(({code, venue, venueCode, venueLabels, race}) => {
    const sameVenue = [venue, ...(venueLabels || [])].some(label => venueKey(label) === venueKey(event.hippodrome));
    const [, pmuGroup] = courseTitle(race.libelle || race.libelleLong);
    const pmuId = venueCode && programmeNumber(race.numSocieteMere)
      ? [event.date, venueCode, race.numSocieteMere].join("|") : undefined;
    return sameVenue && courseNumber({course: code}) === number &&
      !!courseDiscipline(race.discipline) && compatibleDiscipline(event, {type: race.discipline}) &&
      (!event.id_course_pmu || event.id_course_pmu === pmuId) && (!group || !pmuGroup || group === pmuGroup);
  });
}
