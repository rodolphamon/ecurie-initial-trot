"""Reconcile the reports of the existing coherence workflow before closing a cycle."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from uuid import uuid4


FILES = {
    "contributions": "coherence-partants.json",
    "sources": "coherence-sources.json",
    "listes_pmu": "coherence-listes-pmu.json",
    "precontrole_pmu": "coherence-precontrole-pmu.json",
}


def build(directory, started, write_outcome, retries):
    reports, errors = {}, []
    for engine, filename in FILES.items():
        try:
            doc = json.loads((directory / filename).read_text(encoding="utf-8"))
            if not isinstance(doc, dict):
                raise ValueError("Rapport illisible")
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
        "status": "failure" if not reports or write_outcome != "success" else "partial" if errors else "success",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("test-results"))
    parser.add_argument("--started-at", required=True)
    parser.add_argument("--publication", required=True)
    parser.add_argument("--retries", type=int, default=0)
    args = parser.parse_args()
    report = build(args.directory, args.started_at, args.publication, args.retries)
    args.directory.mkdir(parents=True, exist_ok=True)
    (args.directory / "coherence-cycle.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print("EI_COHERENCE_CYCLE " + json.dumps(report, ensure_ascii=False))
    return {"success": 0, "partial": 2, "failure": 1}[report["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
