"""Configuration, read from environment variables or a .env file.

COIN_DATA_DIR   Folder holding coins.db, photos/ and backups/.
                Default: <OneDrive>/CoinInventory on Windows when OneDrive is
                set up, otherwise ./data next to the project.
                On the NAS (Docker) this is /data, mapped to a shared folder.
COIN_HOST       Address to listen on. 0.0.0.0 lets your phone connect over Wi-Fi.
COIN_PORT       Port, default 8765.
COIN_PASSWORD   Optional. If set, the app asks for this password
                (username can be anything).
COIN_CURRENCY   Display currency symbol, default "$".
COIN_METAL_CURRENCY   Currency for metal spot prices (USD, EUR, GBP, CAD...).
COIN_METAL_REFRESH_MIN  Minutes between automatic spot price updates
                (default 30; 0 turns automatic updates off).
"""
import os
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv():
    env_file = PROJECT_DIR / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()


def _default_data_dir() -> Path:
    onedrive = os.environ.get("OneDrive") or os.environ.get("OneDriveConsumer")
    if onedrive and Path(onedrive).exists():
        return Path(onedrive) / "CoinInventory"
    return PROJECT_DIR / "data"


DATA_DIR = Path(os.environ.get("COIN_DATA_DIR") or _default_data_dir()).expanduser()
DB_PATH = DATA_DIR / "coins.db"
PHOTO_DIR = DATA_DIR / "photos"
BACKUP_DIR = DATA_DIR / "backups"

HOST = os.environ.get("COIN_HOST", "0.0.0.0")
PORT = int(os.environ.get("COIN_PORT", "8765"))
PASSWORD = os.environ.get("COIN_PASSWORD", "")
CURRENCY = os.environ.get("COIN_CURRENCY", "$")
METAL_CURRENCY = (os.environ.get("COIN_METAL_CURRENCY") or "USD").upper()
METAL_REFRESH_MIN = float(os.environ.get("COIN_METAL_REFRESH_MIN") or 30)

# Keep this many automatic daily backups.
BACKUP_KEEP = int(os.environ.get("COIN_BACKUP_KEEP", "30"))
# Longest side of stored photos, in pixels (phone photos are huge).
PHOTO_MAX_PX = int(os.environ.get("COIN_PHOTO_MAX_PX", "2000"))
THUMB_MAX_PX = 400

for d in (DATA_DIR, PHOTO_DIR, BACKUP_DIR):
    d.mkdir(parents=True, exist_ok=True)
