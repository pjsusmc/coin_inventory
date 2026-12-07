"""SQLite storage for the coin inventory.

The database lives in DATA_DIR (see config.py). We deliberately use the classic
rollback journal (not WAL) so the database is always a single file, which is
safer when the folder is synced by OneDrive or sits on a NAS share.
"""
import importlib
import sqlite3
from contextlib import contextmanager

from .config import DB_PATH

SCHEMA_VERSION = 5

# Every editable item column, in display order. Keep this list in sync with
# the CREATE TABLE below; the API uses it to whitelist fields.
ITEM_FIELDS = [
    "category",        # coin, banknote, set, token, medal, bullion, other
    "title",           # free-text name, e.g. "1909-S VDB Lincoln Cent"
    "country",
    "denomination",
    "year",            # text so "1964", "ND", "1880-1885" all work
    "mint_mark",
    "variety",         # die variety, error, design type, etc.
    "series",          # e.g. "Morgan Dollar", "Series 1957 Silver Certificate"
    "catalog_number",  # KM#, Pick#, Friedberg#, Red Book #, etc.
    "composition",     # metal for coins, paper/polymer for notes
    "weight_g",
    "metals",          # metal content, JSON: [{"metal":"Silver","pct":90}, {"metal":"Copper","pct":null}]
    "fineness",        # e.g. 0.900
    "serial_number",   # banknotes
    "district",        # banknotes: Federal Reserve district, e.g. "B2 New York"
    "signatures",      # banknotes
    "strike",          # Business strike, Proof, Reverse Proof, Specimen...
    "grade",           # e.g. MS-65, VF-20, PMG 64 EPQ
    "grading_service", # Raw, PCGS, NGC, ANACS, ICG, PMG, CGA...
    "cert_number",
    "quantity",
    "purchase_price",  # per unit
    "purchase_date",
    "purchase_source",
    "current_value",   # per unit, your estimate (or melt-based, see below)
    "value_source",    # 'manual' or 'melt' (value follows spot price)
    "melt_premium_pct",# % over melt when value_source='melt' (e.g. 8 for +8%)
    "value_date",
    "storage_location",
    "set_id",          # optional: the "set" item this piece belongs to
    "tags",            # comma separated
    "notes",
    "status",          # owned, sold, wishlist
    "sold_price",
    "sold_date",
]

NUMERIC_FIELDS = {"weight_g", "fineness", "quantity", "purchase_price",
                  "current_value", "sold_price", "set_id", "melt_premium_pct"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS items (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    category         TEXT NOT NULL DEFAULT 'coin',
    title            TEXT NOT NULL DEFAULT '',
    country          TEXT DEFAULT '',
    denomination     TEXT DEFAULT '',
    year             TEXT DEFAULT '',
    mint_mark        TEXT DEFAULT '',
    variety          TEXT DEFAULT '',
    series           TEXT DEFAULT '',
    catalog_number   TEXT DEFAULT '',
    composition      TEXT DEFAULT '',
    weight_g         REAL,
    metals           TEXT DEFAULT '',
    fineness         REAL,
    serial_number    TEXT DEFAULT '',
    district         TEXT DEFAULT '',
    signatures       TEXT DEFAULT '',
    strike           TEXT DEFAULT '',
    grade            TEXT DEFAULT '',
    grading_service  TEXT DEFAULT '',
    cert_number      TEXT DEFAULT '',
    quantity         INTEGER NOT NULL DEFAULT 1,
    purchase_price   REAL,
    purchase_date    TEXT DEFAULT '',
    purchase_source  TEXT DEFAULT '',
    current_value    REAL,
    value_source     TEXT NOT NULL DEFAULT 'manual',
    melt_premium_pct REAL,
    value_date       TEXT DEFAULT '',
    storage_location TEXT DEFAULT '',
    set_id           INTEGER REFERENCES items(id) ON DELETE SET NULL,
    tags             TEXT DEFAULT '',
    notes            TEXT DEFAULT '',
    status           TEXT NOT NULL DEFAULT 'owned',
    sold_price       REAL,
    sold_date        TEXT DEFAULT '',
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
CREATE INDEX IF NOT EXISTS idx_items_country  ON items(country);
CREATE INDEX IF NOT EXISTS idx_items_set      ON items(set_id);

CREATE TABLE IF NOT EXISTS photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id    INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,
    label      TEXT DEFAULT '',     -- obverse, reverse, slab, front, back...
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_item ON photos(item_id);

CREATE TABLE IF NOT EXISTS metal_prices (
    symbol     TEXT PRIMARY KEY,   -- XAU, XAG, XPT, XPD, HG
    price      REAL NOT NULL,      -- per troy oz (copper: per lb)
    currency   TEXT NOT NULL DEFAULT 'USD',
    updated_at TEXT DEFAULT '',    -- market timestamp from the source
    fetched_at TEXT DEFAULT '',    -- when we fetched it (UTC)
    source     TEXT DEFAULT ''     -- 'gold-api.com' or 'manual'
);
"""

# Columns added after the first release: (table, column, definition).
# init_db() adds any that are missing, so older databases upgrade in place.
MIGRATIONS = [
    ("items", "value_source", "TEXT NOT NULL DEFAULT 'manual'"),
    ("items", "melt_premium_pct", "REAL"),
    ("items", "strike", "TEXT DEFAULT ''"),
    ("items", "metals", "TEXT DEFAULT ''"),
    ("items", "district", "TEXT DEFAULT ''"),
]


# One-time fixes run right after a column is first added.
AFTER_MIGRATION = {
    # Fill in Strike for proofs entered before the field existed.
    "strike": [
        "UPDATE items SET strike='Reverse Proof' WHERE category != 'banknote' AND "
        "(variety LIKE '%reverse proof%' OR tags LIKE '%reverse proof%' "
        " OR title LIKE '%reverse proof%')",
        "UPDATE items SET strike='Proof' WHERE strike='' AND category != 'banknote' AND "
        "(UPPER(TRIM(grade)) LIKE 'PR%' OR UPPER(TRIM(grade)) LIKE 'PF%' "
        " OR variety LIKE '%proof%' OR tags LIKE '%proof%' OR title LIKE '%proof%') "
        "AND category != 'set'",
    ],
    # Turn "Silver" + fineness 0.900 into a metal content list.
    "metals": [lambda db: importlib.import_module(".metals", __package__).migrate_existing(db)],
    # Banknotes with a district typed in Mint mark ("B", "B2") get it moved.
    "district": [lambda db: importlib.import_module(".districts", __package__).migrate_existing(db)],
}


def connect():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = DELETE")
    return conn


@contextmanager
def get_db():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    with get_db() as db:
        db.executescript(SCHEMA)
        for table, col, definition in MIGRATIONS:
            cols = {r["name"] for r in db.execute(f"PRAGMA table_info({table})")}
            if col not in cols:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {col} {definition}")
                for step in AFTER_MIGRATION.get(col, []):
                    step(db) if callable(step) else db.execute(step)
        db.execute(
            "INSERT INTO meta(key, value) VALUES ('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(SCHEMA_VERSION),),
        )
