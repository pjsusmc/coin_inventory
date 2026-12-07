"""The 12 Federal Reserve districts printed on Federal Reserve Notes."""
import re

DISTRICTS = [
    ("A", 1, "Boston"), ("B", 2, "New York"), ("C", 3, "Philadelphia"),
    ("D", 4, "Cleveland"), ("E", 5, "Richmond"), ("F", 6, "Atlanta"),
    ("G", 7, "Chicago"), ("H", 8, "St. Louis"), ("I", 9, "Minneapolis"),
    ("J", 10, "Kansas City"), ("K", 11, "Dallas"), ("L", 12, "San Francisco"),
]
# How a district is stored and shown, e.g. "B2 New York"
LABELS = [f"{letter}{num} {city}" for letter, num, city in DISTRICTS]


def canonical_district(value):
    """'B', 'b2', 'B-2', '2', 'New York', 'B2 New York' -> 'B2 New York'.
    Returns None if the text isn't a district."""
    v = str(value or "").strip()
    if not v:
        return ""
    low = v.lower().replace("saint", "st.").replace("st ", "st. ")
    for (letter, num, city), label in zip(DISTRICTS, LABELS):
        if low == label.lower() or low == city.lower() or city.lower() in low:
            return label
    m = re.fullmatch(r"([a-l])?\s*-?\s*(\d{1,2})?", low)
    if m and (m.group(1) or m.group(2)):
        letter, num = m.group(1), m.group(2)
        for (dl, dn, _), label in zip(DISTRICTS, LABELS):
            if letter and letter.upper() != dl:
                continue
            if num and int(num) != dn:
                continue
            return label
    return None


def migrate_existing(db):
    """One-time: banknotes whose 'mint mark' is really a district (e.g. 'B'
    or 'B2') get it moved into the new district field."""
    for r in db.execute("SELECT id, mint_mark FROM items WHERE category='banknote' "
                        "AND mint_mark != ''").fetchall():
        d = canonical_district(r["mint_mark"])
        if d:
            db.execute("UPDATE items SET district=?, mint_mark='' WHERE id=?",
                       (d, r["id"]))
