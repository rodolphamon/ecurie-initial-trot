// Référentiel unique d'alias vérifiés. Ne jamais rapprocher deux lieux par similarité.
import groups from "./hippodromes.json" with { type: "json" };
const normalizeVenue=(v:unknown):string=>String(v||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
const compact=(v:string)=>v.replace(/ /g,"");
const byAlias=new Map(groups.flatMap(g=>[g.label,...g.aliases].map(a=>[compact(normalizeVenue(a)),g] as const)));
export function venueKey(v:unknown):string {
  const name=normalizeVenue(v);
  return byAlias.get(compact(name))?.label??name;
}
// Identifiant de livraison stable, indépendant du nom affiché. Bordeaux conserve sa clé historique.
export function deliveryVenue(v:unknown):string {
  const name=normalizeVenue(v);
  return byAlias.get(compact(name))?.key??name.replace(/ /g,"").toLowerCase();
}
