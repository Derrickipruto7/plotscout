"""Small geometry helpers. Plots are tiny, so a local metre grid around the plot is accurate enough."""
from __future__ import annotations

import math
from typing import Any, Dict, Tuple

import numpy as np
import shapely
from shapely.geometry import Point, Polygon, box, mapping, shape

KENYA = (-4.95, 33.85, 5.15, 42.0)  # south, west, north, east (generous bounds)


class Proj:
    """Equirectangular projection centred on (lat0, lon0). Error is well under 1% within ~10 km."""

    def __init__(self, lat0: float, lon0: float):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111_320.0 * math.cos(math.radians(lat0))
        self.ky = 110_574.0

    def fwd(self, geom):
        return shapely.transform(
            geom, lambda a: np.column_stack(((a[:, 0] - self.lon0) * self.kx, (a[:, 1] - self.lat0) * self.ky))
        )

    def xy_to_lonlat(self, x: float, y: float) -> Tuple[float, float]:
        return x / self.kx + self.lon0, y / self.ky + self.lat0


def in_kenya(lat: float, lon: float) -> bool:
    s, w, n, e = KENYA
    return s <= lat <= n and w <= lon <= e


def plot_from_geojson(geometry: Dict[str, Any]):
    """Validate a GeoJSON Point or Polygon (lon/lat order) and return a shapely geometry."""
    if not isinstance(geometry, dict) or geometry.get("type") not in ("Point", "Polygon"):
        raise ValueError("Mark the plot as a pin or a drawn boundary.")
    try:
        g = shape(geometry)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("That plot shape isn't valid.") from exc
    if g.geom_type == "Polygon":
        if len(g.exterior.coords) - 1 > 500:
            raise ValueError("The boundary has too many points (max 500).")
        if not g.is_valid:
            # Repairing silently could drop part of the plot, so ask for a redraw.
            raise ValueError("The boundary crosses itself. Redraw it without crossing lines.")
    c = g.centroid
    if not in_kenya(c.y, c.x):
        raise ValueError("This tool is tuned for locations in Kenya. Move the pin inside Kenya.")
    return g


def bbox_around(geom, margin_m: float, proj: Proj) -> Tuple[float, float, float, float]:
    """(south, west, north, east) covering the plot plus a margin in metres."""
    minx, miny, maxx, maxy = proj.fwd(geom).bounds
    w, s = proj.xy_to_lonlat(minx - margin_m, miny - margin_m)
    e, n = proj.xy_to_lonlat(maxx + margin_m, maxy + margin_m)
    return s, w, n, e


def clip_for_output(geom, bbox: Tuple[float, float, float, float]):
    """Clip a lon/lat geometry to the query box and return GeoJSON (or None)."""
    s, w, n, e = bbox
    try:
        out = geom.intersection(box(w, s, e, n))
    except Exception:  # noqa: BLE001
        return None
    if out.is_empty:
        return None
    out = shapely.set_precision(out, 1e-6)
    return mapping(out)
