"""Precious-metal spot prices and melt values.

Prices come from gold-api.com (free, no API key). They're stored in the
database so the app keeps working, with the last known prices, when offline.
You can also type a price in by hand from the Summary page.
"""
import json
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from . import config
from .db import get_db

GRAMS_PER_TROY_OZ = 31.1034768
GRAMS_PER_LB = 453.59237

# symbol -> (name, grams per quoted unit, unit label)
METALS = {
    "XAU": ("Gold", GRAMS_PER_TROY_OZ, "oz t"),
    "XAG": ("Silver", GRAMS_PER_TROY_OZ, "oz t"),
    "XPT": ("Platinum", GRAMS_PER_TROY_OZ, "oz t"),
    "XPD": ("Palladium", GRAMS_PER_TROY_OZ, "oz t"),
    "HG": ("Copper", GRAMS_PER_LB, "lb"),
}

API_URL = "https://api.gold-api.com/price/{symbol}{currency}"

_lock = threading.Lock()

# Metals you can list in an item's metal content. Only those with a symbol
# have a market price (and so a melt value).
METAL_NAMES = ["Gold", "Silver", "Platinum", "Palladium", "Copper", "Nickel",
               "Zinc", "Manganese", "Tin", "Iron / steel", "Aluminum", "Other"]
SYMBOL_OF = {"Gold": "XAU", "Silver": "XAG", "Platinum": "XPT",
             "Palladium": "XPD", "Copper": "HG"}
NAME_OF = {v: k for k, v in SYMBOL_OF.items()}
PRECIOUS = ["Gold", "Platinum", "Palladium", "Silver"]   # main-metal priority
_ALIASES = {"steel": "Iron / steel", "iron": "Iron / steel", "aluminium": "Aluminum",
            "au": "Gold", "ag": "Silver", "pt": "Platinum", "pd": "Palladium",
            "cu": "Copper", "ni": "Nickel", "zn": "Zinc", "mn": "Manganese", "sn": "Tin"}

# For items with no metal content listed: words in "composition" -> metal
# rows, using the item's fineness for the first metal when it has one.
COMPOSITION_RULES = [
    ("palladium", [("Palladium", 100)]),
    ("platinum", [("Platinum", 100)]),
    ("gold", [("Gold", 100)]),
    ("silver", [("Silver", 100)]),
    ("copper-nickel", [("Copper", 75), ("Nickel", None)]),
    ("copper nickel", [("Copper", 75), ("Nickel", None)]),
    ("cupronickel", [("Copper", 75), ("Nickel", None)]),
    ("cupro-nickel", [("Copper", 75), ("Nickel", None)]),
    ("bronze", [("Copper", 95)]),
    ("brass", [("Copper", 70), ("Zinc", None)]),
    ("copper", [("Copper", 100)]),
]


class MetalError(ValueError):
    pass


def canonical_metal(name):
    n = str(name or "").strip()
    for m in METAL_NAMES:
        if m.lower() == n.lower():
            return m
    if n.lower() in _ALIASES:
        return _ALIASES[n.lower()]
    raise MetalError(f"Unknown metal '{n}'. Use one of: {', '.join(METAL_NAMES)}")


def parse_metals(value):
    """Metal content from the form (list), the database (JSON) or a CSV cell
    ("Silver 90%; Copper balance" or "90% Silver, 10% Copper").
    Returns [{"metal": "Silver", "pct": 90.0}, {"metal": "Copper", "pct": None}]
    where pct None means "the balance". Raises MetalError if it doesn't add up."""
    if value in (None, "", []):
        return []
    rows = value
    if isinstance(value, str):
        v = value.strip()
        if v.startswith("["):
            rows = json.loads(v)
        else:
            rows = []
            for part in v.replace(",", ";").split(";"):
                words = part.replace("%", " ").split()
                if not words:
                    continue
                pct, name = None, []
                for w in words:
                    try:
                        pct = float(w)
                    except ValueError:
                        if w.lower() not in ("balance", "bal", "rest", "remainder"):
                            name.append(w)
                rows.append({"metal": " ".join(name), "pct": pct})
    out = []
    for r in rows:
        metal = canonical_metal(r.get("metal"))
        pct = r.get("pct")
        if pct in ("", None):
            pct = None
        else:
            try:
                pct = float(pct)
            except (TypeError, ValueError):
                raise MetalError(f"{metal}: percent must be a number")
            if not 0 <= pct <= 100:
                raise MetalError(f"{metal}: percent must be between 0 and 100")
        out.append({"metal": metal, "pct": pct})
    if sum(1 for r in out if r["pct"] is None) > 1:
        raise MetalError("Only one metal can be the balance")
    if sum(r["pct"] or 0 for r in out) > 100.01:
        raise MetalError("Metal percentages add up to more than 100%")
    return out


def resolve(rows):
    """Fill in the balance row. Returns rows with a number in every pct."""
    given = sum(r["pct"] or 0 for r in rows)
    return [{"metal": r["metal"], "pct": round(max(0.0, 100 - given), 4)
             if r["pct"] is None else r["pct"], "balance": r["pct"] is None}
            for r in rows]


def _fineness(item):
    f = item.get("fineness")
    if f in (None, ""):
        return None
    f = float(f)
    if f > 1:            # someone typed 900 or 99.9 instead of 0.900
        f = f / 1000 if f > 100 else f / 100
    return f


def rows_from_composition(composition, fineness=None):
    c = (composition or "").lower()
    if not c or "plated" in c:   # copper-plated zinc/steel isn't solid metal
        return []
    for word, rows in COMPOSITION_RULES:
        if word in c:
            out = [{"metal": m, "pct": p} for m, p in rows]
            if fineness is not None:
                out[0]["pct"] = round(fineness * 100, 4)
            return out
    return []


def item_rows(item):
    """The item's metal content (resolved), from its list or its composition."""
    try:
        rows = parse_metals(item.get("metals"))
    except (MetalError, ValueError):
        rows = []
    if not rows:
        rows = rows_from_composition(item.get("composition"), _fineness(item))
    return resolve(rows)


def main_metal(rows):
    """Most precious metal present, else the largest part."""
    present = [r for r in rows if r["pct"] > 0]
    for m in PRECIOUS:
        if any(r["metal"] == m for r in present):
            return m
    return max(present, key=lambda r: r["pct"])["metal"] if present else None


def composition_text(rows):
    def fmt(p):
        return f"{p:.4f}".rstrip("0").rstrip(".")
    return ", ".join(f"{fmt(r['pct'])}% {r['metal']}" for r in resolve(rows))


def breakdown(item, prices=None):
    """Per-metal content of ONE piece: [{metal, pct, balance, grams, symbol,
    units, unit, melt}] (grams/melt None when weight or price is unknown)."""
    w = item.get("weight_g")
    out = []
    for r in item_rows(item):
        sym = SYMBOL_OF.get(r["metal"])
        grams = float(w) * r["pct"] / 100 if w else None
        unit = METALS[sym][2] if sym else "g"
        units = grams / METALS[sym][1] if sym and grams is not None else grams
        melt = None
        if sym and grams is not None and prices:
            p = (prices.get(sym) or {}).get("price")
            if p:
                melt = round(grams / METALS[sym][1] * p, 4)
        out.append({**r, "grams": grams, "symbol": sym, "unit": unit,
                    "units": units, "melt": melt})
    return out


def metal_for(composition):
    """(symbol, default fineness) of the main priced metal in a composition
    string, or None. Kept for older callers."""
    rows = resolve(rows_from_composition(composition))
    m = main_metal(rows) if rows else None
    if m in SYMBOL_OF:
        return SYMBOL_OF[m], next(r["pct"] for r in rows if r["metal"] == m) / 100
    return None


def pure_grams(item):
    """Grams of the item's main metal, for ONE piece. None if unknown."""
    rows = item_rows(item)
    m = main_metal(rows) if rows else None
    w = item.get("weight_g")
    if not m or not w:
        return None
    return float(w) * next(r["pct"] for r in rows if r["metal"] == m) / 100


def melt_per_unit(item, prices):
    """Melt value of ONE piece at current spot (all priced metals), or None."""
    melts = [b["melt"] for b in breakdown(item, prices) if b["melt"] is not None]
    return round(sum(melts), 2) if melts else None


def migrate_existing(db):
    """One-time: give items that only have a composition + fineness a metal
    content list (main metal only, unless the alloy name says more)."""
    for r in db.execute("SELECT id, category, composition, fineness FROM items "
                        "WHERE category != 'banknote' AND composition != ''").fetchall():
        rows = rows_from_composition(r["composition"], _fineness(dict(r)))
        if rows:
            db.execute("UPDATE items SET metals=? WHERE id=?",
                       (json.dumps(rows), r["id"]))


# --------------------------------------------------------------------------
# Price storage
# --------------------------------------------------------------------------
def load_prices():
    """{symbol: {price, currency, updated_at, fetched_at, source}}"""
    with get_db() as db:
        rows = db.execute("SELECT * FROM metal_prices").fetchall()
    return {r["symbol"]: dict(r) for r in rows}


def _fetch_one(symbol):
    cur = "" if config.METAL_CURRENCY == "USD" else f"/{config.METAL_CURRENCY}"
    req = urllib.request.Request(
        API_URL.format(symbol=symbol, currency=cur),
        headers={"User-Agent": "coin-inventory/1.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    price = float(data["price"])
    if price <= 0:
        raise ValueError("bad price")
    return symbol, price, data.get("currency", config.METAL_CURRENCY), \
        data.get("updatedAt", "")


def refresh_prices():
    """Fetch all spot prices now. Returns (prices, errors)."""
    errors = []
    results = []
    with ThreadPoolExecutor(max_workers=len(METALS)) as pool:
        futures = {pool.submit(_fetch_one, s): s for s in METALS}
        for fut, sym in futures.items():
            try:
                results.append(fut.result())
            except Exception as e:  # network down, site changed, etc.
                errors.append(f"{METALS[sym][0]}: {e}")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with _lock, get_db() as db:
        for sym, price, cur, updated in results:
            db.execute(
                "INSERT INTO metal_prices(symbol, price, currency, updated_at, "
                "fetched_at, source) VALUES (?,?,?,?,?, 'gold-api.com') "
                "ON CONFLICT(symbol) DO UPDATE SET price=excluded.price, "
                "currency=excluded.currency, updated_at=excluded.updated_at, "
                "fetched_at=excluded.fetched_at, source=excluded.source",
                (sym, price, cur, updated, now))
    prices = load_prices()
    if results:
        apply_melt_values(prices)
    return prices, errors


def set_manual_price(symbol, price):
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with _lock, get_db() as db:
        db.execute(
            "INSERT INTO metal_prices(symbol, price, currency, updated_at, "
            "fetched_at, source) VALUES (?,?,?,?,?, 'manual') "
            "ON CONFLICT(symbol) DO UPDATE SET price=excluded.price, "
            "currency=excluded.currency, updated_at=excluded.updated_at, "
            "fetched_at=excluded.fetched_at, source='manual'",
            (symbol, price, config.METAL_CURRENCY, now, now))
    prices = load_prices()
    apply_melt_values(prices)
    return prices


def apply_melt_values(prices=None, item_id=None):
    """For items set to 'value follows spot', recompute current_value as
    melt value + premium %. Leaves items without weight/metal untouched."""
    prices = prices or load_prices()
    today = datetime.now().strftime("%Y-%m-%d")
    with get_db() as db:
        sql = "SELECT * FROM items WHERE value_source='melt'"
        args = ()
        if item_id is not None:
            sql += " AND id=?"
            args = (item_id,)
        for row in db.execute(sql, args).fetchall():
            item = dict(row)
            melt = melt_per_unit(item, prices)
            if melt is None:
                continue
            value = round(melt * (1 + (item.get("melt_premium_pct") or 0) / 100), 2)
            if value != item.get("current_value") or item.get("value_date") != today:
                db.execute("UPDATE items SET current_value=?, value_date=? "
                           "WHERE id=?", (value, today, item["id"]))


def prices_are_stale(prices, minutes):
    fetched = [p["fetched_at"] for p in prices.values()
               if p.get("source") != "manual" and p.get("fetched_at")]
    if not fetched:
        return True
    newest = max(fetched)
    try:
        t = datetime.strptime(newest, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return True
    return (datetime.now(timezone.utc) - t).total_seconds() > minutes * 60


def start_background_refresh():
    """Refresh prices on start-up and then every COIN_METAL_REFRESH_MIN."""
    minutes = config.METAL_REFRESH_MIN
    if minutes <= 0:
        return

    def loop():
        while True:
            try:
                if prices_are_stale(load_prices(), minutes - 0.5):
                    refresh_prices()
            except Exception:
                pass
            time.sleep(minutes * 60)

    threading.Thread(target=loop, name="metal-prices", daemon=True).start()
