"""Coin Inventory web server: JSON API + the web app in ./static."""
import csv
import json
import io
import sqlite3
import uuid
import zipfile
from datetime import date, datetime
from pathlib import Path

from flask import (Flask, Response, abort, jsonify, request, send_file,
                   send_from_directory)

from . import config, metals
from .districts import LABELS as DISTRICTS, canonical_district
from .db import ITEM_FIELDS, NUMERIC_FIELDS, connect, get_db, init_db

STATIC_DIR = Path(__file__).resolve().parent / "static"
THUMB_DIR = config.PHOTO_DIR / "thumbs"
THUMB_DIR.mkdir(parents=True, exist_ok=True)

CATEGORIES = ["coin", "banknote", "set", "token", "medal", "bullion", "other"]
STATUSES = ["owned", "wishlist", "sold"]
STRIKES = ["Business strike", "Proof", "Reverse Proof", "Specimen", "Burnished",
           "Enhanced Uncirculated", "Prooflike"]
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
    if "metals" in out or "metals" in data:
        try:
            rows = metals.parse_metals(data.get("metals"))
        except (metals.MetalError, ValueError) as e:
            raise BadRequest(str(e))
        out["metals"] = json.dumps(rows) if rows else ""
        if rows:
            resolved = metals.resolve(rows)
            main = metals.main_metal(resolved)
            out["fineness"] = round(next(r["pct"] for r in resolved
                                         if r["metal"] == main) / 100, 6) if main else None
            if not out.get("composition"):
                out["composition"] = metals.composition_text(rows)
    if out.get("district"):
        d = canonical_district(out["district"])
        if d is None:
            raise BadRequest(f"'{out['district']}' isn't a Federal Reserve district (A1 Boston … L12 San Francisco)")
        out["district"] = d
    if out.get("strike"):
        canon = {x.lower(): x for x in STRIKES}
        canon.update({"business": "Business strike", "circulation": "Business strike",
                      "pf": "Proof", "pr": "Proof", "rp": "Reverse Proof",
                      "sp": "Specimen", "pl": "Prooflike"})
        out["strike"] = canon.get(out["strike"].lower(), out["strike"])
    if "value_source" in out:
        out["value_source"] = out["value_source"] or "manual"
        if out["value_source"] not in ("manual", "melt"):
            raise BadRequest("value_source must be 'manual' or 'melt'")
    if out.get("quantity") is None and "quantity" in out:
        out["quantity"] = 1
    if not partial:
        out.setdefault("category", "coin")
        out.setdefault("status", "owned")
        out.setdefault("quantity", 1)
        out.setdefault("value_source", "manual")
    return out


class BadRequest(Exception):
    pass


@app.errorhandler(BadRequest)
def handle_bad_request(e):
    return jsonify(error=str(e)), 400


def auto_title(item):
    """Build a title like '1921-D Morgan VAM-1 1 Dollar' if none was given."""
    if item.get("title"):
        return item["title"]
    year = item.get("year", "")
    mm = item.get("mint_mark", "")
    ym = f"{year}-{mm}" if year and mm else (year or mm)
    strike = item.get("strike", "")
    strike = strike if strike and strike != "Business strike" else ""
    parts = [ym, item.get("series", ""), item.get("variety", ""),
             item.get("denomination", ""), strike, item.get("country", "")]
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
                   statuses=STATUSES, strikes=STRIKES, fields=ITEM_FIELDS, districts=DISTRICTS,
                   metal_names=metals.METAL_NAMES, priced_metals=list(metals.SYMBOL_OF),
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
    strike = request.args.get("strike")
    if strike == "proofs":           # any kind of proof
        where.append("i.strike LIKE ?")   # Proof, Reverse Proof (not Prooflike)
        params.append("%proof")
    elif strike:
        where.append("i.strike = ?")
        params.append(strike)
    if request.args.get("set_id"):
        where.append("i.set_id = ?")
        params.append(int(request.args["set_id"]))
    if q[:1] == "#" and q[1:].isdigit():      # "#28" -> exactly item 28
        where.append("i.id = ?")
        params.append(int(q[1:]))
    elif q:
        like = f"%{q}%"
        cols = ["title", "country", "denomination", "year", "mint_mark",
                "variety", "series", "catalog_number", "serial_number", "district",
                "grade", "strike", "cert_number", "tags", "notes", "storage_location"]
        where.append("(" + " OR ".join(f"i.{c} LIKE ?" for c in cols) + ")")
        params += [like] * len(cols)

    sort = request.args.get("sort", "updated_at")
    if sort not in SORTABLE:
        sort = "updated_at"
    direction = "ASC" if request.args.get("dir", "desc").lower() == "asc" else "DESC"
    # Sort numerically when the column looks numeric (e.g. year).
    order = f"CAST(i.{sort} AS REAL) {direction}, i.{sort} {direction}" \
        if sort == "year" else f"i.{sort} COLLATE NOCASE {direction}"

    base = """
        SELECT i.*,
               (SELECT filename FROM photos p WHERE p.item_id=i.id
                 ORDER BY sort_order, id LIMIT 1) AS cover,
               (SELECT COUNT(*) FROM items c WHERE c.set_id=i.id) AS piece_count,
               s.title AS set_title
        FROM items i LEFT JOIN items s ON s.id = i.set_id
    """
    sql = f"""{base}
        {"WHERE " + " AND ".join(where) if where else ""}
        ORDER BY {order}, i.id DESC
    """
    via_set = set()
    with get_db() as db:
        rows = db.execute(sql, params).fetchall()
        # with_pieces=1: also send the pieces of any sets in the result (marked
        # via_set) so the tree can open a set even when a filter hides its coins.
        if request.args.get("with_pieces"):
            have = {r["id"] for r in rows}
            set_ids = [r["id"] for r in rows if r["category"] == "set"]
            if set_ids:
                marks = ",".join("?" * len(set_ids))
                extra = db.execute(f"{base} WHERE i.set_id IN ({marks}) "
                                   f"ORDER BY {order}, i.id DESC", set_ids).fetchall()
                rows = list(rows) + [r for r in extra if r["id"] not in have]
                via_set = {r["id"] for r in extra} - have
    prices = metals.load_prices()
    items = []
    for r in rows:
        d = row_to_dict(r)
        d["melt_value"] = metals.melt_per_unit(d, prices)
        rows = metals.item_rows(d)
        d["main_metal"] = metals.main_metal(rows) if rows else None
        d["main_pure_g"] = metals.pure_grams(d)
        d["cover"] = f"/photos/thumbs/{d['cover']}" if d["cover"] else None
        if d["id"] in via_set:
            d["via_set"] = True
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
        prices = metals.load_prices()
        item["melt_value"] = metals.melt_per_unit(item, prices)
        item["breakdown"] = metals.breakdown(item, prices)
        rows = metals.item_rows(item)
        item["main_metal"] = metals.main_metal(rows) if rows else None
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
    metals.apply_melt_values(item_id=new_id)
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
    metals.apply_melt_values(item_id=item_id)
    return get_item(item_id)


RENAMABLE = {"country", "denomination", "series", "mint_mark", "storage_location",
             "grading_service", "composition", "purchase_source"}


@app.post("/api/rename")
def rename_value():
    """Change a value (e.g. country 'USA' -> 'United States') on every item.
    Names the app built automatically are rebuilt to match; names you typed
    yourself are left alone."""
    data = request.get_json(force=True) or {}
    field, old = data.get("field"), data.get("old")
    new = str(data.get("new") or "").strip()
    if field not in RENAMABLE:
        raise BadRequest("That field can't be renamed")
    if old is None or str(old) == "":
        raise BadRequest("Nothing to rename")
    daily_backup()
    with get_db() as db:
        rows = db.execute(f"SELECT * FROM items WHERE {field} = ?", (old,)).fetchall()
        for r in rows:
            item = dict(r)
            was_auto = item["title"] == auto_title({**item, "title": ""})
            item[field] = new
            title = auto_title({**item, "title": ""}) if was_auto else item["title"]
            db.execute(f"UPDATE items SET {field}=?, title=?, updated_at=datetime('now') "
                       "WHERE id=?", (new, title, item["id"]))
    return jsonify(changed=len(rows))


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
def counted_owned(rows):
    """Work out what each owned item adds to the totals, so sets aren't
    double counted:
      - a set that has pieces linked to it is a container: it adds 0 pieces
        (its pieces are counted instead);
      - if the set has its own cost (or value), that's used and its pieces'
        costs (or values) are left out; if not, the pieces' amounts count.
    Adds keys: n_pieces, n_cost, n_value, container."""
    items = [dict(r) for r in rows]
    by_id = {it["id"]: it for it in items}
    has_children = {it["set_id"] for it in items if it["set_id"] in by_id}
    for it in items:
        qty = it["quantity"] or 1
        parent = by_id.get(it["set_id"])
        it["container"] = it["category"] == "set" and it["id"] in has_children
        it["n_pieces"] = 0 if it["container"] else qty
        it["n_cost"] = (None if it["purchase_price"] is None or
                        (parent and parent["purchase_price"] is not None)
                        else qty * it["purchase_price"])
        it["n_value"] = (None if it["current_value"] is None or
                         (parent and parent["current_value"] is not None)
                         else qty * it["current_value"])
    return items


@app.get("/api/stats")
def stats():
    with get_db() as db:
        owned = counted_owned(db.execute(
            "SELECT * FROM items WHERE status='owned'").fetchall())
    total = {"entries": len(owned),
             "pieces": sum(i["n_pieces"] for i in owned),
             "sets": sum(i["quantity"] or 1 for i in owned if i["category"] == "set"),
             "cost": round(sum(i["n_cost"] or 0 for i in owned), 2),
             "value": round(sum(i["n_value"] or 0 for i in owned), 2)}
    cats, countries = {}, {}
    for i in owned:
        c = cats.setdefault(i["category"], {"category": i["category"], "entries": 0,
                                            "pieces": 0, "cost": 0.0, "value": 0.0})
        c["entries"] += 1
        # In the by-type table a set row counts sets; other rows count pieces.
        c["pieces"] += (i["quantity"] or 1) if i["category"] == "set" else i["n_pieces"]
        c["cost"] += i["n_cost"] or 0
        c["value"] += i["n_value"] or 0
        k = i["country"] or "(none)"
        co = countries.setdefault(k, {"country": k, "pieces": 0, "value": 0.0})
        co["pieces"] += i["n_pieces"]
        co["value"] += i["n_value"] or 0
    strikes = {}
    for i in owned:
        if i["category"] == "banknote" or i["container"]:
            continue
        k = i["strike"] or "Not set"
        st = strikes.setdefault(k, {"strike": k, "pieces": 0, "value": 0.0})
        st["pieces"] += i["n_pieces"]
        st["value"] += i["n_value"] or 0
    by_strike = sorted(strikes.values(), key=lambda x: -x["pieces"])
    by_cat = sorted(cats.values(), key=lambda c: (-c["value"], -c["pieces"]))
    by_country = sorted(countries.values(), key=lambda c: -c["pieces"])[:15]
    top = sorted(({"id": i["id"], "title": i["title"], "quantity": i["quantity"],
                   "current_value": i["current_value"], "total": i["n_value"]}
                  for i in owned if i["n_value"]), key=lambda t: -t["total"])[:10]
    with get_db() as db:
        counts = row_to_dict(db.execute("""
            SELECT SUM(status='wishlist') AS wishlist, SUM(status='sold') AS sold,
                   COALESCE(SUM(CASE WHEN status='sold'
                        THEN quantity*(sold_price - COALESCE(purchase_price,0))
                        END),0) AS realized
            FROM items""").fetchone())
    # Metal: every metal in each piece's content. A set's own weight is
    # ignored when its pieces are listed.
    prices = metals.load_prices()
    by_metal = {}
    for it in owned:
        if it["container"] or it["category"] == "banknote" or not it["weight_g"]:
            continue
        qty = it["quantity"] or 1
        for b in metals.breakdown(it, prices):
            if not b["grams"]:
                continue
            e = by_metal.setdefault(b["metal"], {
                "metal": b["metal"], "symbol": b["symbol"], "unit": b["unit"],
                "pure_g": 0.0, "units": 0.0, "pieces": 0, "melt_value": 0.0,
                "price": (prices.get(b["symbol"]) or {}).get("price") if b["symbol"] else None})
            e["pure_g"] += b["grams"] * qty
            e["units"] += b["units"] * qty
            e["pieces"] += qty
            e["melt_value"] += (b["melt"] or 0) * qty
    order = {m: n for n, m in enumerate(metals.METAL_NAMES)}
    metal = sorted(by_metal.values(), key=lambda e: (-e["melt_value"], order.get(e["metal"], 99)))
    for e in metal:
        e["melt_value"] = round(e["melt_value"], 2)
    return jsonify(total=total, by_category=by_cat, by_country=by_country,
                   top=top, other=counts, metal=metal, by_strike=by_strike,
                   melt_total=round(sum(e["melt_value"] for e in metal), 2))


# --------------------------------------------------------------------------
# Metal spot prices
# --------------------------------------------------------------------------
def metals_payload(prices, errors=None):
    out = []
    for sym, (name, grams, unit) in metals.METALS.items():
        p = prices.get(sym) or {}
        out.append({"symbol": sym, "name": name, "unit": unit,
                    "price": p.get("price"), "currency": p.get("currency"),
                    "updated_at": p.get("updated_at"),
                    "fetched_at": p.get("fetched_at"),
                    "source": p.get("source"),
                    "per_gram": p["price"] / grams if p.get("price") else None})
    return {"prices": out, "currency": config.METAL_CURRENCY,
            "errors": errors or [], "refresh_minutes": config.METAL_REFRESH_MIN}


@app.get("/api/metals")
def get_metals():
    return jsonify(metals_payload(metals.load_prices()))


@app.post("/api/metals/refresh")
def refresh_metals():
    prices, errors = metals.refresh_prices()
    return jsonify(metals_payload(prices, errors))


@app.put("/api/metals/<symbol>")
def set_metal_price(symbol):
    symbol = symbol.upper()
    if symbol not in metals.METALS:
        abort(404)
    try:
        price = float(str((request.get_json(force=True) or {}).get("price"))
                      .replace(",", "").replace("$", ""))
        assert price > 0
    except (ValueError, TypeError, AssertionError):
        raise BadRequest("Enter a price greater than 0")
    return jsonify(metals_payload(metals.set_manual_price(symbol, price)))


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
        d = row_to_dict(r)
        try:
            rows_m = metals.parse_metals(d.get("metals"))
        except (metals.MetalError, ValueError):
            rows_m = []
        # Readable in Excel, and importable again: "Silver 90%; Copper balance"
        d["metals"] = "; ".join(f"{m['metal']} {'balance' if m['pct'] is None else format(m['pct'], 'g') + '%'}"
                                for m in rows_m)
        w.writerow(d)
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
               "service": "grading_service", "cert": "cert_number",
               "finish": "strike", "strike_type": "strike",
               "metal_content": "metals", "alloy": "metals",
               "frb": "district", "federal_reserve_district": "district",
               "fed_district": "district"}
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
                if data.get("district") and canonical_district(data["district"]) is None:
                    data["notes"] = (str(data.get("notes") or "") + f" District: {data.pop('district')}").strip()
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
    metals.start_background_refresh()
    return app
