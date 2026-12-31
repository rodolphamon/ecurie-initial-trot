"""Compléter les listes PMU à partir des programmes publics autorisés."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from html import unescape
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import urllib.request
from uuid import uuid4

import geny_programme
import monitor_pmu_results as pmu
from course_identity import same_start
from effectif_hippique import in_stable
from synchroniser_engagements_contributions import (
    get_rows, identity, merge, merge_values, same_classification, same_race, state,
)

LETROT = "https://www.letrot.com"
FRANCE_GALOP = "https://www.france-galop.com"
TROT = {"TROT", "ATTELE", "MONTE"}


def source_issue(source, day, error, **context):
    issue = {"source": source, "date": day, "motif": type(error).__name__, **context}
    if isinstance(error, ValueError):
        issue["detail"] = str(error)[:150]
    if isinstance(getattr(error, "code", None), int):
        issue["http_status"] = error.code
    return issue


class SourceData(HTMLParser):
    def __init__(self, tag, attr):
        super().__init__()
        self.tag, self.attr, self.payload = tag, attr, None

    def handle_starttag(self, tag, attrs):
        if tag == self.tag and self.attr in dict(attrs):
            self.payload = json.loads(dict(attrs)[self.attr])


def source_html(url, root):
    req = urllib.request.Request(url, headers={"User-Agent": "EcurieInitial (contact@ecurie-initial.com)"})
    with urllib.request.urlopen(req, timeout=10) as response:
        if not response.url.startswith(root + "/"):
            raise ValueError("Adresse hippique inattendue")
        body = response.read(8_000_001)
    if len(body) > 8_000_000:
        raise ValueError("Réponse hippique trop volumineuse")
    return body.decode("utf-8")


def source(url, tag, attr):
    parser = SourceData(tag, attr)
    parser.feed(source_html(url, LETROT))
    if not isinstance(parser.payload, dict):
        raise ValueError("Programme LeTROT absent de la page")
    return parser.payload


def bounded_results(jobs, errors, source_name, delay=100):
    try:
        yield from as_completed(jobs, timeout=delay)
    except TimeoutError:
        pending = [job for job in jobs if not job.done()]
        for job in pending:
            job.cancel()
        errors.append({"source": source_name, "délai": delay, "pages_à_reprendre": len(pending)})


def get_catalogue():
    horses = {horse["id"]: horse for horse in json.loads(pmu.HORSES.read_text())["horses"]
              if horse.get("active", True)}
    for row in get_rows("ei_effectif_gestion?select=cheval_slug,nom,discipline,annee_naissance,sexe,lien_officiel,actif,date_sortie"):
        slug = row["cheval_slug"]
        if not row["actif"]:
            horses.pop(slug, None)
            continue
        old = horses.get(slug, {})
        horses[slug] = {**old, "id": slug, "name": row["nom"], "discipline": row["discipline"],
                        "birth_year": row["annee_naissance"] or old.get("birth_year"),
                        "sex": row["sexe"] or old.get("sex"), "date_sortie": row["date_sortie"],
                        "horseLink": row["lien_officiel"] or old.get("horseLink")}
    return list(horses.values())


def match_horse(profiles, runner):
    name = pmu.normalize(runner.get("name"))
    if not name:
        return None
    matches = [
        h for h in profiles if pmu.normalize(h["name"]) == name
        and pmu.normalize(h["discipline"]) in TROT
        and h.get("birth_year") == runner.get("annee") and h.get("sex") == runner.get("sexe")
    ]
    if len(matches) != 1:
        return None
    horse = matches[0]
    link = re.fullmatch(r"https://(?:www\.)?letrot\.com/stats/chevaux/[^/]+/([A-Za-z0-9]+)/courses/?",
                        horse.get("statsLetrotLink") or horse.get("horseLink") or "")
    return horse if not link or runner.get("id") == link[1] else None


def project_meeting(meeting, expected_day, profiles, checked_at):
    if meeting.get("dateReunion") != expected_day or not re.fullmatch(r"\d+", str(meeting.get("numHippodrome"))):
        raise ValueError("Date ou hippodrome LeTROT incohérent")
    projected = []
    for race in meeting.get("races", []):
        status, participants = race.get("statut"), race.get("partants", [])
        result = status == "DEFINITIVE" and str(race.get("codeStatus")) == "16"
        if status != "INCOMING" and not result:
            continue
        ids = [pmu.number(p.get("leavingNumber")) for p in participants]
        if not ids or not all(ids) or len(set(ids)) != len(ids) or not all(p.get("name") for p in participants):
            continue
        if status == "INCOMING" and len(ids) != pmu.number(race.get("countPartant")):
            continue
        race_number = pmu.number(race.get("numCourse"))
        title = race.get("raceName") or race.get("nomCourse")
        if race.get("dateCourse") != expected_day or not race_number or not title:
            continue
        url = f"{LETROT}/courses/{expected_day}/{meeting['numHippodrome']}/{race_number}"
        mounted = race.get("discipline") == "M"
        if not mounted and race.get("discipline") != "A":
            continue
        person = "jockey" if mounted else "driver"
        field = [{k: v for k, v in {"cheval": p["name"], "numero": bib, person: p.get("driver"),
                                  "ferrure": p.get("ferrure"), "non_partant": p.get("nonPartant") is True
                                  }.items() if v is not None}
                 for p, bib in zip(participants, ids)]
        for runner, bib in zip(participants, ids):
            horse = match_horse(profiles, runner)
            if not horse or sum(pmu.normalize(p["name"]) == pmu.normalize(runner["name"]) for p in participants) != 1:
                continue
            hours = race.get("hour") or race.get("heure") or {}
            hour = race.get("heureCourse") or str(hours.get("date", ""))[11:16]
            reunion = pmu.number(race.get("numReunion"))
            event = {"date": expected_day, "hippodrome": meeting["nomHippodrome"], "prix": title,
                     "type": "Monté" if mounted else "Attelé", "numero": bib, "numero_course": race_number,
                     "course": f"R{reunion}C{race_number}" if reunion else f"C{race_number}",
                     "reunion": reunion, "heure": hour if re.fullmatch(r"\d{2}:\d{2}", hour or "") else None,
                     person: runner.get("driver"), "entraineur": runner.get("coach"),
                     "ferrure": runner.get("ferrure"), "allocation": race.get("allocation"),
                     "surface": (race.get("typePiste") or "").capitalize(),
                     "source_officielle": url, "verification_officielle_le": checked_at,
                     "source_cheval": runner["name"],
                     "statut": "non-partant" if runner.get("nonPartant") is True else "partant"}
            category = race.get("categorie")
            if category in ("A", "B", "C", "D", "E", "F", "G"):
                event["type_course"] = "Course " + category
            distance = pmu.number(race.get("distance"))
            if distance:
                event["distance"] = f"{distance}m" + (" Autostart" if race.get("autostart") == 1 else "")
            if result:
                rank = str(runner.get("rang") or "").strip().upper()
                if not re.fullmatch(r"(?:[1-9]\d?|D|DA|DI|DM|DAI|A|T)", rank):
                    continue
                video = race.get("videoUrl") or ""
                event.update(officiel=True, statut="officiel", rang=rank, distance=distance,
                             reduction_km=runner.get("reduction"), allocation_place=runner.get("allocation"),
                             course_url=url, video_url=url if video and meeting.get("replay") is True else None)
            else:
                event.update(partants=field, partants_source=url)
            projected.append((horse["id"], {k: v for k, v in event.items() if v is not None and v != ""}))
    return projected


def discover(profiles, now, fetch=source):
    errors, found, meetings = [], [], []
    days = [(now.date() + timedelta(days=n)).isoformat() for n in (-1, 0, 1, 2, 3)]
    for day in days:
        path = f"{LETROT}/courses/{day}"
        try:
            programme = pmu.retry_fetch(fetch, path, "meeting-day", ":program")
            if not isinstance(programme.get("meetings"), list):
                raise ValueError("Réunions LeTROT introuvables")
            for item in programme["meetings"]:
                # PMU couvre le Premium. Les réunions « Autre » sont le complément PMH.
                if (item.get("type") == "Autre" and item.get("dateReunion") == day
                        and re.fullmatch(r"\d+", str(item.get("numHippodrome")))):
                    meetings.append((day, item["numHippodrome"]))
        except (OSError, ValueError) as error:
            errors.append(source_issue("LeTROT", day, error))
    checked = 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        tasks = {pool.submit(pmu.retry_fetch, fetch, f"{LETROT}/courses/programme/{day}/{venue}",
                             "meeting-detail", ":current-meeting"): (day, venue) for day, venue in meetings}
        for task in bounded_results(tasks, errors, "LeTROT"):
            day, venue = tasks[task]
            try:
                payload = task.result()
                if str(payload.get("numHippodrome")) != str(venue) or not isinstance(payload.get("races"), list):
                    raise ValueError("Réunion LeTROT non confirmée")
                found.extend(project_meeting(payload, day, profiles, now.isoformat()))
                checked += 1
            except (OSError, ValueError) as error:
                errors.append(source_issue("LeTROT", day, error, hippodrome=venue))
    return sorted(found, key=lambda x: (x[1]["date"], x[0], x[1]["prix"])), errors, checked


def clean_html(value):
    return " ".join(unescape(re.sub(r"<[^>]*>", " ", value)).split())


def galop_status(summary):
    heading = pmu.normalize(summary)
    if heading.startswith("ARRIVEE OFFICIELLE"):
        return "officiel"
    if heading.startswith("ARRIVEE NON ENREGISTREE"):
        # La liste est validée séparément contre le nombre officiel de partants.
        return "partant"
    for prefix, status in (
        ("APRES PARTANTS PROBABLES", "partant-probable"),
        ("APRES PARTANTS", "partant"),
        ("APRES DECLARATIONS DE MONTES", "declare"),
        ("APRES FORFAITS", "engage"),
        ("APRES ENGAGEMENTS", "engage"),
    ):
        if heading.startswith(prefix):
            return status
    return None


def galop_race(body, day, path, profiles, checked_at, strict=False):
    detail = clean_html(body)
    header = re.search(r"(\d+)(?:ère|ème|e)\s*\(([PO])/\s*(\d+)\)[^—]{0,80}—\s*"
                       r"(\d{2}/\d{2}/\d{4})\s+(\d{1,2})h(\d{2}),\s*(.*?)\s+(PLAT|HAIES|STEEPLE[^,]*|CROSS[^,]*)\s*,",
                       detail, re.I)
    title = re.search(r"<h1\b[^>]*>(.*?)</h1>", body, re.I | re.S)
    phase = re.search(r'<strong class="green">(.*?)</strong>', body, re.I | re.S)
    table = re.search(r"<table\b[^>]*>(.*?)</table>", body, re.I | re.S)
    if not all((header, title, phase)):
        if strict:
            raise ValueError("Identité ou phase France Galop illisible")
        return []
    if not table:
        if strict:
            raise ValueError("France Galop ne publie pas de liste nominative sur cette course")
        return []
    race_number, discipline, program, dmy, hour, minute, venue, racing_type = header.groups()
    if datetime.strptime(dmy, "%d/%m/%Y").date().isoformat() != day:
        raise ValueError("Date France Galop incohérente")
    stage = galop_status(clean_html(phase[1]))
    if not stage:
        if strict:
            raise ValueError("Phase France Galop inconnue")
        return []
    columns = [pmu.normalize(clean_html(x)) for x in re.findall(r"<th\b[^>]*>(.*?)</th>", table[1], re.I | re.S)]
    participants = []
    for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", table[1], re.I | re.S):
        cells = [clean_html(x) for x in re.findall(r"<td\b[^>]*>(.*?)</td>", row, re.I | re.S)]
        if len(cells) != len(columns):
            continue
        fields = dict(zip(columns, cells))
        runner = re.fullmatch(r"(.+?)\s+([FHM])\.[A-Z. ]+?(\d{1,2})\s+a\."
                              r"(?:\s*(?:\.{3}|…)\s*)?(?:\s*\(Sup\.\))?", fields.get("CHEVAL", ""), re.I)
        if not runner:
            continue
        name, sex, age = runner.groups()
        if name.endswith(")"):
            name = re.sub(r"\s+\([A-Z]{2,3}\)$", "", name)
        jockey = fields.get("JOCKEY")
        cord = re.search(r"\d+", fields.get("CORDE", "")) if racing_type.upper()=="PLAT" else None
        row_state = {"FORFAIT": "forfait", "ELIMINE": "elimine", "RETIRE": "elimine",
                     "NON PARTANT": "non-partant", "NP": "non-partant"}.get(pmu.normalize(fields.get("PLACE")), stage)
        participants.append((name, sex, int(age), row_state, fields, jockey, int(cord[0]) if cord else None))
    field = [{"cheval": n, "numero": int(f["N"]), "non_partant": st == "non-partant",
              **({"jockey": j} if j else {}), **({"corde": c} if c else {})}
             for n, _, _, st, f, j, c in participants if pmu.number(f.get("N"))]
    confirmed = re.search(r"(\d+)\s+Partants Définitifs", detail, re.I)
    if stage == "partant" and (
        not confirmed or len(field) != int(confirmed[1]) or len({p["numero"] for p in field}) != len(field)
    ):
        if strict:
            raise ValueError("Liste France Galop incomplète")
        return []
    projected = []
    for name, sex, age, status, fields, jockey, corde in participants:
        matching = [h for h in profiles if pmu.normalize(h["name"]) == pmu.normalize(name)
                    and pmu.normalize(h["discipline"]) not in TROT and h.get("sex") == sex
                    and h.get("birth_year") == int(day[:4]) - age and in_stable(h["id"], day, h)]
        if len(matching) != 1 or sum(pmu.normalize(p[0]) == pmu.normalize(name) for p in participants) != 1:
            continue
        bib = pmu.number(fields.get("N"))
        event = {"date": day, "hippodrome": venue.strip(", "), "prix": clean_html(title[1]),
                 "type": racing_type.capitalize(), "statut": status,
                 "heure": f"{int(hour):02}:{minute}", "numero_course": int(race_number),
                 "code_programme": program, "id_course_france_galop": path.rsplit("/", 1)[-1],
                 "jockey": jockey, "corde": corde, "numero": bib,
                 "entraineur": fields.get("ENTRAINEUR"), "source_officielle": FRANCE_GALOP + path,
                 "source_cheval": name, "verification_officielle_le": checked_at}
        conditions = detail[header.end():header.end()+190]
        distance = re.match(r"\s*([0-9. ]+)\s*mètres", conditions, re.I)
        if distance:
            event["distance"] = re.sub(r"\D", "", distance[1]) + "m"
        if re.search(r"\bPSF\b|sable fibré", conditions, re.I):
            event["surface"] = "PSF"
        if stage == "partant":
            event.update(partants=field, partants_source=FRANCE_GALOP + path)
        if stage == "officiel":
            rank = fields.get("PLACE", "").strip()
            if not re.fullmatch(r"(?:[1-9]\d?|A|T|D|DAI)", rank):
                continue
            gains = fields.get("GAIN", "").replace(" ", "")
            event.update(officiel=True, statut="officiel", rang=rank, course_url=FRANCE_GALOP + path,
                         allocation_place=int(gains) if gains.isdigit() else None)
            if rank.isdecimal():
                event["classement_reel"] = int(rank)
        projected.append((matching[0]["id"], {k: v for k, v in event.items() if v is not None and v != ""}))
    return projected


def galop_links(body, pattern):
    return sorted(set(re.findall(r'href="(' + pattern + r')"', body)))


def discover_galop(profiles, now, fetch=source_html):
    errors, found, meetings = [], [], []
    for offset, label in ((-1, "hier"), (0, "aujourdhui"), (1, "demain")):
        day = (now.date() + timedelta(days=offset)).isoformat()
        try:
            body = pmu.retry_fetch(fetch, FRANCE_GALOP + "/fr/courses/" + label, FRANCE_GALOP)
            paths = galop_links(body, r"/fr/courses/reunion/" + day.replace("-", "") + r"/[A-Za-z0-9]+")
            if not paths:
                raise ValueError("Programme France Galop sans réunions lisibles")
            meetings.extend((day, path) for path in paths)
        except (OSError, ValueError) as error:
            errors.append(source_issue("France Galop", day, error))
    pages = {}
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {pool.submit(pmu.retry_fetch, fetch, FRANCE_GALOP + path, FRANCE_GALOP): (day, path)
                for day, path in meetings}
        for job in bounded_results(jobs, errors, "France Galop"):
            day, path = jobs[job]
            try:
                # Ne suivre que les liens de course du tableau de cette réunion.
                body = job.result()
                table = re.search(r"<table\b[^>]*>.*?</table>", body, re.I | re.S)
                if not table:
                    raise ValueError("Tableau France Galop absent")
                for race in galop_links(table[0], r"/fr/course/detail/\d{4}/[PO]/[A-Za-z0-9]+"):
                    pages[race] = day
            except (OSError, ValueError) as error:
                errors.append(source_issue("France Galop", day, error, reunion=path))
        queue = sorted(pages.items())
        if queue:
            pivot = (int(now.timestamp()) // 3600 * 20) % len(queue)
            queue = queue[pivot:] + queue[:pivot]
        jobs = {pool.submit(pmu.retry_fetch, fetch, FRANCE_GALOP + path, FRANCE_GALOP): (day, path)
                for path, day in queue}
        checked = 0
        for job in bounded_results(jobs, errors, "France Galop", delay=210):
            day, path = jobs[job]
            try:
                found.extend(galop_race(job.result(), day, path, profiles, now.isoformat(), strict=True))
                checked += 1
            except (OSError, ValueError) as error:
                errors.append(source_issue("France Galop", day, error, course=path))
    return sorted(found, key=lambda x: (x[1]["date"], x[0], x[1]["prix"])), errors, checked


def apply_discovered(data, matches, today, issues, now=None):
    changes = []
    for slug, event in matches:
        if not in_stable(slug, event["date"]):
            continue
        rows = data["engagements"].get(slug, [])
        if event.get("officiel") is True:
            results = data["performances"].setdefault(slug, [])
            known = [r for r in results if same_start(r, event)]
            collision = not known and any(identity(r)[:2] == identity(event)[:2] for r in results)
            if collision or len(known) > 1 or (known and not same_classification(known[0], event)):
                issues.append({"cheval": slug, "date": event["date"], "motif": "résultat officiel à recouper"})
                continue
            if known:
                old = known[0]
                enriched = merge_values(old, event, False)
                if old == enriched:
                    continue
                results[results.index(old)] = enriched
            else:
                results.insert(0, event)
            changes.append((slug, event["date"], event["rang"]))
            continue
        if event["date"] < today:
            continue
        if now and event["date"] == today and state(event) == "partant":
            departure = pmu.local_time(event["date"], event.get("heure"))
            if not departure or departure <= now:
                continue
        matching = [r for r in rows if same_race(r, event)]
        if not matching and state(event) in ("declare", "partant", "non-partant") and any(
            identity(old)[:2] == identity(event)[:2] and state(old) in ("partant", "non-partant")
            for old in rows
        ):
            issues.append({"cheval": slug, "date": event["date"], "motif": "autre course confirmée au même hippodrome"})
            continue
        if matching and matching[0].get("source_officielle") == event.get("source_officielle"):
            old = matching[0]
            fields = {k: v for k, v in event.items() if k != "verification_officielle_le"}
            if all(old.get(k) == v for k, v in fields.items()):
                continue
        if matching and state(matching[0]) in ("partant", "non-partant"):
            old = matching[0]
            old_state, incoming_state = state(old), state(event)
            transition = (
                old_state == "partant" and incoming_state in ("non-partant", "forfait")
                and old.get("source_officielle") == event.get("source_officielle")
                and not old.get("source_pmu")
            )
            if old_state == incoming_state and old.get("source_officielle") != event.get("source_officielle"):
                if old.get("numero") and event.get("numero") and str(old["numero"]) != str(event["numero"]):
                    issues.append({"cheval": slug, "date": event["date"], "motif": "numéros de partant contradictoires"})
                    continue
                enriched = merge_values(old, event, False)
                if enriched != old:
                    rows[rows.index(old)] = enriched
                    changes.append((slug, event["date"], incoming_state))
                continue
            if old_state != incoming_state and not transition:
                if incoming_state in ("partant", "non-partant", "forfait"):
                    issues.append({"cheval": slug, "date": event["date"], "motif": "statut officiel à recouper"})
                continue
        copy = list(rows)
        merge(data, [{"cheval_slug": slug, "engagements": [event]}], today, issues)
        if data["engagements"].get(slug, []) != copy:
            changes.append((slug, event["date"], event["statut"]))
    return changes


def self_test():
    from datetime import date
    now = datetime.combine(date(2026, 12, 12), datetime.min.time(), pmu.PARIS)
    horse = {"id": "test", "name": "CHEVAL AUDIT", "discipline": "Trot", "birth_year": 2022, "sex": "F"}
    runner = {"name": horse["name"], "annee": 2022, "sexe": "F", "leavingNumber": 7,
              "driver": "B. MARIE", "ferrure": "D4"}
    race = {"statut": "INCOMING", "partants": [runner], "numCourse": 8, "dateCourse": "2026-12-12",
            "raceName": "PRIX AUDIT", "discipline": "A", "countPartant": 1, "typePiste": "sable"}
    meeting = {"dateReunion": "2026-12-12", "numHippodrome": "601", "nomHippodrome": "Cagnes",
               "races": [race]}
    matches = project_meeting(meeting, "2026-12-12", [horse], now.isoformat())
    assert len(matches) == 1 and matches[0][1]["numero"] == 7 and matches[0][1]["statut"] == "partant"
    incomplete = {**meeting, "races": [{**race, "countPartant": 2}]}
    assert not project_meeting(incomplete, "2026-12-12", [horse], now.isoformat())
    definitif = {**meeting, "races": [{**race, "statut": "DEFINITIVE", "codeStatus": "16",
                                     "partants": [{**runner, "rang": "1", "allocation": 5000}]}]}
    assert project_meeting(definitif, "2026-12-12", [horse], now.isoformat())[0][1]["allocation_place"] == 5000
    data = {"engagements": {}, "performances": {}}
    assert apply_discovered(data, matches, "2026-12-12", [])
    assert not apply_discovered(data, matches, "2026-12-12", [])
    from concurrent.futures import Future
    done, pending = Future(), Future()
    done.set_result("ok")
    errors = []
    assert list(bounded_results([done, pending], errors, "test", delay=0)) == [done]
    assert pending.cancelled() and errors[0]["pages_à_reprendre"] == 1
    assert galop_status("Après Partants Probables :") == "partant-probable"
    assert galop_status("Après Partants :") == "partant"
    assert galop_status("ARRIVEE OFFICIELLE :") == "officiel"
    source_page = """
      <h1>PRIX AUDIT</h1><p>1ère(P/ 1302), — 12/12/2026 15h32, DEAUVILLE PLAT , 2.500 mètres</p>
      <strong class="green">Après Partants :</strong> 1 Partants Définitifs.
      <table><tr><th>N°</th><th>Cheval</th><th>Corde</th><th>Jockey</th></tr>
      <tr><td>2</td><td>CHEVAL AUDIT H.PS. 4 a.</td><td>Corde: 11</td><td>P. TEST</td></tr></table>
    """
    g = {**horse, "discipline": "Plat", "sex": "H"}
    found = galop_race(source_page, "2026-12-12", "/fr/course/detail/2026/P/test", [g], now.isoformat())
    assert len(found) == 1 and found[0][1]["corde"] == 11
    assert not galop_race(source_page.replace("1 Partants", "2 Partants"), "2026-12-12",
                          "/fr/course/detail/2026/P/test", [g], now.isoformat())
    print("[OK] LeTROT et France Galop : identité, corde, résultat, liste incomplète et idempotence")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--observations", type=Path)
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    now = datetime.now(pmu.PARIS)
    data = json.loads(pmu.DATA.read_text())
    if args.observations and args.observations.exists():
        observations = json.loads(args.observations.read_text())
    else:
        profiles = get_catalogue()
        with ThreadPoolExecutor(max_workers=2) as pool:
            # LeTROT direct access suspended by manager on 2026-12-13 pending official API.
            galop = pool.submit(discover_galop, profiles, now)
            # Geny is reserved for PMH discovery; PMU covers premium races.
            geny = pool.submit(geny_programme.discover, profiles, now, False)
            try:
                gallop_matches, gallop_errors, gallop_checked = galop.result()
            except Exception as error:
                gallop_matches, gallop_errors, gallop_checked = [], [source_issue("France Galop", now.date().isoformat(), error)], 0
            try:
                geny_matches, geny_report = geny.result()
            except Exception as error:
                geny_matches = []
                geny_report = {"checked": 0, "programmed": 0, "complete": False,
                               "errors": [source_issue("Geny", now.date().isoformat(), error)]}
        observations = {"matches": gallop_matches + geny_matches, "gallop_errors": gallop_errors,
                        "gallop_checked": gallop_checked, "geny": geny_report, "roster_count": len(profiles)}
        if args.observations:
            args.observations.parent.mkdir(parents=True, exist_ok=True)
            args.observations.write_text(json.dumps(observations, ensure_ascii=False))
    geny_report = observations["geny"]
    errors = observations["gallop_errors"] + geny_report["errors"]
    changed = apply_discovered(data, observations["matches"], now.date().isoformat(), errors, now)
    checked = observations["gallop_checked"] + geny_report["checked"]
    report = {
        "cycle_id": os.environ.get("GITHUB_RUN_ID", str(uuid4())) + ":" + os.environ.get("GITHUB_RUN_ATTEMPT", "1"),
        "started_at": now.isoformat(), "finished_at": datetime.now(pmu.PARIS).isoformat(),
        "status": "partial" if checked and (errors or not geny_report["complete"]) else
                  "success" if checked else "failure",
        "sources": ["France Galop", "Geny"], "roster_count": observations["roster_count"],
        "courses_France_Galop_lues": observations["gallop_checked"], "Geny": geny_report,
        "réunions_PMH_LeTROT_lues": 0, "LeTROT_statut": "suspendu_en_attente_API",
        "écritures": changed, "anomalies": errors,
    }
    print(json.dumps(report, ensure_ascii=False))
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    if changed and args.apply:
        pmu.DATA.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
