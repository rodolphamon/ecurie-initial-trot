"""Read-only discovery across the entire active roster, not existing engagements.

Only public PMU programmes/participants and public contributions are read.
A failed or missing source is never presented as an absence of engagements.
No result, account, alert or engagement is modified by this script.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
import json
from pathlib import Path
from zoneinfo import ZoneInfo
import monitor_pmu_results as pmu

ROOT = Path(__file__).resolve().parents[1]
SEX = {'F': 'FEMELLES', 'H': 'HONGRES', 'M': 'MALES'}
TROT = {'ATTELE', 'MONTE'}
GALOP = {'PLAT', 'HAIE', 'STEEPLE CHASE', 'CROSS', 'CROSS COUNTRY'}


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
    return any(e.get('date') == match['date']
               and (str(e.get('course', '')).upper() == match['course']
                    or (pmu.normalize(e.get('hippodrome')) == pmu.normalize(match['hippodrome'])
                        and pmu.normalize(e.get('prix')) == pmu.normalize(match['prix'])))
               for e in events)


def error_details(error):
    return {'kind': type(error).__name__, 'message': str(error),
            'http_status': getattr(error, 'code', None)}


def discover(profiles, editorial, start, days, fetch_programme=pmu.fetch_programme, fetch_participants=pmu.fetch_participants):
    races, errors, matches, pending = [], [], [], []
    now = datetime.now(pmu.PARIS)
    for offset in range(days):
        day = (start + timedelta(days=offset)).isoformat()
        if not pmu.pmu_partants_published(day, now):
            pending.append(day)
            continue
        try:
            programme, _ = pmu.retry_fetch(fetch_programme, day)
            meetings = pmu.meetings(programme)
            if not meetings:
                raise ValueError('Programme vide ou non publié')
            for meeting in meetings:
                number = pmu.number(meeting.get('numOfficiel'))
                venue = pmu.label(meeting.get('hippodrome'))
                if not number or not venue:
                    continue
                for race in meeting.get('courses', []):
                    count = pmu.number(race.get('numOrdre'))
                    if count and pmu.normalize(race.get('discipline')) in TROT | GALOP:
                        races.append((day, f'R{number}C{count}', venue, race))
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
                                 source_api=f'{pmu.PMU}/programme/{day[8:10]}{day[5:7]}{day[:4]}/{code.replace("C", "/C")}/participants')
                    match['known'] = is_known(editorial.get('engagements', {}).get(match['slug'], []), match)
                    matches.append(match)
            except (ValueError, OSError) as error:
                errors.append({'date': day, 'course': code, **error_details(error), 'stage': 'participants'})
    return {'checked_at': datetime.now(ZoneInfo('Europe/Paris')).isoformat(), 'source': 'PMU',
            'roster_count': len(profiles), 'from': start.isoformat(), 'days': days,
            'programmed_races': len(races), 'checked_races': completed, 'complete': not errors,
            'coverage': 'Listes PMU publiées seulement ; engagements LeTROT/France Galop et couverture exhaustive PMH non garantis',
            'pending_days': pending, 'matches': sorted(matches, key=lambda m: (m['date'], m['course'], m['slug'])), 'errors': errors}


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
    assert is_known([{'date': '2026-12-09', 'course': 'R4C1'}], report['matches'][0])
    def failure(*args):
        raise OSError('Source unavailable')
    assert not discover([horse], {}, date(2026, 12, 9), 1, failure)['complete']
    assert not discover([horse], {}, date(2026, 12, 9), 1, lambda d: (programme, ''), failure)['complete']
    print('[OK] Découverte sur tout l’effectif : nom/âge/sexe/discipline, absent de la base, non-partant et indisponibilité de source')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--start', type=date.fromisoformat)
    parser.add_argument('--days', type=int, default=3, choices=range(1, 5))
    parser.add_argument('--output', type=Path, default=Path('test-results/partants-discovery.json'))
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    from synchroniser_engagements_contributions import get_rows

    profiles = {h['id']: h for h in json.loads(pmu.HORSES.read_text())['horses']
                if h.get('active', True)}
    overrides = get_rows("ei_effectif_gestion?select=cheval_slug,nom,discipline,annee_naissance,sexe,actif")
    for row in overrides:
        slug = row['cheval_slug']
        if not row['actif']:
            profiles.pop(slug, None)
            continue
        prior = profiles.get(slug, {})
        profiles[slug] = {**prior, 'id': slug, 'name': row['nom'], 'discipline': row['discipline'],
                          'birth_year': row['annee_naissance'] or prior.get('birth_year'),
                          'sex': row['sexe'] or prior.get('sex')}
    profiles = list(profiles.values())
    editorial = json.loads((ROOT / 'docs/chevaux/data/editorial.json').read_text())
    report = discover(profiles, editorial, args.start or datetime.now(ZoneInfo('Europe/Paris')).date(), args.days)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k: report[k] for k in ('roster_count', 'programmed_races', 'checked_races', 'complete', 'matches', 'errors')}, ensure_ascii=False))
    return 0 if report['complete'] else 2


if __name__ == '__main__':
    raise SystemExit(main())
