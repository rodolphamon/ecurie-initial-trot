from contextlib import redirect_stdout
from datetime import datetime, timedelta
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from unittest.mock import patch
from zoneinfo import ZoneInfo

from course_identity import same_start
from effectif_hippique import in_stable
from geny_programme import GenyPause, ORIGIN, check_pause, declarations, discover, official_result, pause_provider, programme, race_details
from monitor_pmu_results import pmu_partants_published, resolve_race
import monitor_pmu_results as pmu
from rapport_cycle_hippique import build, read_results, show_status
from synchroniser_engagements_contributions import deduplicate_results
from synchroniser_sources_hippiques import galop_race


DAY = "2026-12-19"
START = datetime(2026, 12, 19, 12, tzinfo=ZoneInfo("Europe/Paris"))
MEETING = {"dateReunion": DAY, "numeroPmu": 10, "hippodrome": {"nom": "Bordeaux-Le Bouscat", "nationaliteIso": "FR"}}
HORSE = {"id": "test-ei", "name": "Cheval EI", "birth_year": 2022, "sex": "H", "discipline": "Plat"}
RACE = {"id": 12345, "dateHeureCourse": DAY+"T16:30:00", "specialite": "PLAT", "numeroCourse": 5,
        "slug": DAY+"-bordeaux-prix-commercial", "nomPrix": "Prix Commercial", "etatCourse": "PARTANT",
        "organisateursPari": [], "nombrePartants": 2}
FIELD = [{"cheval": {"nom": "Cheval EI"}, "age": 4, "sexe": "HONGRE", "etatParticipation": "PARTANT",
          "numero": 7, "positionDepart": 3, "rang": 2},
         {"cheval": {"nom": "Autre Cheval"}, "etatParticipation": "PARTANT", "numero": 2, "rang": 1}]


def page(value):
    line = "1:" + json.dumps(value, ensure_ascii=False) + "\n"
    return "<script>self.__next_f.push(" + json.dumps([1, line]) + ")</script>"


class HippiqueTests(unittest.TestCase):
    def test_discovery_continues_after_programme_http_error(self):
        body = page({"reunion": MEETING, "courseInfos": [RACE]})
        detail = page({**MEETING, "course": {**RACE, "participants": FIELD}})

        def fetch(url):
            if "/programme/2026-12-20" in url:
                raise HTTPError(url, 403, "Restricted", None, None)
            return body if "/programme/" in url else detail

        candidates, report = discover([HORSE], START, False, fetch)
        self.assertEqual((report["programmed"], report["checked"]), (1, 1))
        self.assertFalse(report["complete"])
        self.assertEqual(report["errors"][0]["http_status"], 403)
        slug, event = candidates[0]
        self.assertEqual(slug, "test-ei")
        self.assertEqual((event["statut"], event["numero"], event["corde"], event["course_geny"]),
                         ("partant", 7, 3, "R10C5"))

    def test_short_list_does_not_confirm_a_partant(self):
        [ref] = programme(page({"reunion": MEETING, "courseInfos": [RACE]}), DAY)
        with self.assertRaises(ValueError):
            declarations(ref, {**RACE, "participants": FIELD[:1]}, [HORSE], START, ORIGIN)

    def test_pmh_listing_finds_a_race_missing_from_the_general_programme(self):
        hippo = {**MEETING, "organisateurPari": "PMH"}
        main_race = {**RACE, "organisateursPari": ["PMU"]}
        pmh_race = {**RACE, "id": 67890}

        def fetch(url):
            if "/programme/2026-12-20" in url:
                raise HTTPError(url, 403, "Restricted", None, None)
            if url.endswith("/orga/PMH"):
                return page({"reunion": hippo, "courseInfos": [pmh_race]})
            if "/programme/" in url:
                return page({"reunion": MEETING, "courseInfos": [main_race]})
            return page({**hippo, "course": {**pmh_race, "participants": FIELD}})

        matches, report = discover([HORSE], START, False, fetch)
        self.assertEqual(report["pmh_courses_checked"], 1)
        self.assertEqual(matches[0][1]["id_course_geny"], "67890")

    def test_rate_limit_stops_following_geny_requests_and_persists(self):
        requests = []
        with TemporaryDirectory() as work, patch.dict("os.environ", {"EI_GENY_PAUSE_FILE": str(Path(work)/"geny.txt")}):
            def limited(url):
                requests.append(url)
                raise pause_provider("1800")

            _, report = discover([HORSE], START, False, limited)
            self.assertTrue(report["paused"])
            self.assertFalse(report["complete"])
            self.assertEqual(len(requests), 1)
            with self.assertRaises(GenyPause):
                check_pause()

    def test_geny_retains_course_id_when_its_commercial_slug_changes(self):
        [ref] = programme(page({"reunion": MEETING, "courseInfos": [RACE]}), DAY)
        changed = {**RACE, "slug": DAY+"-bordeaux-prix-officiel", "participants": FIELD}
        assert race_details(page({**MEETING, "course": changed}), ref)["id"] == RACE["id"]

    def test_result_uses_horse_bib_and_course_with_different_title_and_meeting_number(self):
        event = {"date": DAY, "hippodrome": "Bordeaux", "prix": "Prix officiel", "course": "R9C5",
                 "type": "Plat", "numero": 7}
        pmu = {"reunions": [{"numOfficiel": 10, "hippodrome": {"libelleCourt": "Bordeaux-Le Bouscat"},
                             "courses": [{"numOrdre": 5, "discipline": "PLAT", "libelle": "Prix commercial"}]}]}
        fetch_pmu = lambda day, code: [{"nom": "Cheval EI", "numPmu": 7, "statut": "PARTANT"}]
        self.assertEqual(resolve_race(pmu, event, 7, "Cheval EI", fetch_pmu)[0], "R10C5")
        self.assertIsNone(resolve_race(pmu, event, 7, "Autre cheval", fetch_pmu))

        official = {**RACE, "etatCourse": "ARRIVEE_OFFICIELLE", "participants": FIELD}
        programme_page = page({"reunion": MEETING, "courseInfos": [RACE]})

        def fetch_geny(url):
            return programme_page if "/programme/" in url else page({**MEETING, "course": official})

        row = official_result(event, "Cheval EI", {}, fetch_geny)
        self.assertEqual((row["rang"], row["course_geny"], row["prix"]), ("2e", "R10C5", "Prix officiel"))
        self.assertNotIn("allocation_place", row)
        official["etatCourse"] = "ARRIVEE_DEFINITIVE_EN_ATTENTE_VALIDATION"
        self.assertIsNone(official_result(event, "Cheval EI", {}, fetch_geny))

    def test_j_plus_two_cutoff_and_pre_acquisition(self):
        self.assertFalse(pmu_partants_published("2026-12-21", START))
        self.assertTrue(pmu_partants_published("2026-12-21", START.replace(hour=14)))
        self.assertFalse(in_stable("grand-chelem", "2026-12-14"))
        self.assertTrue(in_stable("grand-chelem", "2026-12-15"))
        self.assertFalse(in_stable("autre", DAY, {"date_sortie": "2026-12-18"}))

    def test_confirmed_result_already_saved_under_its_official_title(self):
        event = {"date": DAY, "hippodrome": "Bordeaux", "course": "R9C5", "numero": "7",
                 "heure": "10:00", "type": "Attelé", "prix": "Prix commercial", "statut": "partant"}
        official = {**event, "hippodrome": "Bordeaux-Le Bouscat", "prix": "Prix officiel",
                    "type": "Trot attelé", "numero": 7, "officiel": True, "rang": "7e"}
        self.assertTrue(same_start(event, official))
        self.assertFalse(same_start(event, {**official, "course": "R9C4"}))
        self.assertFalse(same_start(event, {**official, "numero": 9}))
        self.assertFalse(same_start(event, {**official, "type": "Monté"}))
        self.assertFalse(same_start({**event, "id_course_pmu": "first"}, {**official, "id_course_pmu": "other"}))
        data = {"engagements": {"test-ei": [event]}, "performances": {"test-ei": [official]}}
        self.assertEqual(pmu.due_events(data, START), [])

    def test_cancelled_race_finishes_without_a_result(self):
        event = {"date": DAY, "hippodrome": "Bordeaux", "course": "R9C5", "numero": 7,
                 "heure": "11:30", "type": "Plat", "prix": "Prix X", "statut": "partant"}
        race = {"numOrdre": 5, "discipline": "PLAT", "libelle": "Prix X", "statut": "COURSE_ANNULEE"}
        data = {"engagements": {"test-ei": [event]}, "performances": {}}
        evidence = {"targets": set(), "sources": set(), "errors": [], "results": []}
        with TemporaryDirectory() as work, redirect_stdout(StringIO()):
            paths = Path(work)
            profiles = paths / "chevaux.json"
            profiles.write_text(json.dumps({"horses": [HORSE]}))
            fixtures = {"reunions": [{"numOfficiel": 9, "hippodrome": "Bordeaux", "courses": [race]}]}
            with patch.object(pmu, "DATA", paths / "editorial.json"), patch.object(pmu, "HORSES", profiles), \
                patch.object(pmu, "fetch_programme", return_value=(fixtures, "https://www.pmu.fr/turf/")), \
                patch.object(pmu, "fetch_participants", return_value=[{"nom": HORSE["name"], "numPmu": 7}]), \
                patch.object(pmu, "geny_result") as fallback:
                self.assertTrue(pmu.apply(data, START, evidence=evidence))
                fallback.assert_not_called()
        self.assertEqual(event["statut"], "annule")
        self.assertEqual(data["performances"], {})
        self.assertEqual(evidence["results"][0]["status"], "annule")
        self.assertEqual(pmu.due_events(data, START+timedelta(days=3), archived=True), [])

    def test_france_galop_accepts_supplement_and_keeps_arrival_pending(self):
        page = ('<h1>Prix X</h1><p>5ème (P/ 1234) — 19/12/2026 16h30, Bordeaux PLAT , 1600 mètres</p>'
                '<strong class="green">ARRIVEE NON ENREGISTREE :</strong> 1 Partants Définitifs'
                '<table><tr><th>N°</th><th>Cheval</th><th>Corde</th></tr>'
                '<tr><td>7</td><td>CHEVAL EI H.PS. 4 a. ... (Sup.)</td><td>3</td></tr></table>')
        [(_, event)] = galop_race(page, DAY, "/fr/course/detail/2026/P/test", [HORSE], START.isoformat(), strict=True)
        self.assertEqual((event["statut"], event["numero"], event["corde"]), ("partant", 7, 3))
        self.assertNotIn("rang", event)
        with self.assertRaises(ValueError):
            galop_race(page.replace("1 Partants", "2 Partants"), DAY, "/fr/course/detail/2026/P/test",
                       [HORSE], START.isoformat(), strict=True)

    def test_missing_coherence_proofs_fail(self):
        with TemporaryDirectory() as work:
            path = Path(work)
            (path / "coherence-partants.json").write_text(json.dumps({"contributions_lues": 21, "anomalies": []}))
            self.assertEqual(build(path, START.isoformat(), "success", 0)["status"], "failure")
            self.assertEqual(build(path, START.isoformat(), "failure", 2)["status"], "failure")

    def test_valid_partial_report_is_archived_without_technical_failure(self):
        with TemporaryDirectory() as work:
            path = Path(work)
            db = {"contributions_lues": 21, "anomalies": [], "chevaux_a_synchroniser": [],
                  "resultats_a_synchroniser": []}
            sources = {"status": "partial", "roster_count": 36, "courses_France_Galop_lues": 18,
                       "Geny": {"checked": 0}, "écritures": [], "anomalies": [{"source": "Geny"}]}
            reports = {"partants": db, "sources": sources, "listes-pmu": {"checked": 0, "errors": []},
                       "precontrole-pmu": {"checked": 0, "errors": [], "corrections": []}}
            for name, report in reports.items():
                (path / f"coherence-{name}.json").write_text(json.dumps(report))
            report = build(path, START.isoformat(), "success", 0)
            self.assertEqual((report["status"], report["retry"]), ("partial", "scheduled"))
            output, summary = StringIO(), path / "summary"
            with redirect_stdout(output), patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": str(summary)}):
                self.assertEqual(show_status(report, "Coherence"), 0)
            self.assertIn("::warning::Coherence — Partiel", output.getvalue())
            self.assertIn("Coherence — Partiel", summary.read_text())
            db["anomalies"] = [{"source": "résultats officiels Supabase", "motif": "TimeoutError"}]
            (path / "coherence-partants.json").write_text(json.dumps(db))
            report = build(path, START.isoformat(), "success", 0)
            self.assertEqual((report["status"], report["retry"]), ("partial", "watchdog"))

    def test_pending_result_keeps_its_status_and_invalid_proof_fails(self):
        with TemporaryDirectory() as work:
            path = Path(work) / "resultats-cycle.json"
            stamp = START.isoformat()
            report = {"cycle_id": "test:1", "started_at": stamp, "finished_at": stamp,
                      "status": "partial", "checked_races": 1, "roster_count": 1, "sources": ["PMU"],
                      "missing_results": [{"horse": "test-ei"}], "errors": [], "corrections": []}
            path.write_text(json.dumps(report))
            with redirect_stdout(StringIO()):
                self.assertEqual(show_status(read_results(path), "Résultats"), 0)
            path.write_text(json.dumps({**report, "status": "success"}))
            with self.assertRaises(ValueError):
                read_results(path)

    def test_exact_official_duplicate_keeps_verified_surface(self):
        first = {"date": DAY, "hippodrome": "Bordeaux", "prix": "Prix X", "rang": "7e",
                 "course": "R5C5", "numero": 15, "officiel": True, "surface": None}
        second = {**first, "surface": "Sable"}
        performances = {"test": [first, second]}
        deduplicate_results(performances)
        self.assertEqual(performances["test"], [second])
        performances["test"].append({**second, "rang": "6e"})
        deduplicate_results(performances)
        self.assertEqual(len(performances["test"]), 2)


if __name__ == "__main__":
    unittest.main()
