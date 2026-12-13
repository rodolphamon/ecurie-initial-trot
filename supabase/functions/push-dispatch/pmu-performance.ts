// Données publiques d'une arrivée PMU déjà identifiée par date/course/hippodrome.
const text = (value: unknown): string => String(value || "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
const positive = (value: unknown): number | null => {
  const n = typeof value === "number" || typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const label = (value: unknown): string => typeof value === "string" ? value.trim() : "";

// Le PMU ne fournit que les cinq premiers montants. Identifier le barème par
// ces cinq valeurs avant de compléter les 6e/7e places, sans inclure de primes.
// France Galop : Conditions générales 2026, répartition des prix (hors primes).
export function pmuAllocation(race: Record<string, any>, rank: number): number | null {
  if (!Number.isSafeInteger(rank) || rank < 1) return null;
  const amounts = ["1er", "2eme", "3eme", "4eme", "5eme"].map(s => positive(race["montantOffert" + s]));
  if (rank <= 5) return amounts[rank - 1];
  const total = positive(race.montantTotalOffert) || positive(race.montantPrix);
  if (!total || amounts.some(n => n === null)) return null;
  const discipline = text(race.discipline);
  const grids = ["ATTELE", "MONTE"].includes(discipline) ? [[4500, 2500, 1400, 800, 500, 200, 100]]
    : discipline === "PLAT" ? [[5000, 1900, 1400, 900, 400, 250, 150]]
    : ["HAIE", "STEEPLE CHASE", "CROSS"].includes(discipline)
      ? [[4500, 2200, 1300, 900, 500, 350, 250], [4600, 2300, 1300, 900, 450, 300, 150]] : [];
  for (const rates of grids) {
    const grid = rates.map(rate => Math.floor(total * rate / 10000));
    // France Galop peut reporter les centimes flottants sur le deuxième.
    const remainder = total - grid.reduce((a, b) => a + b, 0);
    if (amounts.every((n, i) => n === grid[i]) || amounts.every((n, i) => n === grid[i] + (i === 1 ? remainder : 0)))
      return rank <= grid.length ? grid[rank - 1] : 0;
  }
  // Un programme réparti intégralement sur cinq places ne rémunère pas la suite.
  return amounts.reduce<number>((sum, n) => sum + (n || 0), 0) === total ? 0 : null;
}

export function pmuPerformance(event: Record<string, any>, race: Record<string, any>,
  participants: Record<string, any>[], bib: number, expectedName: string): Record<string, any> | null {
  if (race.arriveeDefinitive !== true || !Array.isArray(race.ordreArrivee) || !race.ordreArrivee.length
    || !/^\d{4}-\d{2}-\d{2}$/.test(event.date || "") || !/^R\d+C\d+$/i.test(event.course || "")) return null;
  const runners = new Map<number, Record<string, any>>();
  for (const p of participants) {
    const n = positive(p.numPmu);
    if (!n || !label(p.nom) || runners.has(n)) return null;
    runners.set(n, p);
  }
  const runner = runners.get(bib);
  if (!runner || text(runner.nom) !== text(expectedName)) return null;
  const monteKey = text(race.discipline) === "ATTELE" ? "driver" : "jockey";
  const arrivee: Record<string, any>[] = [];
  const seen = new Set<number>();
  for (const group of race.ordreArrivee) {
    const numbers = Array.isArray(group) ? group : [group];
    if (!numbers.length) return null;
    const rang = arrivee.length + 1;
    for (const number of numbers) {
      const n = positive(number), p = n ? runners.get(n) : null;
      if (!n || !p || seen.has(n)) return null;
      seen.add(n);
      const row: Record<string, any> = { rang, numero: n, cheval: p.nom };
      const monte = label(p.driver || p.jockey);
      if (monte) row[monteKey] = monte;
      arrivee.push(row);
    }
  }
  const target = arrivee.find(row => row.numero === bib);
  // An absent runner is NOT automatically disqualified: require an explicit PMU incident.
  const trot = ["ATTELE","MONTE"].includes(text(race.discipline));
  const incident = text(runner.incident);
  const disqualified = trot && runner.statut !== "NON_PARTANT" &&
    /^(?:DISQUALIFIE|DISQUALIFIEE|DISQUALIFIE POUR ALLURES? IRREGULIERES?|DISQUALIFIEE POUR ALLURES? IRREGULIERES?|DISQUALIFIE AU POTEAU|DISQUALIFIEE AU POTEAU|DAI|DA)$/.test(incident);
  const explicitRank: Record<string, string> = {TOMBE:"T", TOMBEE:"T", ARRETE:"A", ARRETEE:"A"};
  const code = disqualified ? "DAI" : explicitRank[incident];
  if (runner.statut === "NON_PARTANT" || (!target && !code) || (target && code)) return null;
  const rank = target ? String(target.rang) : code;
  const course = event.course.toUpperCase();
  const url = "https://www.equidia.fr/courses/" + event.date + "/" + course.replace("C", "/C");
  const result: Record<string, any> = {
    date: event.date, hippodrome: event.hippodrome, rang: rank,
    officiel: true, statut: "officiel", course, numero: bib, arrivee,
    source_description: "PMU : arrivée définitive " + course + ", cheval n°" + bib,
    course_url: url, video_url: url, video_source: "equidia_course",
  };
  const types: Record<string, string> = {ATTELE: "Trot attelé", MONTE: "Trot monté", PLAT: "Plat", HAIE: "Haies", "STEEPLE CHASE": "Steeple-chase", CROSS: "Cross"};
  const ferrures: Record<string, string> = {FERRE: "F4", DEFERRE_ANTERIEURS: "DA", DEFERRE_POSTERIEURS: "DP", DEFERRE_ANTERIEURS_POSTERIEURS: "D4", PROTEGE_ANTERIEURS: "PA", PROTEGE_POSTERIEURS: "PP", PROTEGE_ANTERIEURS_POSTERIEURS: "P4"};
  const values: Record<string, unknown> = {
    prix: label(race.libelle) || event.prix, type: types[text(race.discipline)] || event.type,
    type_course: event.type_course, surface: event.surface,
    distance: positive(runner.handicapDistance) || positive(race.distance),
    partants: positive(race.nombreDeclaresPartants),
    allocation: positive(race.montantTotalOffert) || positive(race.montantPrix),
    entraineur: label(runner.entraineur) || event.entraineur,
    ferrure: ferrures[runner.deferre] || event.ferrure,
  };
  const monte = label(runner.driver || runner.jockey), declared = label(event.driver || event.jockey || event.monte);
  // Conserver le prénom complet déjà connu si la source officielle confirme le même nom.
  const names = (s: string) => text(s).split(" ");
  const actual = names(monte), known = names(declared);
  const sameMonte = monte && declared && actual[0]?.[0] === known[0]?.[0]
    && actual.slice(1).join(" ") === known.slice(1).join(" ");
  if (monte) { values[monteKey] = sameMonte ? declared : monte; if(target) target[monteKey] = values[monteKey]; }
  const chrono = positive(runner.reductionKilometrique);
  if (target && chrono) values.reduction_km = Math.floor(chrono / 60000) + "′" + String(Math.floor(chrono / 1000) % 60).padStart(2, "0") + "″" + Math.floor(chrono / 100) % 10;
  if (target && arrivee.filter(row => row.rang === target.rang).length === 1)
    values.allocation_place = pmuAllocation(race, target.rang);
  if (!target && code) values.allocation_place = 0;
  for (const [key, value] of Object.entries(values)) if (value !== null && value !== undefined && value !== "") result[key] = value;
  return result;
}
