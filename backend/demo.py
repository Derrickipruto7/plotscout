"""Invented map features placed around a point, so the app can be tried without internet.

Everything here is FAKE. Results in demo mode are labelled as such in the UI.
"""
from __future__ import annotations

from typing import List

from .geo import Proj


def elements(lat: float, lon: float) -> List[dict]:
    p = Proj(lat, lon)

    def pts(*xy):
        out = []
        for x, y in xy:
            lo, la = p.xy_to_lonlat(x, y)
            out.append({"lat": la, "lon": lo})
        return out

    def way(i, tags, *xy):
        return {"type": "way", "id": i, "tags": tags, "geometry": pts(*xy)}

    return [
        way(1, {"waterway": "river", "name": "Demo River"}, (-400, 22), (-100, 28), (0, 24), (200, 30), (400, 26)),
        way(2, {"highway": "primary", "ref": "A104", "name": "Demo Highway"}, (-400, -26), (0, -24), (400, -28)),
        way(3, {"power": "line", "voltage": "132000", "name": "Demo 132kV line"}, (45, -300), (55, 0), (60, 300)),
        way(4, {"landuse": "forest", "name": "Demo Forest"}, (-420, -60), (-190, -60), (-190, 160), (-420, 160), (-420, -60)),
        way(5, {"natural": "wetland", "name": "Demo Wetland"}, (-90, 70), (40, 70), (40, 150), (-90, 150), (-90, 70)),
    ]
