#!/usr/bin/env python3
"""Rapprochement conservateur des gains galop (plat et obstacle).
Les cumuls France Galop saisis et les gains PMU ne sont pas interchangeables.
Aucune prime estimée, aucun ajout au dernier cumul calculé.
"""
import argparse
import json
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from calculer_gains_records_trot import (
    ROOT, EDITORIAL, PARIS, amount, stamp, source, race_key, rank_key,
    merge_live_results, fetch_live_results, fetch_rows, discipline, same_start,
)

EFFECTIF = ROOT / "docs/data/effectif-galop.json"
FG_HORSE = re.compile(r"https://pro\.france-galop\.com/EspacePro/Cheval/FicheCheval\?numSIRE=\d+$", re.I)
FG_RACE = re.compile(r"https://(?:www\.)?france-galop\.com/fr/course/detail/[^\s]+$")
SCOPES = {"allocations", "allocations_et_primes"}
CALCULATED = "EI - Cumul galop sur montants officiels"

def dated(value):
    dt = stamp(value)
    if dt:
        return dt.astimezone(PARIS).date().isoformat()
    return value if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) else None

def base_for(h, manual, duplicated):
    if h.get("gains_source") == CALCULATED:
        b = h.get("gains_race_base")
    else:
        b = {"gains": h.get("gains"), "at": h.get("gains_verified_at"),
             "url": h.get("gains_source_url"), "scope": h.get("gains_scope")}
    m = manual or {}
    url = m.get("source_url") or ""
    if (FG_HORSE.fullmatch(url) and amount(m.get("gains")) and stamp(m.get("updated_at"))
        and dated(m["updated_at"]) >= (dated((b or {}).get("at")) or "")
        and (not b or not amount(b.get("gains")) or m["gains"] >= b["gains"])
        and (not b or h.get("gains_source") != CALCULATED
             or stamp(m["updated_at"]) > (stamp(h.get("gains_verified_at")) or stamp(m["updated_at"])))):
        # Une contribution ne contient actuellement pas la ventilation des primes.
        b = {"gains": m["gains"], "at": m["updated_at"], "url": url, "scope": None}
    if not isinstance(b, dict) or not amount(b.get("gains")) or not dated(b.get("at")):
        return None
    if not FG_HORSE.fullmatch(str(b.get("url") or "")) or b["url"] in duplicated:
        # Ne pas transformer un cumul tiers ou un lien cheval ambigu en référence France Galop.
        return None
    return b

def verified_prime(row):
    # Le montant doit être explicitement attesté par une source France Galop.
    if (amount(row.get("prime_proprietaire")) and row.get("prime_proprietaire_verifiee") is True
        and FG_RACE.fullmatch(str(row.get("prime_proprietaire_source_url") or ""))):
        return row["prime_proprietaire"]
    # Un barème publié n'est pas une prime effectivement versée. Utiliser uniquement
    # un montant individualisé selon la place et l'éligibilité confirmée par le gérant.
    if (row.get("prime_proprietaire_bareme") is True
        and row.get("prime_eligibilite_confirmee") is True
        and amount(row.get("prime_proprietaire"))
        and FG_RACE.fullmatch(str(row.get("prime_proprietaire_source_url") or ""))):
        return row["prime_proprietaire"]
    return None

def reconcile(data, editorial, manual, now):
    changes, pending = [], []
    repeated = Counter(r.get("source_url") for r in manual.values() if r.get("source_url"))
    duplicated = {u for u,n in repeated.items() if n > 1}
    for h in data.get("horses", []):
        slug = h.get("id")
        if not slug or h.get("active") is False:
            continue
        rows = [r for r in editorial.get("performances", {}).get(slug, []) if isinstance(r, dict)]
        events = [r for r in editorial.get("engagements", {}).get(slug, []) if isinstance(r, dict)]
        b = base_for(h, manual.get(slug), duplicated)
        if not b:
            if any(r.get("officiel") is True and r.get("date","") >= "2027-01-01" for r in rows):
                pending.append((slug, "référence France Galop non validée"))
            continue
        day = dated(b["at"])
        if day > now.astimezone(PARIS).date().isoformat():
            continue
        candidates = [r for r in rows if r.get("date", "") >= day]
        later = [r for r in candidates if r.get("date", "") > day]
        if not later:
            continue
        if any(r.get("date") == day and r.get("allocation_place") != 0 for r in candidates):
            pending.append((slug, "course le jour du cumul de référence : inclusion indéterminée"))
            continue
        selected = {}
        issue = None
        for r in later:
            key = race_key(r)
            link = source(r) or (r.get("source_officielle") if FG_RACE.fullmatch(str(r.get("source_officielle") or "")) else None)
            a = r.get("allocation_place")
            if (r.get("officiel") is not True or not key or not link or not amount(a)
                or discipline(r.get("type") or r.get("discipline")) not in ("PLAT","OBSTACLE","GALOP")):
                issue = "résultat ou allocation non confirmé"; break
            scope = b.get("scope")
            p = 0 if a == 0 else verified_prime(r)
            if a and scope != "allocations" and p is None:
                issue = "prime propriétaire non vérifiée"; break
            if a and scope not in SCOPES and p != 0:
                issue = "périmètre du cumul de référence non confirmé"; break
            delta = a + (p or 0) if scope == "allocations_et_primes" else a
            old = selected.get(key[0])
            if old and (race_key(old[0]) != key or rank_key(old[0]) != rank_key(r)
                        or old[0].get("allocation_place") != a or old[1] != delta):
                issue = "résultats contradictoires"; break
            selected[key[0]] = (r, delta, link)
        if not issue and selected:
            for e in events:
                if (day < e.get("date","") <= max(selected) and e.get("statut") in ("partant","declare","resultat","officiel")
                    and not e.get("reunion_annulee") and not any(same_start(e, x[0]) for x in selected.values())):
                    issue = "départ sans résultat rapproché"; break
        if issue:
            pending.append((slug, issue)); continue
        if not selected:
            continue
        total = b["gains"] + sum(x[1] for x in selected.values())
        current = max(v for v in [b["gains"],h.get("gains"),manual.get(slug,{}).get("gains")] if amount(v))
        if not amount(total) or total < current:
            pending.append((slug, "cumul supérieur déjà enregistré")); continue
        if total > current:
            h.update(gains=total,gains_source=CALCULATED,gains_race_base=b,
                     gains_verified_at=now.isoformat(),gains_source_url=selected[max(selected)][2])
            changes.append((slug,total))
    return changes,pending

def tests():
    from copy import deepcopy
    now=datetime.fromisoformat("2027-01-03T16:00:00+01:00")
    fg="https://pro.france-galop.com/EspacePro/Cheval/FicheCheval?numSIRE=12345678"
    base={"id":"x","gains":10000,"gains_verified_at":"2027-01-01","gains_source_url":fg,
          "gains_scope":"allocations_et_primes"}
    r={"date":"2027-01-02","hippodrome":"Deauville","course":"R1C4","type":"Plat","rang":"5e",
       "officiel":True,"allocation_place":1000,"course_url":"https://www.equidia.fr/courses/2027-01-02/R1/C4",
       "prime_proprietaire":300,"prime_proprietaire_verifiee":True,
       "prime_proprietaire_source_url":"https://www.france-galop.com/fr/course/detail/2027/P/test"}
    ed={"performances":{"x":[r,r.copy()]}}
    d={"horses":[deepcopy(base)]}
    assert reconcile(d,ed,{},now)[0]==[("x",11300)]
    assert not reconcile(d,ed,{},now)[0]
    for row in [dict(r,prime_proprietaire_verifiee=False),dict(r,allocation_place=None)]:
        d={"horses":[deepcopy(base)]}
        assert not reconcile(d,{"performances":{"x":[row]}},{},now)[0] and d["horses"][0]["gains"]==10000
    d={"horses":[dict(base,gains_scope="allocations")]}
    assert reconcile(d,ed,{},now)[0]==[("x",11000)]
    d={"horses":[dict(base,gains_scope=None)]}
    assert not reconcile(d,ed,{},now)[0] and d["horses"][0]["gains"]==10000
    assert base_for({"id":"x","gains":None}, {"gains":10000,"source_url":fg,"updated_at":"2027-01-01T10:00:00+01:00"},set())["gains"]==10000
    d={"horses":[deepcopy(base)]}
    tariff=dict(r,prime_proprietaire_verifiee=False,prime_proprietaire_bareme=True,
                prime_eligibilite_confirmee=True)
    assert reconcile(d,{"performances":{"x":[tariff]}},{},now)[0]==[("x",11300)]
    d={"horses":[deepcopy(base)]}
    assert not reconcile(d,{"performances":{"x":[dict(tariff,prime_eligibilite_confirmee=False)]}},{},now)[0]
    print("[OK] Galop : primes séparées, périmètre, données manquantes, cumul absolu et doublons")

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--apply",action="store_true")
    args=p.parse_args()
    if args.self_test:
        tests(); return
    data=json.loads(EFFECTIF.read_text(encoding="utf-8"))
    ed=json.loads(EDITORIAL.read_text(encoding="utf-8"))
    manual={r["cheval_slug"]:r for r in fetch_rows("ei_contributions_gains?select=cheval_slug,gains,source_url,updated_at")}
    merge_live_results(ed,fetch_live_results())
    now=datetime.now(PARIS)
    changes,pending=reconcile(data,ed,manual,now)
    for slug,reason in pending:
        print(f"::warning title=Gains galop à rapprocher::{slug}: {reason}")
    for change in changes:
        print("[GAINS GALOP]",change)
    if changes and args.apply:
        data["updated_at"]=now.date().isoformat()
        EFFECTIF.write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(f"[GAINS GALOP] {len(changes)} actualisation(s), {len(pending)} rapprochement(s) requis.")

if __name__=="__main__":
    main()
