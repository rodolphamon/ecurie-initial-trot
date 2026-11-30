#!/usr/bin/env python3
"""Publie la liste PMU des courses des chevaux déclarés ou partants (J à J+3)."""
import argparse
import json
import urllib.request
from datetime import datetime, timedelta

import monitor_pmu_results as pmu
from completer_arrivees_historiques import venue_key

OUTPUT = pmu.ROOT / "docs/chevaux/data/partants-courses.json"


def enrich_rows(rows, references):
    """Compléter seulement le même cheval/numéro, sans reprendre un ancien statut."""
    known = {(pmu.number(p.get('numero')), pmu.normalize(p.get('cheval'))): p
             for p in references if isinstance(p, dict)}
    result = []
    for row in rows:
        old = known.get((row['numero'], pmu.normalize(row['cheval'])), {})
        new = dict(row)
        for field in ('corde', 'poids'):
            if new.get(field) is None and old.get(field) is not None:
                new[field] = old[field]
        for field in ('jockey', 'driver'):
            actual, previous = pmu.normalize(new.get(field)).split(), pmu.normalize(old.get(field)).split()
            if actual and previous and actual[0][0] == previous[0][0] and actual[1:] == previous[1:]:
                new[field] = old[field]
        result.append(new)
    return result


def roster(day, venue, slug, name, event, programme, fetch=pmu.fetch_participants):
    matches = []
    for meeting in pmu.meetings(programme):
        if venue_key(pmu.label(meeting.get("hippodrome"))) != venue_key(venue):
            continue
        for race in meeting.get("courses", []):
            code = f"R{pmu.number(meeting.get('numOfficiel'))}C{pmu.number(race.get('numOrdre'))}"
            known = str(event.get("course") or "").strip().upper()
            # France Galop peut fournir C7 sans numéro de réunion. Le cheval,
            # son numéro et l’hippodrome doivent toujours identifier une seule course.
            if known and known != code and known != f"C{pmu.number(race.get('numOrdre'))}":
                continue
            entries = fetch(day, code)
            own = [p for p in entries if pmu.normalize(p.get("nom")) == pmu.normalize(name)]
            if len(own) != 1 or not pmu.number(own[0].get("numPmu")):
                continue
            if event.get("numero") and pmu.number(event["numero"]) != pmu.number(own[0]["numPmu"]):
                continue
            if own[0].get("statut") not in ("PARTANT",):
                continue
            key = "driver" if pmu.normalize(race.get("discipline")) == "ATTELE" else "jockey"
            galop = pmu.normalize(race.get('discipline')) in ('PLAT', 'HAIE', 'STEEPLE CHASE', 'CROSS')
            rows = []
            for p in entries:
                if not pmu.number(p.get("numPmu")) or not p.get("nom"):
                    continue
                row = {"numero": pmu.number(p["numPmu"]), "cheval": p["nom"]}
                person = pmu.label(p.get("driver") or p.get("jockey")).strip()
                if person:
                    row[key] = person
                if galop:
                    if pmu.number(p.get('placeCorde')):
                        row['corde'] = pmu.number(p['placeCorde'])
                    weight = p.get('handicapPoids')
                    if isinstance(weight, (int, float)) and not isinstance(weight, bool) and 100 <= weight <= 1000:
                        row['poids'] = weight / 10
                if p.get("statut") == "NON_PARTANT":
                    row["non_partant"] = True
                rows.append(row)
            expected = pmu.number(race.get("nombreDeclaresPartants"))
            if expected and len(rows) < expected:
                continue
            matches.append({"date": day, "hippodrome": venue, "course": code,
                            "cheval_slug": slug, "partants": sorted(rows, key=lambda p: p["numero"]),
                            "source_api": f"{pmu.PMU}/programme/{day[8:10]}{day[5:7]}{day[:4]}/{code.replace('C','/C')}/participants"})
    return matches[0] if len(matches) == 1 else None


def previous_matching(previous, slug, day, event, name):
    """Conserver la dernière liste identifiée tant que le PMU ne fournit pas de remplacement."""
    code = str(event.get("course") or "").upper()
    bib = pmu.number(event.get("numero"))
    matches = [
        c for c in previous.get("courses", [])
        if c.get("cheval_slug") == slug and c.get("date") == day
        and venue_key(c.get("hippodrome", "")) == venue_key(event.get("hippodrome", ""))
        and (not code or c.get("course") == code or
             (str(c.get("course", "")).startswith("C") and code.endswith(str(c["course"]))))
        and any(pmu.normalize(p.get("cheval")) == pmu.normalize(name)
                and (not bib or pmu.number(p.get("numero")) == bib)
                for p in c.get("partants", []))
    ]
    if len(matches) != 1:
        return []
    row = matches[0]
    return [{**row, "course": code}] if code else matches


def self_test():
    programme = {"reunions": [{"numOfficiel": 4, "hippodrome": {"libelleCourt": "MAUQUENCHY"},
                               "courses": [{"numOrdre": 4, "discipline": "ATTELE", "nombreDeclaresPartants": 2}]}]}
    entries = [{"numPmu": 12, "nom": "MOONDANCE OKINA", "driver": "S. OLIVIER", "statut": "PARTANT"},
               {"numPmu": 1, "nom": "AUTRE CHEVAL", "driver": "A. AUTRE", "statut": "NON_PARTANT"}]
    fake = lambda day, code: entries
    row = roster("2026-11-26", "Mauquenchy", "moondance-okina", "MOONDANCE OKINA", {"course": "R4C4", "numero": 12}, programme, fake)
    assert row and row["partants"][0]["non_partant"] and row["partants"][1]["driver"] == "S. OLIVIER"
    assert roster("2026-11-26", "Mauquenchy", "moondance-okina", "MOONDANCE OKINA", {"course": "C4", "numero": 12}, programme, fake) == row
    assert roster("2026-11-26", "Mauquenchy", "moondance-okina", "MOONDANCE OKINA", {"course": "C14", "numero": 12}, programme, fake) is None
    assert roster("2026-11-26", "Mauquenchy", "moondance-okina", "MAUVAIS NOM", {}, programme, fake) is None
    assert roster("2026-11-26", "Mauquenchy", "moondance-okina", "MOONDANCE OKINA", {"numero": 3}, programme, fake) is None
    assert roster("2026-11-26", "Autre hippodrome", "moondance-okina", "MOONDANCE OKINA", {}, programme, fake) is None
    assert roster("2026-11-26", "Mauquenchy", "moondance-okina", "MOONDANCE OKINA", {}, programme, lambda d,c: entries[:1]) is None
    manual = {**row, "course": "C4"}
    saved = {"courses": [manual]}
    assert previous_matching(saved, "moondance-okina", "2026-11-26", {"hippodrome": "Mauquenchy", "course": "R4C4", "numero": 12}, "MOONDANCE OKINA")[0]["course"] == "R4C4"
    assert not previous_matching(saved, "moondance-okina", "2026-11-26", {"hippodrome": "Mauquenchy", "course": "R4C5", "numero": 12}, "MOONDANCE OKINA")
    gallop = {'reunions': [{'numOfficiel': 1, 'hippodrome': {'libelleCourt': 'DEAUVILLE'},
                           'courses': [{'numOrdre': 7, 'discipline': 'PLAT', 'nombreDeclaresPartants': 1}]}]}
    runner = {'numPmu': 2, 'nom': 'SATURDAY NIGHT', 'driver': 'A.CRASTUS', 'statut': 'PARTANT', 'placeCorde': 11, 'handicapPoids': 600}
    checked = roster('2026-12-02', 'Deauville', 'saturday-night', 'SATURDAY NIGHT', {'course': 'C7', 'numero': 2}, gallop, lambda day, code: [runner])
    assert checked['course'] == 'R1C7' and checked['partants'][0]['corde'] == 11 and checked['partants'][0]['poids'] == 60
    detailed = enrich_rows(checked['partants'], [{'numero': 2, 'cheval': 'SATURDAY NIGHT', 'jockey': 'Anthony CRASTUS', 'non_partant': True}])
    assert detailed[0]['jockey'] == 'Anthony CRASTUS' and 'non_partant' not in detailed[0]
    assert enrich_rows([{'numero': 2, 'cheval': 'AUTRE', 'jockey': 'A.CRASTUS'}], detailed)[0]['jockey'] == 'A.CRASTUS'
    print('[OK] Galop : corde et poids PMU, prénom complet conservé seulement pour la même monte, aucun ancien non-partant recopié')
    print("[OK] Partants : identité, numéro, hippodrome, liste complète et non-partants vérifiés")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    data = json.loads(pmu.DATA.read_text(encoding="utf-8"))
    profiles = json.loads(pmu.HORSES.read_text(encoding="utf-8"))["horses"]
    names = {p["id"]: p["name"] for p in profiles}
    try:
        request = urllib.request.Request(
            "https://yeecwaaizmvrhwobukfa.supabase.co/rest/v1/ei_contributions_engagements?select=cheval_slug,engagements",
            headers={"apikey": "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"})
        with urllib.request.urlopen(request, timeout=15) as response:
            for row in json.load(response):
                if row["cheval_slug"] in names and isinstance(row.get("engagements"), list):
                    data["engagements"][row["cheval_slug"]] = row["engagements"]
    except (OSError, ValueError) as exc:
        print(f"[PARTANTS] Contributions indisponibles : {type(exc).__name__}")
    today = datetime.now(pmu.PARIS).date()
    limit = today + timedelta(days=3)
    previous = json.loads(OUTPUT.read_text(encoding="utf-8")) if OUTPUT.exists() else {"courses": []}
    courses, programmes = [], {}
    for slug, events in data["engagements"].items():
        if slug not in names:
            continue
        for event in events:
            day = event.get("date", "")
            if event.get("statut") not in pmu.STATUSES or not today.isoformat() <= day <= limit.isoformat():
                continue
            try:
                if day not in programmes:
                    programmes[day] = pmu.fetch_programme(day)[0]
                result = roster(day, event["hippodrome"], slug, names[slug], event, programmes[day])
                if result:
                    old = previous_matching(previous, slug, day, event, names[slug])
                    embedded = event.get('partants') if isinstance(event.get('partants'), list) else []
                    references = [p for c in old for p in c.get('partants', [])] + embedded
                    result['partants'] = enrich_rows(result['partants'], references)
                    courses.append(result)
                    print(f"[PARTANTS] {slug} {day} {result['course']} : {len(result['partants'])} concurrents vérifiés")
                else:
                    print(f"[PARTANTS] {slug} {day} : liste officielle à venir")
                    courses.extend(previous_matching(previous, slug, day, event, names[slug]))
            except (OSError, ValueError) as exc:
                print(f"[PARTANTS] {slug} : source indisponible ({type(exc).__name__})")
                courses.extend(previous_matching(previous, slug, day, event, names[slug]))
    courses.sort(key=lambda c: (c["date"], c["course"], c["cheval_slug"]))
    if courses != previous.get("courses") or not OUTPUT.exists():
        if args.apply:
            OUTPUT.write_text(json.dumps({"updated_at": today.isoformat(), "courses": courses}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[PARTANTS] {len(courses)} listes {'enregistrées' if args.apply else 'prêtes à publier'}")


if __name__ == "__main__":
    main()
