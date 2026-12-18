#!/usr/bin/env python3
"""Précontrôle de tous les partants confirmés sur le programme officiel PMU.

Vérifie avant le départ : date, hippodrome, réunion/course, n° et identité.
Si des codes RnCm ou des numéros manquent / sont incorrects, ne les remplace
que lorsqu'UNE SEULE course PMU contient le bon cheval, au bon hippodrome,
à l'heure attendue. Sinon : alerte GitHub, aucune supposition.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from pathlib import Path

from monitor_pmu_results import (
    ROOT, DATA, HORSES, PARIS, STATUSES,
    fetch_programme, fetch_participants, pmu_partants_published,
    normalize, number, venue_key, pmu_candidates, programme_races,
)
from course_identity import compatible_discipline

EARLY = timedelta(hours=48)
LATE = timedelta(minutes=10)


def official_time(race):
    """Heure théorique PMU en Europe/Paris, si elle est fournie en millisecondes."""
    for field in ("heureDepart", "heureDepartTheorique", "heureDepartInitiale"):
        value = race.get(field)
        if isinstance(value, (float, int)) and 1_500_000_000_000 < value < 2_500_000_000_000:
            return datetime.fromtimestamp(value / 1000, tz=PARIS)
    return None


def race_candidates(programme, day, venue, hour, event=None):
    event = {**(event or {}), "date": day, "hippodrome": venue}
    identified = list(pmu_candidates(programme, event))
    for code, race in identified:
        yield code, race, official_time(race)
    if identified or event.get("prix"):
        return
    expected = datetime.fromisoformat(day + "T" + hour).replace(tzinfo=PARIS)
    for code, location, _, race in programme_races(programme):
        when = official_time(race)
        if (when and abs((when - expected).total_seconds()) <= 5 * 60
                and venue_key(location) == venue_key(venue)
                and compatible_discipline(event, {"type": race.get("discipline")})):
            yield code, race, when


def propose(day, venue, hour, horse_name, programme, fetch=fetch_participants, event=None):
    matches = []
    checked = []
    for code, race, when in race_candidates(programme, day, venue, hour, event):
        checked.append(code)
        try:
            entries = fetch(day, code)
        except Exception as exc:
            print(f"::warning title=Précontrôle PMU::{horse_name}: partants de {code} indisponibles ({type(exc).__name__})")
            return [], checked
        exact = [p for p in entries if isinstance(p, dict)
                 and normalize(p.get("nom")) == normalize(horse_name) and number(p.get("numPmu"))]
        if len(exact) == 1:
            matches.append((code, number(exact[0]["numPmu"]), when))
    return matches, checked


def check(data, profiles, current, fetch_program=fetch_programme, fetch=fetch_participants):
    names = {p["id"]:p["name"] for p in profiles.get("horses", [])
             if isinstance(p, dict) and p.get("id") and p.get("name")}
    changes = []
    problems = []
    checked = 0
    cache = {}
    for slug, evs in data.get("engagements", {}).items():
        if not isinstance(evs, list) or slug not in names:
            continue
        for event in evs:
            if not isinstance(event, dict) or str(event.get("statut", "")).lower() not in STATUSES:
                continue
            day, hour, venue = event.get("date", ""), event.get("heure", ""), event.get("hippodrome", "")
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) or not re.fullmatch(r"\d{2}:\d{2}", hour) or not venue:
                problems.append((slug, "Date, heure ou hippodrome incomplets"))
                continue
            if not pmu_partants_published(day, current):
                continue
            departure = datetime.fromisoformat(day+"T"+hour).replace(tzinfo=PARIS)
            if not -LATE <= departure - current <= EARLY:
                continue
            if day not in cache:
                try:
                    cache[day], _ = fetch_program(day)
                except Exception as exc:
                    cache[day] = None
                    print(f"::warning title=Précontrôle PMU::Programme du {day} indisponible ({type(exc).__name__})")
            if cache[day] is None:
                problems.append((slug, "Programme PMU indisponible"))
                continue
            matches, codes_examined = propose(day, venue, hour, names[slug], cache[day], fetch, event)
            if not matches and not event.get("prix") and event.get("course"):
                # Ancienne saisie avec un numéro erroné et sans prix. La seule
                # alternative est un horaire à cinq minutes et l'identité PMU.
                matches, fallback = propose(
                    day, venue, hour, names[slug], cache[day], fetch,
                    {k: v for k, v in event.items() if k not in ("course", "numero_course")},
                )
                codes_examined.extend(fallback)
            if len(matches) != 1:
                note = ("Cheval introuvable" if not matches else "Cheval présent dans plusieurs courses")
                problems.append((slug, f"{note}, {day} {venue} {hour} (candidates: {','.join(codes_examined)})"))
                continue
            new_code, new_bib, when = matches[0]
            old_code, old_bib = event.get("course", ""), number(event.get("numero"))
            if when is not None and abs((when-departure).total_seconds())>5*60:
                problems.append((slug, f"Heure à vérifier : {hour}, PMU {when.strftime('%H:%M')}"))
                continue
            checked += 1
            if new_code != old_code or new_bib != old_bib:
                if old_code and new_code != old_code:
                    event.setdefault("course_declaree", old_code)
                event["course"] = new_code
                event["numero"] = new_bib
                reunion, course = re.fullmatch(r"R(\d+)C(\d+)", new_code).groups()
                event["reunion"], event["numero_course"] = int(reunion), int(course)
                changes.append((slug, day, old_code, old_bib, new_code, new_bib))
                print(f"[AVANT-COURSE] CORRECTION {slug} {day}: {old_code or '-'} n°{old_bib or '-'} -> {new_code} n°{new_bib} (identité PMU vérifiée)")
            else:
                print(f"[AVANT-COURSE] OK {slug} {day} {hour} {venue} {new_code} n°{new_bib}")
    for slug, reason in problems:
        print(f"::warning title=Partant à vérifier::{slug} : {reason}",file=sys.stderr)
    return changes, problems, checked


def self_test():
    from hippodromes import GROUPS
    for group in GROUPS:
        for alias in [group["label"], *group["aliases"]]:
            assert venue_key(alias) == group["label"]
            assert venue_key(alias.replace(" ", "")) == group["label"]
    assert venue_key("Deauville") != venue_key("Deauville Clairefontaine")
    assert venue_key("Lyon La Soie") != venue_key("Lyon Parilly")
    from completer_partants_courses import roster
    from monitor_pmu_results import find_race, rank_in_arrival

    day, venue, hour = "2026-12-12", "Cagnes-sur-Mer", "20:45"
    code, horse, slug = "R5C8", "MYRTILLE MARBOULA", "myrtille-marboula"
    start = datetime.fromisoformat(day + "T" + hour).replace(tzinfo=PARIS)
    race = {"numOrdre": 8, "discipline": "ATTELE",
            "heureDepart": int(start.timestamp() * 1000), "nombreDeclaresPartants": 1}
    cagnes = {"reunions": [{"numOfficiel": 5, "hippodrome": {"libelleCourt": "CAGNES/MER"},
                            "courses": [race]}]}
    entries = lambda date, ref: [{"nom": horse, "numPmu": 7, "statut": "PARTANT"}]
    matches, checked = propose(day, venue, hour, horse, cagnes, entries)
    assert matches == [(code, 7, start)] and checked == [code]
    assert find_race(cagnes, code, venue) == (race, None)
    assert rank_in_arrival(race, 7)[0] is None
    assert find_race(cagnes, code, "Cagnes-sur-Seine")[0] is None
    assert roster(day, venue, slug, horse, {"course": code, "numero": 7}, cagnes, entries)
    assert roster(day, venue, slug, horse, {"course": code, "numero": 8}, cagnes, entries) is None
    print("[OK] Cagnes : précontrôle, liste des partants et recherche du résultat")

    programme = {"reunions":[{"numOfficiel":4,"hippodrome":{"libelleCourt":"AMIENS"},
        "courses":[
            {"numOrdre":3,"heureDepart":1795011300000},
            {"numOrdre":7,"heureDepart":1795019700000},
        ]}]}
    # Dates ci-dessus sont indépendantes de l'identité : seul le n° de course
    # du programme de 20:15 est retenu par la sélection.
    # Utiliser un programme de test à heures calculées, pour toute timezone.
    depart = datetime(2026,11,18,20,15,tzinfo=PARIS)
    programme["reunions"][0]["courses"][0]["heureDepart"] = int((depart-timedelta(hours=2)).timestamp()*1000)
    programme["reunions"][0]["courses"][1]["heureDepart"] = int(depart.timestamp()*1000)
    def fetch(day,code):
        return ([{"nom":"AUTRE CHEVAL","numPmu":4}] if code=="R4C3"
                else [{"nom":"ANDRESY","numPmu":4}])
    entries = {"engagements":{"andresy":[{
        "date":"2026-11-18","heure":"20:15","hippodrome":"Amiens",
        "statut":"partant","course":"C3","numero":4
    }]}}
    profiles = {"horses":[{"id":"andresy","name":"ANDRESY"}]}
    def fake_program(day):
        return programme, "pmu://test"
    changed,problems,count=check(entries,profiles,depart-timedelta(hours=3),fake_program,fetch)
    assert len(changed)==1 and not problems and count==1, (changed,problems)
    assert entries["engagements"]["andresy"][0]["course"]=="R4C7"
    changed,problems,count=check(entries,profiles,depart-timedelta(hours=3),fake_program,fetch)
    assert not changed and not problems and count==1
    bad = lambda day,code:[{"nom":"AUTRE CHEVAL","numPmu":4}]
    changed,problems,count=check(entries,profiles,depart-timedelta(hours=3),fake_program,bad)
    assert not changed and len(problems)==1 and count==0
    print("[OK] Précontrôle : C3 -> R4C7 seulement après vérification PMU unique")
    print("[OK] Aucune correction en cas d'identité absente ou ambiguë")


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--apply",action="store_true")
    p.add_argument("--report", type=Path)
    args=p.parse_args()
    if args.self_test:
        self_test()
        if not args.apply:return
    data=json.loads(DATA.read_text(encoding="utf-8"))
    profiles=json.loads(HORSES.read_text(encoding="utf-8"))
    now=datetime.now(PARIS)
    corrections,problems,checked=check(data,profiles,now)
    print(f"[AVANT-COURSE] {checked} vérification(s) confirmée(s), {len(corrections)} correction(s), {len(problems)} à vérifier")
    if corrections and args.apply:
        data["updated_at"]=now.date().isoformat()
        DATA.write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    elif corrections:
        print("[AVANT-COURSE] Simulation, aucune écriture")
    if problems:
        print("::warning title=Contrôle incomplet::Un ou plusieurs partants nécessitent une vérification avant le départ")
    if args.report:
        args.report.write_text(json.dumps({"checked": checked, "corrections": corrections, "errors": problems},
                                          ensure_ascii=False) + "\n")

if __name__ == "__main__":
    main()
