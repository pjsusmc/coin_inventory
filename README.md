# Coin Inventory

A personal inventory for coins, paper money, sets, tokens, medals and bullion.
It runs as a small web server on your computer (later on your UGREEN NAS), and you
use it from any browser: your PC, or your phone, where it can be installed like an app.

- Track country, denomination, year, mint mark, variety, catalog #, grade,
  grading service + cert #, composition/weight, cost, value, location, tags, notes
- Strike / finish (Business strike, Proof, Reverse Proof, Specimen, Burnished…) with a **Proofs** filter
- Paper-money fields: Federal Reserve district (A1 Boston … L12 San Francisco), serial #, signatures, Pick/Friedberg #
- Sets: a set is its own entry, and you can link individual pieces to it
- Photos straight from the phone camera (obverse/reverse, slab, etc.), auto-rotated and resized
- Owned / Wishlist / Sold status, with realized gain on sold items
- Summary page: totals, cost vs. value, by type, by country, most valuable
- **Live metal prices** (gold, silver, platinum, palladium, copper) with melt value per item and for the whole collection;
  bullion can be set to follow the spot price automatically
- **List, Grid or Tree view.** The tree groups by Country › Type › Denomination, Metal › Country › Type, storage location and more,
  with pieces / value (and melt for metals) on every branch; sets open to show their coins
- Search and filters, CSV export/import (Excel), one-click full backup zip
- Automatic daily database backup (last 30 kept)

Everything is stored in one folder: `coins.db` (SQLite), `photos/`, `backups/`.
Moving to the NAS means moving that folder.

---

## 1. Run it on your Windows PC (data on OneDrive)

1. Install Python 3.10+ from <https://www.python.org/downloads/>.
   During setup, tick **Add python.exe to PATH**.
2. Double-click **`start.bat`**. The first run sets everything up (about a minute).
3. Open <http://localhost:8765> in your browser.

By default the data goes to **`OneDrive\CoinInventory`**. To choose a different folder,
edit `.env` (created on first run from `.env.example`) and set `COIN_DATA_DIR`.

The server window must stay open while you use the app. Close it to stop.

> **OneDrive note:** only one copy of the server should use the data folder at a time.
> Don't run the app on two PCs pointing at the same OneDrive folder simultaneously,
> since OneDrive syncs whole files and could create a conflicting copy of `coins.db`.
> In OneDrive, right-click the `CoinInventory` folder → **Always keep on this device**.

## 2. Use it on your phone

1. Run **`allow_phone_access.bat`** once as Administrator (right-click → *Run as administrator*).
   It opens port 8765 in Windows Firewall for private networks only.
   Make sure your Wi-Fi is set to **Private network** in Windows settings.
2. When `start.bat` runs it prints a line like `Phone (same Wi-Fi): http://192.168.1.23:8765`.
   Open that address on your phone (on the same Wi-Fi).
3. Install it as an app:
   - **iPhone:** Safari → Share → **Add to Home Screen**
   - **Android:** Chrome → ⋮ → **Add to Home screen** / **Install app**

Tip: give your PC a fixed address in your router (a "DHCP reservation") so the phone link never changes.

**Away from home?** Install [Tailscale](https://tailscale.com) (free) on the PC/NAS and
the phone. You then reach the app securely from anywhere without opening your router.

## 3. Optional: password

Set `COIN_PASSWORD=something` in `.env` and restart. The browser asks for it once
(the username can be anything). Recommended before the app runs on the NAS.

---

## 4. Moving to the UGREEN NAS (later)

The app ships with a `Dockerfile` and `docker-compose.yml`. UGREEN NASync (UGOS Pro)
has a **Docker** app that runs it.

1. **Stop** the app on your PC (close the `start.bat` window).
2. On the NAS, create a shared folder for it, e.g. `docker/coin-inventory/data`.
3. Copy everything from `OneDrive\CoinInventory` (`coins.db`, `photos`, `backups`)
   into that NAS folder.
4. Copy this project folder to the NAS (or `git clone` your GitHub repo there), e.g.
   to `docker/coin-inventory/app`.
5. In the UGREEN **Docker** app → **Project** → **Create**: point it at the project folder
   (it uses `docker-compose.yml`). Before starting, edit `docker-compose.yml`:
   - the left side of the `volumes:` line must be the real path of your data folder
     (look it up in UGREEN Files, it is usually under `/volume1/...`)
   - set `COIN_PASSWORD`
6. Start the project and open `http://<nas-ip>:8765` on your PC and phone.
   Re-add the phone home-screen icon with the new address.

From then on the NAS is the only server; your PC doesn't need to be on.
If you'd rather keep OneDrive as an extra backup, the UGREEN Sync & Backup app can copy the NAS
data folder to OneDrive on a schedule (one-way, NAS → OneDrive).

**Without Docker** you can also keep running on the PC and point `COIN_DATA_DIR` at a NAS share
(e.g. `\\NAS\coins`), but running on the NAS itself is more reliable.

---

## Backups

- **Automatic:** a copy of the database is saved in `backups/` once a day when the app is used.
- **Full:** *Data* tab → **Download backup (.zip)** (database + photos).
- **Restore:** stop the app, put `coins.db` (and the `photos` folder from the zip) back in the
  data folder, start the app. To roll back to a daily backup, copy e.g.
  `backups/coins-2026-12-01.db` over `coins.db`.

## Importing an existing spreadsheet

Save it as CSV and use *Data* → **Import CSV**. Columns named like the export work best
(export once to see them). Common names are recognized too: *Name, Type, Year, Mint, Qty,
Cost, Value, Metal, Weight, Grade, Service, Cert, Location, KM, Pick*.
Type values: `coin`, `banknote` (or *paper money/note/currency*), `set`, `token`, `medal`, `bullion`, `other`.

## Tree view

On the Collection page, switch to **Tree** (top right of the list). Pick a grouping from the dropdown,
or **Custom…** to choose up to three levels yourself (country, type, metal, denomination, series, decade,
year, mint mark, strike, grading service, storage location, composition, status).

- Every branch shows its pieces and value; metal branches also show troy ounces and melt value.
  The numbers follow the same set rules as the Summary page.
- Sets open like folders to show their coins. When grouping by **metal**, coins in sets are listed under
  their metal instead, so your silver total includes the silver in proof sets.
- The tree remembers which branches you had open, separately on each device.
- Searching or the Proofs filter opens every matching branch.
- **✎ on a branch renames it everywhere.** For example, change country "USA" to "United States" and every
  coin with "USA" is updated; renaming to a name that already exists merges the two branches.
  Names the app built for you are updated too.

## Metal prices and melt value

Spot prices come from [gold-api.com](https://gold-api.com) (free, no account or key). The app fetches them
when it starts and every 30 minutes while it runs; the **Summary** page shows them with a **Refresh** button.
If the internet is down the last prices are kept, and you can type a price in yourself with **Set**.

For melt value, an item needs a **weight** (the whole coin; pick grams, troy oz, ounces, pennyweight, grains
or kilograms next to the box, or type it, e.g. `1 ozt`, `1/10 oz t`, `8.1 g`; it's stored in grams) and its **metal content**: one row per metal
with a percent, e.g. *Silver 90%, Zinc 5%, Copper balance*. Leave one row's percent blank and it becomes the
**balance** (whatever is left to make 100%). The Composition text is filled in from the rows automatically.

- Melt value adds up every metal with a market price: gold, silver, platinum, palladium and copper.
  Zinc, nickel, manganese, tin, iron/steel and aluminum are weighed but have no price.
- **Quick fill** sets the weight and full alloy for common coins and bars: 90% / 40% / war-nickel silver,
  clad coins, cents, nickels, Silver and Gold Eagles (including their 3% silver), Maples, Krugerrands,
  pre-1933 US gold, Canadian 80% silver, generic bars.
- The Summary page totals each metal across everything you own, including secondary metals
  such as the silver in Gold Eagles. In the tree, each coin sits under its main (most precious) metal.
- In the CSV export the metal content reads like `Silver 90%; Copper balance`, and the same format imports.
- Coins entered before metal content existed were converted automatically: their main metal and fineness
  became the first row. Add the other metals when you like, or re-apply Quick fill.

The form then shows the melt value, with a **Use as value** button.

To keep an item's value tied to the market (good for bullion), set **How is value set?** to
**Follow spot price** and optionally a **Premium over melt %**. Its value then updates with every price refresh.
Melt value is the raw metal at spot; a dealer will usually pay somewhat less, and numismatic coins are often worth more.

`COIN_METAL_CURRENCY` in `.env` switches prices to another currency (EUR, GBP, CAD…).
Keep it in step with `COIN_CURRENCY` (the symbol shown).

## Sets and values

A set (e.g. a 1964 Proof Set, or a Morgan dollar album) is an entry with type **Set**.
Pieces can be linked to it with **Part of set** (or **+ Add piece to this set** on the set's page).

How the totals treat sets:
- A set **with pieces linked** counts as those pieces, not as an extra piece.
  One set holding 10 coins = 10 pieces, 1 set.
- A set **with no pieces listed** (e.g. still sealed) counts as 1 piece.
- If the set has its **own cost or value**, that's used and the pieces' costs or values are left out,
  so nothing is counted twice. If the set has no value, the pieces' values are added up instead.

---

## For development

```
python -m venv .venv
.venv\Scripts\activate          # Windows   (source .venv/bin/activate on Mac/Linux)
pip install -r requirements.txt
python run.py --dev             # auto-reloads on code changes
```

Layout:

```
app/
  config.py      settings (.env / environment variables)
  db.py          SQLite schema and field list
  server.py      Flask JSON API, photos, import/export, backups
  metals.py      spot prices (gold-api.com) and melt values
  static/        the web app (plain HTML/CSS/JS, no build step)
run.py           starts the server (waitress)
start.bat        Windows one-click start
Dockerfile, docker-compose.yml   for the NAS
```

Settings (in `.env` or environment):

| Variable | Default | Meaning |
|---|---|---|
| `COIN_DATA_DIR` | `%OneDrive%\CoinInventory`, else `./data` | where `coins.db`, photos, backups live |
| `COIN_PORT` | `8765` | port |
| `COIN_HOST` | `0.0.0.0` | listen address (`127.0.0.1` = this computer only) |
| `COIN_PASSWORD` | *(none)* | require a password |
| `COIN_CURRENCY` | `$` | currency symbol |
| `COIN_BACKUP_KEEP` | `30` | daily backups to keep |
| `COIN_PHOTO_MAX_PX` | `2000` | longest side of stored photos |
| `COIN_METAL_CURRENCY` | `USD` | currency for spot prices |
| `COIN_METAL_REFRESH_MIN` | `30` | minutes between automatic price updates (0 = manual only) |

Your collection data and `.env` are excluded from git by `.gitignore`.
