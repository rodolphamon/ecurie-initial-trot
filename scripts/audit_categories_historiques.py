#!/usr/bin/env python3
"""Audit groupé de toutes les victoires historiques non résolues.
Ne modifie que les métadonnées de course après validation de l'arrivée.
Les archives indisponibles restent explicitement non vérifiées.
"""
import argparse
import concurrent.futures
import copy
import datetime
import json
import re
import unicodedata
from pathlib import Path
from monitor_pmu_results import fetch_programme, fetch_participants, meetings, rank_in_arrival, number, label

ROOT = Path(__file__).resolve().parents[1]
AUDIT = ROOT / "audits/palmares-categories.json"
HTML = ROOT / "docs/palmares/index.html"
EXTRA = ROOT / "docs/palmares/victoires-a-ajouter.json"
PMU = "https://online.turfinfo.api.pmu.fr/rest/client/1"

def norm(s):
    s = unicodedata.normalize("NFD", str(s or "").upper())
    return re.sub(r"[^A-Z0-9]+", " ", "".join(c for c in s if not unicodedata.combining(c))).strip()

def venue(s):
    n = norm(s)
    aliases = {"PARIS VINCENNES":"VINCENNES", "ENGHIEN SOISY":"ENGHIEN",
      "PARIS LONGCHAMP":"LONGCHAMP", "PARISLONGCHAMP":"LONGCHAMP",
      "BORDEAUX LE BOUSCAT":"BORDEAUX", "LE MONT ST MICHEL":"MONT SAINT MICHEL",
      "LE MONT SAINT MICHEL":"MONT SAINT MICHEL", "VIRE NORMANDIE":"VIRE",
      "LYON PARILLY":"LYON PARILLY", "CAGNES SUR MER":"CAGNES SUR MER",
      "LES SABLES D OLONNES":"LES SABLES D OLONNE", "PORNICHET LA BAULE":"PORNICHET",
      "AGEN LA GARENNE":"AGEN", "VILLENEUVE SUR LOT":"VILLENEUVE SUR LOT"}
    return aliases.get(n,n)

def key(v):
    return (v["date"], norm(v["cheval"]), venue(v["hippodrome"]))

def category(race):
    # Les libellés des paris et les catégories structurées sont seuls probants.
    fields = [race.get(k) for k in ("categorieParticularite","categorie","niveau","groupe","classe","typeCourse","libelleCategorie")]
    raw = [norm(label(x)) for x in fields if x is not None]
    group = None
    for s in raw:
        m = re.fullmatch(r"GROUPE ?(I{1,3}|[123])(?: INTERNATIONAL| EUROPEEN| NATIONAL)?",s)
        if m:
            group = "Groupe "+{"1":"I","2":"II","3":"III"}.get(m.group(1),m.group(1))
            break
    bets = race.get("paris")
    betnames = []
    if isinstance(bets,list):
        for p in bets:
            if isinstance(p,dict):
                betnames.extend(norm(label(p.get(k))) for k in ("typePari","type","libelle","code") if p.get(k))
            elif isinstance(p,str):
                betnames.append(norm(p))
    quint = any(v in ("QUINTE","QUINTE PLUS","QUINTEPLUS","E QUINTE PLUS","E QUINTE") for v in betnames)
    if race.get("quintePlus") is True or race.get("supportQuintePlus") is True:
        quint = True
    cat = group
    if not cat:
        for s in raw:
            m = re.fullmatch(r"(?:COURSE )?([A-G])",s)
            if m:
                cat="Course "+m.group(1); break
        if not cat:
            for s in raw:
                if s.startswith("A RECLAMER"): cat="À réclamer"; break
                if s.startswith("HANDICAP"): cat="Handicap divisé" if "DIVISE" in s else "Handicap"; break
                if s in ("AMATEURS","APPRENTIS","LISTED","LISTED RACE"): cat=s.capitalize(); break
    # Le négatif Quinté exige une liste de paris effectivement lisible.
    known_bets = isinstance(bets,list) and bool(betnames)
    if group or quint:
        return cat, " / ".join(x for x in (group,"Quinté+" if quint else None) if x), raw, betnames
    if cat and known_bets:
        return cat, "Non Groupe / non Quinté+", raw, betnames
    return cat,None,raw,betnames

def inspect_day(day, entries):
    try:
        payload, url = fetch_programme(day)
        ms = meetings(payload)
    except Exception as e:
        return [(key(v),{"etat":"archive_indisponible","motif":str(e)[:220]}) for v in entries]
    result=[]
    cache={}
    for v in entries:
        candidates=[]
        for m in ms:
            if venue(label(m.get("hippodrome"))) != venue(v["hippodrome"]):
                continue
            rn=number(m.get("numOfficiel") or m.get("numReunion") or m.get("numOrdre"))
            for race in m.get("courses",[]):
                cn=number(race.get("numOrdre") or race.get("numCourse"))
                if not rn or not cn: continue
                code=f"R{rn}C{cn}"
                # Utiliser le code Equidia seulement s'il correspond à la date.
                known=re.search(r"/"+re.escape(day)+r"/R(\d+)/C(\d+)",v.get("source_officielle_reference") or "")
                if known and code!=f"R{known.group(1)}C{known.group(2)}": continue
                if race.get("arriveeDefinitive") is not True: continue
                if code not in cache:
                    try: cache[code]=fetch_participants(day,code)
                    except Exception: cache[code]=None
                runners=cache[code]
                if not isinstance(runners,dict): continue
                for p in runners.get("participants",[]):
                    if norm(p.get("nom")) != norm(v["cheval"]): continue
                    bib=number(p.get("numPmu"))
                    if not bib or rank_in_arrival(race,bib)[0]!=1: continue
                    candidates.append((code,race))
        if len(candidates)!=1:
            result.append((key(v),{"etat":"non_verifie","motif":"Aucune correspondance unique cheval/hippodrome/victoire définitive dans le programme PMU."}))
            continue
        code,race=candidates[0]
        rn,cn=re.fullmatch(r"R(\d+)C(\d+)",code).groups()
        parturl=f"{url}/R{rn}/C{cn}/participants"
        cat,dist,raw,bets=category(race)
        result.append((key(v),{"etat":"controle" if dist else "partiel",
           "course":label(race.get("libelle")),"categorie":cat,"distinction":dist,
           "sources":[url,parturl],"categories_api":raw,"paris_api":bets,
           "motif":None if dist else "Catégorie de prestige ou liste des paris non suffisamment documentée."}))
    return result

def run(apply=False):
    a=json.loads(AUDIT.read_text(encoding="utf-8"))
    original=HTML.read_text(encoding="utf-8")
    match=re.search(r"const results\s*=\s*(\[.*?\]);",original,re.S)
    if not match: raise ValueError("Historique principal introuvable")
    rows=json.loads(match.group(1))
    extra=json.loads(EXTRA.read_text(encoding="utf-8"))
    additions=extra["victoires"]
    before=copy.deepcopy(rows+additions)
    targets={}
    for v in a["victoires"]:
        if v["statut"]!="controle": targets.setdefault(v["date"],[]).append(v)
    print(f"Contrôle de {sum(map(len,targets.values()))} lignes, {len(targets)} dates",flush=True)
    findings={}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for results in pool.map(lambda pair: inspect_day(*pair),targets.items()):
            findings.update(results)
    current={key(v):v for v in rows+additions}
    for v in a["victoires"]:
        f=findings.get(key(v))
        if not f: continue
        v["dernier_controle_pmu"]=f
        if f["etat"] not in ("controle","partiel"): continue
        row=current.get(key(v))
        if row is None: continue
        # Pas de remplacement d'une catégorie ou d'un intitulé déjà validés.
        if f.get("course") and not row.get("course"): row["course"]=f["course"]
        if f.get("categorie") and not row.get("categorie"): row["categorie"]=f["categorie"]
        dist=f.get("distinction")
        if dist and dist!="Non Groupe / non Quinté+":
            # Conserver le Groupe et le Quinté même si un titre préexiste.
            row["distinction"]=dist
            note=str(row.get("note") or "")
            if dist not in note: row["note"]=(note+" ; "+dist).strip(" ;")
        row["source_categorie_pmu"]=f["sources"][0]
        v["course"]=row.get("course")
        v["categorie"]=row.get("categorie")
        v["sources_verification"]=list(dict.fromkeys(v.get("sources_verification",[])+f["sources"]))
        if dist:
            v["statut"]="controle"
            v["distinction"]=dist
            v.pop("note",None)
    fields={"course","categorie","distinction","note","source_categorie_pmu"}
    invariant=lambda items:[{k:v for k,v in x.items() if k not in fields} for x in items]
    assert invariant(before)==invariant(rows+additions)
    a["stats"]["controlees"]=sum(v["statut"]=="controle" for v in a["victoires"])
    a["stats"]["a_controler"]=len(a["victoires"])-a["stats"]["controlees"]
    a["stats"]["dernier_lot_traite"]=len(findings)
    a["stats"]["archives_indisponibles"]=sum(f["etat"]=="archive_indisponible" for f in findings.values())
    a["stats"]["correspondances_partielles"]=sum(f["etat"]=="partiel" for f in findings.values())
    a["stats"]["sans_correspondance"]=sum(f["etat"]=="non_verifie" for f in findings.values())
    a["date_audit"]=datetime.date.today().isoformat()
    print(json.dumps(a["stats"],ensure_ascii=False),flush=True)
    if apply:
        HTML.write_text(original[:match.start(1)]+json.dumps(rows,ensure_ascii=False,separators=(",",":"))+original[match.end(1):],encoding="utf-8")
        EXTRA.write_text(json.dumps(extra,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
        AUDIT.write_text(json.dumps(a,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")

def tests():
    assert category({"categorie":"GROUPE_III","paris":[{"typePari":"QUINTE_PLUS"}]})[1]=="Groupe III / Quinté+"
    assert category({"categorie":"COURSE_D","paris":[{"typePari":"SIMPLE_GAGNANT"}]})[1]=="Non Groupe / non Quinté+"
    assert category({"categorie":"COURSE_D"})[1] is None
    assert category({"libelle":"Prix du Quinté","paris":[]})[1] is None
    print("Tests de classification réussis")

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--apply",action="store_true")
    p.add_argument("--self-test",action="store_true")
    args=p.parse_args()
    if args.self_test: tests()
    else: run(args.apply)
