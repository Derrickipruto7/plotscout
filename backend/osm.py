"""Public map data from OpenStreetMap (Overpass API): fetch, cache, and turn into typed features."""
from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import httpx
from shapely.geometry import LineString, Polygon
from shapely.ops import polygonize, unary_union

from . import config

ROAD_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary"}

QUERY = """[out:json][timeout:40];
(
  way["waterway"~"^(river|stream|canal|drain)$"]({b});
  way["waterway"="riverbank"]({b});
  way["natural"~"^(water|wetland|wood|coastline)$"]({b});
  relation["natural"~"^(water|wetland|wood)$"]({b});
  way["landuse"~"^(forest|reservoir)$"]({b});
  relation["landuse"~"^(forest|reservoir)$"]({b});
  way["boundary"="protected_area"]({b});
  relation["boundary"~"^(protected_area|national_park)$"]({b});
  way["leisure"="nature_reserve"]({b});
  relation["leisure"="nature_reserve"]({b});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"]({b});
  way["power"~"^(line|minor_line)$"]({b});
  way["railway"="rail"]({b});
  way["aeroway"~"^(aerodrome|runway)$"]({b});
  relation["aeroway"="aerodrome"]({b});
);
out geom;"""

AREA_KINDS = {"water_area", "wetland", "protected", "forest", "aero_area"}


@dataclass
class Feature:
    kind: str  # water_line, water_area, wetland, forest, protected, road, power, rail, aero, aero_area, coast
    subtype: str
    name: str
    tags: Dict[str, str]
    geom: Any  # shapely geometry in lon/lat


def classify(t: Dict[str, str]) -> Optional[Tuple[str, str]]:
    if t.get("natural") == "coastline":
        return "coast", "coastline"
    if t.get("waterway") in ("river", "stream", "canal", "drain"):
        return "water_line", t["waterway"]
    if t.get("waterway") == "riverbank" or t.get("natural") == "water" or t.get("landuse") == "reservoir":
        return "water_area", t.get("water") or t.get("natural") or "water"
    if t.get("natural") == "wetland":
        return "wetland", t.get("wetland", "wetland")
    if t.get("boundary") in ("protected_area", "national_park") or t.get("leisure") == "nature_reserve":
        return "protected", t.get("protect_class", t.get("boundary", "protected"))
    if t.get("landuse") == "forest" or t.get("natural") == "wood":
        return "forest", "forest"
    hw = (t.get("highway") or "").replace("_link", "")
    if hw in ROAD_CLASSES:
        return "road", hw
    if t.get("power") in ("line", "minor_line"):
        return "power", t["power"]
    if t.get("railway") == "rail":
        return "rail", "rail"
    if t.get("aeroway") == "runway":
        return "aero", "runway"
    if t.get("aeroway") == "aerodrome":
        return "aero_area", "aerodrome"
    return None


def _coords(geometry: List[dict]) -> List[Tuple[float, float]]:
    return [(p["lon"], p["lat"]) for p in geometry]


def _way_geom(kind: str, coords: List[Tuple[float, float]]):
    if len(coords) < 2:
        return None
    if kind in AREA_KINDS and len(coords) >= 4 and coords[0] == coords[-1]:
        g = Polygon(coords)
        return g if g.is_valid else g.buffer(0)
    return LineString(coords)


def _relation_geom(el: dict):
    lines = []
    for m in el.get("members", []):
        if m.get("type") == "way" and m.get("role", "outer") in ("outer", "") and m.get("geometry"):
            c = _coords(m["geometry"])
            if len(c) >= 2:
                lines.append(LineString(c))
    if not lines:
        return None
    polys = list(polygonize(unary_union(lines)))
    if not polys:
        return None
    merged = unary_union(polys)
    return merged if merged.is_valid else merged.buffer(0)


def parse(elements: List[dict]) -> List[Feature]:
    out: List[Feature] = []
    for el in elements:
        tags = el.get("tags") or {}
        cls = classify(tags)
        if not cls:
            continue
        kind, sub = cls
        try:
            if el.get("type") == "way" and el.get("geometry"):
                g = _way_geom(kind, _coords(el["geometry"]))
            elif el.get("type") == "relation":
                g = _relation_geom(el)
            else:
                g = None
        except Exception:  # noqa: BLE001 - one bad shape shouldn't sink the whole check
            g = None
        if g is None or g.is_empty:
            continue
        out.append(Feature(kind, sub, tags.get("name") or tags.get("ref") or "", tags, g))
    return out


# ------------------------------------------------------------------ fetching
def _cache_path(bbox: Tuple[float, float, float, float]):
    key = ",".join(f"{v:.3f}" for v in bbox)
    return config.CACHE / ("overpass_" + hashlib.sha1(key.encode()).hexdigest()[:16] + ".json")


def fetch_elements(bbox: Tuple[float, float, float, float], center: Tuple[float, float]) -> List[dict]:
    """center is (lat, lon); only used by demo mode."""
    if config.DEMO:
        from . import demo

        return demo.elements(*center)
    # round outward to ~110 m so nearby checks share a cache entry
    s, w, n, e = bbox
    rb = (round(s - 0.0005, 3), round(w - 0.0005, 3), round(n + 0.0005, 3), round(e + 0.0005, 3))
    path = _cache_path(rb)
    if path.exists() and time.time() - path.stat().st_mtime < config.CACHE_HOURS * 3600:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            pass
    q = QUERY.format(b=",".join(str(v) for v in rb))
    last = "no server answered"
    for url in config.OVERPASS_URLS:
        try:
            r = httpx.post(url, data={"data": q}, headers={"User-Agent": config.USER_AGENT}, timeout=60)
            if r.status_code == 200:
                els = r.json().get("elements", [])
                path.write_text(json.dumps(els), encoding="utf-8")
                return els
            last = f"{url} replied {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            last = f"{url}: {type(exc).__name__}"
    raise RuntimeError(f"The public map data service is busy or unreachable ({last}). Try again in a minute.")
