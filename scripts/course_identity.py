"""Identité d'une course et références dans un programme fournisseur."""
import re

from hippodromes import normalize_venue as normalize, venue_key


def number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str) and re.fullmatch(r"\s*\d{1,3}\s*", value):
        return int(value) or None
    return None


def course_number(event):
    code = re.fullmatch(r"(?:R\d+)?C(\d+)", str(event.get("course") or "").strip(), re.I)
    return (number(code[1]) if code else None) or number(event.get("numero_course"))


def title(value):
    name = normalize(value)
    group = re.search(r" (?:GR|GROUPE) ([A-Z])$", name)
    return (name[:group.start()], group[1]) if group else (name, "")


def discipline(value):
    name = normalize(value).removeprefix("TROT ").removeprefix("GALOP ")
    if name in ("HAIE", "HAIES", "STEEPLE CHASE", "STEEPLECHASE", "STEEPLE", "CROSS", "CROSS COUNTRY"):
        return "OBSTACLE"
    return name if name in ("ATTELE", "MONTE", "PLAT", "OBSTACLE", "TROT", "GALOP") else ""


def compatible_discipline(left, right):
    a = discipline(left.get("type") or left.get("discipline"))
    b = discipline(right.get("type") or right.get("discipline"))
    return (not a or not b or a == b or
            {a, b} in ({"TROT", "ATTELE"}, {"TROT", "MONTE"}, {"GALOP", "PLAT"}, {"GALOP", "OBSTACLE"}))


def same_race(left, right):
    """Compare une course connue pour le même cheval, quel que soit le numéro de réunion."""
    if (not left.get("date") or left["date"] != right.get("date")
            or not venue_key(left.get("hippodrome"))
            or venue_key(left.get("hippodrome")) != venue_key(right.get("hippodrome"))
            or not compatible_discipline(left, right)):
        return False
    a, b = course_number(left), course_number(right)
    if a and b and a != b:
        return False
    same_id = False
    for field in ("id_course_pmu", "id_course_letrot", "id_course_france_galop", "id_course_geny"):
        first, second = left.get(field), right.get(field)
        if first and second:
            if str(first) != str(second):
                return False
            same_id = True
    first, first_group = title(left.get("prix"))
    second, second_group = title(right.get("prix"))
    if first and second:
        # Prix commercial suivi du nom officiel entre parenthèses (PMU).
        # Un identifiant fournisseur identique est également une preuve forte.
        alias_left = re.search(r"\(([^()]+)\)\s*$", str(left.get("prix") or ""))
        alias_right = re.search(r"\(([^()]+)\)\s*$", str(right.get("prix") or ""))
        alias_match = not first_group and not second_group and (
            (alias_left and normalize(alias_left[1]) == second)
            or (alias_right and normalize(alias_right[1]) == first)
        )
        if first_group and second_group and first_group != second_group:
            return False
        if same_id:
            return True
        if first != second and not alias_match:
            return False
        # Un prix dédoublé sans numéro comparable reste ambigu.
        return first_group == second_group or bool(a and b) or same_id
    return bool(a and b) or same_id


def same_start(left, right):
    a, b = number(left.get("numero")), number(right.get("numero"))
    if a and b and a != b:
        return False
    if same_race(left, right):
        return True
    # Pour le même cheval, un code complet et le même tapis permettent de
    # rapprocher deux prix commerciaux, en l'absence de référence contradictoire.
    code = str(left.get("course") or "").strip().upper()
    _, first_group = title(left.get("prix"))
    _, second_group = title(right.get("prix"))
    return bool(
        a and b and re.fullmatch(r"R\d+C\d+", code)
        and code == str(right.get("course") or "").strip().upper()
        and discipline(left.get("type") or left.get("discipline"))
        and discipline(right.get("type") or right.get("discipline"))
        and not (first_group and second_group and first_group != second_group)
        and same_race({**left, "prix": None}, {**right, "prix": None})
    )


if __name__ == "__main__":
    old = {"date": "2026-12-16", "hippodrome": "Pornichet", "prix": "Prix du Bois Joli", "type": "Plat"}
    new = {**old, "prix": "Prix La P'tite Casquette La Turballe (Prix du Bois Joli)", "course": "R4C5"}
    assert same_race(old, new) and same_race(new, old)
    assert not same_race({**old, "course": "R4C4"}, new)
    assert not same_race({**old, "prix": "Prix différent"}, new)
    assert not same_race({**old, "date": "2026-12-17"}, new)
    assert not same_race({**old, "id_course_pmu": "different"}, {**new, "id_course_pmu": "official"})
    assert not same_race({**old, "prix": "Prix X (Gr A)", "id_course_pmu": "id"}, {**new, "prix": "Prix X (Gr B)", "id_course_pmu": "id"})
    assert same_race({**old, "prix": "Prix X", "id_course_pmu": "id"}, {**new, "prix": "Prix Y", "id_course_pmu": "id"})
    assert not same_race({**old, "hippodrome": "Deauville", "id_course_pmu": "id"}, {**new, "id_course_pmu": "id"})
    print("[OK] Alias commercial, date, course et identifiants contradictoires")
