// Référentiel unique d'alias vérifiés. Ne jamais rapprocher deux lieux par similarité.
import groups from "./hippodromes.json" with { type: "json" };
const normalizeVenue=(v:unknown):string=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
const byAlias=new Map(groups.flatMap(g=>[g.label,...g.aliases].map(a=>[normalizeVenue(a),g] as const)));
export function venueKey(v:unknown):string {
  const name=normalizeVenue(v);
  return byAlias.get(name)?.label??name;
}
// Identifiant de livraison stable, indépendant du nom affiché. Bordeaux conserve sa clé historique.
export function deliveryVenue(v:unknown):string {
  const name=normalizeVenue(v);
  return byAlias.get(name)?.key??name.replace(/ /g,"").toLowerCase();
}
