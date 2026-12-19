"""Reconcile the reports of the existing coherence workflow before closing a cycle."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from uuid import uuid4


FILES = {
    "contributions": ("coherence-partants.json", {
        "contributions_lues": int, "chevaux_a_synchroniser": list,
        "resultats_a_synchroniser": list, "anomalies": list,
    }),
    "sources": ("coherence-sources.json", {
        "status": str, "roster_count": int, "courses_France_Galop_lues": int,
        "Geny": dict, "écritures": list, "anomalies": list,
    }),
    "listes_pmu": ("coherence-listes-pmu.json", {"checked": int, "errors": list}),
    "precontrole_pmu": ("coherence-precontrole-pmu.json", {"checked": int, "corrections": list, "errors": list}),
}
STATUSES = {"success": "Succès", "partial": "Partiel", "failure": "Échec"}
DATA_ISSUES = {
    "identité de course incomplète", "identité de course ambiguë", "statut protégé",
    "résultat à recouper", "identité du résultat à recouper",
}


def read_report(path, fields):
    report = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(report, dict) or any(
        type(report.get(key)) is not kind or kind is int and report[key] < 0
        for key, kind in fields.items()
    ):
        raise ValueError(f"Rapport incomplet ou illisible ({path.name})")
    return report


def build(directory, started, write_outcome, retries):
    reports, errors = {}, []
    for engine, (filename, fields) in FILES.items():
        try:
            doc = read_report(directory / filename, fields)
            if engine == "sources" and (
                doc["status"] not in STATUSES or type(doc["Geny"].get("checked")) is not int
                or doc["Geny"]["checked"] < 0 or doc["roster_count"] == 0
            ):
                raise ValueError("Preuves de recherche invalides")
            reports[engine] = doc
        except (OSError, ValueError):
            errors.append({"engine": engine, "reason": "missing_or_invalid_report"})
    source, db = reports.get("sources", {}), reports.get("contributions", {})
    lists, preflight = reports.get("listes_pmu", {}), reports.get("precontrole_pmu", {})
    errors.extend(source.get("anomalies", []))
    errors.extend(db.get("anomalies", []))
    errors.extend(lists.get("errors", []))
    errors.extend(preflight.get("errors", []))
    if source.get("status") != "success":
        errors.append({"engine": "sources", "reason": "incomplete_coverage"})
    if write_outcome != "success":
        errors.append({"engine": "publication", "reason": write_outcome})
    checked = int(source.get("courses_France_Galop_lues", 0)) + int(source.get("Geny", {}).get("checked", 0))
    status = "failure" if len(reports) != len(FILES) or write_outcome != "success" else "partial" if errors else "success"
    # Un contrôle partiel des sources ou une identité à recouper réutilise le calendrier.
    # Une lecture Supabase échouée ou une divergence à resynchroniser permet une relance ciblée.
    retry = "scheduled" if status == "partial" and all(
        isinstance(issue, dict) and issue.get("motif") in DATA_ISSUES for issue in db.get("anomalies", [])
    ) else "watchdog"
    return {
        "cycle_id": os.environ.get("GITHUB_RUN_ID", str(uuid4())) + ":" + os.environ.get("GITHUB_RUN_ATTEMPT", "1"),
        "started_at": started, "finished_at": datetime.now(timezone.utc).isoformat(),
        "sources": [name for name, present in (
            ("GitHub et Supabase", db), ("France Galop et Geny", source), ("PMU", lists or preflight)
        ) if present],
        "roster_count": source.get("roster_count"),
        "checked_races": checked + lists.get("checked", 0),
        "preflight_checked": preflight.get("checked", 0),
        "contribution_rows": db.get("contributions_lues", 0),
        "corrections": {"contributions": db.get("chevaux_a_synchroniser", []),
                        "results": db.get("resultats_a_synchroniser", []),
                        "sources": source.get("écritures", []), "preflight": preflight.get("corrections", [])},
        "errors": errors, "retries": retries + source.get("Geny", {}).get("retries", 0),
        "status": status, "retry": retry,
    }


def show_status(report, name):
    status = report["status"]
    title = f"{name} — {STATUSES[status]}"
    errors = len(report["errors"])
    missing = len(report.get("missing_results", []))
    if status == "partial":
        print(f"::warning::{title} ({errors} anomalie(s), {missing} résultat(s) en attente). Voir le rapport archivé.")
    if status == "failure":
        print(f"::error::{title}. Vérifier les preuves et la publication dans le rapport archivé.")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a", encoding="utf-8") as file:
            file.write(f"## {title}\n\n"
                       f"Courses contrôlées **{report['checked_races']}** · "
                       f"Anomalies **{errors}** · Résultats en attente **{missing}**\n\n"
                       "Le détail se trouve dans le rapport de ce cycle.\n")
    return int(status == "failure")


def read_results(path):
    report = read_report(path, {
        "cycle_id": str, "started_at": str, "finished_at": str, "status": str,
        "checked_races": int, "roster_count": int, "sources": list,
        "missing_results": list, "errors": list, "corrections": list,
    })
    start = datetime.fromisoformat(report["started_at"])
    end = datetime.fromisoformat(report["finished_at"])
    if (not report["cycle_id"] or not start.tzinfo or not end.tzinfo or end < start
            or report["status"] not in STATUSES
            or report["status"] == "success" and (report["errors"] or report["missing_results"])):
        raise ValueError("Preuve des résultats invalide")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("test-results"))
    parser.add_argument("--started-at")
    parser.add_argument("--publication")
    parser.add_argument("--retries", type=int, default=0)
    parser.add_argument("--results", type=Path)
    args = parser.parse_args()
    if args.results:
        try:
            report = read_results(args.results)
        except (OSError, ValueError):
            print("::error::Preuve du contrôle des résultats absente ou invalide.")
            return 1
        return show_status(report, "Contrôle des résultats")
    if args.started_at is None or args.publication is None:
        parser.error("--started-at et --publication sont requis pour la cohérence")
    report = build(args.directory, args.started_at, args.publication, args.retries)
    args.directory.mkdir(parents=True, exist_ok=True)
    (args.directory / "coherence-cycle.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print("EI_COHERENCE_CYCLE " + json.dumps(report, ensure_ascii=False))
    return show_status(report, "Contrôle de cohérence")


if __name__ == "__main__":
    raise SystemExit(main())
