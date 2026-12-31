"""Read-only discovery across the entire active roster, not existing engagements.

Only public PMU programmes/participants and public contributions are read.
A failed or missing source is never presented as an absence of engagements.
No result, account, alert or engagement is modified by this script.
The handoff mode publishes bounded hints; Supabase rechecks the official PMU programme and participants before writing.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
import json
import os
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo
import monitor_pmu_results as pmu
from course_identity import same_start
from effectif_hippique import in_stable

ROOT = Path(__file__).resolve().parents[1]
SEX = {'F': 'FEMELLES', 'H': 'HONGRES', 'M': 'MALES'}
TROT = {'ATTELE', 'MONTE'}
GALOP = {'PLAT', 'HAIE', 'STEEPLE CHASE', 'STEEPLECHASE', 'CROSS', 'CROSS COUNTRY'}


def identify(profiles, day, race, rows):
    found = []
    names = {}
    for horse in profiles:
        names.setdefault(pmu.normalize(horse.get('name')), []).append(horse)
    for runner in rows:
        candidates = names.get(pmu.normalize(runner.get('nom')), [])
        if len(candidates) != 1:
            continue
        horse = candidates[0]
        if not in_stable(horse["id"], day, horse):
            continue
        year = horse.get('birth_year')
        if not isinstance(year, int) or isinstance(year, bool) or runner.get('age') != int(day[:4]) - year:
            continue
        if runner.get('sexe') != SEX.get(horse.get('sex')) or runner.get('statut') not in ('PARTANT', 'NON_PARTANT'):
            continue
        allowed = TROT if pmu.normalize(horse.get('discipline')) == 'TROT' else GALOP
        if pmu.normalize(race.get('discipline')) not in allowed:
            continue
        bib = pmu.number(runner.get('numPmu'))
        if not bib or sum(pmu.normalize(p.get('nom')) == pmu.normalize(runner['nom']) for p in rows) != 1:
            continue
        found.append({'slug': horse['id'], 'name': horse['name'], 'numero': bib,
                      'statut': 'non-partant' if runner['statut'] == 'NON_PARTANT' else 'partant'})
    return found


def is_known(events, match):
    return any(same_start(e, match) and pmu.normalize(e.get('statut')) == pmu.normalize(match['statut'])
               for e in events if isinstance(e, dict))


def field_matches(event, match):
    """Check all declared runners, including changed mounts, not just our horse."""
    current = event.get('partants')
    official = match.get('field')
    if not isinstance(current, list) or not current or not official:
        return False
    def person_equal(a, b):
        a, b = pmu.normalize(a).split(), pmu.normalize(b).split()
        return a == b or (len(a) > 1 and len(b) > 1 and a[1:] == b[1:]
                          and a[0][0] == b[0][0] and (len(a[0]) == 1 or len(b[0]) == 1))
    by_bib = {pmu.number(p.get('numero')): p for p in current if isinstance(p, dict)}
    if len(by_bib) != len(current) or set(by_bib) != {p['numero'] for p in official}:
        return False
    for p in official:
        old = by_bib[p['numero']]
        if pmu.normalize(old.get('cheval')) != p['cheval'] or bool(old.get('non_partant')) != p['non_partant']:
            return False
        if p['monte'] and not person_equal(old.get('jockey') or old.get('driver'), p['monte']):
            return False
        if p.get('corde') is not None and pmu.number(old.get('corde')) != p['corde']:
            return False
    return True


def current_field(events, match):
    return any(is_known([e], match) and field_matches(e, match)
               for e in events if isinstance(e, dict))


def official_field(rows):
    field = []
    for p in rows:
        bib = pmu.number(p.get('numPmu'))
        name = pmu.normalize(p.get('nom'))
        if not bib or not name or p.get('statut') not in ('PARTANT', 'NON_PARTANT'):
            return []
        field.append({'numero': bib, 'cheval': name,
                      'monte': pmu.label(p.get('jockey') or p.get('driver')),
                      'non_partant': p['statut'] == 'NON_PARTANT',
                      'corde': pmu.number(p.get('placeCorde')) or None})
    return field if len({p['numero'] for p in field}) == len(field) else []


def error_details(error):
    return {'kind': type(error).__name__, 'message': str(error),
            'http_status': getattr(error, 'code', None)}


def discover(profiles, editorial, start, days, fetch_programme=pmu.fetch_programme, fetch_participants=pmu.fetch_participants):
    races, errors, matches, pending = [], [], [], []
    now = datetime.now(pmu.PARIS)
    for offset in range(days):
        day = (start + timedelta(days=offset)).isoformat()
        if not pmu.pmu_partants_published(day, now) and not any(
                e.get('date') == day and pmu.normalize(e.get('statut')) == 'PARTANT'
                for events in editorial.get('engagements', {}).values() for e in events if isinstance(e, dict)):
            pending.append(day)
            continue
        try:
            programme, _ = pmu.retry_fetch(fetch_programme, day)
            meetings = pmu.meetings(programme)
            if not meetings:
                raise ValueError('Programme vide ou non publié')
            for code, venue, _, race in pmu.programme_races(programme):
                if pmu.normalize(race.get('discipline')) in TROT | GALOP:
                    races.append((day, code, venue, race))
        except (ValueError, OSError) as error:
            errors.append({'date': day, **error_details(error), 'stage': 'programme'})
    completed = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {pool.submit(pmu.retry_fetch, fetch_participants, day, code): (day, code, venue, race) for day, code, venue, race in races}
        for future in as_completed(futures):
            day, code, venue, race = futures[future]
            try:
                rows = future.result()
                if not isinstance(rows, list) or not rows:
                    raise ValueError('Liste vide ou non publiée')
                completed += 1
                for match in identify(profiles, day, race, rows):
                    match.update(date=day, course=code, hippodrome=venue, prix=race.get('libelle', ''),
                                 type=race.get('discipline'), departure_ms=race.get('heureDepart'),
                                 source_api=f'{pmu.PMU}/programme/{day[8:10]}{day[5:7]}{day[:4]}/{code.replace("C", "/C")}/participants')
                    match['field'] = official_field(rows)
                    match['known'] = is_known(editorial.get('engagements', {}).get(match['slug'], []), match)
                    match['field_current'] = current_field(editorial.get('engagements', {}).get(match['slug'], []), match)
                    matches.append(match)
            except (ValueError, OSError) as error:
                errors.append({'date': day, 'course': code, **error_details(error), 'stage': 'participants'})
    if not races and not pending and not errors:
        errors.append({'stage': 'programme', 'kind': 'Aucune course couverte'})
    finished = datetime.now(pmu.PARIS).isoformat()
    complete = not errors and bool(profiles) and bool(races) and completed == len(races)
    return {'checked_at': finished, 'started_at': now.isoformat(), 'finished_at': finished,
            'cycle_id': os.environ.get('GITHUB_RUN_ID', str(uuid4())) + ':' + os.environ.get('GITHUB_RUN_ATTEMPT', '1'),
            'source': 'PMU', 'sources': ['PMU'],
            'status': 'success' if complete else 'partial' if completed else 'failure',
            'roster_count': len(profiles), 'from': start.isoformat(), 'days': days,
            'programmed_races': len(races), 'checked_races': completed, 'complete': complete,
            'new_engagements': sum(not match['known'] for match in matches),
            'coverage': 'Listes de partants publiées par le PMU',
            'pending_days': pending, 'matches': sorted(matches, key=lambda m: (m['date'], m['course'], m['slug'])), 'errors': errors}


def handoff(report, editorial, contributions, now):
    """Only queue future official detections missing from either database.
    Hints never authorize a status change: the existing Supabase scanner
    resolves the programme and participant identity again.
    """
    import re
    today = now.date().isoformat()
    end = (now.date() + timedelta(days=3)).isoformat()
    previous = editorial.get('pmu_discovery_hints', [])
    if not isinstance(previous, list):
        previous = []
    hints = {(h['slug'], h['date'], h['course']): h for h in previous
             if isinstance(h, dict) and all(isinstance(h.get(k), str) for k in ('slug', 'date', 'course'))
             and today <= h['date'] <= end and re.fullmatch(r'R[0-9]+C[0-9]+', h['course'])}
    pending = []
    for match in report['matches']:
        slug, day, course = match['slug'], match['date'], match['course']
        if not (today <= day <= end and re.fullmatch(r'R[0-9]+C[0-9]+', course)):
            continue
        if not in_stable(slug, day):
            continue
        departure = match.get('departure_ms')
        if not isinstance(departure, (int, float)) or isinstance(departure, bool):
            if day == today:
                continue
        elif departure / 1000 <= now.timestamp():
            continue
        key = (slug, day, course)
        gh = is_known(editorial.get('engagements', {}).get(slug, []), match)
        sb = is_known(contributions.get(slug, []), match)
        gh_field = current_field(editorial.get('engagements', {}).get(slug, []), match)
        sb_field = current_field(contributions.get(slug, []), match)
        if gh and sb and gh_field and sb_field:
            hints.pop(key, None)
        else:
            pending.append({'slug': slug, 'date': day, 'course': course, 'github': gh, 'supabase': sb, 'github_field_current': gh_field, 'supabase_field_current': sb_field})
            hints[key] = {'slug': slug, 'date': day, 'course': course,
                          'observed_at': report['checked_at']}
    new_hints = sorted(hints.values(), key=lambda h: (h['date'], h['course'], h['slug']))[:100]
    if new_hints or 'pmu_discovery_hints' in editorial:
        editorial['pmu_discovery_hints'] = new_hints
    return pending


def self_test():
    horse = {'id': 'audit', 'name': 'CHEVAL AUDIT', 'birth_year': 2022, 'sex': 'F', 'discipline': 'Trot'}
    race = {'discipline': 'ATTELE'}
    runner = {'nom': 'Cheval Audit', 'age': 4, 'sexe': 'FEMELLES', 'statut': 'PARTANT', 'numPmu': 14}
    assert identify([horse], '2026-12-09', race, [runner])[0]['numero'] == 14
    for changes in ({'age': 5}, {'sexe': 'MALES'}, {'nom': 'AUTRE'}, {'statut': 'ENGAGE'}, {'numPmu': None}):
        assert not identify([horse], '2026-12-09', race, [{**runner, **changes}])
    assert not identify([horse, horse], '2026-12-09', race, [runner])
    assert not identify([horse], '2026-12-09', {'discipline': 'PLAT'}, [runner])
    assert identify([horse], '2026-12-09', race, [{**runner, 'statut': 'NON_PARTANT'}])[0]['statut'] == 'non-partant'
    programme = {'reunions': [{'numOfficiel': 4, 'hippodrome': {'libelleCourt': 'LYON LA SOIE'}, 'courses': [{**race, 'numOrdre': 1, 'libelle': 'PRIX AUDIT'}]}]}
    report = discover([horse], {'engagements': {}}, date(2026, 12, 9), 1, lambda d: (programme, ''), lambda d, c: [runner])
    assert report['complete'] and len(report['matches']) == 1 and not report['matches'][0]['known']
    assert is_known([{'date': '2026-12-09', 'course': 'R5C1', 'hippodrome': 'Lyon La Soie',
                      'statut': 'partant'}], report['matches'][0])
    assert not is_known([{'date': '2026-12-09', 'course': 'R4C2', 'hippodrome': 'Lyon La Soie',
                          'statut': 'partant'}], report['matches'][0])
    # Handoff is a hint, never a fabricated engagement or a notification.
    now = datetime(2026, 12, 9, 12, tzinfo=ZoneInfo('Europe/Paris'))
    sample = {**report, 'checked_at': now.isoformat(), 'matches': [
        {**report['matches'][0], 'date': '2026-12-10', 'departure_ms': None}]}
    data = {'engagements': {}}
    assert len(handoff(sample, data, {}, now)) == 1
    assert len(data['pmu_discovery_hints']) == 1 and not data['engagements']
    assert len(handoff(sample, data, {}, now)) == 1 and len(data['pmu_discovery_hints']) == 1
    confirmed = {**sample['matches'][0], 'partants': [{'numero': 14, 'cheval': 'CHEVAL AUDIT', 'non_partant': False}]}
    assert field_matches(confirmed, sample['matches'][0])
    changed = {**sample['matches'][0], 'field': [{**sample['matches'][0]['field'][0], 'monte': 'A. CRASTUS'}]}
    assert not field_matches(confirmed, changed)
    data['engagements']['audit'] = [confirmed]
    assert not handoff(sample, data, {'audit': [confirmed]}, now)
    assert not data['pmu_discovery_hints']
    assert handoff(sample, data, {}, now)[0]['supabase'] is False
    def failure(*args):
        raise OSError('Source unavailable')
    assert not discover([horse], {}, date(2026, 12, 9), 1, failure)['complete']
    assert not discover([horse], {}, date(2026, 12, 9), 1, lambda d: (programme, ''), failure)['complete']
    print('[OK] Découverte sur tout l’effectif : nom/âge/sexe/discipline, absent de la base, non-partant et indisponibilité de source')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--handoff', action='store_true', help='Vérifier GitHub/Supabase et transmettre les références PMU manquantes')
    parser.add_argument('--start', type=date.fromisoformat)
    parser.add_argument('--days', type=int, default=3, choices=range(1, 5))
    parser.add_argument('--output', type=Path, default=Path('test-results/partants-discovery.json'))
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    from synchroniser_engagements_contributions import get_rows, merge
    if args.handoff:
        editorial_path = ROOT / 'docs/chevaux/data/editorial.json'
        editorial = json.loads(editorial_path.read_text())
        old = json.dumps(editorial, sort_keys=True)
        report = json.loads(args.output.read_text())
        rows = get_rows('ei_contributions_engagements?select=cheval_slug,engagements,updated_at')
        contributions = {r['cheval_slug']: r['engagements'] for r in rows}
        # Reuse the normal protected merge for already confirmed contributions.
        now = datetime.now(ZoneInfo('Europe/Paris'))
        issues = []
        for row in rows:
            slug = row['cheval_slug']
            candidates = [m for m in report['matches'] if m['slug'] == slug
                          and m['date'] >= now.date().isoformat() and in_stable(slug, m['date'])]
            confirmed = [e for e in row['engagements'] if isinstance(e, dict) and any(is_known([e], m) for m in candidates)]
            if confirmed:
                merge(editorial, [{**row, 'engagements': confirmed}], now.date().isoformat(), issues)
        print('EI_HANDOFF_MERGE_ISSUES ' + json.dumps(issues, ensure_ascii=False))
        pending = handoff(report, editorial, contributions, now)
        report['handoff_pending'] = pending
        report['handoff_issues'] = issues
        report['handoff_checked_at'] = now.isoformat()
        report['handoff_status'] = 'success' if report['complete'] and not (pending or issues) else 'partial'
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
        if json.dumps(editorial, sort_keys=True) != old:
            editorial_path.write_text(json.dumps(editorial, ensure_ascii=False, indent=2) + '\n')
        print('EI_HANDOFF_PENDING ' + json.dumps(pending, ensure_ascii=False))
        print('EI_DISCOVERY_REPORT ' + json.dumps(report, ensure_ascii=False), flush=True)
        return 3 if pending or issues else 0

    profiles = {h['id']: h for h in json.loads(pmu.HORSES.read_text())['horses']
                if h.get('active', True)}
    overrides = get_rows("ei_effectif_gestion?select=cheval_slug,nom,discipline,annee_naissance,sexe,actif,date_sortie")
    for row in overrides:
        slug = row['cheval_slug']
        if not row['actif']:
            profiles.pop(slug, None)
            continue
        prior = profiles.get(slug, {})
        profiles[slug] = {**prior, 'id': slug, 'name': row['nom'], 'discipline': row['discipline'],
                          'birth_year': row['annee_naissance'] or prior.get('birth_year'),
                          'sex': row['sexe'] or prior.get('sex'), 'date_sortie': row['date_sortie']}
    profiles = list(profiles.values())
    editorial = json.loads((ROOT / 'docs/chevaux/data/editorial.json').read_text())
    report = discover(profiles, editorial, args.start or datetime.now(ZoneInfo('Europe/Paris')).date(), args.days)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print("EI_DISCOVERY_REPORT " + json.dumps(report, ensure_ascii=False), flush=True)
    return 0 if report['complete'] else 2


if __name__ == '__main__':
    raise SystemExit(main())
