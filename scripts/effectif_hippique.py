"""Published roster dates and results kept in each horse's pre-acquisition history."""

import json
from functools import lru_cache
from pathlib import Path
import re

HISTORY = Path(__file__).resolve().parents[1] / "docs/chevaux/data/avant-arrivee.json"


@lru_cache(maxsize=1)
def prior_starts():
    history = json.loads(HISTORY.read_text(encoding="utf-8"))
    return {
        slug: max((row["date"] for row in rows if re.fullmatch(r"\d{4}-\d{2}-\d{2}", row.get("date", ""))),
                  default="")
        for slug, rows in history.items()
    }


def in_stable(slug, day, profile=None):
    profile = profile or {}
    return (day > prior_starts().get(slug, "")
            and day >= (profile.get("date_entree") or "")
            and day <= (profile.get("date_sortie") or "9999-12-31"))
