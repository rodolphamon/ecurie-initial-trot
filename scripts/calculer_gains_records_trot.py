#!/usr/bin/env python3
"""Cumul trot depuis un point de référence officiel, sans requête LeTROT.
Recalcul absolu depuis la référence: jamais d'addition au dernier cumul calculé.
"""
import argparse
import json
import re
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from course_identity import course_number, same_start, discipline
from hippodromes import venue_key
from synchroniser_gains_trot import record_tenths
from synchroniser_engagements_contributions import fetch_rows

ROOT = Path(__file__).resolve().parents[1]
EFFECTIF = ROOT / "docs/data/effectif-trot.json"
EDITORIAL = ROOT / "docs/chevaux/data/editorial.json"
PARIS = ZoneInfo("Europe/Paris")
CALCULATED = "EI - Cumul calcule sur allocations officielles"
HORSE_URL = re.compile(r"https://(?:www\.)?letrot\.com/(?:index\.php/)?stats/chevaux/[^/?#]+/[^/?#]+/courses/?$")
RACE_URL = re.compile(r"https://(?:(?:www\.)?letrot\.com/courses/|(?:www\.)?equidia\.fr/courses/|(?:offline|online)\.turfinfo\.api\.pmu\.fr/|(?:www\.)?ornecourses\.com/course\.php\?id=)[^\s]+$")
def stamp(s):
    try:
        dt = datetime.fromisoformat(str(s))
        return dt if dt.tzinfo else None
    except ValueError:
        return None

def amount(v):
    return type(v) is int and 0 <= v <= 20000000

def source(row):
    return next((row[k] for k in ("source_pmu", "source_officielle", "course_url", "source_url")
                 if isinstance(row.get(k), str) and RACE_URL.fullmatch(row[k])), None)

def race_key(row):
    d, venue, n = row.get("date"), venue_key(row.get("hippodrome")), course_number(row)
    if not isinstance(d, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) or not venue or not n:
        return None
    return (d, venue, n)

LIVE_RESULTS = "https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/public-race-results"

def rank_key(row):
    raw = str(row.get("rang", "")).strip().lower()
    m = re.fullmatch(r"(\d+)(?:er|re|e)?", raw)
    return str(int(m[1])) if m else raw

def merge_live_results(editorial, live):
    """Use already stored official results while GitHub archive catches up."""
    if not isinstance(live, dict) or not isinstance(live.get("performances"), dict):
        return
    performances = editorial.setdefault("performances", {})
    for slug, incoming in live["performances"].items():
        if not isinstance(incoming, list):
            continue
        rows = performances.setdefault(slug, [])
        if not isinstance(rows, list):
            continue
        for r in incoming:
            if (not isinstance(r, dict) or r.get("officiel") is not True
                or not source(r) or not race_key(r) or not amount(r.get("allocation_place"))
                or discipline(r.get("type") or r.get("discipline")) not in ("ATTELE","MONTE","TROT","PLAT","OBSTACLE","GALOP")):
                continue
            matches = [i for i, old in enumerate(rows) if isinstance(old, dict)
                       and race_key(old) == race_key(r) and same_start(old, r)]
            if len(matches) == 1:
                i = matches[0]
                old = rows[i]
                if old.get("officiel") is True and (rank_key(old) != rank_key(r)
                    or (amount(old.get("allocation_place")) and old["allocation_place"] != r["allocation_place"])):
                    rows.append(r)  # Existing reconciliation blocks contradictory arrivals.
                else:
                    rows[i] = {**old, **r} if old.get("officiel") is not True else {
                        **r, **{k: v for k, v in old.items() if v is not None},
                        "officiel": True, "allocation_place": r["allocation_place"]}
            elif not matches:
                rows.append(r)

def fetch_live_results():
    request = urllib.request.Request(LIVE_RESULTS, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise ValueError("Réponse trop volumineuse")
            return json.loads(raw)
    except (OSError, ValueError, UnicodeError) as exc:
        print(f"[GAINS] Résultats directs indisponibles ({type(exc).__name__}); archive conservée")
        return {}

def after(row, baseline, engagements):
    day = row.get("date", "")
    base_day = baseline.astimezone(PARIS).date().isoformat()
    if day != base_day:
        return day > base_day
    hours = {e.get("heure") for e in [row, *engagements] if e is row or same_start(e,row)}
    hours = {h for h in hours if isinstance(h,str) and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",h)}
    if len(hours) != 1:
        return None
    return datetime.fromisoformat(day+"T"+hours.pop()).replace(tzinfo=PARIS) > baseline

def base_for(info):
    if info.get("gains_source") == CALCULATED:
        b = info.get("gains_race_base")
    elif info.get("gains_source") == "LeTROT - Gains Totaux":
        b = {"gains":info.get("gains"),"at":info.get("gains_verified_at"),"url":info.get("gains_source_url")}
    else:
        return None
    if isinstance(b,dict) and amount(b.get("gains")) and stamp(b.get("at")) and HORSE_URL.fullmatch(str(b.get("url",""))):
        return b
    return None

def reconcile(effectif, editorial, manual_gains, manual_records, now):
    changes=[]
    for slug, info in effectif.get("horses",{}).items():
        if not isinstance(info,dict):
            continue
        rows=editorial.get("performances",{}).get(slug,[])
        events=editorial.get("engagements",{}).get(slug,[])
        if not isinstance(rows,list) or not isinstance(events,list):
            continue
        rows=[r for r in rows if isinstance(r,dict)]
        events=[r for r in events if isinstance(r,dict)]
        official=[r for r in rows if r.get("officiel") is True and source(r)
                  and race_key(r) and discipline(r.get("type") or r.get("discipline")) in ("ATTELE","MONTE","TROT")]
        # Record absolu: seulement une réduction kilométrique officielle d'un cheval classé.
        current=record_tenths(info.get("record"))
        mr=manual_records.get(slug,{})
        manual_time=record_tenths(mr.get("chrono"))
        if manual_time is not None and (current is None or manual_time<current):
            if stamp(mr.get("updated_at")) and mr.get("source_url"):
                info.update(record=mr["chrono"],record_verified_at=mr["updated_at"],record_source_url=mr["source_url"])
                current=manual_time
                changes.append((slug,"record manuel répliqué"))
        for r in official:
            t=record_tenths(r.get("reduction_km"))
            if t is None or not re.fullmatch(r"[1-9]\d*(?:er|re|e)?",str(r.get("rang","")),re.I):
                continue
            if current is None or t<current:
                info.update(record=f"{t//600}'{(t%600)//10:02}\"{t%10}",record_source_url=source(r),
                            record_verified_at=now.isoformat(),record_source="EI - Reduction kilometrique officielle")
                current=t
                changes.append((slug,"record"))
        b=base_for(info)
        mg=manual_gains.get(slug,{})
        mt=stamp(mg.get("updated_at"))
        # Un cumul absolu saisi depuis une fiche officielle peut servir de référence
        # si aucune course de ce cheval ne tombe le jour de cette référence.
        if (mt and mt<=now and amount(mg.get("gains")) and HORSE_URL.fullmatch(str(mg.get("source_url","")))
            and (b is None or mt>stamp(b["at"])) and (not amount(info.get("gains")) or mg["gains"]>=info["gains"])
            and not any(r.get("date")==mt.astimezone(PARIS).date().isoformat() for r in rows+events
                        if r.get("statut") not in ("forfait","elimine","non-partant"))):
            b={"gains":mg["gains"],"at":mg["updated_at"],"url":mg["source_url"]}
        if not b:
            continue
        baseline=stamp(b["at"])
        if baseline>now:
            continue
        selected={}
        blocked=False
        for r in rows:
            later=after(r,baseline,events)
            if later is False:
                continue
            if later is None or r not in official or not amount(r.get("allocation_place")):
                print(f"[GAINS] {slug}: arrivée/allocation ambiguë ou incomplète {r.get('date')}; cumul conservé")
                blocked=True
                break
            key=race_key(r)
            # Un cheval ne peut avoir qu'une arrivée de trot par jour. En cas de
            # divergence de course, rang ou allocation, ne pas choisir arbitrairement.
            prev=selected.get(key[0])
            if prev and (race_key(prev)!=key or prev.get("allocation_place")!=r.get("allocation_place")
                         or rank_key(prev)!=rank_key(r)):
                blocked=True
                break
            selected[key[0]]=r
        if blocked:
            continue
        # Ne pas franchir une course déclarée dont le résultat manque.
        for e in events:
            if e.get("statut") not in ("partant","declare","resultat","officiel") or e.get("reunion_annulee"):
                continue
            if after(e,baseline,events) is not False and selected and e.get("date","")<=max(selected):
                if not any(same_start(e,r) for r in selected.values()):
                    blocked=True
                    break
        if blocked:
            print(f"[GAINS] {slug}: départ non rapproché, cumul conservé")
            continue
        total=b["gains"]+sum(r["allocation_place"] for r in selected.values())
        if not amount(total) or (amount(info.get("gains")) and total<info["gains"]):
            continue
        if amount(mg.get("gains")) and mg["gains"]>total:
            print(f"[GAINS] {slug}: cumul manuel supérieur; rapprochement requis")
            continue
        if selected and (total!=info.get("gains") or info.get("gains_source")!=CALCULATED):
            latest=selected[max(selected)]
            info.update(gains=total,gains_source=CALCULATED,gains_source_url=source(latest),
                        gains_verified_at=now.isoformat(),gains_race_base=b)
            changes.append((slug,"gains",total))
        elif not selected and total!=info.get("gains"):
            info.update(gains=total,gains_source="LeTROT - Gains Totaux",gains_source_url=b["url"],gains_verified_at=b["at"])
            info.pop("gains_race_base",None)
            changes.append((slug,"cumul absolu répliqué",total))
    return changes

def tests():
    from copy import deepcopy
    now=datetime.fromisoformat("2026-12-13T16:00:00+01:00")
    url="https://www.letrot.com/stats/chevaux/memphis-belle/abc/courses"
    info={"gains":7665,"gains_source":"LeTROT - Gains Totaux","gains_verified_at":"2026-12-13T11:24:08+01:00","gains_source_url":url,"record":"1'16\"8"}
    r={"date":"2026-12-13","heure":"13:40","hippodrome":"Cherbourg","course":"R10C3","type":"Trot attelé","rang":"3","officiel":True,"allocation_place":1890,"reduction_km":"1′15″8","course_url":"https://www.equidia.fr/courses/2026-12-13/R10/C3"}
    ed={"performances":{"m":[r,r.copy()]}}
    data={"horses":{"m":deepcopy(info)}}
    assert reconcile(data,ed,{"m":{"gains":9555,"updated_at":"2026-12-13T14:50:05+01:00","source_url":url}}, {},now)
    assert data["horses"]["m"]["gains"]==9555 and data["horses"]["m"]["record"]=="1'15\"8"
    assert not reconcile(data,ed,{}, {},now)
    assert data["horses"]["m"]["gains"]==9555
    future=dict(r,date="2026-12-14",allocation_place=1000,reduction_km="1′16″0")
    assert reconcile(data,{"performances":{"m":[r,future]}},{},{},datetime.fromisoformat("2026-12-14T16:00:00+01:00"))
    assert data["horses"]["m"]["gains"]==10555 and data["horses"]["m"]["record"]=="1'15\"8"
    missing=dict(r,allocation_place=None)
    d={"horses":{"m":deepcopy(info)}}
    reconcile(d,{"performances":{"m":[missing]}},{},{},now)
    assert d["horses"]["m"]["gains"]==7665
    d={"horses":{"m":deepcopy(info)}}
    reconcile(d,ed,{"m":{"gains":10000}},{},now)
    assert d["horses"]["m"]["gains"]==7665
    # Résultat visible en direct avant son archivage GitHub, puis rejoué.
    d={"horses":{"m":deepcopy(info)}}
    direct={"performances":{"m":[r]}}
    archived={"performances":{"m":[]}}
    merge_live_results(archived,direct)
    assert reconcile(d,archived,{}, {},now)
    assert d["horses"]["m"]["gains"]==9555
    merge_live_results(archived,{"performances":{"m":[dict(r,rang="3e")]}})
    assert len(archived["performances"]["m"])==1
    assert not reconcile(d,archived,{}, {},now)
    conflicting={"performances":{"m":[dict(r,allocation_place=2000)]}}
    merge_live_results(conflicting,direct)
    d={"horses":{"m":deepcopy(info)}}
    assert not any(x[1]=="gains" for x in reconcile(d,conflicting,{}, {},now))
    assert d["horses"]["m"]["gains"]==7665
    print("[OK] Memphis Belle, doublon, deuxième course, chrono moins rapide, allocation absente, cumul manuel supérieur, résultat direct et conflit")

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--apply",action="store_true")
    args=p.parse_args()
    if args.self_test:
        tests()
        return
    effectif=json.loads(EFFECTIF.read_text(encoding="utf-8"))
    editorial=json.loads(EDITORIAL.read_text(encoding="utf-8"))
    # Si Supabase est inaccessible, ne pas écraser une correction manuelle inconnue.
    gains={r["cheval_slug"]:r for r in fetch_rows("ei_contributions_gains?select=cheval_slug,gains,source_url,updated_at")}
    records={r["cheval_slug"]:r for r in fetch_rows("ei_contributions_records?select=cheval_slug,chrono,source_url,updated_at")}
    merge_live_results(editorial, fetch_live_results())
    now=datetime.now(PARIS)
    changes=reconcile(effectif,editorial,gains,records,now)
    for change in changes:
        print("[METRIQUES]",change)
    if changes and args.apply:
        effectif["updated_at"]=now.date().isoformat()
        EFFECTIF.write_text(json.dumps(effectif,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")

if __name__=="__main__":
    main()
