"""Fix series and signatures on 9 star notes, checked against photos of the
notes (December 8, 2026).

    Preview only (changes nothing):
        .venv\\Scripts\\python.exe tools\\fix_notes_2026_12_08.py
    Make the changes:
        .venv\\Scripts\\python.exe tools\\fix_notes_2026_12_08.py --apply

Close the Coin Inventory server window first. With --apply the database is
copied to backups\\ first. A change is only made if the field still holds the
value seen in your export, so anything you've edited since is left alone.
Names the app built automatically are rebuilt (they now include "Star Note").
"""
import argparse
import socket
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))

from app import config  # noqa: E402
from app.server import auto_title  # noqa: E402

SNOW_CABRAL = "John W. Snow/Anna Escobedo Cabral"
GEITHNER_RIOS = "Timothy F. Geithner/Rosa Rios"
PAULSON_CABRAL = "Henry M. Paulson Jr./Anna Escobedo Cabral"
MNUCHIN_CARRANZA = "Steven T. Mnuchin/Jovita Carranza"
SNOW_MARIN = "John W. Snow/Rosario Marin"

# serial -> {field: (value in your export, correct value)}
FIXES = {
    "B09872404*": {"year": ("2003", "2003A"), "signatures": (SNOW_MARIN, SNOW_CABRAL)},
    "E00236732*": {"year": ("2003", "2003A"), "signatures": (SNOW_MARIN, SNOW_CABRAL)},
    "J02104720*": {"year": ("2003", "2003A"), "signatures": (SNOW_MARIN, SNOW_CABRAL)},
    "F16221466*": {"year": ("2003", "2003A"), "signatures": (SNOW_MARIN, SNOW_CABRAL)},
    "D01177675*": {"signatures": (SNOW_MARIN, GEITHNER_RIOS)},
    "G03967122*": {"signatures": (SNOW_MARIN, PAULSON_CABRAL)},
    "D00825070*": {"signatures": ("Timothy F. Geithner/Rosario Marin", GEITHNER_RIOS)},
    "G03668525*": {"signatures": ("Timothy F. Geithner/Rosie Rios", GEITHNER_RIOS)},
    "L10315450*": {"signatures": ("Mnuchin/Carranza", MNUCHIN_CARRANZA)},
}
# Also rebuild the app-built names of these notes you entered by hand, so they
# match the imported ones ("… Star Note 1 Dollar …").
RETITLE = ["B04722298*", "L03719947*", "B10104223*", "J01500672*", "A01130659*",
           "G05754787*", "K23053267*", "F00096665*", "K19461890*"] + list(FIXES)


def looks_auto(item):
    t, y, c = item["title"] or "", item["year"] or "", item["country"] or ""
    return bool(y and c and t.startswith(y[:4]) and t.endswith(c))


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
    if args.apply and server_running():
        sys.exit("The Coin Inventory server is running. Close its window, then run this again.")

    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    plan, skipped = {}, []
    for serial in dict.fromkeys(RETITLE):
        row = conn.execute("SELECT * FROM items WHERE category='banknote' AND serial_number=?", (serial,)).fetchone()
        if not row:
            skipped.append(f"{serial}: not found")
            continue
        item = dict(row)
        ch = {}
        for field, (was, new) in FIXES.get(serial, {}).items():
            if item[field] == new:
                continue
            if item[field] != was:
                skipped.append(f"{serial}: {field} is now {item[field]!r}, left alone")
                continue
            ch[field] = new
        if looks_auto(item):
            title = auto_title({**item, **ch, "title": ""})
            if title != item["title"]:
                ch["title"] = title
        if ch:
            plan[item["id"]] = (serial, item, ch)

    print(f"Database: {config.DB_PATH}\n{len(plan)} notes would change.\n")
    for iid, (serial, item, ch) in plan.items():
        print(f"#{iid}  {serial}")
        for f, v in ch.items():
            print(f"    {f}: {item[f]!r} -> {v!r}")
    for s in skipped:
        print("Skipped:", s)
    if not args.apply:
        print("\nPreview only. Nothing was changed. Run again with --apply to make these changes.")
        return

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    backup = config.BACKUP_DIR / f"coins-before-note-fixes-{stamp}.db"
    dst = sqlite3.connect(backup)
    conn.backup(dst)
    dst.close()
    print(f"\nBackup saved: {backup}")
    with conn:
        for iid, (_, _, ch) in plan.items():
            sets = ", ".join(f"{f}=?" for f in ch)
            conn.execute(f"UPDATE items SET {sets}, updated_at=datetime('now') WHERE id=?", [*ch.values(), iid])
    conn.close()
    print(f"Done: {len(plan)} notes updated.")


if __name__ == "__main__":
    main()
