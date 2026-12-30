"""Synchronise les contributions publiques vers le fichier éditorial, sans supprimer les engagements non recoupés."""
import argparse
import json
import re
import urllib.parse
import urllib.request
from copy import deepcopy
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from monitor_pmu_results import normalize, retry_fetch
from hippodromes import venue_key
from course_identity import course_number, discipline, same_race, same_start
from effectif_hippique import in_stable

DATA = Path("docs/chevaux/data/editorial.json")
HORSES = DATA.with_name("chevaux.json")
REST = "https://yeecwaaizmvrhwobukfa.supabase.co/rest/v1"
KEY = "sb_publishable_xUy2EJA3u3cKWl8BB4GNPQ_qhV9Pes3"

RESULT_FIELDS = {
    "rang", "classement", "resultat", "arrivee", "allocation_place", "gains",
    "chrono", "reduction_km", "replay", "replay_url", "lien_replay", "video_url",
}
STAGES = {"engage": 0, "partant-probable": 1, "declare": 2, "partant": 3}
TERMINAL = {"forfait", "elimine", "non-partant", "annule"}
STATUS_NAMES = {
    "ENGAGE": "engage", "ENGAGEE": "engage", "PARTANT PROBABLE": "partant-probable",
    "PARTANTE PROBABLE": "partant-probable", "DECLARE": "declare", "DECLAREE": "declare",
    "PARTANT": "partant", "PARTANTE": "partant", "FORFAIT": "forfait",
    "ELIMINE": "elimine", "ELIMINEE": "elimine", "NP": "non-partant",
    "NON PARTANT": "non-partant", "NON PARTANTE": "non-partant",
    "ANNULE": "annule", "ANNULEE": "annule",
    "RESULTAT": "resultat", "RESULTAT DEFINITIF": "resultat", "OFFICIEL": "resultat",
}


def present(value):
    return value is not None and value not in ("", [], {}) and (
        not isinstance(value, str) or bool(value.strip()))


def state(event):
    return STATUS_NAMES.get(normalize(event.get("statut") or "engage"), "unknown")


def final(event):
    return state(event) == "resultat" or event.get("officiel") is True or any(
        present(event.get(field)) for field in RESULT_FIELDS
    )


def identity(event):
    venue = venue_key(event.get("hippodrome"))
    return event.get("date"), venue, normalize(event.get("prix"))


def parse_timestamp(value):
    try:
        timestamp = datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None
    return timestamp if timestamp.tzinfo else None


def official_time(event):
    url = str(event.get("source_pmu") or event.get("non_partant_source") or "")
    host = urllib.parse.urlsplit(url).hostname
    if host not in ("offline.turfinfo.api.pmu.fr", "online.turfinfo.api.pmu.fr", "www.pmu.fr"):
        return None
    return parse_timestamp(event.get("non_partant_verifie_le")) or parse_timestamp(event.get("verification_pmu_le"))


def code(event):
    value = str(event.get("course") or "").upper()
    return value if re.fullmatch(r"R\d+C\d+", value) else ""


def split_from(previous, confirmed):
    """Recognize a division explicitly linked to its original declaration."""
    return (
        identity(previous)[:2] == identity(confirmed)[:2]
        and state(previous) in ("engage", "partant-probable", "declare")
        and not final(previous) and not code(previous) and not previous.get("id_course_pmu")
        and state(confirmed) == "partant" and code(confirmed)
        and bool(official_time(confirmed)) and bool(confirmed.get("partants"))
        and present(previous.get("code_programme"))
        and previous["code_programme"] == confirmed.get("code_programme")
        and present(previous.get("source_description"))
        and previous["source_description"] == confirmed.get("source_description")
    )


def merge_field(previous, incoming, prefer_incoming):
    old = {(p.get("numero"), normalize(p.get("cheval"))): p for p in previous}
    new = {(p.get("numero"), normalize(p.get("cheval"))): p for p in incoming}
    if not old.keys() <= new.keys():
        return previous
    return [
        merge_values(old.get(key, {}), row, prefer_incoming)
        for key, row in new.items()
    ]


def merge_values(previous, incoming, prefer_incoming):
    merged = dict(previous)
    for field, value in incoming.items():
        old = merged.get(field)
        if not present(value):
            continue
        if field == "partants" and isinstance(old, list) and old and isinstance(value, list):
            merged[field] = merge_field(old, value, prefer_incoming)
        elif not present(old) or prefer_incoming:
            if field in ("jockey", "driver", "monte", "entraineur") and isinstance(old, str):
                a, b = normalize(old).split(), normalize(value).split()
                if len(a) > 1 and len(b) > 1 and len(b[0]) == 1 and a[0].startswith(b[0]) and a[1:] == b[1:]:
                    continue
            merged[field] = value
    return merged


def reconcile(previous, incoming, publication=None):
    old_state, new_state = state(previous), state(incoming)
    if new_state == "unknown":
        return previous
    if final(previous):
        if not final(incoming) or any(
            present(previous.get(field)) and present(incoming.get(field))
            and normalize(previous[field]) != normalize(incoming[field])
            for field in ("rang", "classement", "resultat")
        ):
            return previous
        return merge_values(previous, incoming, False)
    if old_state in TERMINAL and new_state != old_state:
        return previous
    if new_state in STAGES and old_state in STAGES and STAGES[new_state] < STAGES[old_state]:
        return merge_values(previous, {k: v for k, v in incoming.items()
                                      if k not in ("statut", "status", "course", "id_course_pmu",
                                                   "reunion", "numero_course", "heure", "numero",
                                                   "corde", "driver", "jockey", "monte", "ferrure",
                                                   "verification_pmu_le", "source_pmu", "partants",
                                                   "partants_source")}, False)
    old_time, new_time = official_time(previous), official_time(incoming)
    if old_time and new_state != old_state:
        evidence = new_time or parse_timestamp(incoming.get("saisi_ecurie_le")) or publication
        if not evidence or evidence < old_time:
            return previous
    prefer_incoming = not old_time or bool(new_time and new_time >= old_time)
    merged = merge_values(previous, incoming, prefer_incoming)
    if new_state != old_state:
        merged["statut"] = incoming["statut"]
    return clean_status(merged)


def clean_status(event):
    if state(event) not in ("declare", "partant") and not final(event):
        event.pop("ferrure", None)
    if state(event) in ("forfait", "elimine"):
        for field in ("driver", "jockey", "monte", "numero", "corde"):
            event.pop(field, None)
    if discipline(event.get("type") or event.get("discipline")) in ("ATTELE", "MONTE", "TROT"):
        event.pop("corde", None)
        if isinstance(event.get("partants"), list):
            event["partants"] = [{k: v for k, v in p.items() if k != "corde"} for p in event["partants"]]
    return event


def merge(data, rows, today, issues=None):
    if issues is None:
        issues = []
    for row in rows:
        slug, events = row["cheval_slug"], row["engagements"]
        if not isinstance(events, list):
            raise ValueError("Invalid contribution array")
        current = data["engagements"].get(slug, [])
        for event in events:
            if not isinstance(event, dict) or not all(identity(event)):
                issues.append({"cheval": slug, "motif": "identité de course incomplète"})
                continue
            if event["date"] < today and not final(event):
                continue
            matches = [i for i, old in enumerate(current)
                       if same_race(old, event) or split_from(old, event)]
            if len(matches) > 1 or sum(same_race(other, event) for other in events
                                        if isinstance(other, dict)) > 1:
                issues.append({"cheval": slug, "date": event["date"], "prix": event["prix"],
                               "motif": "identité de course ambiguë"})
                continue
            prior = current[matches[0]] if matches else {}
            if not final(event) and not prior and any(
                same_race(perf, event) or (
                    identity(perf)[:2] == identity(event)[:2]
                    and code(perf) and code(perf) == code(event)
                ) for perf in data.get("performances", {}).get(slug, [])
            ):
                continue
            if prior:
                merged = reconcile(prior, event, parse_timestamp(row.get("updated_at")))
                if state(merged) != state(event) and state(prior) != state(event):
                    issues.append({"cheval": slug, "date": event["date"], "prix": event["prix"],
                                   "motif": "statut protégé"})
                current[matches[0]] = merged
            elif state(event) != "unknown":
                current.append(clean_status(dict(event)))
        # Definitive starts supersede all still-pending same-day alternatives,
        # even when the handicap was split under a new race name or venue.
        confirmed_dates = {event["date"] for event in current
                           if event.get("date", "") >= today and state(event) == "partant"}
        current = [event for event in current
                   if not (event.get("date") in confirmed_dates
                           and state(event) in ("engage", "partant-probable", "declare")
                           and not final(event))]
        if current:
            data["engagements"][slug] = current
    return data


def rank_key(rank):
    text = normalize(rank)
    match = re.fullmatch(r"(\d+)(?:ER|RE|E)?", text)
    return int(match[1]) if match else text


def same_classification(first, second):
    a = rank_key(first.get("classement_reel") or first.get("rang"))
    b = rank_key(second.get("classement_reel") or second.get("rang"))
    # L'affichage « 0 » n'apporte pas de rang exact au-delà de la 9e place.
    return a == b or (isinstance(a, int) and isinstance(b, int) and min(a, b) == 0 and max(a, b) > 9)


def deduplicate_results(performances):
    """Collapse identical official finishes while preserving extra published fields."""
    for slug, rows in performances.items():
        if not isinstance(rows, list):
            continue
        unique = []
        for result in rows:
            matches = []
            if isinstance(result, dict) and result.get("officiel") is True and course_number(result) and result.get("numero"):
                matches = [i for i, old in enumerate(unique) if isinstance(old, dict) and old.get("officiel") is True
                           and course_number(old) and old.get("numero") and same_start(old, result)
                           and same_classification(old, result)
                           and all(old[key] == result[key] for key in old.keys() & result.keys()
                                   if present(old[key]) and present(result[key]))]
            if len(matches) == 1:
                i = matches[0]
                unique[i] = merge_values(unique[i], result, False)
            else:
                unique.append(result)
        performances[slug] = unique


def sync_results(data, results, today, issues):
    """Répliquer les classements officiels déjà publiés par le moteur Supabase."""
    engagements = data["engagements"]
    performances = data.setdefault("performances", {})
    deduplicate_results(performances)
    for slug, rows in results.items():
        if slug not in engagements or not isinstance(rows, list):
            continue
        for result in rows:
            if not isinstance(result, dict) or result.get("officiel") is not True:
                continue
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(result.get("date", ""))) or result["date"] > today:
                continue
            if not in_stable(slug, result["date"]):
                continue
            if not re.fullmatch(r"(?:\d{1,2}(?:er|re|e)?|D|DAI|DA|DI|DM|T|A|NC)", str(result.get("rang", "")), re.I):
                continue
            known = performances.get(slug, [])
            exact = [i for i, old in enumerate(known) if same_start(old, result)]
            same_day_venue = [old for old in known if identity(old)[:2] == identity(result)[:2]]
            if len(exact) == 1:
                i = exact[0]
                previous = known[i]
                if not same_classification(previous, result):
                    issues.append({"cheval": slug, "date": result["date"], "motif": "résultat à recouper"})
                    continue
                known[i] = merge_values(previous, result, False)
            elif same_day_venue:
                # D'anciennes notifications n'exposent que la date, le lieu et
                # le rang. Ne pas dégrader une performance déjà documentée.
                if (len(same_day_venue) == 1 and not (course_number(result) or result.get("prix") or result.get("numero"))
                        and same_classification(same_day_venue[0], result)):
                    continue
                issues.append({"cheval": slug, "date": result["date"], "motif": "identité du résultat à recouper"})
            elif code(result) and any(
                same_start(event, result)
                and state(event) in ("declare", "partant")
                and event.get("numero") and str(event["numero"]) == str(result.get("numero"))
                for event in engagements[slug]
            ):
                performances.setdefault(slug, []).insert(0, result)


def fetch_results():
    request = urllib.request.Request(REST.removesuffix("/rest/v1") + "/functions/v1/public-race-results")
    with urllib.request.urlopen(request, timeout=15) as response:
        payload = json.load(response)
    if not isinstance(payload.get("performances"), dict):
        raise ValueError("Format des résultats publics inattendu")
    return payload["performances"]


def self_test():
    assert same_race({"date": "2026-12-07", "course": "R8C2", "hippodrome": "Bordeaux"}, {"date": "2026-12-07", "course": "R8C2", "hippodrome": "Bordeaux-Le Bouscat"})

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
    runner = dict(e, statut="partant", source_pmu="https://offline.turfinfo.api.pmu.fr/participants",
                  verification_pmu_le="2026-12-01T10:00:00+00:00", numero=2)
    assert reconcile(runner, dict(e, statut="engage", numero=None)) == runner
    forfait = dict(e, statut="forfait")
    assert reconcile(runner, forfait, parse_timestamp("2026-12-01T09:00:00+00:00")) == runner
    assert state(reconcile(runner, forfait, parse_timestamp("2026-12-01T11:00:00+00:00"))) == "forfait"
    assert reconcile(dict(runner, corde=4, jockey="Dorian PROVOST"),
                     dict(runner, corde=None, jockey="D. PROVOST"))["jockey"] == "Dorian PROVOST"
    declaration = dict(e, code_programme="13", source_description="Déclaration d'origine")
    split = dict(runner, prix="Prix B", course="R1C9", code_programme="13", partants=[{"numero": 2}],
                 source_description=declaration["source_description"])
    assert split_from(declaration, split)
    assert not split_from(dict(declaration, course="R1C5"), split)
    different = {"engagements": {"a": [e]}}
    merge(different, [{"cheval_slug": "a", "engagements": [dict(runner, prix="Prix C")]}], "2026-12-01")
    assert len(different["engagements"]["a"]) == 1
    assert different["engagements"]["a"][0]["prix"] == "Prix C"
    other = dict(e, prix="Autre prix", hippodrome="Chantilly", statut="declare")
    later = dict(e, date="2026-12-03")
    split_day = {"engagements": {"a": [e, other, later]}}
    merge(split_day, [{"cheval_slug": "a", "engagements": [split]}], "2026-12-01")
    assert split_day["engagements"]["a"] == [later, split]
    merge(split_day, [{"cheval_slug": "a", "engagements": [e, other]}], "2026-12-01")
    assert split_day["engagements"]["a"] == [later, split]
    table = {"engagements": {"a": [split]}, "performances": {}}
    result = dict(split, officiel=True, rang="1er", allocation_place=10000)
    sync_results(table, {"a": [result]}, "2026-12-03", [])
    assert table["performances"]["a"] == [result]
    legacy = {key: result[key] for key in ("date","hippodrome","rang","officiel")}
    issues = []
    sync_results(table, {"a": [legacy]}, "2026-12-03", issues)
    assert not issues and table["performances"]["a"] == [result]
    sync_results(table, {"a": [dict(legacy, rang="3e")]}, "2026-12-03", issues)
    assert len(issues) == 1 and table["performances"]["a"] == [result]
    assert same_classification({"rang":"0"}, {"rang":"14"})
    assert not same_classification({"rang":"0","classement_reel":12},{"rang":"14"})
    sync_results(table, {"a": [dict(result, rang="1", reduction_km="1′13″5")]}, "2026-12-03", [])
    result = dict(result, reduction_km="1′13″5")
    assert table["performances"]["a"] == [result]
    sync_results(table, {"a": [dict(result, rang="2e")]}, "2026-12-03", [])
    assert table["performances"]["a"] == [result]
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
    return retry_fetch(fetch_rows, path)


def fetch_rows(path):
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
    p.add_argument("--verify", action="store_true")
    p.add_argument("--report", type=Path)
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
    rows = get_rows("ei_contributions_engagements?select=cheval_slug,engagements,updated_at&order=cheval_slug")
    if not rows:
        raise ValueError("Aucune contribution disponible")
    data = json.loads(DATA.read_text(encoding="utf-8"))
    before = deepcopy(data)
    today = datetime.now(ZoneInfo("Europe/Paris")).date().isoformat()
    issues = []
    merge(data, rows, today, issues)
    try:
        sync_results(data, retry_fetch(fetch_results), today, issues)
    except (OSError, ValueError) as error:
        issues.append({"source": "résultats officiels Supabase", "motif": type(error).__name__})
    by_slug = {row["cheval_slug"]: row["engagements"] for row in rows}
    for slug, events in before["engagements"].items():
        if slug not in by_slug:
            continue
        for event in events:
            if event.get("date", "") >= today and not any(
                same_race(event, live) or split_from(event, live)
                or (event.get("date") == live.get("date")
                    and state(event) in ("engage", "partant-probable", "declare")
                    and state(live) == "partant" and not final(event))
                for live in by_slug[slug] if isinstance(live, dict)
            ):
                issues.append({"cheval": slug, "date": event["date"], "prix": event.get("prix"),
                               "motif": "course GitHub absente des contributions Supabase"})
    changed = [slug for slug, events in data["engagements"].items()
               if events != before["engagements"].get(slug, [])]
    results_changed = [slug for slug, results in data.get("performances", {}).items()
                       if results != before.get("performances", {}).get(slug, [])]
    report = {"contributions_lues": len(rows), "chevaux_a_synchroniser": changed,
              "resultats_a_synchroniser": results_changed, "anomalies": issues}
    print(json.dumps(report, ensure_ascii=False), flush=True)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.verify:
        return int(bool(changed or results_changed))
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
    if data != before:
        DATA.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("Contributions synchronisées")
    else:
        print("Engagements déjà synchronisés")


if __name__=="__main__":
    raise SystemExit(main())
