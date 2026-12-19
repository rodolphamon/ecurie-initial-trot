#!/usr/bin/env python3
"""Surveille uniquement les arrivées définitives PMU de partants connus de l'Écurie Initial.

Lecture : docs/chevaux/data/editorial.json
Écriture : même fichier, après vérification de l'arrivée définitive, du cheval
et de son rang ou d'un incident explicite du PMU.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from uuid import uuid4
from hippodromes import venue_key
from course_identity import compatible_discipline, course_number, discipline, normalize, number, same_race, same_start, title
from geny_programme import official_result as geny_result
from effectif_hippique import in_stable

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "docs/chevaux/data/editorial.json"
HORSES = ROOT / "docs/chevaux/data/chevaux.json"
PMU = "https://online.turfinfo.api.pmu.fr/rest/client/1"
STATUSES = {"partant", "declare"}
PARIS = ZoneInfo("Europe/Paris")
RESULT_DELAY = timedelta(minutes=12)
FAST_WINDOW = timedelta(minutes=90)
MAX_LOOKBACK = timedelta(hours=48)


def label(value):
    if isinstance(value, dict):
        return str(value.get("libelleCourt") or value.get("libelleLong") or value.get("libelle") or value.get("nom") or "")
    return str(value or "")


def meetings(raw):
    # PMU renvoie généralement {"reunions":[...]}; reconnaître aussi l'enveloppe "programme".
    if not isinstance(raw, dict):
        raise ValueError("Format PMU inattendu : racine")
    outer = raw.get("programme", raw)
    if isinstance(outer, dict):
        items = outer.get("reunions")
    else:
        items = outer if isinstance(outer, list) else None
    if not isinstance(items, list):
        raise ValueError("Format PMU inattendu : réunions absentes")
    return items


def programme_races(payload, expected_venue=None):
    for meeting in meetings(payload):
        if not isinstance(meeting, dict):
            continue
        num_r = number(meeting.get("numOfficiel") or meeting.get("numReunion") or meeting.get("numOrdre"))
        raw_venue = meeting.get("hippodrome")
        venue = label(raw_venue)
        if expected_venue and isinstance(raw_venue, dict):
            for name in (raw_venue.get('libelleCourt'), raw_venue.get('libelleLong'), raw_venue.get('libelle'), raw_venue.get('nom')):
                if isinstance(name, str) and venue_key(name) == venue_key(expected_venue):
                    venue = name
                    break
        if not num_r or not venue:
            continue
        for race in meeting.get("courses", []):
            if not isinstance(race, dict):
                continue
            num_c = number(race.get("numOrdre") or race.get("numCourse"))
            if num_c:
                venue_code = raw_venue.get("code") if isinstance(raw_venue, dict) else None
                yield f"R{num_r}C{num_c}", venue, venue_code, race


def pmu_candidates(payload, event):
    for code, venue, venue_code, race in programme_races(payload, expected_venue=event.get('hippodrome')):
        candidate = {"date": event["date"], "hippodrome": venue, "course": code,
                     "type": race.get("discipline")}
        if venue_code and number(race.get("numSocieteMere")):
            candidate["id_course_pmu"] = "|".join(map(str, (event["date"], venue_code, race["numSocieteMere"])))
        candidate["prix"] = next(filter(None, (label(race.get(k)) for k in
                                                ("libelle", "libelleLong", "nomPrix", "libelleCourt"))), "")
        if same_race(event, candidate):
            yield code, race


def find_race(payload, code, venue):
    matches = list(pmu_candidates(payload, {"date": "programme", "course": code, "hippodrome": venue}))
    return (matches[0][1], None) if len(matches) == 1 else (None, "Course PMU absente ou ambiguë")


def resolve_race(payload, event, bib, name, fetch=None):
    verified = []
    candidates = list(pmu_candidates(payload, event))
    race_no = course_number(event)
    if not candidates and race_no and discipline(event.get("type") or event.get("discipline")):
        # Pour une arrivée, un libellé commercial absent des alias ne suffit pas
        # à écarter une course. Le nom et le numéro sont contrôlés ci-dessous.
        for code, venue, venue_code, race in programme_races(payload, event.get("hippodrome")):
            if venue_key(venue) != venue_key(event.get("hippodrome")) or course_number({"course": code}) != race_no:
                continue
            if not discipline(race.get("discipline")) or not compatible_discipline(event, {"type": race["discipline"]}):
                continue
            value = event.get("id_course_pmu")
            official_id = f"{event['date']}|{venue_code}|{number(race.get('numSocieteMere'))}"
            if value and value != official_id:
                continue
            group = title(event.get("prix"))[1]
            official_group = title(race.get("libelle") or race.get("libelleLong"))[1]
            if group and official_group and group != official_group:
                continue
            candidates.append((code, race))
    for code, race in candidates:
        runner, _ = verified_participant(event["date"], code, bib, name, fetch=fetch)
        if runner is not None:
            verified.append((code, race, runner))
    return verified[0] if len(verified) == 1 else None


def rank_in_arrival(race, target):
    if race.get("arriveeDefinitive") is not True:
        return None, "Arrivée pas encore définitive"
    arrival = race.get("ordreArrivee")
    if not isinstance(arrival, list) or not arrival:
        return None, "Ordre d'arrivée absent"
    places = 0
    for group in arrival:
        if not isinstance(group, list):
            group = [group]
        group_nums = [number(v) for v in group]
        if any(v is None for v in group_nums):
            return None, "Groupe d'arrivée non numérique"
        if target in group_nums:
            return places + 1, None
        places += len(group_nums)
    return None, "Cheval absent des chevaux classés, aucune déduction"


def retry_fetch(fetch, *args):
    for attempt in range(3):
        try:
            return fetch(*args)
        except urllib.error.HTTPError as error:
            if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                raise
            delay = error.headers.get('Retry-After', '') if error.headers else ''
            if delay.isdigit() and int(delay) > 60:
                raise
            time.sleep(max(2 ** attempt, int(delay) if delay.isdigit() else 0))
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def pmu_partants_published(day, current):
    local = current.astimezone(PARIS)
    return (date.fromisoformat(day) - local.date()).days != 2 or local.hour >= 14


def fetch_programme(day):
    digits = datetime.strptime(day, "%Y-%m-%d").strftime("%d%m%Y")
    url = f"{PMU}/programme/{digits}"
    req = urllib.request.Request(url, headers={
        "User-Agent": "EcurieInitial-ResultMonitor/1.0 (contact@ecurie-initial.com)",
        "Accept": "application/json",
        "Origin": "https://www.pmu.fr",
    })
    with urllib.request.urlopen(req, timeout=18) as resp:
        if resp.status != 200:
            raise OSError(f"PMU HTTP {resp.status}")
        return json.load(resp), url


def fetch_participants(day, code):
    digits = datetime.strptime(day, "%Y-%m-%d").strftime("%d%m%Y")
    code_match = re.fullmatch(r"R(\d+)C(\d+)", str(code), re.I)
    if not code_match:
        raise ValueError("Code réunion/course PMU invalide")
    n_reunion, n_course = code_match.groups()
    url = f"{PMU}/programme/{digits}/R{n_reunion}/C{n_course}/participants"
    req = urllib.request.Request(url, headers={
        "User-Agent": "EcurieInitial-ResultMonitor/1.0 (contact@ecurie-initial.com)",
        "Accept": "application/json",
        "Origin": "https://www.pmu.fr",
    })
    with urllib.request.urlopen(req, timeout=18) as response:
        data = json.load(response)
    if not isinstance(data, dict) or not isinstance(data.get("participants"), list):
        raise ValueError("Liste de partants PMU introuvable")
    return data["participants"]


def verified_participant(day, code, bib, expected_name, fetch=None):
    runners = (fetch or fetch_participants)(day, code)
    matches = [runner for runner in runners
               if isinstance(runner, dict) and number(runner.get("numPmu")) == bib]
    if len(matches) != 1:
        return None, "N° de programme introuvable ou ambigu"
    remote = normalize(matches[0].get("nom", ""))
    expected = normalize(expected_name)
    # La correspondance du nom est impérative : ne jamais déduire l'identité du seul dossard.
    if not remote or remote != expected or sum(
            normalize(p.get("nom")) == expected for p in runners if isinstance(p, dict)) != 1:
        return None, f"Nom différent pour le n° {bib} : PMU={remote}; écurie={expected}"
    return {**matches[0], "_participants": runners}, None


def verify_identity(day, code, bib, expected_name):
    runner, error = verified_participant(day, code, bib, expected_name)
    return runner is not None, error


def explicit_incident(race, runner):
    if race.get("arriveeDefinitive") is not True:
        return None
    status = normalize(runner.get("statut"))
    incident = normalize(runner.get("incident"))
    if status == "NON PARTANT":
        return "NP"
    if normalize(race.get("discipline")) in ("ATTELE", "MONTE") and re.fullmatch(
            r"DAI|DA|DISQUALIFIEE?(?: POUR ALLURES? IRREGULIERES?| AU POTEAU)?", incident):
        return "DAI"
    return {"TOMBE": "T", "TOMBEE": "T", "ARRETE": "A", "ARRETEE": "A"}.get(incident)


def allocation_at_rank(race, rank):
    """Complète les places payées seulement si les cinq montants identifient le barème."""
    if isinstance(rank, bool) or not isinstance(rank, int) or rank < 1:
        return None
    amounts = [number(race.get("montantOffert" + s)) for s in ("1er", "2eme", "3eme", "4eme", "5eme")]
    if rank <= 5:
        return amounts[rank - 1]
    total = number(race.get("montantTotalOffert")) or number(race.get("montantPrix"))
    if not total or None in amounts:
        return None
    discipline = normalize(race.get("discipline"))
    if discipline in ("ATTELE", "MONTE"):
        grids = [(4500, 2500, 1400, 800, 500, 200, 100)]
    elif discipline == "PLAT":
        grids = [(5000, 1900, 1400, 900, 400, 250, 150)]
    elif discipline in ("HAIE", "STEEPLE CHASE", "CROSS"):
        grids = [(4500, 2200, 1300, 900, 500, 350, 250), (4600, 2300, 1300, 900, 450, 300, 150)]
    else:
        grids = []
    for rates in grids:
        grid = [total * rate // 10000 for rate in rates]
        remainder = total - sum(grid)
        rounded = [n + (remainder if i == 1 else 0) for i, n in enumerate(grid)]
        if amounts == grid[:5] or amounts == rounded[:5]:
            return grid[rank - 1] if rank <= len(grid) else 0
    return 0 if sum(amounts) == total else None


def add_official_details(perf, race, runner, rank):
    """Ajoute les données de cette arrivée, sans remplacer une valeur vérifiée."""
    before = dict(perf)
    ferrure = {
        "FERRE": "F4", "DEFERRE_ANTERIEURS": "DA", "DEFERRE_POSTERIEURS": "DP",
        "DEFERRE_ANTERIEURS_POSTERIEURS": "D4", "PROTEGE_ANTERIEURS": "PA",
        "PROTEGE_POSTERIEURS": "PP", "PROTEGE_ANTERIEURS_POSTERIEURS": "P4",
    }
    type_course = {
        "A RECLAMER": "À réclamer", "A RECLAMER AUTOSTART": "À réclamer · Autostart",
        "HANDICAP": "Handicap", "HANDICAP DIVISE": "Handicap divisé", "AUTOSTART": "Autostart",
    }
    chrono = number(runner.get("reductionKilometrique"))
    km = f"{chrono // 60000}′{chrono // 1000 % 60:02d}″{chrono // 100 % 10}" if chrono else None
    starters = number(race.get("nombreDeclaresPartants"))
    if starters is not None:
        starters = starters if starters >= rank else None
    # Le barème officiel à la place ne s'applique pas tel quel aux ex aequo.
    tied = any(isinstance(group, list) and len(group) > 1
               and number(runner.get("numPmu")) in map(number, group) for group in race["ordreArrivee"])
    runners = {number(r.get("numPmu")): r for r in runner.get("_participants", [])
               if isinstance(r, dict) and r.get("nom")}
    monte_key = "driver" if normalize(race.get("discipline")) == "ATTELE" else "jockey"
    arrival = []
    for group in race["ordreArrivee"]:
        group = group if isinstance(group, list) else [group]
        place = len(arrival) + 1
        for bib in map(number, group):
            if bib not in runners:
                arrival = []
                break
            participant = runners[bib]
            row = {"rang": place, "numero": bib, "cheval": participant["nom"]}
            monte = label(participant.get("driver") or participant.get("jockey")).strip()
            if monte:
                row[monte_key] = monte
            arrival.append(row)
        else:
            continue
        break
    values = {
        "arrivee": arrival,
        "prix": label(race.get("libelle")).capitalize(),
        "type": {"ATTELE": "Trot attelé", "MONTE": "Trot monté", "PLAT": "Plat",
                 "HAIE": "Haies", "STEEPLE CHASE": "Steeple-chase",
                 "CROSS": "Cross"}.get(normalize(race.get("discipline"))),
        "type_course": type_course.get(normalize(race.get("categorieParticularite"))),
        "distance": number(runner.get("handicapDistance")) or number(race.get("distance")),
        "partants": starters,
        "allocation": number(race.get("montantTotalOffert")) or number(race.get("montantPrix")),
        "allocation_place": allocation_at_rank(race, rank) if not tied else None,
        "reduction_km": km,
        "ferrure": ferrure.get(runner.get("deferre")),
        "entraineur": runner.get("entraineur"),
    }
    if not (perf.get("driver") or perf.get("jockey")):
        key = "driver" if normalize(race.get("discipline")) in ("ATTELE", "MONTE") else "jockey"
        values[key] = runner.get("driver")
    for key, value in values.items():
        if key == "allocation_place" and value is not None and perf.get(key) is None:
            perf[key] = value
        elif key != "allocation_place" and value and not perf.get(key):
            perf[key] = value
    # Compléter les arrivées déjà publiées seulement après correspondance
    # du rang, du numéro et du nom ; conserver toute monte déjà renseignée.
    if arrival and perf.get("arrivee"):
        verified = {(r["rang"], r["numero"], normalize(r["cheval"])): r for r in arrival}
        enriched = []
        for row in perf["arrivee"]:
            official = verified.get((row.get("rang"), row.get("numero"), normalize(row.get("cheval"))))
            if official and official.get(monte_key) and not any(row.get(k) for k in ("driver", "jockey", "monte")):
                row = {**row, monte_key: official[monte_key]}
            enriched.append(row)
        perf["arrivee"] = enriched
    return perf != before


def equidia_course_url(day, code):
    """Page de résultat Equidia (le replay peut ne pas être encore publié).

    URL fondée exclusivement sur la date et le code PMU RnCm vérifiés.
    Ne prétend pas que la vidéo est déjà disponible.
    """
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(day or "")):
        raise ValueError("Date de course invalide pour Equidia")
    match = re.fullmatch(r"R(\d+)C(\d+)", str(code or ""), re.I)
    if not match:
        raise ValueError("Réunion/course PMU invalide pour Equidia")
    reunion, course = map(int, match.groups())
    return f"https://www.equidia.fr/courses/{day}/R{reunion}/C{course}"



def complete_performance(perf, event):
    """Complète une arrivée sans écraser la monte ni un replay déjà validés."""
    before = dict(perf)
    if (perf.get("officiel") is not True and perf.get("statut") != "officiel"
            or not same_start(perf, event)
            or not number(perf.get("numero"))
            or number(perf.get("numero")) != number(event.get("numero"))):
        return False
    if not (perf.get("jockey") or perf.get("driver")):
        for field in ("jockey", "driver", "monte"):
            value = event.get(field)
            if isinstance(value, str) and value.strip():
                target = field if field != "monte" else ("driver" if
                    normalize(event.get("type")) in ("ATTELE", "MONTE", "TROT") else "jockey")
                perf[target] = value.strip()
                break
    if not perf.get("entraineur") and isinstance(event.get("entraineur"), str):
        if event["entraineur"].strip():
            perf["entraineur"] = event["entraineur"].strip()
    # La destination est la page de course Equidia, pas une vidéo attestée.
    # Le lecteur Equidia y devient accessible à sa publication.
    try:
        url = equidia_course_url(perf["date"], perf["course"])
    except (ValueError, KeyError):
        return perf != before
    if not perf.get("course_url"):
        perf["course_url"] = url
    if not perf.get("video_url"):
        perf["video_url"] = url
        perf["video_source"] = "equidia_course"
    return perf != before


def enrich_existing(data):
    """Rattrape aussi les arrivées enregistrées par un autre circuit."""
    changed = False
    for slug, rows in data.get("performances", {}).items():
        for perf in rows if isinstance(rows, list) else []:
            if not isinstance(perf, dict):
                continue
            candidates = [
                e for e in data.get("engagements", {}).get(slug, [])
                if isinstance(e, dict) and e.get("date") == perf.get("date")
                and str(e.get("course", "")).upper() == str(perf.get("course", "")).upper()
                and number(e.get("numero")) == number(perf.get("numero"))
                and venue_key(e.get("hippodrome")) == venue_key(perf.get("hippodrome"))
            ]
            if len(candidates) == 1:
                changed |= complete_performance(perf, candidates[0])
    return changed


def local_time(day, hour):
    if not isinstance(hour, str) or not re.fullmatch(r"\d{2}:\d{2}", hour):
        return None
    return datetime.fromisoformat(day + "T" + hour).replace(tzinfo=PARIS)


def due_events(data, current, early_minutes=0, archived=False):
    result = []
    for slug, events in data.get("engagements", {}).items():
        if not isinstance(events, list):
            continue
        for evt in events:
            if not isinstance(evt, dict) or evt.get("reunion_annulee") or evt.get("statut", "").lower() not in STATUSES:
                continue
            day, hour = evt.get("date", ""), evt.get("heure", "")
            bib = number(evt.get("numero"))
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) or not bib or not (course_number(evt) or evt.get("prix")):
                continue
            if not in_stable(slug, day):
                continue
            depart = local_time(day, hour)
            if depart is None or current-depart < RESULT_DELAY-timedelta(minutes=early_minutes):
                continue
            if (current-depart > MAX_LOOKBACK) != archived:
                continue
            # Ne jamais dupliquer ou remplacer un résultat saisi par l'écurie.
            existing = data.get("performances", {}).get(slug, [])
            if any(isinstance(p, dict) and (same_start(p, evt) or (
                    not course_number(p) and not p.get("prix") and p.get("date") == day
                    and venue_key(p.get("hippodrome")) == venue_key(evt.get("hippodrome"))
                    and p.get("rang"))) for p in existing):
                continue
            result.append((slug, evt, bib))
    return result


def apply(data, current, is_dry_run=False, probe=False, finalized=None, include_backlog=True, evidence=None):
    horses = json.loads(HORSES.read_text(encoding='utf-8')).get('horses', [])
    horse_names = {h['id']: h['name'] for h in horses if isinstance(h, dict) and h.get('id') and h.get('name')}
    events = due_events(data, current)
    if not include_backlog:
        events = [entry for entry in events if current-local_time(entry[1]["date"], entry[1]["heure"]) <= FAST_WINDOW]
    elif current.minute % 15 < 5:
        # Reprendre aussi les dossiers sans arrivée au-delà de 48 heures.
        # Deux dossiers par tranche, en rotation, pour borner les appels PMU.
        late = sorted(due_events(data, current, archived=True), key=event_key)
        if late:
            pivot = (int(current.timestamp()) // 900 * 2) % len(late)
            events.extend((late[pivot:] + late[:pivot])[:2])
    # Le moteur de notifications peut publier le résultat avant ce moniteur.
    # Compléter aussi ces arrivées récentes, après les mêmes contrôles PMU.
    yesterday = (current.date() - timedelta(days=1)).isoformat()
    today = current.date().isoformat()
    catchup = [(slug, row) for slug, rows in data.get("performances", {}).items()
               for row in rows if isinstance(row, dict) and row.get("officiel") is True
               and (not row.get("entraineur") or not row.get("arrivee") or any(
                   not any(place.get(k) for k in ("driver", "jockey", "monte"))
                   for place in row["arrivee"] if isinstance(place, dict)))
               and yesterday <= row.get("date", "") <= today
               and (course_number(row) or row.get("prix"))
               and number(row.get("numero")) and slug in horse_names]
    days = sorted({evt["date"] for _, evt, _ in events} | {row["date"] for _, row in catchup})
    if probe and not days:
        days = [current.date().isoformat(), (current.date() + timedelta(days=1)).isoformat()]
    print(f"[PMU] Date Paris : {current.isoformat(timespec='minutes')} ; {len(events)} partant(s) à examiner")
    cache = {}
    updates = []
    cancelled = []
    for day in days:
        if evidence is not None:
            evidence["sources"].add("PMU")
        try:
            payload, url = fetch_programme(day)
            groups = meetings(payload)
            cache[day] = (payload, url)
            print(f"[PMU] Source HTTP OK : {day} ; {len(groups)} réunion(s)")
        except (ValueError, OSError, urllib.error.URLError, TimeoutError) as exc:
            if evidence is not None:
                evidence["errors"].append({"source": "PMU", "date": day, "reason": type(exc).__name__})
            print(f"[PMU] Source indisponible pour {day} : {type(exc).__name__} {str(exc)[:180]}", file=sys.stderr)
            continue
    if probe:
        tomorrow = (current.date() + timedelta(days=1)).isoformat()
        if tomorrow in cache:
            future_payload, _ = cache[tomorrow]
            for slug, entries in data.get("engagements", {}).items():
                for e in entries if isinstance(entries, list) else []:
                    if not isinstance(e, dict) or e.get("date") != tomorrow or str(e.get("statut", "")).lower() not in STATUSES:
                        continue
                    bib = number(e.get("numero"))
                    if not bib:
                        continue
                    expected = horse_names.get(slug, "")
                    try:
                        resolved = resolve_race(future_payload, e, bib, expected)
                        print(f"[PMU] Vérification demain {slug}, n°{bib} : "
                              + (f"NOM ET COURSE CONFIRMÉS {resolved[0]}" if resolved else "COURSE NON CONFIRMÉE"))
                    except (ValueError, OSError, urllib.error.URLError, TimeoutError) as exc:
                        print(f"[PMU] Vérification demain {slug} : participants indisponibles ({type(exc).__name__})", file=sys.stderr)
    for slug, evt, bib in events:
        if evidence is not None:
            evidence["targets"].add(event_key((slug, evt, bib)))
        day = evt["date"]
        if day not in cache:
            continue
        payload, url = cache[day]
        try:
            resolved = resolve_race(payload, evt, bib, horse_names.get(slug, ""))
            if not resolved:
                print(f"[PMU] {slug} : course et cheval non vérifiés de façon unique")
                continue
            code, race, runner = resolved
            if race.get("statut") == "COURSE_ANNULEE":
                # La déclaration reste dans l'historique, sans classement ni alerte.
                confirmed = {"statut": "annule", "course": code, "source_pmu": url,
                             "verification_pmu_le": current.isoformat()}
                cancelled.append((evt, confirmed))
                if finalized is not None:
                    finalized.add(event_key((slug, evt, bib)))
                if evidence is not None:
                    evidence["results"].append({"horse": slug, "date": day, "course": code, "status": "annule"})
                print(f"[PMU] ANNULATION CONFIRMÉE : {slug}, {code}, n°{bib}")
                continue
            rank, err = rank_in_arrival(race, bib)
            incident = explicit_incident(race, runner)
            if not rank and not incident:
                print(f"[PMU] {slug} : {err}")
                continue
            if rank and incident:
                print(f"[PMU] {slug} : classement et incident contradictoires")
                continue
            if finalized is not None:
                finalized.add(event_key((slug, evt, bib)))
            val = incident or ("1er" if rank == 1 else f"{rank}e")
            # Lien créé au même instant que la performance officielle ;
            # le replay Equidia peut apparaître sur cette page plus tard.
            equidia_url = equidia_course_url(day, code)
            perf = {
                "date": day, "hippodrome": evt["hippodrome"],
                "rang": val, "officiel": True, "statut": "officiel",
                "source_description": f"PMU : arrivée définitive {code}, cheval n°{bib}",
                "source_url": "https://www.pmu.fr/turf/",
                "source_api": url, "course": code, "numero": bib,
                "video_url": equidia_url,
                "course_url": equidia_url,
                "video_source": "equidia_course",
            }
            # Le jockey/driver est déjà renseigné lors de la déclaration
            # du partant. Conserver son nom sur la performance officielle
            # dont date + réunion/course + numéro + identité ont été contrôlés.
            # Pas de nom inventé si la déclaration ne l'indique pas.
            complete_performance(perf, evt)
            if rank:
                add_official_details(perf, race, runner, rank)
            elif incident != "NP":
                perf["allocation_place"] = 0
            # Le participant officiel prévaut sur la déclaration si le nom est disponible.
            official_trainer = runner.get("entraineur")
            if isinstance(official_trainer, str) and official_trainer.strip():
                perf["entraineur"] = official_trainer.strip()
            if not perf.get("entraineur"):
                print(f"[PMU] {slug} : entraîneur manquant, enrichissement à reprendre", file=sys.stderr)
            if not any(other == slug and same_start(saved, perf) for other, saved in updates):
                updates.append((slug, perf))
            print(f"[PMU] CONFIRMÉ : {slug}, {code}, n°{bib}, {val}")
        except (ValueError, TypeError, KeyError, OSError) as exc:
            if evidence is not None:
                evidence["errors"].append({"source": "PMU", "horse": slug, "date": day, "reason": type(exc).__name__})
            print(f"[PMU] {slug} : donnée non exploitable : {str(exc)[:180]}", file=sys.stderr)
    geny_programmes = {}
    cancelled_rows = {id(evt) for evt, _ in cancelled}
    for slug, evt, bib in events:
        if (id(evt) in cancelled_rows or not horse_names.get(slug)
                or current-local_time(evt["date"], evt["heure"]) < timedelta(minutes=15)
                or any(other == slug and same_start(saved, evt) for other, saved in updates)):
            continue
        if finalized is not None and event_key((slug, evt, bib)) in finalized:
            continue
        try:
            if evidence is not None:
                evidence["sources"].add("Geny")
            perf = geny_result(evt, horse_names[slug], geny_programmes)
        except (OSError, ValueError, TypeError, KeyError) as error:
            if evidence is not None:
                evidence["errors"].append({"source": "Geny", "horse": slug, "date": evt["date"], "reason": type(error).__name__})
            print(f"[Geny] {slug} : {type(error).__name__}", file=sys.stderr)
            continue
        if perf:
            complete_performance(perf, evt)
            updates.append((slug, perf))
            if finalized is not None:
                finalized.add(event_key((slug, evt, bib)))
            print(f"[Geny] CONFIRMÉ : {slug}, {perf['course_geny']}, n°{bib}, {perf['rang']}")
    if evidence is not None:
        evidence["results"].extend({"horse": slug, "date": row["date"], "rank": row["rang"]} for slug, row in updates)
    if is_dry_run:
        print(f"[PMU] Essai à blanc : {len(updates)} performance(s) repérée(s), aucune écriture")
        return False
    for event, confirmed in cancelled:
        event.update(confirmed)
    enriched = enrich_existing(data)
    for slug, row in catchup:
        if row["date"] not in cache:
            continue
        try:
            bib = number(row["numero"])
            resolved = resolve_race(cache[row["date"]][0], row, bib, horse_names[slug])
            if not resolved:
                continue
            _, race, runner = resolved
            rank, _ = rank_in_arrival(race, bib)
            if not rank or not re.fullmatch(fr"{rank}(?:er|re|e)?", str(row.get("rang", "")), re.I):
                continue
            enriched |= add_official_details(row, race, runner, rank)
        except (ValueError, OSError, urllib.error.URLError) as exc:
            print(f"[PMU] Détails indisponibles pour {slug} : {exc}", file=sys.stderr)
    if not updates and not cancelled and not enriched:
        print("[PMU] Aucune modification")
        return False
    # Ne pas modifier d'autres données : insertion uniquement de performances vérifiées.
    for slug, perf in updates:
        data.setdefault("performances", {}).setdefault(slug, []).insert(0, perf)
    data["updated_at"] = current.date().isoformat()
    DATA.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[PMU] {len(updates)} résultat(s) définitif(s) ajouté(s) à {DATA}")
    return True


def event_key(item):
    slug, evt, bib = item
    return slug, evt["date"], venue_key(evt.get("hippodrome")), course_number(evt) or 0, normalize(evt.get("prix")), bib


def poll_results(data, poll_seconds=240, interval_seconds=45, early_minutes=5, evidence=None):
    """Poll toutes les ~45 s après H+12, sans tenir un job actif hors courses.

    L'ordonnanceur GitHub est limité à 5 min et peut démarrer en retard.
    Chaque déclenchement prévu toutes les 5 min couvre sa tranche avec des
    interrogations rapprochées ; un contrôle de rattrapage existe jusqu'à H+12h.
    """
    if poll_seconds < 0 or interval_seconds <= 0 or not 0 <= early_minutes <= 10:
        raise ValueError("Paramètres de surveillance invalides")
    deadline = time.monotonic() + poll_seconds
    finalized = set()
    changed_any = False
    cycles = 0
    while True:
        current = datetime.now(PARIS)
        candidates = due_events(data, current, early_minutes=early_minutes)
        fast = [
            item for item in candidates
            if event_key(item) not in finalized
            and current - local_time(item[1]["date"], item[1]["heure"]) <= FAST_WINDOW
        ]
        active = due_events(data, current)
        if not fast:
            # Un résultat officialisé tardivement reste contrôlé à chaque
            # exécution de 5 min, sans monopoliser le runner.
            if cycles == 0:
                changed_any |= apply(data, current, finalized=finalized, evidence=evidence)
            print("[PMU] Aucun partant nécessitant une surveillance rapprochée")
            break
        if active:
            cycles += 1
            changed_any |= apply(data, current, finalized=finalized, include_backlog=cycles == 1, evidence=evidence)
        else:
            print("[PMU] Partant identifié : début de recherche à H+12 min")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            print("[PMU] Fin de cette tranche de contrôle, reprise au prochain déclenchement")
            break
        pending = [
            item for item in due_events(data, current, early_minutes=early_minutes)
            if event_key(item) not in finalized
            and current - local_time(item[1]["date"], item[1]["heure"]) <= FAST_WINDOW
        ]
        if not pending:
            print("[PMU] Toutes les arrivées recherchées sont officielles ou déjà enregistrées")
            break
        # Pour les courses à venir, attendre exactement H+12 au maximum ;
        # jamais interroger une arrivée avant ce seuil.
        next_delay = min(max(0., (local_time(e["date"], e["heure"]) + RESULT_DELAY - current).total_seconds())
                         for _, e, _ in pending)
        pause = min(interval_seconds, remaining)
        if not active and next_delay > 0:
            pause = min(pause, next_delay)
        if pause > 0:
            print(f"[PMU] Nouvelle vérification dans {pause:.0f} secondes")
            time.sleep(pause)
    return changed_any


def self_test():
    fixture = {"reunions": [{"numOfficiel": 1, "hippodrome": {"libelleCourt": "CHANTILLY"},
                             "courses": [{"numOrdre": 7, "arriveeDefinitive": True,
                                          "ordreArrivee": [[3], [5, 8], [9]]}]}]}
    race, err = find_race(fixture, "R1C7", "Chantilly")
    assert err is None and race
    assert rank_in_arrival(race, 5) == (2, None)
    assert rank_in_arrival(race, 9) == (4, None)
    assert rank_in_arrival(race, 4)[0] is None
    race["arriveeDefinitive"] = False
    assert rank_in_arrival(race, 5)[0] is None
    assert find_race(fixture, "R1C7", "Deauville")[0] is None
    assert normalize("Maître d'Or") == normalize("MAITRE D OR")
    event = {"date": "2026-11-24", "hippodrome": "Deauville",
             "course": "R1C3", "numero": 3, "jockey": "César BELMONT",
             "entraineur": "Gilles PANNIER"}
    perf = {"date": event["date"], "hippodrome": event["hippodrome"],
            "course": "R1C3", "numero": 3, "officiel": True, "rang": "9e"}
    assert complete_performance(perf, event)
    assert perf["jockey"] == "César BELMONT" and perf["entraineur"] == "Gilles PANNIER"
    assert perf["video_url"] == equidia_course_url("2026-11-24", "R1C3")
    assert not complete_performance(perf, event)
    perf["jockey"] = "Monte confirmée différente"
    perf["video_url"] = "https://example.org/replay-valide"
    assert not complete_performance(perf, event)
    assert not complete_performance({**perf, "numero": 4}, event)
    cherbourg = {"date": "2026-12-13", "hippodrome": "Cherbourg", "course": "R9C3",
                 "prix": "Prix Une Tempête Dans Ma Tête", "type": "Attelé", "numero": 11}
    pmu_race = {"numOrdre": 3, "libelle": "PRIX UNE TEMPETE DANS MA TETE (GR A)",
                "discipline": "ATTELE", "arriveeDefinitive": True, "ordreArrivee": [[1], [2]]}
    program = {"reunions": [{"numOfficiel": 10, "hippodrome": {"libelleCourt": "CHERBOURG"},
                             "courses": [pmu_race]}]}
    references = []

    def participants(day, code):
        references.append((day, code))
        return [{"nom": "MEMPHIS BELLE", "numPmu": 11, "statut": "PARTANT", "incident": "DAI"}]

    resolved = resolve_race(program, cherbourg, 11, "Memphis Belle", participants)
    assert resolved and references == [("2026-12-13", "R10C3")]
    assert explicit_incident(pmu_race, resolved[2]) == "DAI"
    assert resolve_race(program, {**cherbourg, "course": "R9C4"}, 11, "Memphis Belle", participants) is None
    assert resolve_race(program, cherbourg, 12, "Memphis Belle", participants) is None
    assert resolve_race(program, cherbourg, 11, "Autre cheval", participants) is None
    program["reunions"].append({**program["reunions"][0], "numOfficiel": 11})
    assert resolve_race(program, cherbourg, 11, "Memphis Belle", participants) is None
    assert same_start(cherbourg, {**cherbourg, "course": "R10C3", "prix": pmu_race["libelle"]})
    sponsored = {"date": "2026-12-16", "hippodrome": "Pornichet", "course": "R4C5",
                 "type": "Plat", "prix": "Prix du Bois Joli", "id_course_pmu": "2026-12-16|PLB|6216"}
    sponsored_program = {"reunions": [{"numOfficiel": 4,
        "hippodrome": {"code": "PLB", "libelleCourt": "PORNICHET", "libelleLong": "HIPPODROME DE PORNICHET"},
        "courses": [{"numOrdre": 5, "numSocieteMere": 6216, "discipline": "PLAT",
                     "libelle": "PRIX LA P'TITE CASQUETTE LA TURBALLE (PRIX DU BOIS JOLI)"}]}]}
    assert len(list(pmu_candidates(sponsored_program, sponsored))) == 1
    assert len(list(pmu_candidates(sponsored_program, {**sponsored, "hippodrome": "HIPPODROME DE PORNICHET"}))) == 1
    assert not list(pmu_candidates(sponsored_program, {**sponsored, "hippodrome": "Deauville"}))
    assert not list(pmu_candidates(sponsored_program, {**sponsored, "id_course_pmu": "2026-12-16|PLB|6217"}))
    print("[PMU] Tests internes réussis : ex aequo, provisoire, lieu, non classé et enrichissement")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="Active l'ajout des résultats définitifs")
    parser.add_argument("--probe", action="store_true", help="Teste aussi l'accès PMU sans course")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--poll", action="store_true",
                        help="Interroge le PMU toutes les 45 s autour des arrivées")
    parser.add_argument("--poll-seconds", type=int, default=240)
    parser.add_argument("--interval-seconds", type=int, default=45)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    if args.self_test:
        self_test()
        if not args.apply and not args.probe:
            sys.exit(0)
    if not DATA.is_file():
        sys.exit("editorial.json absent")
    original = json.loads(DATA.read_text(encoding="utf-8"))
    started = datetime.now(PARIS)
    evidence = {"targets": set(), "sources": set(), "errors": [], "results": []}
    if args.poll and args.apply:
        changed = poll_results(original, poll_seconds=args.poll_seconds,
                               interval_seconds=args.interval_seconds, evidence=evidence)
    else:
        changed = apply(original, started, is_dry_run=not args.apply, probe=args.probe, evidence=evidence)
    if args.report:
        finished = datetime.now(PARIS)
        overdue = due_events(original, finished)
        overdue.extend(entry for entry in due_events(original, finished, archived=True)
                       if event_key(entry) in evidence["targets"])
        missing = [{"horse": slug, "date": event["date"], "course": event.get("course"), "hippodrome": event["hippodrome"]}
                   for slug, event, _ in overdue
                   if finished-local_time(event["date"], event["heure"]) >= timedelta(minutes=15)]
        report = {"cycle_id": os.environ.get("GITHUB_RUN_ID", str(uuid4())) + ":" + os.environ.get("GITHUB_RUN_ATTEMPT", "1"),
                  "started_at": started.isoformat(), "finished_at": finished.isoformat(),
                  "sources": sorted(evidence["sources"]), "checked_races": len(evidence["targets"]),
                  "roster_count": len({key[0] for key in evidence["targets"]}),
                  "corrections": evidence["results"], "missing_results": missing, "errors": evidence["errors"],
                  "status": "partial" if evidence["errors"] or missing else "success"}
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
        print("EI_RESULT_CYCLE " + json.dumps(report, ensure_ascii=False))
    if changed:
        print("[PMU] Changement prêt pour commit et publication GitHub Pages")
