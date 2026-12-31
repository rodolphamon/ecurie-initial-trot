"""Read the structured programme and declarations published on public Geny pages."""

from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import json
import os
from pathlib import Path
import re
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from course_identity import compatible_discipline, course_number, discipline, number, same_race
from effectif_hippique import in_stable
from hippodromes import normalize_venue, venue_key

ORIGIN = "https://www.geny.com"
SCRIPT = re.compile(r"<script\b[^>]*>\s*self\.__next_f\.push\((.*?)\)\s*</script>", re.S)
SEXES = {"MALE": "M", "FEMELLE": "F", "HONGRE": "H"}
SHOEING = {"PA", "PP", "P4", "DA", "DP", "D4"}
COURSE_STATES = {
    "ENGAGEMENT": "engage", "ENGAGEMENTS": "engage", "PARTANTS_PROBABLES": "partant-probable",
    "PARTANT_PROBABLE": "partant-probable", "DECLARATION_DE_MONTE": "declare", "PARTANT": "partant",
}
WITHDRAWALS = {"FORFAIT": "forfait", "NON_PARTANT": "non-partant", "ELIMINE": "elimine"}
OFFICIAL_RESULTS = {"ARRIVEE_OFFICIELLE", "ARRIVEE_DEFINITIVE"}
LIMIT_PAGE = re.compile(r"<(?:h1|title)\b[^>]*>\s*(?:trop de requêtes|too many requests)", re.I)


class GenyPause(OSError):
    def __init__(self, until):
        self.until = until
        super().__init__("Pause demandée par Geny")


def pause_path():
    value = os.environ.get("EI_GENY_PAUSE_FILE")
    return Path(value) if value else None


def pause_provider(retry_after=None):
    now = datetime.now(timezone.utc)
    if retry_after and retry_after.isdecimal():
        until = now + timedelta(seconds=int(retry_after))
    else:
        try:
            until = parsedate_to_datetime(retry_after) if retry_after else now+timedelta(hours=1)
        except (ValueError, TypeError):
            until = now+timedelta(hours=1)
    if until.tzinfo is None:
        until = until.replace(tzinfo=timezone.utc)
    until = max(until, now+timedelta(minutes=5))
    path = pause_path()
    if path:
        path.parent.mkdir(parents=True, exist_ok=True)
        pending = path.with_suffix(".tmp")
        pending.write_text(until.isoformat()+"\n", encoding="utf-8")
        pending.replace(path)
    return GenyPause(until)


def check_pause():
    path = pause_path()
    if path and path.is_file():
        try:
            until = datetime.fromisoformat(path.read_text(encoding="utf-8").strip())
            if until.tzinfo is not None and until > datetime.now(timezone.utc):
                raise GenyPause(until)
        except ValueError:
            pass


class GenyRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith(ORIGIN + "/"):
            raise HTTPError(req.full_url, code, "Redirection hors de Geny", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_page(url):
    if not url.startswith(ORIGIN + "/"):
        raise ValueError("Adresse Geny invalide")
    check_pause()
    request = Request(url, headers={"Accept": "text/html", "User-Agent": "EcurieInitial (contact@ecurie-initial.com)"})
    try:
        with build_opener(GenyRedirects()).open(request, timeout=7) as response:
            body = response.read(4_000_001)
            retry_after = response.headers.get("Retry-After")
    except HTTPError as error:
        if error.code in (403, 429):
            raise pause_provider(error.headers.get("Retry-After")) from error
        raise
    if len(body) > 4_000_000:
        raise ValueError("Page Geny trop volumineuse")
    text = body.decode("utf-8")
    if LIMIT_PAGE.search(text):
        raise pause_provider(retry_after)
    return text


def objects(value):
    if isinstance(value, dict):
        yield value
        for item in value.values():
            yield from objects(item)
    elif isinstance(value, list):
        for item in value:
            yield from objects(item)


def payloads(body):
    parts = []
    for match in SCRIPT.finditer(body):
        try:
            frame = json.loads(match[1])
        except ValueError:
            continue
        if isinstance(frame, list) and len(frame) == 2 and frame[0] == 1 and isinstance(frame[1], str):
            parts.append(frame[1])
    for line in "".join(parts).splitlines():
        key, sep, payload = line.partition(":")
        if sep and re.fullmatch(r"[a-f0-9]+", key):
            try:
                root = json.loads(payload)
            except ValueError:
                continue
            yield from objects(root)


def course_ref(meeting, race, day):
    venue = meeting.get("hippodrome") or {}
    specialty = discipline(race.get("specialite"))
    race_no, race_id = number(race.get("numeroCourse")), number(race.get("id"))
    date, _, start = str(race.get("dateHeureCourse") or "").partition("T")
    slug = race.get("slug") or ""
    if (date != day or meeting.get("dateReunion") != day or not venue.get("nom") or not race.get("nomPrix")
            or not race_id or not race_no or specialty not in {"ATTELE", "MONTE", "PLAT", "OBSTACLE"}
            or not re.fullmatch(re.escape(day) + r"-[a-z0-9-]+", slug)):
        return None
    r = number(meeting.get("numeroPmu"))
    return {
        "date": day, "hippodrome": "Pornichet" if normalize_venue(venue["nom"]) == "PORNICHET LA BAULE" else venue["nom"],
        "hippodrome_geny": venue["nom"], "type": specialty, "prix": race["nomPrix"],
        "numero_course": race_no, "course_geny": f"R{r}C{race_no}" if r else f"C{race_no}",
        "id_course_geny": str(race_id), "heure": start[:5] if re.fullmatch(r"\d{2}:\d{2}:\d{2}", start) else None,
        "pmh": "PMU" not in (race.get("organisateursPari") or [meeting.get("organisateurPari")]),
        "path": f"/course/{race_id}-{slug}", "country": venue.get("nationaliteIso"),
    }


def programme(body, day):
    races = {}
    for obj in payloads(body):
        meeting, entries = obj.get("reunion"), obj.get("courseInfos")
        if not isinstance(meeting, dict) or not isinstance(entries, list):
            continue
        for race in entries:
            if not isinstance(race, dict):
                raise ValueError("Course Geny illisible")
            ref = course_ref(meeting, race, day)
            if ref:
                races[ref["id_course_geny"]] = ref
    if not races:
        raise ValueError("Programme Geny absent ou non publié")
    return list(races.values())


def race_details(body, ref):
    matches = {}
    for meeting in payloads(body):
        race = meeting.get("course")
        if not isinstance(race, dict) or str(race.get("id")) != ref["id_course_geny"]:
            continue
        key = course_ref(meeting, race, ref["date"])
        if not key or venue_key(key["hippodrome"]) != venue_key(ref["hippodrome"]):
            continue
        if key["numero_course"] != ref["numero_course"] or key["type"] != ref["type"]:
            continue
        if isinstance(race.get("participants"), list) and race["participants"]:
            signature = [race.get("etatCourse"), key["heure"], race.get("nombrePartants"), [
                (runner_name(row), row.get("numero"), row.get("etatParticipation"), row.get("rang"),
                 row.get("incident"), row.get("age"), row.get("sexe"), row.get("positionDepart"),
                 row.get("deferre"), person(row.get("jockey")), person(row.get("entraineur")))
                for row in race["participants"]
            ]]
            matches[json.dumps(signature, ensure_ascii=False)] = race
    if len(matches) != 1:
        raise ValueError("Liste nominative Geny absente ou ambiguë")
    return next(iter(matches.values()))


def person(value):
    if not isinstance(value, dict):
        return None
    return " ".join(x for x in (value.get("prenom"), value.get("nom")) if x) or None


def runner_name(row):
    return (row.get("cheval") or {}).get("nom")


def field_row(runner, kind):
    is_trot = kind in {"ATTELE", "MONTE"}
    return {k: v for k, v in {
        "cheval": runner_name(runner), "numero": number(runner.get("numero")),
        "non_partant": runner.get("etatParticipation") in WITHDRAWALS,
        "driver" if is_trot else "jockey": person(runner.get("jockey")),
        "entraineur": person(runner.get("entraineur")),
        "corde": number(runner.get("positionDepart")) if kind == "PLAT" else None,
        "ferrure": runner.get("deferre") if is_trot and runner.get("deferre") in SHOEING else None,
    }.items() if v is not None}


def verified_rows(race, kind):
    rows = race["participants"]
    field = [field_row(row, kind) for row in rows]
    return field if all(row.get("cheval") and row.get("numero") for row in field) and len(
        {row["numero"] for row in field}) == len(field) and (
        sum(not row["non_partant"] for row in field) <= (number(race.get("nombrePartants")) or 0) <= len(field)
    ) else None


def declarations(ref, race, profiles, now, url):
    stage = COURSE_STATES.get(race.get("etatCourse"))
    if stage is None:
        raise ValueError("Statut de publication Geny non reconnu")
    runners = race["participants"]
    field = verified_rows(race, ref["type"]) if stage == "partant" else []
    if stage == "partant" and not field:
        raise ValueError("Liste définitive Geny incomplète")
    by_name = {}
    for horse in profiles:
        by_name.setdefault(normalize_venue(horse.get("name")), []).append(horse)
    found = []
    for runner in runners:
        name = normalize_venue(runner_name(runner))
        matches = [horse for horse in by_name.get(name, []) if
                   horse.get("birth_year") == int(ref["date"][:4]) - (number(runner.get("age")) or 0)
                   and horse.get("sex") == SEXES.get(runner.get("sexe"))
                   and (discipline(horse.get("discipline")) in {"ATTELE", "MONTE", "TROT"}) ==
                   (ref["type"] in {"ATTELE", "MONTE"})
                   and in_stable(horse["id"], ref["date"], horse)]
        if len(matches) != 1 or sum(normalize_venue(runner_name(p)) == name for p in runners) != 1:
            continue
        state = WITHDRAWALS.get(runner.get("etatParticipation"), stage)
        if state == "partant" and runner.get("etatParticipation") != "PARTANT":
            continue
        event = {k: v for k, v in ref.items() if k not in {"path", "country", "pmh"}}
        event.update({k: v for k, v in field_row(runner, ref["type"]).items() if k not in {"cheval", "non_partant"}})
        event.update(statut=state, source_officielle=url, source_cheval=runner_name(runner),
                     verification_officielle_le=now.isoformat(), source_description="Geny — programme publié")
        if field:
            event.update(partants=field, partants_source=url)
        found.append((matches[0]["id"], {k: v for k, v in event.items() if v is not None}))
    return found


def issue(error, day, race=None):
    result = {"source": "Geny", "date": day, "motif": type(error).__name__}
    if isinstance(error, GenyPause):
        result["retry_after"] = error.until.isoformat()
    if isinstance(error, ValueError):
        result["detail"] = str(error)[:150]
    if isinstance(error, HTTPError):
        result["http_status"] = error.code
    if race:
        result["course"] = race
    return result


def official_result(event, horse_name, programmes, fetch=fetch_page):
    day, bib = event["date"], number(event.get("numero"))
    if not bib:
        return None
    if day not in programmes:
        programmes[day] = []
        programmes[day] = programme(fetch(f"{ORIGIN}/programme/{day}"), day)
    races = programmes[day]
    candidates = [ref for ref in races if same_race(event, ref)]
    if not candidates and course_number(event):
        candidates = [ref for ref in races if
                      venue_key(ref["hippodrome"]) == venue_key(event.get("hippodrome"))
                      and ref["numero_course"] == course_number(event) and compatible_discipline(event, ref)
                      and (not event.get("id_course_geny") or str(event["id_course_geny"]) == ref["id_course_geny"])]
    if len(candidates) != 1:
        return None
    ref = candidates[0]
    url = ORIGIN + ref["path"] + "/arrivee-rapports" + ("?orga=PMH" if ref["pmh"] else "")
    race = race_details(fetch(url), ref)
    if race["etatCourse"] not in OFFICIAL_RESULTS or not verified_rows(race, ref["type"]):
        return None
    runners = race["participants"]
    own = [row for row in runners if normalize_venue(runner_name(row)) == normalize_venue(horse_name)
           and number(row.get("numero")) == bib and row.get("etatParticipation") == "PARTANT"]
    arrival = [{"cheval": runner_name(row), "numero": number(row["numero"]), "rang": number(row["rang"])}
               for row in runners if number(row.get("rang")) and row.get("etatParticipation") == "PARTANT"]
    if len(own) != 1 or not arrival or max(row["rang"] for row in arrival) > len(runners):
        return None
    rank = number(own[0].get("rang"))
    if not rank or rank > len(runners) or own[0].get("incident"):
        return None
    return {
        "date": day, "hippodrome": event["hippodrome"], "prix": event.get("prix") or ref["prix"],
        "course": event.get("course"), "type": ref["type"], "numero": bib, "rang": "1er" if rank == 1 else f"{rank}e",
        "officiel": True, "statut": "officiel", "arrivee": sorted(arrival, key=lambda row: row["rang"]),
        "course_geny": ref["course_geny"], "id_course_geny": ref["id_course_geny"], "prix_geny": ref["prix"],
        "source_url": url, "source_description": "Geny — arrivée officielle",
    }


def discover(profiles, now, include_galop, fetch=fetch_page, limit=8):
    races, candidates, errors = {}, [], []
    programme_reads = []
    paused = False
    for offset in range(3 if now.hour >= 14 else 2):
        key = (now.date()+timedelta(days=offset)).isoformat()
        for pmh_only in ([False, True] if include_galop and offset < 2 else [True]):
            if paused:
                break
            url = f"{ORIGIN}/programme/{key}" + ("/orga/PMH" if pmh_only else "")
            try:
                for race in programme(fetch(url), key):
                    if not pmh_only or race["pmh"]:
                        races.setdefault(race["id_course_geny"], race)
                programme_reads.append({"date": key, "pmh": pmh_only, "status": "success"})
            except (OSError, ValueError) as error:
                errors.append({**issue(error, key), "programme": "PMH" if pmh_only else "général"})
                programme_reads.append({"date": key, "pmh": pmh_only, "status": "failure"})
                paused = isinstance(error, GenyPause)
    for ref in races.values():
        if ref["country"] != "FR" or not (ref["pmh"] or include_galop and ref["type"] in {"PLAT", "OBSTACLE"}):
            continue
        if ref["heure"] and f'{ref["date"]}T{ref["heure"]}' <= now.strftime("%Y-%m-%dT%H:%M"):
            continue
        candidates.append(ref)
    pmh = [ref for ref in candidates if ref["pmh"]]
    gallop = [ref for ref in candidates if not ref["pmh"]]
    pivot = int(now.timestamp() // 900) * limit
    for group in (pmh, gallop):
        if group:
            index = pivot % len(group)
            group[:] = group[index:] + group[:index]
    gallop_slots = min(2, limit, len(gallop))
    pmh_slots = min(len(pmh), limit-gallop_slots)
    selected = pmh[:pmh_slots] + gallop[:limit-pmh_slots]
    matches, checked, pmh_checked = [], 0, 0
    attempted = 0
    for ref in selected:
        if paused:
            break
        attempted += 1
        url = ORIGIN + ref["path"] + "/partants-pronostics" + ("?orga=PMH" if ref["pmh"] else "")
        try:
            race = race_details(fetch(url), ref)
            matches.extend(declarations(ref, race, profiles, now, url))
            checked += 1
            pmh_checked += int(ref["pmh"])
        except (OSError, ValueError, TypeError, AttributeError) as error:
            errors.append(issue(error, ref["date"], ref["id_course_geny"]))
            paused = isinstance(error, GenyPause)
    report = {"programmed": len(candidates), "checked": checked, "remaining": len(candidates)-attempted,
              "scope": "PMH et galop" if include_galop else "PMH", "errors": errors,
              "complete": not errors and checked == len(candidates), "retries": 0,
              "programmes": programme_reads, "pmh_courses_checked": pmh_checked, "paused": paused}
    return sorted(matches, key=lambda x: (x[1]["date"], x[1]["numero_course"], x[0])), report
