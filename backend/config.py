"""Settings (environment variables, optional .env file)."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv() -> None:
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv()


def get(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


DATA = Path(get("PLOTSCOUT_DATA", str(ROOT / "data")))
CACHE = DATA / "cache"
CACHE.mkdir(parents=True, exist_ok=True)

# Demo mode: invented map features around whatever you click, no internet needed. For trying the app only.
DEMO = get("PLOTSCOUT_DEMO") == "1"

OVERPASS_URLS = [u for u in get(
    "OVERPASS_URLS",
    "https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter",
).split(",") if u]
NOMINATIM_URL = get("NOMINATIM_URL", "https://nominatim.openstreetmap.org/search")
ELEVATION_URL = get("ELEVATION_URL", "https://api.open-meteo.com/v1/elevation")
USER_AGENT = get("PLOTSCOUT_USER_AGENT", "PlotScout/1.0 (self-hosted plot due-diligence tool)")
CACHE_HOURS = int(get("PLOTSCOUT_CACHE_HOURS", "24"))
MAX_PLOT_HA = float(get("PLOTSCOUT_MAX_PLOT_HA", "2000"))
