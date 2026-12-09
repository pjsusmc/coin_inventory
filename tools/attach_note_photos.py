"""Attach photos of your banknotes (cropped from the album photos) to the
matching notes in the inventory, matched by serial number.

    Preview only (changes nothing):
        .venv\\Scripts\\python.exe tools\\attach_note_photos.py
    Attach the photos:
        .venv\\Scripts\\python.exe tools\\attach_note_photos.py --apply

A different zip:  ... attach_note_photos.py --zip tools\\note_photos_2.zip [--apply]

Close the Coin Inventory server window first, and import bills-to-import.csv
before running this (the notes must exist). The photos come from
tools\\note_photos.zip; each file is named after the note's serial number
(a star is written _star, e.g. B00149285_star.jpg).

A note that already has a photo is skipped, so running it twice is safe.
Delete tools\\note_photos.zip afterwards if you like (it's not sent to GitHub).
"""
import argparse
import io
import socket
import sqlite3
import sys
import uuid
import zipfile
from datetime import datetime
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT))

from app import config  # noqa: E402

ZIP = Path(__file__).resolve().parent / "note_photos.zip"
THUMBS = config.PHOTO_DIR / "thumbs"


def server_running():
    s = socket.socket()
    s.settimeout(0.5)
    try:
        return s.connect_ex(("127.0.0.1", config.PORT)) == 0
    finally:
        s.close()


def save_photo(data):
    from PIL import Image, ImageOps
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    name = f"{uuid.uuid4().hex}.jpg"
    big = img.copy()
    big.thumbnail((config.PHOTO_MAX_PX, config.PHOTO_MAX_PX))
    big.save(config.PHOTO_DIR / name, "JPEG", quality=88)
    THUMBS.mkdir(parents=True, exist_ok=True)
    img.thumbnail((config.THUMB_MAX_PX, config.THUMB_MAX_PX))
    img.save(THUMBS / name, "JPEG", quality=80)
    return name


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="attach the photos (default: preview only)")
    ap.add_argument("--zip", default=str(ZIP), help="zip of photos (default: tools\\note_photos.zip)")
    args = ap.parse_args()
    zip_path = Path(args.zip)
    if not zip_path.is_absolute() and not zip_path.exists():
        zip_path = Path(__file__).resolve().parent / zip_path.name

    if not zip_path.exists():
        sys.exit(f"Can't find {zip_path}")
    if not config.DB_PATH.exists():
        sys.exit(f"No database at {config.DB_PATH}")
    if args.apply and server_running():
        sys.exit("The Coin Inventory server is running. Close its window, then run this again.")

    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    z = zipfile.ZipFile(zip_path)
    files = sorted(n for n in z.namelist() if n.lower().endswith(".jpg"))

    plan, missing, has_photo = [], [], []
    for f in files:
        serial = Path(f).stem.replace("_star", "*")
        rows = conn.execute("SELECT id, title FROM items WHERE category='banknote' AND serial_number=?",
                            (serial,)).fetchall()
        if not rows:
            missing.append(serial)
            continue
        item = rows[0]
        if conn.execute("SELECT 1 FROM photos WHERE item_id=?", (item["id"],)).fetchone():
            has_photo.append(serial)
            continue
        plan.append((f, serial, item))

    print(f"Database: {config.DB_PATH}")
    print(f"{len(files)} photos in the zip: {len(plan)} to attach, "
          f"{len(has_photo)} notes already have a photo, {len(missing)} notes not found.")
    for _, serial, item in plan:
        print(f"  #{item['id']}  {serial}  {item['title']}")
    if missing:
        print("\nNot in the inventory (import bills-to-import.csv first?):\n  " + ", ".join(missing))

    if not args.apply:
        print("\nPreview only. Nothing was changed. Run again with --apply to attach the photos.")
        return
    if not plan:
        print("Nothing to do.")
        return

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    backup = config.BACKUP_DIR / f"coins-before-photos-{stamp}.db"
    dst = sqlite3.connect(backup)
    conn.backup(dst)
    dst.close()
    print(f"\nBackup saved: {backup}")

    with conn:
        for f, serial, item in plan:
            name = save_photo(z.read(f))
            conn.execute("INSERT INTO photos(item_id, filename, label, sort_order) VALUES (?,?,?,0)",
                         (item["id"], name, "Front"))
            conn.execute("UPDATE items SET updated_at=datetime('now') WHERE id=?", (item["id"],))
    conn.close()
    print(f"Done: attached {len(plan)} photos. Start the app again with start.bat.")


if __name__ == "__main__":
    main()
