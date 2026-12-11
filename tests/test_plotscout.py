import os
import sys
import tempfile
from pathlib import Path

import pytest

os.environ["PLOTSCOUT_DATA"] = tempfile.mkdtemp(prefix="plotscout_test_")
os.environ["PLOTSCOUT_DEMO"] = ""
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from backend import analyze, config, elevation, geo, osm, rules  # noqa: E402
from backend.main import app  # noqa: E402

LAT, LON = -0.3031, 36.0800
client = TestClient(app)


def els(*items):
    """Build Overpass-style elements from (tags, [(x_m, y_m), ...]) around the test point."""
    p = geo.Proj(LAT, LON)
    out = []
    for i, (tags, xy) in enumerate(items, 1):
        pts = [{"lon": p.xy_to_lonlat(x, y)[0], "lat": p.xy_to_lonlat(x, y)[1]} for x, y in xy]
        out.append({"type": "way", "id": i, "tags": tags, "geometry": pts})
    return out


def square(half=15.0):
    p = geo.Proj(LAT, LON)
    ring = [p.xy_to_lonlat(x, y) for x, y in [(-half, -half), (half, -half), (half, half), (-half, half), (-half, -half)]]
    return {"type": "Polygon", "coordinates": [[list(pt) for pt in ring]]}


def check(monkeypatch, elements, geometry=None, z=None):
    monkeypatch.setattr(osm, "fetch_elements", lambda bbox, center: elements)
    monkeypatch.setattr(elevation, "sample", lambda pts: z)
    return client.post("/api/check", json={"geometry": geometry or square()})


def cats(res):
    return {(f["category"], f["severity"]) for f in res.json()["findings"]}


# ---------------------------------------------------------------- classification & parsing
def test_classify_and_parse_closed_way_and_relation():
    assert osm.classify({"waterway": "river"}) == ("water_line", "river")
    assert osm.classify({"highway": "primary_link"}) == ("road", "primary")
    assert osm.classify({"highway": "residential"}) is None
    assert osm.classify({"natural": "wetland"})[0] == "wetland"
    ring = [(0, 0), (0.001, 0), (0.001, 0.001), (0, 0.001), (0, 0)]
    way = {"type": "way", "tags": {"landuse": "forest"}, "geometry": [{"lon": x, "lat": y} for x, y in ring]}
    rel = {"type": "relation", "tags": {"boundary": "protected_area", "name": "Reserve"},
           "members": [{"type": "way", "role": "outer", "geometry": [{"lon": x, "lat": y} for x, y in ring[:3]]},
                       {"type": "way", "role": "outer", "geometry": [{"lon": x, "lat": y} for x, y in ring[2:]]}]}
    feats = osm.parse([way, rel, {"type": "node", "tags": {"waterway": "river"}}, {"type": "way", "tags": {"foo": "bar"}, "geometry": []}])
    assert [f.kind for f in feats] == ["forest", "protected"]
    assert feats[0].geom.geom_type == "Polygon" and feats[1].geom.geom_type in ("Polygon", "MultiPolygon")


# ---------------------------------------------------------------- findings
def test_nothing_nearby_is_clear_and_says_not_a_clearance(monkeypatch):
    r = check(monkeypatch, [], z=None)
    j = r.json()
    assert r.status_code == 200 and j["overall"]["level"] == "clear" and j["findings"] == []
    assert "not a clearance" in j["overall"]["message"]
    assert j["coverage"]["sparse"] is True
    assert {c["status"] for c in j["checks"] if c["category"] in ("slope", "flood")} == {"unavailable"}


def test_river_tiers_use_bank_allowance(monkeypatch):
    # river centre line 40 m away: bank ~30 m away -> "review" (inside the 30 m max reserve)
    r = check(monkeypatch, els(({"waterway": "river"}, [(-200, 55), (200, 55)])))
    assert ("water", "review") in cats(r)
    # 25 m from the plot edge centre line: bank ~15 m -> still review; 14 m -> bank 4 m -> high
    r = check(monkeypatch, els(({"waterway": "river"}, [(-200, 29), (200, 29)])))
    assert ("water", "high") in cats(r)
    # far away: nothing
    r = check(monkeypatch, els(({"waterway": "river"}, [(-200, 400), (200, 400)])))
    assert not any(c == "water" for c, _ in cats(r))


def test_drain_never_serious(monkeypatch):
    r = check(monkeypatch, els(({"waterway": "drain"}, [(-200, 0), (200, 0)])))
    assert ("water", "review") in cats(r) and ("water", "high") not in cats(r)


def test_plot_inside_wetland_forest_and_protected_area(monkeypatch):
    big = [(-100, -100), (100, -100), (100, 100), (-100, 100), (-100, -100)]
    r = check(monkeypatch, els(({"natural": "wetland"}, big), ({"landuse": "forest"}, big), ({"boundary": "protected_area", "name": "Test Reserve"}, big)))
    found = cats(r)
    assert ("wetland", "high") in found and ("protected", "high") in found and ("forest", "review") in found
    titles = " ".join(f["title"] for f in r.json()["findings"])
    assert "Test Reserve" in titles


def test_road_and_power_line_screening(monkeypatch):
    r = check(monkeypatch, els(({"highway": "primary"}, [(-200, 30), (200, 30)]),
                              ({"power": "line", "voltage": "132000"}, [(30, -200), (30, 200)])))
    found = cats(r)
    assert ("road", "review") in found  # 15 m from plot edge: inside primary screening (25) but beyond 12.5 -> review
    assert ("power", "review") in found or ("power", "high") in found
    # residential streets are ignored, minor power uses tighter distances
    r = check(monkeypatch, els(({"highway": "residential"}, [(-200, 16), (200, 16)]), ({"power": "minor_line"}, [(40, -200), (40, 200)])))
    assert r.json()["findings"] == []


def test_slope_and_flood_from_elevation(monkeypatch):
    river = els(({"waterway": "river"}, [(-300, 120), (300, 120)]))
    # 3x3 grid, steep to the north: 90 m cells rising 60 m per row -> 66% slope; water point 2 m below the plot
    z = [100, 100, 100, 160, 160, 160, 220, 220, 220, 158.0]
    r = check(monkeypatch, river, z=z)
    j = r.json()
    assert ("slope", "high") in cats(r) and ("flood", "review") in cats(r)
    assert j["terrain"]["available"] and j["terrain"]["slope_pct"] > 60 and j["terrain"]["height_above_water_m"] == 2.0


def test_severity_ordering_and_overall(monkeypatch):
    r = check(monkeypatch, els(({"natural": "wetland"}, [(-100, -100), (100, -100), (100, 100), (-100, 100), (-100, -100)]),
                              ({"landuse": "forest"}, [(-100, -100), (100, -100), (100, 100), (-100, 100), (-100, -100)])))
    sevs = [f["severity"] for f in r.json()["findings"]]
    assert sevs == sorted(sevs, key=lambda s: ["high", "review", "info"].index(s))
    assert r.json()["overall"]["level"] == "high"


def test_point_plot_and_area_numbers(monkeypatch):
    r = check(monkeypatch, [], geometry={"type": "Point", "coordinates": [LON, LAT]})
    assert r.json()["plot"]["is_point"] is True
    j = check(monkeypatch, []).json()["plot"]
    assert j["area_m2"] == pytest.approx(900, rel=0.02) and j["area_acres"] == pytest.approx(0.22, abs=0.01)


def test_feature_names_pass_through_as_data_only(monkeypatch):
    evil = '<img src=x onerror=alert(1)>'
    r = check(monkeypatch, els(({"waterway": "river", "name": evil}, [(-200, 0), (200, 0)])))
    assert evil in r.json()["findings"][0]["title"]  # sent as plain JSON; the UI inserts it with textContent


# ---------------------------------------------------------------- validation & errors
@pytest.mark.parametrize("geometry,msg", [
    ({"type": "Point", "coordinates": [2.35, 48.85]}, "Kenya"),
    ({"type": "LineString", "coordinates": [[36, 0], [36.1, 0.1]]}, "pin or a drawn boundary"),
    ({"type": "Polygon", "coordinates": [[[36, 0], [36.001, 0.001], [36.001, 0], [36, 0.001], [36, 0]]]}, "crosses itself"),
    ({"type": "Polygon", "coordinates": [[[36, 0], [37, 0], [37, 1], [36, 1], [36, 0]]]}, "very large"),
])
def test_bad_geometry_is_rejected_with_a_clear_message(geometry, msg, monkeypatch):
    monkeypatch.setattr(osm, "fetch_elements", lambda *a: [])
    r = client.post("/api/check", json={"geometry": geometry})
    assert r.status_code == 400 and msg in r.json()["detail"]


def test_map_service_down_gives_502_not_a_crash(monkeypatch):
    def boom(*a):
        raise RuntimeError("The public map data service is busy or unreachable (x). Try again in a minute.")
    monkeypatch.setattr(osm, "fetch_elements", boom)
    r = client.post("/api/check", json={"geometry": square()})
    assert r.status_code == 502 and "busy" in r.json()["detail"]


def test_demo_mode_works_offline_and_is_labelled(monkeypatch):
    monkeypatch.setattr(config, "DEMO", True)
    r = client.post("/api/check", json={"geometry": square()})
    assert r.status_code == 200 and r.json()["demo"] is True and r.json()["findings"]
    assert client.get("/api/status").json()["demo"] is True
    assert client.get("/api/geocode?q=nak").json()[0]["name"] == "Nakuru"


def test_every_rule_threshold_is_ordered():
    for t in (rules.WATER_LINE, rules.POWER_LINE, rules.POWER_MINOR, rules.RAIL, rules.COAST):
        assert t["high"] <= t["review"] <= t["info"]
    assert rules.SLOPE_PCT["info"] < rules.SLOPE_PCT["review"] < rules.SLOPE_PCT["high"]
