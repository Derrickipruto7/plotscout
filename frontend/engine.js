/* PlotScout browser engine: the same checks as backend/analyze.py, run entirely in the browser.
   Used automatically when there is no PlotScout server (for example on GitHub Pages).
   The browser calls the public Overpass, Open-Meteo and Nominatim services directly.
   Keep the numbers in RULES in step with backend/rules.py. */
(function (root) {
  "use strict";

  // ───────────────────────── rules (mirror of backend/rules.py)
  const RULES = {
    WATER_LINE: { high: 6, review: 30, info: 100 },
    WATER_ALLOWANCE: { river: 10, stream: 3, canal: 3, drain: 1 },
    WATER_AREA: { high: 6, review: 30, info: 100 },
    WETLAND: { high: 0, review: 30, info: 100 },
    PROTECTED: { high: 0, review: 100 },
    FOREST: { review: 0, info: 50 },
    ROAD_SCREEN: { motorway: 35, trunk: 30, primary: 25, secondary: 20, tertiary: 15 },
    POWER_LINE: { high: 15, review: 25, info: 50 },
    POWER_MINOR: { high: 4, review: 8, info: 15 },
    RAIL: { high: 10, review: 30, info: 60 },
    AERO: { high: 0, review: 500 },
    COAST: { high: 6, review: 60, info: 150 },
    SLOPE_PCT: { high: 50, review: 30, info: 15 },
    FLOOD_HEIGHT_M: { review: 3, info: 5 },
    FLOOD_MAX_DISTANCE_M: 300,
    SEARCH_MARGIN_M: 800,
    GRID_STEP_M: 90,
    MAX_PLOT_HA: 2000,
    CHECKS: [
      ["water", "Rivers & streams", 100], ["waterbody", "Lakes, ponds & dams", 100], ["wetland", "Wetlands", 100],
      ["protected", "Parks & reserves", 100], ["forest", "Forests & woodland", 50], ["road", "Major roads", 50],
      ["power", "Power lines", 50], ["rail", "Railway", 60], ["aero", "Airfields", 500], ["coast", "Ocean shore", 150],
      ["slope", "Steep ground", null], ["flood", "Low ground near water", null],
    ],
    DISCLAIMER:
      "PlotScout screens public map data (OpenStreetMap and a ~90 m elevation model). Maps can be incomplete or out of date, " +
      "boundaries are approximate, and distances are estimates. It does not show who owns a plot or whether a title is genuine. " +
      "It is not legal, survey or engineering advice. Always do an official search, use a licensed surveyor and an advocate.",
  };
  const KENYA = [-4.95, 33.85, 5.15, 42.0]; // south, west, north, east
  const OVERPASS_URLS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  const NOMINATIM = "https://nominatim.openstreetmap.org/search";
  const ELEVATION = "https://api.open-meteo.com/v1/elevation";
  const SEV_ORDER = { high: 0, review: 1, info: 2 };
  const ACRE_M2 = 4046.8564224;

  const QUERY = (b) => `[out:json][timeout:40];
(
  way["waterway"~"^(river|stream|canal|drain)$"](${b});
  way["waterway"="riverbank"](${b});
  way["natural"~"^(water|wetland|wood|coastline)$"](${b});
  relation["natural"~"^(water|wetland|wood)$"](${b});
  way["landuse"~"^(forest|reservoir)$"](${b});
  relation["landuse"~"^(forest|reservoir)$"](${b});
  way["boundary"="protected_area"](${b});
  relation["boundary"~"^(protected_area|national_park)$"](${b});
  way["leisure"="nature_reserve"](${b});
  relation["leisure"="nature_reserve"](${b});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"](${b});
  way["power"~"^(line|minor_line)$"](${b});
  way["railway"="rail"](${b});
  way["aeroway"~"^(aerodrome|runway)$"](${b});
  relation["aeroway"="aerodrome"](${b});
);
out geom;`;

  // ───────────────────────── projection (equirectangular, metres around a centre)
  function Proj(lat0, lon0) {
    this.lat0 = lat0; this.lon0 = lon0;
    this.kx = 111320 * Math.cos((lat0 * Math.PI) / 180); this.ky = 110574;
  }
  Proj.prototype.fwd = function (lon, lat) { return [(lon - this.lon0) * this.kx, (lat - this.lat0) * this.ky]; };
  Proj.prototype.inv = function (x, y) { return [x / this.kx + this.lon0, y / this.ky + this.lat0]; };

  // ───────────────────────── geometry helpers (all in metres)
  // A shape is { rings: [[x,y]...] (closed outer rings), lines: [[x,y]...], pts: [[x,y]] }
  function ringArea(r) { let a = 0; for (let i = 0, n = r.length - 1; i < n; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2; }
  function ringCentroid(r) {
    const A = ringArea(r); if (Math.abs(A) < 1e-9) return r[0];
    let cx = 0, cy = 0;
    for (let i = 0, n = r.length - 1; i < n; i++) { const f = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; cx += (r[i][0] + r[i + 1][0]) * f; cy += (r[i][1] + r[i + 1][1]) * f; }
    return [cx / (6 * A), cy / (6 * A)];
  }
  function inRing(p, r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  function ptSeg(p, a, b) { // distance and nearest point from p to segment ab
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    const q = [a[0] + t * dx, a[1] + t * dy];
    return [Math.hypot(p[0] - q[0], p[1] - q[1]), q];
  }
  function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
  function segsCross(a, b, c, d) { // proper or touching intersection
    const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }
  function segSeg(a, b, c, d) {
    if (segsCross(a, b, c, d)) return 0;
    return Math.min(ptSeg(a, c, d)[0], ptSeg(b, c, d)[0], ptSeg(c, a, b)[0], ptSeg(d, a, b)[0]);
  }
  function segments(s) {
    const out = [];
    for (const r of s.rings) for (let i = 0; i < r.length - 1; i++) out.push([r[i], r[i + 1]]);
    for (const l of s.lines) for (let i = 0; i < l.length - 1; i++) out.push([l[i], l[i + 1]]);
    for (const p of s.pts) out.push([p, p]);
    return out;
  }
  function vertices(s) { const v = []; s.rings.forEach((r) => v.push(...r)); s.lines.forEach((l) => v.push(...l)); v.push(...s.pts); return v; }
  function bounds(s) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of vertices(s)) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return [x0, y0, x1, y1];
  }
  function distance(A, B) { // 0 when they touch or overlap
    if (A.rings.some((r) => vertices(B).some((p) => inRing(p, r)))) return 0;
    if (B.rings.some((r) => vertices(A).some((p) => inRing(p, r)))) return 0;
    const sa = segments(A), sb = segments(B);
    let best = Infinity;
    for (const [a, b] of sa) for (const [c, d] of sb) { const v = segSeg(a, b, c, d); if (v < best) { best = v; if (best === 0) return 0; } }
    return best;
  }
  function nearestOnLines(p, s) {
    let best = [Infinity, null];
    for (const [a, b] of segments(s)) { const r = ptSeg(p, a, b); if (r[0] < best[0]) best = r; }
    return best;
  }
  function selfIntersects(r) {
    const n = r.length - 1;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segsCross(r[i], r[i + 1], r[j], r[j + 1])) return true;
    }
    return false;
  }

  // ───────────────────────── clipping to the search box, for drawing (lon/lat)
  function clipLine(a, b, [w, s, e, n]) { // Liang-Barsky
    let t0 = 0, t1 = 1; const dx = b[0] - a[0], dy = b[1] - a[1];
    for (const [p, q] of [[-dx, a[0] - w], [dx, e - a[0]], [-dy, a[1] - s], [dy, n - a[1]]]) {
      if (p === 0) { if (q < 0) return null; } else { const r = q / p; if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; } }
    }
    return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
  }
  function clipRing(ring, [w, s, e, n]) { // Sutherland-Hodgman
    let pts = ring.slice(0, -1);
    const edges = [(p) => p[0] >= w, (p) => p[0] <= e, (p) => p[1] >= s, (p) => p[1] <= n];
    const isect = [
      (a, b) => [w, a[1] + ((b[1] - a[1]) * (w - a[0])) / (b[0] - a[0])],
      (a, b) => [e, a[1] + ((b[1] - a[1]) * (e - a[0])) / (b[0] - a[0])],
      (a, b) => [a[0] + ((b[0] - a[0]) * (s - a[1])) / (b[1] - a[1]), s],
      (a, b) => [a[0] + ((b[0] - a[0]) * (n - a[1])) / (b[1] - a[1]), n],
    ];
    edges.forEach((inside, k) => {
      const out = []; if (!pts.length) return;
      for (let i = 0; i < pts.length; i++) {
        const cur = pts[i], prev = pts[(i + pts.length - 1) % pts.length];
        if (inside(cur)) { if (!inside(prev)) out.push(isect[k](prev, cur)); out.push(cur); } else if (inside(prev)) out.push(isect[k](prev, cur));
      }
      pts = out;
    });
    if (pts.length < 3) return null; pts.push(pts[0]); return pts;
  }
  function clipForOutput(f, box) {
    const rings = f.ll.rings.map((r) => clipRing(r, box)).filter(Boolean);
    const lines = [];
    for (const l of f.ll.lines) {
      let cur = [];
      for (let i = 0; i < l.length - 1; i++) {
        const c = clipLine(l[i], l[i + 1], box);
        if (!c) { if (cur.length > 1) lines.push(cur); cur = []; continue; }
        if (!cur.length) cur.push(c[0]); cur.push(c[1]);
      }
      if (cur.length > 1) lines.push(cur);
    }
    if (rings.length) return rings.length === 1 ? { type: "Polygon", coordinates: [rings[0]] } : { type: "MultiPolygon", coordinates: rings.map((r) => [r]) };
    if (lines.length) return lines.length === 1 ? { type: "LineString", coordinates: lines[0] } : { type: "MultiLineString", coordinates: lines };
    return null;
  }

  // ───────────────────────── OpenStreetMap parsing
  const ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary"];
  function classify(t) {
    if (t.natural === "coastline") return ["coast", "coastline"];
    if (["river", "stream", "canal", "drain"].includes(t.waterway)) return ["water_line", t.waterway];
    if (t.waterway === "riverbank" || t.natural === "water" || t.landuse === "reservoir") return ["water_area", t.water || t.natural || "water"];
    if (t.natural === "wetland") return ["wetland", t.wetland || "wetland"];
    if (["protected_area", "national_park"].includes(t.boundary) || t.leisure === "nature_reserve") return ["protected", t.protect_class || t.boundary || "protected"];
    if (t.landuse === "forest" || t.natural === "wood") return ["forest", "forest"];
    const hw = (t.highway || "").replace("_link", "");
    if (ROAD_CLASSES.includes(hw)) return ["road", hw];
    if (["line", "minor_line"].includes(t.power)) return ["power", t.power];
    if (t.railway === "rail") return ["rail", "rail"];
    if (t.aeroway === "runway") return ["aero", "runway"];
    if (t.aeroway === "aerodrome") return ["aero_area", "aerodrome"];
    return null;
  }
  const AREA_KINDS = ["water_area", "wetland", "protected", "forest", "aero_area"];
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  function stitch(ways) { // join way fragments end to end into closed rings; leftovers stay as lines
    const rings = [], open = []; const pool = ways.map((w) => w.slice()).filter((w) => w.length > 1);
    while (pool.length) {
      let cur = pool.pop(), grew = true;
      while (grew && !same(cur[0], cur[cur.length - 1])) {
        grew = false;
        for (let i = 0; i < pool.length; i++) {
          const w = pool[i];
          if (same(cur[cur.length - 1], w[0])) cur = cur.concat(w.slice(1));
          else if (same(cur[cur.length - 1], w[w.length - 1])) cur = cur.concat(w.slice().reverse().slice(1));
          else if (same(cur[0], w[w.length - 1])) cur = w.concat(cur.slice(1));
          else if (same(cur[0], w[0])) cur = w.slice().reverse().concat(cur.slice(1));
          else continue;
          pool.splice(i, 1); grew = true; break;
        }
      }
      if (cur.length >= 4 && same(cur[0], cur[cur.length - 1])) rings.push(cur); else open.push(cur);
    }
    return { rings, open };
  }
  function parse(elements, proj) {
    const out = [];
    for (const el of elements) {
      const tags = el.tags || {}, cls = classify(tags); if (!cls) continue;
      const [kind, subtype] = cls; let ll = null;
      try {
        if (el.type === "way" && el.geometry && el.geometry.length > 1) {
          const c = el.geometry.map((p) => [p.lon, p.lat]);
          if (AREA_KINDS.includes(kind) && c.length >= 4 && same(c[0], c[c.length - 1])) ll = { rings: [c], lines: [], pts: [] };
          else ll = { rings: [], lines: [c], pts: [] };
        } else if (el.type === "relation") {
          const ways = (el.members || []).filter((m) => m.type === "way" && ["outer", ""].includes(m.role || "outer") && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
          const s = stitch(ways); if (s.rings.length) ll = { rings: s.rings, lines: [], pts: [] };
        }
      } catch (e) { ll = null; }
      if (!ll) continue;
      const m = { rings: ll.rings.map((r) => r.map((p) => proj.fwd(p[0], p[1]))), lines: ll.lines.map((l) => l.map((p) => proj.fwd(p[0], p[1]))), pts: [] };
      out.push({ kind, subtype, name: tags.name || tags.ref || "", tags, ll, m });
    }
    return out;
  }

  // ───────────────────────── evaluators (mirror of backend/analyze.py)
  const tier = (d, t) => { for (const s of ["high", "review", "info"]) if (s in t && d <= t[s]) return s; return null; };
  const nm = (f, fb) => f.name || fb;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const away = (d) => (d <= 0.5 ? "touches or overlaps the plot" : `about ${fmt(d)} m away`);
  const nearTxt = (d) => (d <= 0.5 ? "crosses the plot" : `about ${fmt(d)} m from the plot`);
  const R = RULES;

  const EV = {
    water(f, d) {
      const allow = R.WATER_ALLOWANCE[f.subtype] ?? 2, eff = Math.max(0, d - allow);
      let sev = tier(eff, R.WATER_LINE); if (!sev) return null;
      if (f.subtype === "drain" && sev === "high") sev = "review";
      const label = { river: "River", stream: "Stream", canal: "Canal", drain: "Drain" }[f.subtype] || "Watercourse";
      return [sev, `${nm(f, label)}: ${eff <= 0.5 ? "runs through or right beside the plot" : `about ${fmt(eff)} m from the plot`}`,
        "Kenyan rules set a riparian reserve along rivers, typically 6 to 30 m from the highest water mark (Water Quality Regulations 2006, Wetlands Regulations 2009), and other laws use different widths. Structures inside a riparian reserve have been demolished. Ask the Water Resources Authority (WRA) or NEMA which width applies to this river, and have a licensed surveyor mark it on the ground.",
        `Distance is measured from the mapped centre line minus ${allow} m (rough half-width of a ${label.toLowerCase()}) to approximate the bank. Flags at ${R.WATER_LINE.high} m, ${R.WATER_LINE.review} m and ${R.WATER_LINE.info} m.`];
    },
    waterbody(f, d) {
      const sev = tier(d, R.WATER_AREA); if (!sev) return null;
      return [sev, `${nm(f, "Lake, pond or dam")}: ${away(d)}`,
        "Lake shores and dams have riparian reserves too, commonly 6 to 30 m. A plot that overlaps open water, or may flood when water levels rise, can be unusable. Check the shoreline with WRA/NEMA and a surveyor.",
        `Flags at ${R.WATER_AREA.high} m, ${R.WATER_AREA.review} m and ${R.WATER_AREA.info} m from the mapped edge.`];
    },
    wetland(f, d) {
      const sev = tier(d, R.WETLAND); if (!sev) return null;
      return [sev, `${nm(f, "Wetland")}: ${away(d)}`,
        "Wetlands are protected under the Wetlands Regulations 2009. Building on or near them usually needs NEMA approval, and the ground often floods or is unstable. Ask NEMA and the county physical planning office before buying.",
        `Flags when overlapping, within ${R.WETLAND.review} m, or within ${R.WETLAND.info} m.`];
    },
    protected(f, d) {
      const sev = tier(d, R.PROTECTED); if (!sev) return null;
      return [sev, `${nm(f, "Protected area")}: ${away(d)}`,
        "Parks, forest reserves and conservancies generally can't be privately owned or built on. Map boundaries are approximate, so confirm the exact boundary from the gazette notice with KWS, KFS or the conservancy.",
        `Flags when overlapping or within ${R.PROTECTED.review} m of the mapped boundary.`];
    },
    forest(f, d) {
      const sev = tier(d, R.FOREST); if (!sev) return null;
      return [sev, `${nm(f, "Forest or woodland")}: ${away(d)}`,
        "Mapped as forest or woodland. It might be a gazetted forest (Kenya Forest Service), a community forest, or a private plantation, and the rules differ for each. Confirm which with the Kenya Forest Service.",
        "Flags when overlapping, or info within 50 m."];
    },
    road(f, d) {
      const screen = R.ROAD_SCREEN[f.subtype]; if (!screen) return null;
      const sev = d <= screen / 2 ? "high" : d <= screen ? "review" : d <= screen * 2 ? "info" : null; if (!sev) return null;
      const ref = f.tags.ref, name = f.name || `${cap(f.subtype)} road` + (ref ? ` ${ref}` : "");
      return [sev, `${name}: ${nearTxt(d)}`,
        "Road reserves are set road by road and nothing may be built inside them. The distances used here are rough screening distances from the road's centre line, not legal widths. Ask the road authority (KeNHA national, KeRRA rural, KURA urban, or the county) for the gazetted reserve width, and have the surveyor check the plot's frontage and any planned road expansion.",
        `For a ${f.subtype} road: high within ${screen / 2} m, check within ${screen} m, note within ${screen * 2} m of the centre line (assumption).`];
    },
    power(f, d) {
      const t = f.subtype === "minor_line" ? R.POWER_MINOR : R.POWER_LINE, sev = tier(d, t); if (!sev) return null;
      const v = parseInt(String(f.tags.voltage || "").split(";")[0], 10), kv = Number.isNaN(v) ? "" : ` (${+(v / 1000).toPrecision(6)} kV)`;
      const label = f.subtype === "minor_line" ? "Distribution line" : "Power line";
      return [sev, `${nm(f, label)}${kv}: ${nearTxt(d)}`,
        "Power lines have a wayleave, a strip where building is restricted. KETRACO describes cross-country transmission corridors of roughly 30 to 46 m and roadside lines of roughly 8 to 13 m, and says these are averages, not limits. KPLC or KETRACO can confirm the wayleave and any restriction registered against the land.",
        `Distances from the line's centre: high within ${t.high} m, check within ${t.review} m, note within ${t.info} m (derived from KETRACO ranges).`];
    },
    rail(f, d) {
      const sev = tier(d, R.RAIL); if (!sev) return null;
      return [sev, `Railway: ${nearTxt(d)}`, "Railway land has a protected reserve and noise or vibration impact. Ask Kenya Railways Corporation for the reserve width on this stretch.",
        `Screening distances from the track: ${R.RAIL.high} m, ${R.RAIL.review} m, ${R.RAIL.info} m (assumption).`];
    },
    aero(f, d) {
      const sev = tier(d, R.AERO); if (!sev) return null;
      return [sev, `${nm(f, "Airfield")}: ${away(d)}`, "Land close to an airfield can have height limits and aircraft noise. Check with the Kenya Civil Aviation Authority (KCAA) before building.",
        `Flags when overlapping or within ${R.AERO.review} m.`];
    },
    coast(f, d) {
      const sev = tier(d, R.COAST); if (!sev) return null;
      return [sev, `Ocean shore: about ${fmt(d)} m away`,
        "Shoreline land involves public beach access and building setbacks. A 2018 draft amendment to the wetlands regulations proposed 60 m for the Indian Ocean shore. Ask NEMA and the county physical planning office what applies here.",
        `Screening distances from the mapped shoreline: ${R.COAST.high} m, ${R.COAST.review} m, ${R.COAST.info} m.`];
    },
  };
  const KINDS = { water: ["water_line"], waterbody: ["water_area"], wetland: ["wetland"], protected: ["protected"], forest: ["forest"], road: ["road"], power: ["power"], rail: ["rail"], aero: ["aero", "aero_area"], coast: ["coast"] };

  // ───────────────────────── network
  async function fetchJSON(url, opts, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try { return await fetch(url, Object.assign({ signal: ctl.signal }, opts || {})); } finally { clearTimeout(t); }
  }
  const memCache = new Map();
  async function fetchElements(bbox) {
    const [s, w, n, e] = bbox, rb = [s - 0.0005, w - 0.0005, n + 0.0005, e + 0.0005].map((v) => v.toFixed(3)).join(",");
    if (memCache.has(rb)) return memCache.get(rb);
    let last = "no server answered";
    for (const url of OVERPASS_URLS) {
      try {
        const r = await fetchJSON(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(QUERY(rb)) }, 60000);
        if (r.ok) { const els = (await r.json()).elements || []; memCache.set(rb, els); return els; }
        last = `${new URL(url).host} replied ${r.status}`;
      } catch (err) { last = `${new URL(url).host}: ${err.name === "AbortError" ? "timed out" : "blocked or unreachable"}`; }
    }
    throw new Error(`The public map data service is busy or unreachable (${last}). If this network blocks it, try another network or your phone, then try again.`);
  }
  async function elevation(lonlats) {
    try {
      const q = new URLSearchParams({ latitude: lonlats.map((p) => p[1].toFixed(6)).join(","), longitude: lonlats.map((p) => p[0].toFixed(6)).join(",") });
      const r = await fetchJSON(`${ELEVATION}?${q}`, {}, 12000); if (!r.ok) return null;
      const v = (await r.json()).elevation;
      return v && v.length === lonlats.length && v.every((x) => x !== null) ? v.map(Number) : null;
    } catch (e) { return null; }
  }

  // ───────────────────────── validation
  function plotFromGeoJSON(g) {
    if (!g || !["Point", "Polygon"].includes(g.type)) throw new Error("Mark the plot as a pin or a drawn boundary.");
    let ring = null, c;
    if (g.type === "Point") { c = g.coordinates; if (!Array.isArray(c) || c.length < 2 || !c.every(Number.isFinite)) throw new Error("That plot shape isn't valid."); }
    else {
      ring = (g.coordinates && g.coordinates[0]) || [];
      if (ring.length < 4 || !ring.every((p) => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite))) throw new Error("That plot shape isn't valid.");
      if (ring.length - 1 > 500) throw new Error("The boundary has too many points (max 500).");
      const mx = ring.slice(0, -1).reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]).map((v) => v / (ring.length - 1));
      const pj = new Proj(mx[1], mx[0]), m = ring.map((p) => pj.fwd(p[0], p[1]));
      if (selfIntersects(m)) throw new Error("The boundary crosses itself. Redraw it without crossing lines.");
      c = ringCentroid(m); c = pj.inv(c[0], c[1]);
    }
    if (!(c[1] >= KENYA[0] && c[1] <= KENYA[2] && c[0] >= KENYA[1] && c[0] <= KENYA[3])) throw new Error("This tool is tuned for locations in Kenya. Move the pin inside Kenya.");
    return { ring, centre: c };
  }

  // ───────────────────────── main
  async function check(geometry, opts) {
    opts = opts || {};
    const plot = plotFromGeoJSON(geometry), [clon, clat] = plot.centre, proj = new Proj(clat, clon);
    const isPoint = geometry.type === "Point";
    const pm = isPoint ? { rings: [], lines: [], pts: [[0, 0]] } : { rings: [plot.ring.map((p) => proj.fwd(p[0], p[1]))], lines: [], pts: [] };
    const area = isPoint ? 0 : Math.abs(ringArea(pm.rings[0]));
    if (area / 1e4 > R.MAX_PLOT_HA) throw new Error(`That area is very large (${fmt(area / 1e4)} ha). Draw just the plot you're considering.`);
    const c = isPoint ? [0, 0] : ringCentroid(pm.rings[0]);
    const [x0, y0, x1, y1] = bounds(pm), M = R.SEARCH_MARGIN_M;
    const [w, s] = proj.inv(x0 - M, y0 - M), [e, n] = proj.inv(x1 + M, y1 + M), box = [w, s, e, n];
    const features = parse(await fetchElements([s, w, n, e]), proj);

    const findings = [];
    for (const [cat, kinds] of Object.entries(KINDS)) {
      let best = null, other = 0;
      for (const f of features) {
        if (!kinds.includes(f.kind)) continue;
        const d = distance(pm, f.m), r = EV[cat](f, d); if (!r) continue;
        const key = [SEV_ORDER[r[0]], d];
        if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && key[1] < best.key[1])) { if (best) other++; best = { key, f, d, r }; } else other++;
      }
      if (best) {
        const [sev, title, detail0, rule] = best.r;
        findings.push({ category: cat, severity: sev, title, detail: detail0 + (other ? ` (${other} more ${other === 1 ? "feature" : "features"} of this type also flagged nearby.)` : ""),
          distance_m: Math.round(best.d), name: best.f.name, rule, geometry: clipForOutput(best.f, box) });
      }
    }

    // terrain
    const terrain = { available: false }, step = R.GRID_STEP_M;
    if (opts.terrain !== false) {
      const grid = []; for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) grid.push([c[0] + dx * step, c[1] + dy * step]);
      let wp = null, wd = null;
      for (const f of features) {
        if (f.kind !== "water_line" || !["river", "stream", "canal"].includes(f.subtype)) continue;
        const [d, q] = nearestOnLines(c, f.m);
        if (d <= R.FLOOD_MAX_DISTANCE_M && (wd === null || d < wd)) { wd = d; wp = q; }
      }
      const z = await elevation(grid.concat(wp ? [wp] : []).map((p) => proj.inv(p[0], p[1])));
      if (z) {
        const zc = z[4], gx = (z[5] - z[3]) / (2 * step), gy = (z[7] - z[1]) / (2 * step), slope = Math.hypot(gx, gy) * 100;
        Object.assign(terrain, { available: true, elevation_m: Math.round(zc), slope_pct: Math.round(slope * 10) / 10 });
        const ss = slope >= R.SLOPE_PCT.high ? "high" : slope >= R.SLOPE_PCT.review ? "review" : slope >= R.SLOPE_PCT.info ? "info" : null;
        if (ss) findings.push({ category: "slope", severity: ss, title: `Steep ground: about ${Math.round(slope)}% slope`,
          detail: "Steep plots cost more to build on and can be prone to erosion or landslides after heavy rain. This screen uses about 90 m elevation data averaged over roughly 180 m, so small slopes, cuttings and terraces aren't captured. Ask a surveyor or engineer for a site assessment before buying.",
          distance_m: null, name: "", rule: `Slope flags at ${R.SLOPE_PCT.info}%, ${R.SLOPE_PCT.review}% and ${R.SLOPE_PCT.high}%.`, geometry: null });
        if (wp && z.length > 9) {
          const height = zc - z[9]; terrain.height_above_water_m = Math.round(height * 10) / 10; terrain.distance_to_water_m = Math.round(wd);
          const fs = height <= R.FLOOD_HEIGHT_M.review ? "review" : height <= R.FLOOD_HEIGHT_M.info ? "info" : null;
          if (fs) findings.push({ category: "flood", severity: fs, title: `Low ground near a watercourse: about ${Math.round(Math.max(height, 0))} m above it, ${fmt(wd)} m away`,
            detail: "Plots only a few metres above a nearby river or stream can flood in heavy rain. The elevation data is coarse (about 90 m cells, errors of several metres are possible), so treat this as a prompt, not a measurement. Ask neighbours about past floods, visit after heavy rain if you can, and check flood maps with WRA or the county.",
            distance_m: Math.round(wd), name: "", rule: `Flags when the plot is within ${R.FLOOD_MAX_DISTANCE_M} m of a river and no more than ${R.FLOOD_HEIGHT_M.review} m (check) or ${R.FLOOD_HEIGHT_M.info} m (note) above it.`, geometry: null });
        }
      }
    }

    findings.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (a.distance_m ?? 1e9) - (b.distance_m ?? 1e9));
    findings.forEach((f, i) => { f.id = i + 1; });
    const counts = { high: 0, review: 0, info: 0 }; findings.forEach((f) => counts[f.severity]++);
    const found = new Set(findings.map((f) => f.category));
    const checks = R.CHECKS.map(([category, label, searched_m]) => ({ category, label, searched_m,
      status: ["slope", "flood"].includes(category) && !terrain.available ? "unavailable" : found.has(category) ? "found" : "clear" }));
    const k = (x) => features.filter((f) => f.kind === x).length;
    const coverage = { roads: k("road"), waterways: k("water_line"), water_bodies: k("water_area"), wetlands: k("wetland"), forests: k("forest"), protected: k("protected"), power: k("power"), rail: k("rail") };
    coverage.sparse = coverage.roads + coverage.waterways + coverage.water_bodies + coverage.power === 0;
    const overall = counts.high ? { level: "high", label: "Serious flags", message: "Don't pay anything until each flag is checked with the right authority and a licensed surveyor." }
      : counts.review ? { level: "review", label: "Needs checking", message: "Some points need checking before you commit." }
      : { level: "clear", label: "No flags found", message: "No flags in the public map data we checked. This is not a clearance: maps can be incomplete, and ownership and legal status need an official search." };
    return { demo: false, mode: "browser", generated_at: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
      plot: { type: geometry.type, centroid: { lat: +clat.toFixed(6), lon: +clon.toFixed(6) }, area_m2: Math.round(area), area_acres: +(area / ACRE_M2).toFixed(2), area_ha: +(area / 1e4).toFixed(2), is_point: isPoint },
      overall, counts, findings, checks, coverage, terrain, disclaimer: R.DISCLAIMER };
  }

  async function geocode(q) {
    const p = new URLSearchParams({ q, format: "jsonv2", countrycodes: "ke", limit: "6" });
    try {
      const r = await fetchJSON(`${NOMINATIM}?${p}`, { headers: { Accept: "application/json" } }, 10000);
      if (!r.ok) throw new Error("bad");
      return (await r.json()).map((x) => ({ name: String(x.display_name || "").slice(0, 120), lat: +x.lat, lon: +x.lon }));
    } catch (e) { throw new Error("Place search is unavailable right now. Drop a pin on the map instead."); }
  }

  const api = { RULES, check, geocode, classify, parse, plotFromGeoJSON, Proj, distance };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PlotEngine = api;
})(typeof window !== "undefined" ? window : globalThis);
