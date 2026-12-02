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

# Words in the "composition" field -> (metal symbol, fineness used when the
# item's fineness is blank). Checked in order; first match wins.
COMPOSITION_RULES = [
    ("palladium", "XPD", 1.0),
    ("platinum", "XPT", 1.0),
    ("gold", "XAU", 1.0),
    ("silver", "XAG", 1.0),
    ("copper-nickel", "HG", 0.75),
    ("copper nickel", "HG", 0.75),
    ("cupronickel", "HG", 0.75),
    ("cupro-nickel", "HG", 0.75),
    ("bronze", "HG", 0.95),
    ("brass", "HG", 0.70),
    ("copper", "HG", 1.0),
]

API_URL = "https://api.gold-api.com/price/{symbol}{currency}"

_lock = threading.Lock()


def metal_for(composition):
    """Return (symbol, default_fineness) for a composition string, or None."""
    c = (composition or "").lower()
    if not c:
        return None
    for word, sym, fine in COMPOSITION_RULES:
        if word in c:
            return sym, fine
    return None


def pure_grams(item):
    """Grams of the item's main metal, for ONE piece. None if unknown."""
    m = metal_for(item.get("composition"))
    w = item.get("weight_g")
    if not m or not w:
        return None
    fine = item.get("fineness")
    if fine is None or fine == "":
        fine = m[1]
    fine = float(fine)
    if fine > 1:            # someone typed 900 or 99.9 instead of 0.900
        fine = fine / 1000 if fine > 100 else fine / 100
    return float(w) * fine


def melt_per_unit(item, prices):
    """Melt value of ONE piece at current spot, or None."""
    m = metal_for(item.get("composition"))
    g = pure_grams(item)
    if not m or g is None:
        return None
    p = prices.get(m[0])
    if not p or not p.get("price"):
        return None
    grams_per_unit = METALS[m[0]][1]
    return round(g / grams_per_unit * p["price"], 2)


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
