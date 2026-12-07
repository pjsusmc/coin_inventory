"""One-time clean-up of the coin inventory (December 2026).

    Preview only (changes nothing):
        .venv\\Scripts\\python.exe tools\\cleanup_2026_12.py
    Make the changes:
        .venv\\Scripts\\python.exe tools\\cleanup_2026_12.py --apply

Close the Coin Inventory server window first. With --apply the script copies
coins.db to backups\\coins-before-cleanup-<date-time>.db before writing.

What it changes (only where the current value matches what's expected):
  1. Weights of .999 silver proof dimes/quarters/halves (they held the silver
     content in troy oz instead of the coin weight), and 26.73 g silver dollars.
  2. Weight of the 2025-W Marine Corps $5 gold coin (8.359 g).
  3. 2025 American Women quarter honorees: "Law" -> "Low", the two
     "Laura Gardin Fraser" entries, and the five quarters in the 2025 Silver
     Proof Set that had no honoree.
  4. Denominations: 1 Penny -> 1 Cent, 1 Nickel -> 5 Cents, 1 Dime -> 10 Cents,
     1 Quarter -> 25 Cents, 1 Half Dollar -> 50 Cents; sets -> blank.
  5. Series names: Silver Eagles -> American Eagle, Morgan, Peace, commemorative
     and 2026 programs as the series with the design moved to Variety.
  6. Composition text rebuilt from the metal-content rows; the stray metal row
     on the 2025 Silver Proof Set removed.
  7. Names (titles) the app built automatically are rebuilt to match.
"""
import argparse
import socket
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))

from app import config, metals  # noqa: E402
from app.server import auto_title  # noqa: E402

DENOMINATIONS = {"1 Penny": "1 Cent", "1 Nickel": "5 Cents", "1 Dime": "10 Cents",
                 "1 Quarter": "25 Cents", "1 Half Dollar": "50 Cents"}

# .999 silver proof coins: wrong weight (silver content as grams) -> real weight.
SILVER_PROOF_WEIGHTS = [(2.457175, 2.537), (6.189592, 6.343), (6.19, 6.343),
                        (12.410287, 12.685), (26.717887, 26.73)]

AWQ_2025 = ["Ida B. Wells", "Juliette Gordon Low", "Dr. Vera Rubin",
            "Stacey Park Milbern", "Althea Gibson"]

# Series renames that are just a different name for the same thing.
SERIES_RENAME = {"Morgan Dollar": "Morgan", "Peace Dollar": "Peace",
                 "Marine Corps Dollar": "Marine Corps 230th Anniversary",
                 "United States Marine Corps 250th Anniversary": "Marine Corps 250th Anniversary"}

# Series that are really a design within a program: series -> (program, keep design in Variety?)
DESIGN_TO_PROGRAM = {
    # 2025 Marine Corps 250th Anniversary commemoratives
    "Marine Corps Color Guard": ("Marine Corps 250th Anniversary", True),
    "Flag Raising at Iwo Jima": ("Marine Corps 250th Anniversary", True),
    "Modern and Continental Marine": ("Marine Corps 250th Anniversary", True),
    # 2026 semiquincentennial coins
    "Pilgrims": ("Semiquincentennial", True),
    "George Washington": ("Semiquincentennial", True),
    "Thomas Jefferson": ("Semiquincentennial", True),
    "James Madison": ("Semiquincentennial", True),
    "Abraham Lincoln": ("Semiquincentennial", True),
}
YEAR_ONLY_RENAMES = {   # (year, series) -> new series  (2026 dime and half)
    ("2026", "Liberty"): "Emerging Liberty",
    ("2026", "Statue of Liberty"): "Enduring Liberty",
}


def close(a, b, tol=0.0005):
    return a is not None and abs(float(a) - b) < tol


def looks_auto(item):
    """True for names the app built (they start with the year and end with
    the country), so we can rebuild them; names you typed are left alone."""
    t, y, c = item["title"] or "", item["year"] or "", item["country"] or ""
    return bool(y and c and t.startswith(y) and t.endswith(c))


def proposals(items):
    by_id = {i["id"]: i for i in items}
    changes = {}          # id -> {field: new}
    notes = []

    def set_(item, field, value, why):
        if item.get(field) == value:
            return
        changes.setdefault(item["id"], {})[field] = (value, why)

    for it in items:
        rows = metals.parse_metals(it["metals"]) if it["metals"] else []
        resolved = metals.resolve(rows) if rows else []
        silver999 = len(resolved) == 1 and resolved[0]["metal"] == "Silver" and close(resolved[0]["pct"], 99.9, 0.01)

        # 1. silver proof weights
        if silver999 and it["category"] == "coin" and it["strike"] == "Proof":
            for wrong, right in SILVER_PROOF_WEIGHTS:
                if close(it["weight_g"], wrong):
                    set_(it, "weight_g", right, "coin weight, not silver content")

        # 2. Marine Corps $5 gold
        if (it["year"] == "2025" and it["denomination"] == "5 Dollars" and close(it["weight_g"], 7.558145)
                and resolved and resolved[0]["metal"] == "Gold"):
            set_(it, "weight_g", 8.359, "US Mint weight 8.359 g")

        # 4. denominations
        if it["category"] == "set" and it["denomination"]:
            set_(it, "denomination", "", "sets: the pieces carry the denomination")
        elif it["denomination"] in DENOMINATIONS and it["category"] != "banknote":
            set_(it, "denomination", DENOMINATIONS[it["denomination"]], "standard denomination")

        # 5. series
        series = it["series"] or ""
        if series == "Walking Liberty" and close(it["weight_g"], 31.103477, 0.01) and silver999:
            set_(it, "series", "American Eagle", "same coin as your other Silver Eagles")
        elif series in SERIES_RENAME:
            set_(it, "series", SERIES_RENAME[series], "consistent series name")
        elif series in DESIGN_TO_PROGRAM and it["year"] in ("2025", "2026"):
            program, keep = DESIGN_TO_PROGRAM[series]
            set_(it, "series", program, "program as series")
            if keep and not it["variety"]:
                set_(it, "variety", series, "design moved to Variety")
        elif (it["year"], series) in YEAR_ONLY_RENAMES:
            set_(it, "series", YEAR_ONLY_RENAMES[(it["year"], series)], "US Mint name")

        # 3. American Women quarter honorees
        if it["variety"] == "Juliette Gordon Law":
            set_(it, "variety", "Juliette Gordon Low", "spelling")

        # 6. composition text / stray metal row
        if it["category"] == "set" and it["metals"] and not it["weight_g"]:
            set_(it, "metals", "", "a set doesn't need its own metal row")
            set_(it, "composition", "", "a set doesn't need its own metal row")
            set_(it, "fineness", None, "a set doesn't need its own metal row")
        elif rows and it["category"] != "banknote":
            text = metals.composition_text(rows)
            if it["composition"] != text:
                set_(it, "composition", text, "rebuilt from metal content")

    # 3b. 2025 American Women quarters inside 2025 sets: fill in / fix honorees
    sets_2025 = [i for i in items if i["category"] == "set" and i["year"] == "2025"]
    for s in sets_2025:
        quarters = [i for i in items if i["set_id"] == s["id"] and i["year"] == "2025"
                    and i["denomination"] in ("1 Quarter", "25 Cents")]
        if len(quarters) != 5:
            continue
        current = [changes.get(q["id"], {}).get("variety", (q["variety"],))[0] or "" for q in quarters]
        have = [v for v in current if v in AWQ_2025]
        missing = [h for h in AWQ_2025 if h not in have]
        for q, v in zip(quarters, current):
            if v in AWQ_2025 or not missing:
                continue
            if v in ("", "Laura Gardin Fraser"):
                why = ("Laura Gardin Fraser designed the obverse, not an honoree"
                       if v else "honoree was blank")
                set_(q, "variety", missing.pop(0), why)
        if any(v == "Laura Gardin Fraser" for v in current):
            notes.append(f"Set #{s['id']}: the two 'Laura Gardin Fraser' quarters were given the two "
                         "missing honorees in order. If they're the other way round, swap them in the app.")

    # 7. names: rebuild the ones the app built
    for iid, ch in list(changes.items()):
        it = by_id[iid]
        if not looks_auto(it):
            continue
        new = {**it, **{k: v for k, (v, _) in ch.items()}, "title": ""}
        title = auto_title(new)
        if title != it["title"]:
            ch["title"] = (title, "name rebuilt from the new values")
    return changes, notes


def server_running():
    s = socket.socket()
    s.settimeout(0.5)
    try:
        return s.connect_ex(("127.0.0.1", config.PORT)) == 0
    finally:
        s.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="write the changes (default: preview only)")
    args = ap.parse_args()

    if not config.DB_PATH.exists():
        sys.exit(f"No database at {config.DB_PATH}")
    if args.apply and server_running():
        sys.exit("The Coin Inventory server is running. Close its window, then run this again.")

    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    items = [dict(r) for r in conn.execute("SELECT * FROM items ORDER BY id")]
    changes, notes = proposals(items)
    by_id = {i["id"]: i for i in items}

    print(f"Database: {config.DB_PATH}")
    print(f"{len(changes)} of {len(items)} items would change.\n")
    for iid in sorted(changes):
        it = by_id[iid]
        print(f"#{iid}  {it['title']}")
        for field, (new, why) in changes[iid].items():
            old = it.get(field)
            print(f"    {field}: {old!r} -> {new!r}   ({why})")
    for n in notes:
        print("\nNote:", n)

    if not args.apply:
        print("\nPreview only. Nothing was changed. Run again with --apply to make these changes.")
        return

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    backup = config.BACKUP_DIR / f"coins-before-cleanup-{stamp}.db"
    dst = sqlite3.connect(backup)
    conn.backup(dst)
    dst.close()
    print(f"\nBackup saved: {backup}")

    with conn:
        for iid, ch in changes.items():
            sets = ", ".join(f"{f}=?" for f in ch)
            conn.execute(f"UPDATE items SET {sets}, updated_at=datetime('now') WHERE id=?",
                         [v for v, _ in ch.values()] + [iid])
        # keep fineness in step with the main metal
        for r in conn.execute("SELECT id, metals FROM items WHERE metals != ''").fetchall():
            rows = metals.resolve(metals.parse_metals(r["metals"]))
            main = metals.main_metal(rows)
            if main:
                fine = next(x["pct"] for x in rows if x["metal"] == main) / 100
                conn.execute("UPDATE items SET fineness=? WHERE id=?", (round(fine, 6), r["id"]))
    conn.close()
    print(f"Done: {len(changes)} items updated. Start the app again with start.bat.")


if __name__ == "__main__":
    main()
