"""Coin Inventory web server: JSON API + the web app in ./static."""
import csv
import io
import shutil
import sqlite3
import uuid
import zipfile
from datetime import date, datetime
from functools import wraps
from pathlib import Path

from flask import (Flask, Response, abort, jsonify, request, send_file,
                   send_from_directory)

from . import config
from .db import ITEM_FIELDS, NUMERIC_FIELDS, connect, get_db, init_db

STATIC_DIR = Path(__file__).resolve().parent / "static"
THUMB_DIR = config.PHOTO_DIR / "thumbs"
THUMB_DIR.mkdir(parents=True, exist_ok=True)

CATEGORIES = ["coin", "banknote", "set", "token", "medal", "bullion", "other"]
STATUSES = ["owned", "wishlist", "sold"]
SORTABLE = {"title", "country", "denomination", "year", "grade", "category",
            "purchase_price", "current_value", "purchase_date", "created_at",
            "updated_at", "quantity"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".gif"}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 60 * 1024 * 1024  # 60 MB uploads


# --------------------------------------------------------------------------
# Optional password (HTTP basic auth; any username)
# --------------------------------------------------------------------------
@app.before_request
def check_password():
    if not config.PASSWORD:
        return None
    # The manifest and icons must load without auth for "install app" to work.
    if request.path in ("/manifest.webmanifest", "/icon.svg"):
        return None
    auth = request.authorization
    if auth and auth.password == config.PASSWORD:
        return None
    return Response("Password required", 401,
                    {"WWW-Authenticate": 'Basic realm="Coin Inventory"'})


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------
def row_to_dict(row):
    return {k: row[k] for k in row.keys()} if row else None


def clean_item(data, partial=False):
    """Whitelist and coerce incoming item fields."""
    out = {}
    for f in ITEM_FIELDS:
        if f not in data:
            continue
        v = data[f]
        if isinstance(v, str):
            v = v.strip()
        if f in NUMERIC_FIELDS:
            if v in ("", None):
                v = None
            else:
                try:
                    v = float(str(v).replace(",", "").replace("$", ""))
                    if f in ("quantity", "set_id"):
                        v = int(v)
                except ValueError:
                    raise BadRequest(f"'{f}' must be a number")
        elif v is None:
            v = ""
        out[f] = v
    if "category" in out and out["category"] not in CATEGORIES:
        raise BadRequest(f"category must be one of {CATEGORIES}")
    if "status" in out and out["status"] not in STATUSES:
        raise BadRequest(f"status must be one of {STATUSES}")
    if out.get("quantity") is None and "quantity" in out:
        out["quantity"] = 1
    if not partial:
        out.setdefault("category", "coin")
        out.setdefault("status", "owned")
        out.setdefault("quantity", 1)
    return out


class BadRequest(Exception):
    pass


@app.errorhandler(BadRequest)
def handle_bad_request(e):
    return jsonify(error=str(e)), 400


def auto_title(item):
    """Build a title like '1921-D Morgan Dollar $1' if none was given."""
    if item.get("title"):
        return item["title"]
    year = item.get("year", "")
    mm = item.get("mint_mark", "")
    ym = f"{year}-{mm}" if year and mm else (year or mm)
    parts = [ym, item.get("series", ""), item.get("denomination", ""),
             item.get("country", "")]
    return " ".join(p for p in parts if p).strip() or "Untitled"


def daily_backup():
    """Copy the database to backups/coins-YYYY-MM-DD.db once per day."""
    target = config.BACKUP_DIR / f"coins-{date.today().isoformat()}.db"
    if target.exists() or not config.DB_PATH.exists():
        return
    src = connect()
    dst = sqlite3.connect(target)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    backups = sorted(config.BACKUP_DIR.glob("coins-*.db"))
    for old in backups[:-config.BACKUP_KEEP]:
        old.unlink(missing_ok=True)


def photo_list(db, item_id):
    rows = db.execute(
        "SELECT id, filename, label, sort_order FROM photos "
        "WHERE item_id=? ORDER BY sort_order, id", (item_id,)).fetchall()
    return [dict(r, url=f"/photos/{r['filename']}",
                 thumb=f"/photos/thumbs/{r['filename']}") for r in rows]


# --------------------------------------------------------------------------
# Web app (static files)
# --------------------------------------------------------------------------
@app.get("/")
def index():
    resp = send_from_directory(STATIC_DIR, "index.html")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/<path:name>")
def static_files(name):
    if name.startswith(("api/", "photos/")):
        abort(404)
    resp = send_from_directory(STATIC_DIR, name)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/photos/<name>")
def photo(name):
    return send_from_directory(config.PHOTO_DIR, name, max_age=86400 * 30)


@app.get("/photos/thumbs/<name>")
def thumb(name):
    if (THUMB_DIR / name).exists():
        return send_from_directory(THUMB_DIR, name, max_age=86400 * 30)
    return send_from_directory(config.PHOTO_DIR, name, max_age=86400)


# --------------------------------------------------------------------------
# Items
# --------------------------------------------------------------------------
@app.get("/api/config")
def get_config():
    return jsonify(currency=config.CURRENCY, categories=CATEGORIES,
                   statuses=STATUSES, fields=ITEM_FIELDS,
                   data_dir=str(config.DATA_DIR))


@app.get("/api/items")
def list_items():
    q = request.args.get("q", "").strip()
    where, params = [], []
    for f in ("category", "country", "status", "grading_service",
              "storage_location"):
        v = request.args.get(f)
        if v:
            where.append(f"i.{f} = ?")
            params.append(v)
    if request.args.get("set_id"):
        where.append("i.set_id = ?")
        params.append(int(request.args["set_id"]))
    if q:
        like = f"%{q}%"
        cols = ["title", "country", "denomination", "year", "mint_mark",
                "variety", "series", "catalog_number", "serial_number",
                "grade", "cert_number", "tags", "notes", "storage_location"]
        where.append("(" + " OR ".join(f"i.{c} LIKE ?" for c in cols) + ")")
        params += [like] * len(cols)

    sort = request.args.get("sort", "updated_at")
    if sort not in SORTABLE:
        sort = "updated_at"
    direction = "ASC" if request.args.get("dir", "desc").lower() == "asc" else "DESC"
    # Sort numerically when the column looks numeric (e.g. year).
    order = f"CAST(i.{sort} AS REAL) {direction}, i.{sort} {direction}" \
        if sort == "year" else f"i.{sort} COLLATE NOCASE {direction}"

    sql = f"""
        SELECT i.*,
               (SELECT filename FROM photos p WHERE p.item_id=i.id
                 ORDER BY sort_order, id LIMIT 1) AS cover,
               (SELECT COUNT(*) FROM items c WHERE c.set_id=i.id) AS piece_count,
               s.title AS set_title
        FROM items i LEFT JOIN items s ON s.id = i.set_id
        {"WHERE " + " AND ".join(where) if where else ""}
        ORDER BY {order}, i.id DESC
    """
    with get_db() as db:
        rows = db.execute(sql, params).fetchall()
    items = []
    for r in rows:
        d = row_to_dict(r)
        d["cover"] = f"/photos/thumbs/{d['cover']}" if d["cover"] else None
        items.append(d)
    return jsonify(items)


@app.get("/api/items/<int:item_id>")
def get_item(item_id):
    with get_db() as db:
        row = db.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        if not row:
            abort(404)
        item = row_to_dict(row)
        item["photos"] = photo_list(db, item_id)
        item["pieces"] = [row_to_dict(r) for r in db.execute(
            "SELECT id, title, year, mint_mark, denomination, grade, quantity, "
            "current_value FROM items WHERE set_id=? ORDER BY year, id",
            (item_id,)).fetchall()]
        if item["set_id"]:
            s = db.execute("SELECT id, title FROM items WHERE id=?",
                           (item["set_id"],)).fetchone()
            item["set_title"] = s["title"] if s else None
    return jsonify(item)


def _insert(db, item):
    item["title"] = auto_title(item)
    cols = ", ".join(item.keys())
    marks = ", ".join("?" for _ in item)
    cur = db.execute(f"INSERT INTO items ({cols}) VALUES ({marks})",
                     list(item.values()))
    return cur.lastrowid


@app.post("/api/items")
def create_item():
    item = clean_item(request.get_json(force=True) or {})
    daily_backup()
    with get_db() as db:
        new_id = _insert(db, item)
    return get_item(new_id), 201


@app.put("/api/items/<int:item_id>")
def update_item(item_id):
    item = clean_item(request.get_json(force=True) or {}, partial=True)
    if item.get("set_id") == item_id:
        raise BadRequest("An item can't belong to itself")
    if "title" in item and not item["title"]:
        with get_db() as db:
            current = row_to_dict(db.execute(
                "SELECT * FROM items WHERE id=?", (item_id,)).fetchone()) or {}
        current.update(item)
        item["title"] = auto_title(current)
    daily_backup()
    with get_db() as db:
        if not db.execute("SELECT 1 FROM items WHERE id=?", (item_id,)).fetchone():
            abort(404)
        if item:
            sets = ", ".join(f"{k}=?" for k in item)
            db.execute(f"UPDATE items SET {sets}, updated_at=datetime('now') "
                       "WHERE id=?", [*item.values(), item_id])
    return get_item(item_id)


@app.post("/api/items/<int:item_id>/duplicate")
def duplicate_item(item_id):
    with get_db() as db:
        row = db.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        if not row:
            abort(404)
        item = {f: row[f] for f in ITEM_FIELDS}
        item["cert_number"] = ""
        item["serial_number"] = ""
        new_id = _insert(db, item)
    return get_item(new_id), 201


@app.delete("/api/items/<int:item_id>")
def delete_item(item_id):
    daily_backup()
    with get_db() as db:
        files = [r["filename"] for r in db.execute(
            "SELECT filename FROM photos WHERE item_id=?", (item_id,))]
        db.execute("DELETE FROM items WHERE id=?", (item_id,))
    for f in files:
        (config.PHOTO_DIR / f).unlink(missing_ok=True)
        (THUMB_DIR / f).unlink(missing_ok=True)
    return jsonify(ok=True)


# --------------------------------------------------------------------------
# Photos
# --------------------------------------------------------------------------
def save_image(upload):
    """Save an uploaded photo: fix phone rotation, shrink, make a thumbnail."""
    ext = Path(upload.filename or "").suffix.lower()
    if ext not in IMAGE_EXTS and not (upload.mimetype or "").startswith("image/"):
        raise BadRequest("Only image files can be uploaded")
    data = upload.read()
    try:
        from PIL import Image, ImageOps
        try:
            from pillow_heif import register_heif_opener  # iPhone HEIC photos
            register_heif_opener()
        except ImportError:
            pass
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        name = f"{uuid.uuid4().hex}.jpg"
        big = img.copy()
        big.thumbnail((config.PHOTO_MAX_PX, config.PHOTO_MAX_PX))
        big.save(config.PHOTO_DIR / name, "JPEG", quality=88)
        img.thumbnail((config.THUMB_MAX_PX, config.THUMB_MAX_PX))
        img.save(THUMB_DIR / name, "JPEG", quality=80)
        return name
    except Exception:
        # Pillow missing or unreadable format: store the original as-is.
        name = f"{uuid.uuid4().hex}{ext or '.jpg'}"
        (config.PHOTO_DIR / name).write_bytes(data)
        return name


@app.post("/api/items/<int:item_id>/photos")
def add_photos(item_id):
    files = request.files.getlist("photo")
    if not files:
        raise BadRequest("No photo uploaded")
    label = request.form.get("label", "")
    with get_db() as db:
        if not db.execute("SELECT 1 FROM items WHERE id=?", (item_id,)).fetchone():
            abort(404)
        start = db.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM photos "
                           "WHERE item_id=?", (item_id,)).fetchone()[0]
        for n, f in enumerate(files):
            name = save_image(f)
            db.execute("INSERT INTO photos(item_id, filename, label, sort_order) "
                       "VALUES (?,?,?,?)", (item_id, name, label, start + n))
        db.execute("UPDATE items SET updated_at=datetime('now') WHERE id=?",
                   (item_id,))
        photos = photo_list(db, item_id)
    return jsonify(photos), 201


@app.put("/api/photos/<int:photo_id>")
def update_photo(photo_id):
    data = request.get_json(force=True) or {}
    with get_db() as db:
        row = db.execute("SELECT item_id FROM photos WHERE id=?",
                         (photo_id,)).fetchone()
        if not row:
            abort(404)
        if "label" in data:
            db.execute("UPDATE photos SET label=? WHERE id=?",
                       (str(data["label"]).strip(), photo_id))
        if data.get("make_cover"):
            db.execute("UPDATE photos SET sort_order=sort_order+1 WHERE item_id=?",
                       (row["item_id"],))
            db.execute("UPDATE photos SET sort_order=0 WHERE id=?", (photo_id,))
        photos = photo_list(db, row["item_id"])
    return jsonify(photos)


@app.delete("/api/photos/<int:photo_id>")
def delete_photo(photo_id):
    with get_db() as db:
        row = db.execute("SELECT filename FROM photos WHERE id=?",
                         (photo_id,)).fetchone()
        if not row:
            abort(404)
        db.execute("DELETE FROM photos WHERE id=?", (photo_id,))
    (config.PHOTO_DIR / row["filename"]).unlink(missing_ok=True)
    (THUMB_DIR / row["filename"]).unlink(missing_ok=True)
    return jsonify(ok=True)


# --------------------------------------------------------------------------
# Stats and lookup lists
# --------------------------------------------------------------------------
@app.get("/api/stats")
def stats():
    with get_db() as db:
        total = row_to_dict(db.execute("""
            SELECT COUNT(*) AS entries,
                   COALESCE(SUM(quantity),0) AS pieces,
                   COALESCE(SUM(quantity*purchase_price),0) AS cost,
                   COALESCE(SUM(quantity*current_value),0) AS value
            FROM items WHERE status='owned'""").fetchone())
        by_cat = [row_to_dict(r) for r in db.execute("""
            SELECT category, COUNT(*) AS entries, SUM(quantity) AS pieces,
                   COALESCE(SUM(quantity*purchase_price),0) AS cost,
                   COALESCE(SUM(quantity*current_value),0) AS value
            FROM items WHERE status='owned' GROUP BY category
            ORDER BY value DESC""")]
        by_country = [row_to_dict(r) for r in db.execute("""
            SELECT COALESCE(NULLIF(country,''),'(none)') AS country,
                   SUM(quantity) AS pieces,
                   COALESCE(SUM(quantity*current_value),0) AS value
            FROM items WHERE status='owned' GROUP BY 1
            ORDER BY pieces DESC LIMIT 15""")]
        top = [row_to_dict(r) for r in db.execute("""
            SELECT id, title, quantity, current_value,
                   quantity*current_value AS total
            FROM items WHERE status='owned' AND current_value IS NOT NULL
            ORDER BY total DESC LIMIT 10""")]
        counts = row_to_dict(db.execute("""
            SELECT SUM(status='wishlist') AS wishlist, SUM(status='sold') AS sold,
                   COALESCE(SUM(CASE WHEN status='sold'
                        THEN quantity*(sold_price - COALESCE(purchase_price,0))
                        END),0) AS realized
            FROM items""").fetchone())
        metal = [row_to_dict(r) for r in db.execute("""
            SELECT composition,
                   SUM(quantity*weight_g*COALESCE(fineness,1)) AS pure_g
            FROM items WHERE status='owned' AND weight_g IS NOT NULL
              AND composition != ''
            GROUP BY composition ORDER BY pure_g DESC""")]
    return jsonify(total=total, by_category=by_cat, by_country=by_country,
                   top=top, other=counts, metal=metal)


@app.get("/api/options")
def options():
    """Distinct values for auto-complete lists in the form."""
    fields = ["country", "denomination", "mint_mark", "series", "composition",
              "grade", "grading_service", "purchase_source",
              "storage_location"]
    out = {}
    with get_db() as db:
        for f in fields:
            out[f] = [r[0] for r in db.execute(
                f"SELECT DISTINCT {f} FROM items WHERE {f} != '' "
                f"ORDER BY {f} COLLATE NOCASE")]
        out["sets"] = [row_to_dict(r) for r in db.execute(
            "SELECT id, title FROM items WHERE category='set' "
            "ORDER BY title COLLATE NOCASE")]
        tags = set()
        for (t,) in db.execute("SELECT tags FROM items WHERE tags != ''"):
            tags.update(x.strip() for x in t.split(",") if x.strip())
        out["tags"] = sorted(tags, key=str.lower)
    defaults = {"grading_service": ["Raw", "PCGS", "NGC", "ANACS", "ICG",
                                    "CAC", "PMG", "PCGS Banknote", "CGA"],
                "composition": ["Silver", "Gold", "Copper", "Copper-Nickel",
                                "Clad", "Bronze", "Zinc", "Steel", "Platinum",
                                "Palladium", "Paper", "Polymer"]}
    for k, vals in defaults.items():
        out[k] = sorted(set(out[k]) | set(vals), key=str.lower)
    return jsonify(out)


# --------------------------------------------------------------------------
# Import / export / backup
# --------------------------------------------------------------------------
@app.get("/api/export.csv")
def export_csv():
    with get_db() as db:
        rows = db.execute("SELECT * FROM items ORDER BY id").fetchall()
    buf = io.StringIO()
    cols = ["id"] + ITEM_FIELDS + ["created_at", "updated_at"]
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
    w.writeheader()
    for r in rows:
        w.writerow(row_to_dict(r))
    name = f"coin-inventory-{date.today().isoformat()}.csv"
    return Response("﻿" + buf.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": f"attachment; filename={name}"})


@app.post("/api/import")
def import_csv():
    """Import items from CSV. Column names should match the export.
    Rows are always added as new items (ids in the file are ignored)."""
    f = request.files.get("file")
    if not f:
        raise BadRequest("No file uploaded")
    text = f.read().decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    aliases = {"type": "category", "name": "title", "description": "title",
               "date": "year", "mint": "mint_mark", "qty": "quantity",
               "cost": "purchase_price", "price": "purchase_price",
               "value": "current_value", "location": "storage_location",
               "km": "catalog_number", "pick": "catalog_number",
               "weight": "weight_g", "metal": "composition",
               "service": "grading_service", "cert": "cert_number"}
    added, errors = 0, []
    daily_backup()
    with get_db() as db:
        for n, raw in enumerate(reader, start=2):
            data = {}
            for k, v in raw.items():
                if k is None:
                    continue
                key = k.strip().lower().replace(" ", "_").replace("#", "")
                key = aliases.get(key, key)
                if key in ITEM_FIELDS and key != "set_id":
                    data[key] = v
            if not any(str(v).strip() for v in data.values()):
                continue
            cat = str(data.get("category", "coin")).strip().lower()
            data["category"] = {"note": "banknote", "paper money": "banknote",
                                "currency": "banknote", "bill": "banknote"
                                }.get(cat, cat if cat in CATEGORIES else "other")
            st = str(data.get("status", "owned")).strip().lower()
            data["status"] = st if st in STATUSES else "owned"
            try:
                _insert(db, clean_item(data))
                added += 1
            except BadRequest as e:
                errors.append(f"Row {n}: {e}")
    return jsonify(added=added, errors=errors[:50])


@app.get("/api/backup.zip")
def backup_zip():
    """Download the database plus all photos as one zip."""
    tmp_db = config.BACKUP_DIR / f".snapshot-{uuid.uuid4().hex}.db"
    src = connect()
    dst = sqlite3.connect(tmp_db)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(tmp_db, "coins.db")
        for p in config.PHOTO_DIR.glob("*"):
            if p.is_file():
                z.write(p, f"photos/{p.name}")
    tmp_db.unlink(missing_ok=True)
    buf.seek(0)
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
    return send_file(buf, mimetype="application/zip", as_attachment=True,
                     download_name=f"coin-inventory-backup-{stamp}.zip")


@app.get("/api/info")
def info():
    backups = sorted(p.name for p in config.BACKUP_DIR.glob("coins-*.db"))
    return jsonify(data_dir=str(config.DATA_DIR), db=str(config.DB_PATH),
                   backups=backups[-10:], password=bool(config.PASSWORD))


def create_app():
    init_db()
    daily_backup()
    return app
