"""Référentiel hippodromes commun à GitHub et Supabase. Alias explicites uniquement."""
import json
import re
import unicodedata
from pathlib import Path

GROUPS = json.loads((Path(__file__).resolve().parents[1] / "supabase/functions/_shared/hippodromes.json").read_text(encoding="utf-8"))

def normalize_venue(value):
    text = unicodedata.normalize("NFD", str(value or "").upper())
    return re.sub(r"[^A-Z0-9]+", " ", "".join(c for c in text if not unicodedata.combining(c))).strip()

ALIASES = {normalize_venue(a).replace(" ", ""): g for g in GROUPS for a in [g["label"], *g["aliases"]]}

def venue_key(value):
    name = normalize_venue(value)
    return ALIASES.get(name.replace(" ", ""), {}).get("label", name)
