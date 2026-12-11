"""Turn a plot + nearby map features into flags (findings)."""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from shapely.ops import nearest_points

from . import elevation, rules
from .geo import Proj, bbox_around, clip_for_output
from .osm import Feature

SEV_ORDER = {"high": 0, "review": 1, "info": 2}
ACRE_M2 = 4046.8564224

Eval = Optional[Tuple[str, str, str, str]]  # severity, title, detail, rule note


def _tier(d: float, t: Dict[str, float]) -> Optional[str]:
    for sev in ("high", "review", "info"):
        if sev in t and d <= t[sev]:
            return sev
    return None


def _nm(f: Feature, fallback: str) -> str:
    return f.name if f.name else fallback


def _m(d: float) -> str:
    return "touches or overlaps the plot" if d <= 0.5 else f"about {d:,.0f} m away"


# ----------------------------------------------------------------- evaluators (one per category)
def ev_water(f: Feature, d: float) -> Eval:
    allow = rules.WATER_ALLOWANCE.get(f.subtype, 2.0)
    eff = max(0.0, d - allow)
    sev = _tier(eff, rules.WATER_LINE)
    if not sev:
        return None
    if f.subtype == "drain" and sev == "high":
        sev = "review"
    label = {"river": "River", "stream": "Stream", "canal": "Canal", "drain": "Drain"}.get(f.subtype, "Watercourse")
    title = f"{_nm(f, label)}: {'runs through or right beside the plot' if eff <= 0.5 else f'about {eff:,.0f} m from the plot'}"
    detail = (
        "Kenyan rules set a riparian reserve along rivers, typically 6 to 30 m from the highest water mark "
        "(Water Quality Regulations 2006, Wetlands Regulations 2009), and other laws use different widths. "
        "Structures inside a riparian reserve have been demolished. Ask the Water Resources Authority (WRA) or NEMA which "
        "width applies to this river, and have a licensed surveyor mark it on the ground."
    )
    rule = (
        f"Distance is measured from the mapped centre line minus {allow:.0f} m (rough half-width of a {label.lower()}) "
        f"to approximate the bank. Flags at {rules.WATER_LINE['high']} m, {rules.WATER_LINE['review']} m and {rules.WATER_LINE['info']} m."
    )
    return sev, title, detail, rule


def ev_waterbody(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.WATER_AREA)
    if not sev:
        return None
    title = f"{_nm(f, 'Lake, pond or dam')}: {_m(d)}"
    detail = (
        "Lake shores and dams have riparian reserves too, commonly 6 to 30 m. A plot that overlaps open water, or may flood "
        "when water levels rise, can be unusable. Check the shoreline with WRA/NEMA and a surveyor."
    )
    return sev, title, detail, f"Flags at {rules.WATER_AREA['high']} m, {rules.WATER_AREA['review']} m and {rules.WATER_AREA['info']} m from the mapped edge."


def ev_wetland(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.WETLAND)
    if not sev:
        return None
    title = f"{_nm(f, 'Wetland')}: {_m(d)}"
    detail = (
        "Wetlands are protected under the Wetlands Regulations 2009. Building on or near them usually needs NEMA approval, "
        "and the ground often floods or is unstable. Ask NEMA and the county physical planning office before buying."
    )
    return sev, title, detail, f"Flags when overlapping, within {rules.WETLAND['review']} m, or within {rules.WETLAND['info']} m."


def ev_protected(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.PROTECTED)
    if not sev:
        return None
    title = f"{_nm(f, 'Protected area')}: {_m(d)}"
    detail = (
        "Parks, forest reserves and conservancies generally can't be privately owned or built on. Map boundaries are "
        "approximate, so confirm the exact boundary from the gazette notice with KWS, KFS or the conservancy."
    )
    return sev, title, detail, f"Flags when overlapping or within {rules.PROTECTED['review']} m of the mapped boundary."


def ev_forest(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.FOREST)
    if not sev:
        return None
    title = f"{_nm(f, 'Forest or woodland')}: {_m(d)}"
    detail = (
        "Mapped as forest or woodland. It might be a gazetted forest (Kenya Forest Service), a community forest, or a private "
        "plantation, and the rules differ for each. Confirm which with the Kenya Forest Service."
    )
    return sev, title, detail, "Flags when overlapping, or info within 50 m."


def ev_road(f: Feature, d: float) -> Eval:
    screen = rules.ROAD_SCREEN.get(f.subtype)
    if not screen:
        return None
    sev = "high" if d <= screen / 2 else "review" if d <= screen else "info" if d <= screen * 2 else None
    if not sev:
        return None
    ref = f.tags.get("ref")
    nm = f.name or (f"{f.subtype.title()} road" + (f" {ref}" if ref else ""))
    title = f"{nm}: {'crosses the plot' if d <= 0.5 else f'about {d:,.0f} m from the plot'}"
    detail = (
        "Road reserves are set road by road and nothing may be built inside them. The distances used here are rough screening "
        "distances from the road's centre line, not legal widths. Ask the road authority (KeNHA national, KeRRA rural, KURA urban, "
        "or the county) for the gazetted reserve width, and have the surveyor check the plot's frontage and any planned road expansion."
    )
    rule = f"For a {f.subtype} road: high within {screen / 2:.0f} m, check within {screen} m, note within {screen * 2} m of the centre line (assumption)."
    return sev, title, detail, rule


def ev_power(f: Feature, d: float) -> Eval:
    t = rules.POWER_MINOR if f.subtype == "minor_line" else rules.POWER_LINE
    sev = _tier(d, t)
    if not sev:
        return None
    kv = ""
    try:
        v = int(str(f.tags.get("voltage", "")).split(";")[0])
        kv = f" ({v / 1000:g} kV)"
    except ValueError:
        pass
    label = "Distribution line" if f.subtype == "minor_line" else "Power line"
    title = f"{_nm(f, label)}{kv}: {'crosses the plot' if d <= 0.5 else f'about {d:,.0f} m from the plot'}"
    detail = (
        "Power lines have a wayleave, a strip where building is restricted. KETRACO describes cross-country transmission corridors "
        "of roughly 30 to 46 m and roadside lines of roughly 8 to 13 m, and says these are averages, not limits. KPLC or KETRACO can "
        "confirm the wayleave and any restriction registered against the land."
    )
    rule = f"Distances from the line's centre: high within {t['high']} m, check within {t['review']} m, note within {t['info']} m (derived from KETRACO ranges)."
    return sev, title, detail, rule


def ev_rail(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.RAIL)
    if not sev:
        return None
    title = f"Railway: {'crosses the plot' if d <= 0.5 else f'about {d:,.0f} m from the plot'}"
    detail = "Railway land has a protected reserve and noise or vibration impact. Ask Kenya Railways Corporation for the reserve width on this stretch."
    return sev, title, detail, f"Screening distances from the track: {rules.RAIL['high']} m, {rules.RAIL['review']} m, {rules.RAIL['info']} m (assumption)."


def ev_aero(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.AERO)
    if not sev:
        return None
    title = f"{_nm(f, 'Airfield')}: {_m(d)}"
    detail = "Land close to an airfield can have height limits and aircraft noise. Check with the Kenya Civil Aviation Authority (KCAA) before building."
    return sev, title, detail, f"Flags when overlapping or within {rules.AERO['review']} m."


def ev_coast(f: Feature, d: float) -> Eval:
    sev = _tier(d, rules.COAST)
    if not sev:
        return None
    title = f"Ocean shore: about {d:,.0f} m away"
    detail = (
        "Shoreline land involves public beach access and building setbacks. A 2018 draft amendment to the wetlands regulations proposed "
        "60 m for the Indian Ocean shore. Ask NEMA and the county physical planning office what applies here."
    )
    return sev, title, detail, f"Screening distances from the mapped shoreline: {rules.COAST['high']} m, {rules.COAST['review']} m, {rules.COAST['info']} m."


EVALUATORS: Dict[str, Tuple[Tuple[str, ...], Callable[[Feature, float], Eval]]] = {
    "water": (("water_line",), ev_water),
    "waterbody": (("water_area",), ev_waterbody),
    "wetland": (("wetland",), ev_wetland),
    "protected": (("protected",), ev_protected),
    "forest": (("forest",), ev_forest),
    "road": (("road",), ev_road),
    "power": (("power",), ev_power),
    "rail": (("rail",), ev_rail),
    "aero": (("aero", "aero_area"), ev_aero),
    "coast": (("coast",), ev_coast),
}


# ----------------------------------------------------------------- terrain
def _terrain(proj: Proj, plot_m, items: List[Tuple[Feature, Any]], use_net: bool) -> Tuple[Dict[str, Any], List[dict]]:
    out: Dict[str, Any] = {"available": False}
    findings: List[dict] = []
    c = plot_m.centroid
    step = rules.GRID_STEP_M
    pts_m = [(c.x + dx * step, c.y + dy * step) for dy in (-1, 0, 1) for dx in (-1, 0, 1)]

    # nearest watercourse point within range, for the "low ground near water" screen
    water_pt = None
    water_d = None
    for f, g in items:
        if f.kind == "water_line" and f.subtype in ("river", "stream", "canal"):
            d = c.distance(g)
            if d <= rules.FLOOD_MAX_DISTANCE_M and (water_d is None or d < water_d):
                water_d = d
                p = nearest_points(c, g)[1]
                water_pt = (p.x, p.y)
    pts = list(pts_m) + ([water_pt] if water_pt else [])
    lonlat = [proj.xy_to_lonlat(x, y) for x, y in pts]
    z = elevation.sample(lonlat) if use_net else None
    if not z:
        return out, findings

    zc = z[4]
    gx = (z[5] - z[3]) / (2 * step)
    gy = (z[7] - z[1]) / (2 * step)
    slope = math.hypot(gx, gy) * 100
    out.update({"available": True, "elevation_m": round(zc), "slope_pct": round(slope, 1)})

    sev = (
        "high" if slope >= rules.SLOPE_PCT["high"]
        else "review" if slope >= rules.SLOPE_PCT["review"]
        else "info" if slope >= rules.SLOPE_PCT["info"]
        else None
    )
    if sev:
        findings.append({
            "category": "slope", "severity": sev,
            "title": f"Steep ground: about {slope:.0f}% slope",
            "detail": (
                "Steep plots cost more to build on and can be prone to erosion or landslides after heavy rain. This screen uses "
                "about 90 m elevation data averaged over roughly 180 m, so small slopes, cuttings and terraces aren't captured. "
                "Ask a surveyor or engineer for a site assessment before buying."
            ),
            "distance_m": None, "name": "",
            "rule": f"Slope flags at {rules.SLOPE_PCT['info']}%, {rules.SLOPE_PCT['review']}% and {rules.SLOPE_PCT['high']}%.",
            "geometry": None,
        })
    if water_pt and len(z) > 9:
        height = zc - z[9]
        out["height_above_water_m"] = round(height, 1)
        out["distance_to_water_m"] = round(water_d)
        fs = "review" if height <= rules.FLOOD_HEIGHT_M["review"] else "info" if height <= rules.FLOOD_HEIGHT_M["info"] else None
        if fs:
            findings.append({
                "category": "flood", "severity": fs,
                "title": f"Low ground near a watercourse: about {max(height, 0):.0f} m above it, {water_d:,.0f} m away",
                "detail": (
                    "Plots only a few metres above a nearby river or stream can flood in heavy rain. The elevation data is coarse "
                    "(about 90 m cells, errors of several metres are possible), so treat this as a prompt, not a measurement. "
                    "Ask neighbours about past floods, visit after heavy rain if you can, and check flood maps with WRA or the county."
                ),
                "distance_m": round(water_d), "name": "",
                "rule": f"Flags when the plot is within {rules.FLOOD_MAX_DISTANCE_M} m of a river and no more than {rules.FLOOD_HEIGHT_M['review']:g} m (check) or {rules.FLOOD_HEIGHT_M['info']:g} m (note) above it.",
                "geometry": None,
            })
    return out, findings


# ----------------------------------------------------------------- main entry
def run(plot_ll, features: List[Feature], proj: Proj, use_net: bool = True) -> Dict[str, Any]:
    plot_m = proj.fwd(plot_ll)
    search_bbox = bbox_around(plot_ll, rules.SEARCH_MARGIN_M, proj)
    items = [(f, proj.fwd(f.geom)) for f in features]

    findings: List[dict] = []
    for cat, (kinds, fn) in EVALUATORS.items():
        best = None
        n_other = 0
        for f, g in items:
            if f.kind not in kinds:
                continue
            d = plot_m.distance(g)
            r = fn(f, d)
            if not r:
                continue
            key = (SEV_ORDER[r[0]], d)
            if best is None or key < best[0]:
                if best is not None:
                    n_other += 1
                best = (key, f, d, r)
            else:
                n_other += 1
        if best:
            _, f, d, (sev, title, detail, rule) = best
            if n_other:
                detail += f" ({n_other} more {'feature' if n_other == 1 else 'features'} of this type also flagged nearby.)"
            findings.append({
                "category": cat, "severity": sev, "title": title, "detail": detail,
                "distance_m": round(d), "name": f.name, "rule": rule,
                "geometry": clip_for_output(f.geom, search_bbox),
            })

    terrain, tfind = _terrain(proj, plot_m, items, use_net)
    findings += tfind
    findings.sort(key=lambda x: (SEV_ORDER[x["severity"]], x["distance_m"] if x["distance_m"] is not None else 1e9))
    for i, f in enumerate(findings, 1):
        f["id"] = i

    counts = {s: sum(1 for f in findings if f["severity"] == s) for s in ("high", "review", "info")}
    found_cats = {f["category"] for f in findings}
    checks = []
    for cat, label, searched in rules.CHECKS:
        if cat in ("slope", "flood") and not terrain.get("available"):
            status = "unavailable"
        else:
            status = "found" if cat in found_cats else "clear"
        checks.append({"category": cat, "label": label, "status": status, "searched_m": searched})

    kinds = [f.kind for f in features]
    cov = {
        "roads": kinds.count("road"), "waterways": kinds.count("water_line"), "water_bodies": kinds.count("water_area"),
        "wetlands": kinds.count("wetland"), "forests": kinds.count("forest"), "protected": kinds.count("protected"),
        "power": kinds.count("power"), "rail": kinds.count("rail"),
    }
    cov["sparse"] = (cov["roads"] + cov["waterways"] + cov["water_bodies"] + cov["power"]) == 0

    if counts["high"]:
        overall = {"level": "high", "label": "Serious flags", "message": "Don't pay anything until each flag is checked with the right authority and a licensed surveyor."}
    elif counts["review"]:
        overall = {"level": "review", "label": "Needs checking", "message": "Some points need checking before you commit."}
    else:
        overall = {"level": "clear", "label": "No flags found", "message": "No flags in the public map data we checked. This is not a clearance: maps can be incomplete, and ownership and legal status need an official search."}

    c = plot_ll.centroid
    area = plot_m.area if plot_ll.geom_type == "Polygon" else 0.0
    return {
        "demo": False,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "plot": {
            "type": plot_ll.geom_type,
            "centroid": {"lat": round(c.y, 6), "lon": round(c.x, 6)},
            "area_m2": round(area), "area_acres": round(area / ACRE_M2, 2), "area_ha": round(area / 10_000, 2),
            "is_point": plot_ll.geom_type == "Point",
        },
        "overall": overall,
        "counts": counts,
        "findings": findings,
        "checks": checks,
        "coverage": cov,
        "terrain": terrain,
        "disclaimer": rules.DISCLAIMER,
    }
