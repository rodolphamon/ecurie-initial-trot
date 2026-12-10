"""Synchronise les contributions publiques vers le fichier éditorial, sans supprimer les engagements non recoupés."""
import argparse
import json
import urllib.request
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from monitor_pmu_results import normalize
from completer_arrivees_historiques import venue_key

DATA = Path("docs/chevaux/data/editorial.json")
HORSES = DATA.with_name("chevaux.json")
REST = "https://yeecwaaizmvrhwobukfa.supabase.co/rest/v1"
KEY = "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"

def identity(e):
    return (e.get("date"), venue_key(e.get("hippodrome")), normalize(e.get("prix")))

def merge(data, rows, today):
    for row in rows:
        slug, events = row["cheval_slug"], row["engagements"]
        if not isinstance(events, list):
            raise ValueError("Invalid contribution array")
        current = data["engagements"].setdefault(slug, [])
        for event in events:
            if not isinstance(event, dict) or not all(identity(event)):
                print(f"::warning title=Contribution conservée sans fusion::{slug}: identité de course incomplète ; aucune modification de cette entrée")
                continue
            if event["date"] < today:
                continue
            matches = [i for i, old in enumerate(current) if identity(old) == identity(event)]
            if len(matches) > 1:
                print("Ambiguous engagement:", slug, identity(event))
                continue
            if not matches and any(old.get("date")==event["date"] and venue_key(old.get("hippodrome"))==identity(event)[1] for old in current):
                print("Possible conflicting race:", slug, identity(event))
                continue
            prior = current[matches[0]] if matches else {}
            if event.get("source_pmu"):
                old_status = normalize(prior.get("statut")).replace(" ", "")
                new_status = normalize(event.get("statut")).replace(" ", "")
                frozen = old_status not in ("", "ENGAGE", "ENGAGEE", "DECLARE", "DECLAREE", "PARTANT", "PARTANTE")
                result_fields = ("rang", "classement", "resultat", "arrivee", "allocation_place",
                                 "chrono", "reduction_km", "replay", "replay_url", "video_url")
                if frozen or (old_status in ("PARTANT", "PARTANTE") and new_status in ("ENGAGE", "DECLARE")) \
                        or prior.get("officiel") is True or any(prior.get(key) is not None for key in result_fields):
                    continue
                if any(perf.get("date") == event["date"] and venue_key(perf.get("hippodrome")) == identity(event)[1]
                       for perf in data.get("performances", {}).get(slug, [])):
                    continue
            merged = {**prior, **event}
            if merged.get("statut") not in ("declare", "partant"):
                merged.pop("ferrure", None)
            if merged.get("statut") in ("forfait", "elimine"):
                for key in ("driver","jockey","monte","numero","corde"):
                    merged.pop(key, None)
            if matches:
                current[matches[0]] = merged
            else:
                current.append(merged)
    return data

def self_test():
    e = dict(date="2026-12-02", hippodrome="Deauville", prix="Prix A", statut="engage")
    d = {"engagements":{"a":[dict(e, corde=2),dict(e,date="2026-12-03")]}}
    rows = [{"cheval_slug":"a","engagements":[dict(e,statut="declare",surface="PSF")]},{"cheval_slug":"b","engagements":[dict(e,ferrure="F4")]}]
    merge(d,rows,"2026-11-30")
    assert d["engagements"]["a"][0]["corde"]==2
    assert d["engagements"]["a"][0]["statut"]=="declare"
    assert len(d["engagements"]["a"])==2
    assert "ferrure" not in d["engagements"]["b"][0]
    before=json.dumps(d)
    merge(d,rows,"2026-11-30")
    assert json.dumps(d)==before
    runner = dict(e, statut="partant", source_pmu="PMU", numero=2)
    for terminal in (dict(e, statut="forfait"), dict(e, statut="elimine"), dict(e, statut="non-partant"),
                     dict(e, statut="resultat", rang="1", allocation=16000, chrono="1’13’’5", replay="course"),
                     dict(e, statut="partant", rang="1")):
        protected = {"engagements": {"a": [terminal]}}
        merge(protected, [{"cheval_slug": "a", "engagements": [runner]}], "2026-11-30")
        assert protected["engagements"]["a"] == [terminal]

def test_incomplete_contributions():
    # A future engagement can legitimately have no published prize yet.
    # Preserve it in Supabase, leave editorial rows intact, and process other rows.
    existing = dict(date="2026-12-14", hippodrome="Chantilly", prix="Prix A", statut="engage", corde=4)
    d = {"engagements": {"master-pat": [dict(existing)]}}
    incomplete = [None, {}, dict(existing, prix=None), dict(existing, prix="  "), dict(existing, hippodrome=None)]
    valid = dict(existing, date="2026-12-15", statut="declare")
    rows = [{"cheval_slug": "master-pat", "engagements": incomplete + [valid]}]
    before = json.dumps(rows)
    merge(d, rows, "2026-12-08")
    assert d["engagements"]["master-pat"] == [existing, valid]
    assert json.dumps(rows) == before
    once = json.dumps(d)
    merge(d, rows, "2026-12-08")
    assert json.dumps(d) == once
    print("[OK] Contribution incomplète préservée, suivantes synchronisées, fusion idempotente")

def sync_new_profiles(catalogue, roster, contributions):
    """Publier les profils dynamiques nécessaires aux partants et au moteur push."""
    known = {horse["id"] for horse in catalogue["horses"]}
    discovered = {row["cheval_slug"] for row in contributions
                  if any(isinstance(event, dict) and event.get("source_pmu") for event in row["engagements"])}
    for row in roster:
        slug = row["cheval_slug"]
        if slug in known or slug not in discovered:
            continue
        profile = {"id": slug, "name": row["nom"], "discipline": row["discipline"],
                   "trainer": row["entraineur"], "casaque": row["casaque"],
                   "horseLink": row.get("lien_officiel"), "birth_year": row.get("annee_naissance"),
                   "sex": row.get("sexe"), "newHorse": True}
        profile["origines"] = {key: row[key] for key in ("pere", "mere", "pere_de_mere") if row.get(key)}
        catalogue["horses"].append({key: value for key, value in profile.items() if value is not None})
        known.add(slug)


def get_rows(path):
    req = urllib.request.Request(f"{REST}/{path}", headers={"apikey": KEY})
    with urllib.request.urlopen(req, timeout=30) as response:
        rows = json.load(response)
    if not isinstance(rows, list):
        raise ValueError(f"Réponse Supabase inattendue pour {path.split('?')[0]}")
    return rows


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--apply",action="store_true")
    args=p.parse_args()
    if args.self_test:
        self_test()
        test_incomplete_contributions()
        roster = [{"cheval_slug": "audit", "nom": "AUDIT", "discipline": "Trot",
                   "entraineur": "Exemple", "casaque": "blanche"}]
        catalogue = {"horses": []}
        rows = [{"cheval_slug": "audit", "engagements": [{"source_pmu": "PMU"}]}]
        sync_new_profiles(catalogue, roster, rows)
        sync_new_profiles(catalogue, roster, rows)
        assert len(catalogue["horses"]) == 1 and catalogue["horses"][0]["newHorse"]
        return
    rows = get_rows("ei_contributions_engagements?select=cheval_slug,engagements")
    if not rows:
        raise ValueError("Aucune contribution disponible")
    data = json.loads(DATA.read_text(encoding="utf-8"))
    before = json.dumps(data, ensure_ascii=False)
    merge(data, rows, datetime.now(ZoneInfo("Europe/Paris")).date().isoformat())
    catalogue = json.loads(HORSES.read_text(encoding="utf-8"))
    previous_horses = len(catalogue["horses"])
    roster = get_rows("ei_effectif_gestion?actif=eq.true&select=cheval_slug,nom,discipline,entraineur,casaque,"
                      "lien_officiel,annee_naissance,sexe,pere,mere,pere_de_mere")
    sync_new_profiles(catalogue, roster, rows)
    if not args.apply:
        print("Lecture réussie, mode simulation")
        return
    if len(catalogue["horses"]) != previous_horses:
        HORSES.write_text(json.dumps(catalogue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if json.dumps(data, ensure_ascii=False) != before:
        DATA.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("Contributions synchronisées")
    else:
        print("Engagements déjà synchronisés")


if __name__=="__main__":
    main()
