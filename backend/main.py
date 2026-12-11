"""PlotScout API + static frontend.   Run:  uvicorn backend.main:app --port 8000"""
from __future__ import annotations

from typing import Any, Dict, Optional

import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import analyze, config, geo, osm, rules

app = FastAPI(title="PlotScout", version="1.0.0")

DEMO_PLACES = [
    {"name": "Nairobi", "lat": -1.2864, "lon": 36.8172},
    {"name": "Nakuru", "lat": -0.3031, "lon": 36.0800},
    {"name": "Kisumu", "lat": -0.0917, "lon": 34.7680},
    {"name": "Mombasa", "lat": -4.0435, "lon": 39.6682},
    {"name": "Eldoret", "lat": 0.5143, "lon": 35.2698},
    {"name": "Kitengela", "lat": -1.4750, "lon": 36.9600},
    {"name": "Thika", "lat": -1.0332, "lon": 37.0693},
]


@app.get("/api/status")
def status() -> dict:
    return {"demo": config.DEMO, "disclaimer": rules.DISCLAIMER, "version": app.version}


class CheckRequest(BaseModel):
    geometry: Dict[str, Any]
    terrain: bool = True


@app.post("/api/check")
def check(req: CheckRequest) -> dict:
    try:
        plot = geo.plot_from_geojson(req.geometry)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    c = plot.centroid
    proj = geo.Proj(c.y, c.x)
    area_ha = proj.fwd(plot).area / 10_000 if plot.geom_type == "Polygon" else 0
    if area_ha > config.MAX_PLOT_HA:
        raise HTTPException(400, f"That area is very large ({area_ha:,.0f} ha). Draw just the plot you're considering.")
    bbox = geo.bbox_around(plot, rules.SEARCH_MARGIN_M, proj)
    try:
        elements = osm.fetch_elements(bbox, (c.y, c.x))
    except RuntimeError as exc:
        raise HTTPException(502, str(exc))
    result = analyze.run(plot, osm.parse(elements), proj, use_net=req.terrain)
    result["demo"] = config.DEMO
    return result


@app.get("/api/geocode")
def geocode(q: str = Query(min_length=2, max_length=100)) -> list:
    if config.DEMO:
        ql = q.lower()
        return [p for p in DEMO_PLACES if ql in p["name"].lower()][:6]
    try:
        r = httpx.get(
            config.NOMINATIM_URL,
            params={"q": q, "format": "jsonv2", "countrycodes": "ke", "limit": 6},
            headers={"User-Agent": config.USER_AGENT},
            timeout=10,
        )
        r.raise_for_status()
        return [{"name": x.get("display_name", "")[:120], "lat": float(x["lat"]), "lon": float(x["lon"])} for x in r.json()]
    except Exception:  # noqa: BLE001
        raise HTTPException(502, "Place search is unavailable right now. Drop a pin on the map instead.")


app.mount("/", StaticFiles(directory=config.ROOT / "frontend", html=True), name="frontend")
