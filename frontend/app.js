/* PlotScout front-end. Leaflet map + plain JS. All text from the server or OpenStreetMap is inserted with textContent. */
"use strict";
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SEV = { high: { label: "Serious", color: "#d62d20" }, review: { label: "Check", color: "#e08a00" }, info: { label: "Note", color: "#2f7fd1" } };
const CHECKLIST = [
  ["Do an official search", "At the land registry or on Ardhisasa: registered owner, and any caveats, charges or restrictions."],
  ["Match the seller to the title", "The seller's ID and KRA PIN should match the name on the title. For an estate or company, ask for proof of authority."],
  ["Visit the plot with a licensed surveyor", "Check the beacons against the survey map and take dated, geotagged photos."],
  ["Check approvals and allowed use", "County physical planning approval, and whether the use is residential, agricultural or commercial. Ask about NEMA or WRA requirements near water."],
  ["Agricultural land: Land Control Board consent", "Most transactions in agricultural land need it."],
  ["Use an advocate for the sale agreement", "Pay into the advocate's client account, never cash to an individual."],
  ["Check land rates are paid", "Ask the county for a land rates clearance certificate."],
  ["Pay stamp duty and register the transfer", "So the title is registered in your name."],
];

const S = { mode: null, pin: null, verts: [], closed: false, result: null, vertexMarkers: [], findingLayers: new Map(), demo: false };

// ───────────────────────────── map
const map = L.map("map", { zoomControl: true }).setView([-0.5, 37.6], 6);
const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" });
const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" });
osm.addTo(map);
L.control.layers({ Map: osm, Satellite: sat }, null, { position: "topright" }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const plotLayer = L.layerGroup().addTo(map);
const findingsLayer = L.layerGroup().addTo(map);
let pinMarker = null, polyLayer = null;

function toast(msg) { const t = el("div", "toast", msg); $("#toasts").appendChild(t); setTimeout(() => t.remove(), 3000); }
function showError(msg) { const e = $("#err"); e.textContent = msg; e.hidden = !msg; }

// ───────────────────────────── plot marking
function setMode(mode) {
  S.mode = mode;
  $("#t-pin").classList.toggle("active", mode === "pin");
  $("#t-draw").classList.toggle("active", mode === "draw");
  $("#map").classList.toggle("crosshair", !!mode);
  $("#drawbar").hidden = mode !== "draw";
  if (mode === "pin") toast("Click the map to drop the pin.");
}
$("#t-pin").addEventListener("click", () => setMode(S.mode === "pin" ? null : "pin"));
$("#t-draw").addEventListener("click", () => {
  if (S.mode === "draw") return setMode(null);
  S.pin = null; S.verts = []; S.closed = false; clearResult(); setMode("draw"); refresh();
});
$("#d-undo").addEventListener("click", () => { if (S.closed) S.closed = false; else S.verts.pop(); refreshAfterEdit(); if (!S.closed) setMode("draw"); });
$("#d-finish").addEventListener("click", finishPolygon);
$("#btn-clear").addEventListener("click", () => { S.pin = null; S.verts = []; S.closed = false; setMode(null); clearResult(); refresh(); setHash(); });

function finishPolygon() {
  if (S.verts.length < 3) return toast("A plot needs at least 3 corners.");
  S.closed = true; setMode(null); refreshAfterEdit();
}
function refreshAfterEdit() { clearResult(); refresh(); setHash(); }

map.on("click", (e) => {
  if (S.mode === "pin") { S.pin = e.latlng; S.verts = []; S.closed = false; setMode(null); refreshAfterEdit(); }
  else if (S.mode === "draw") { S.verts.push(e.latlng); refreshAfterEdit(); }
});

function vertexIcon() { return L.divIcon({ className: "", html: '<div class="vtx"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }); }
function pinIcon() { return L.divIcon({ className: "", html: '<div class="pin"></div>', iconSize: [26, 26], iconAnchor: [4, 30] }); }

function refresh() {
  plotLayer.clearLayers(); pinMarker = null; polyLayer = null;
  if (S.pin) {
    pinMarker = L.marker(S.pin, { icon: pinIcon(), draggable: true }).addTo(plotLayer);
    pinMarker.on("dragend", () => { S.pin = pinMarker.getLatLng(); refreshAfterEdit(); });
  }
  if (S.verts.length) {
    polyLayer = (S.closed ? L.polygon : L.polyline)(S.verts, { color: "#0f766e", weight: 3, fillOpacity: 0.2, dashArray: S.closed ? null : "6 6" }).addTo(plotLayer);
    S.verts.forEach((v, i) => {
      const m = L.marker(v, { icon: vertexIcon(), draggable: true }).addTo(plotLayer);
      m.on("drag", () => { S.verts[i] = m.getLatLng(); polyLayer.setLatLngs(S.verts); updateInfo(); });
      m.on("dragend", () => { refreshAfterEdit(); });
      if (i === 0 && !S.closed && S.mode === "draw" && S.verts.length >= 3) m.on("click", (ev) => { L.DomEvent.stop(ev); finishPolygon(); });
    });
  }
  updateInfo();
}

function geom() {
  if (S.pin) return { type: "Point", coordinates: [+S.pin.lng.toFixed(6), +S.pin.lat.toFixed(6)] };
  if (S.closed && S.verts.length >= 3) {
    const ring = S.verts.map((v) => [+v.lng.toFixed(6), +v.lat.toFixed(6)]);
    ring.push(ring[0]);
    return { type: "Polygon", coordinates: [ring] };
  }
  return null;
}
function areaM2(verts) {
  if (verts.length < 3) return 0;
  const lat0 = verts.reduce((a, v) => a + v.lat, 0) / verts.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110574;
  let s = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i], b = verts[(i + 1) % verts.length];
    s += a.lng * kx * (b.lat * ky) - b.lng * kx * (a.lat * ky);
  }
  return Math.abs(s) / 2;
}
function updateInfo() {
  const info = $("#plotinfo"), g = geom();
  const any = S.pin || S.verts.length;
  $("#btn-clear").hidden = !any;
  if (S.pin) {
    info.hidden = false;
    info.textContent = `Pin at ${S.pin.lat.toFixed(5)}, ${S.pin.lng.toFixed(5)}. A pin only checks the single point. Draw the boundary for more accurate distances.`;
  } else if (S.verts.length) {
    info.hidden = false;
    if (S.closed) { const a = areaM2(S.verts); info.textContent = `Plot: ${(a / 4046.8564).toFixed(2)} acres (${(a / 10000).toFixed(2)} ha), ${S.verts.length} corners. Drag the white corners to adjust.`; }
    else info.textContent = `${S.verts.length} corner${S.verts.length === 1 ? "" : "s"} marked. ${S.verts.length < 3 ? "Add at least 3." : "Press Finish or click the first corner to close the plot."}`;
  } else info.hidden = true;
  $("#btn-check").disabled = !g;
  $("#check-hint").hidden = !!g;
}

// ───────────────────────────── search, coordinates, GPS
let qTimer = null;
$("#q").addEventListener("input", (e) => {
  clearTimeout(qTimer);
  const q = e.target.value.trim(), box = $("#q-results");
  if (q.length < 3) { box.hidden = true; return; }
  qTimer = setTimeout(async () => {
    try {
      let items = [];
      if (S.static) { try { items = await PlotEngine.geocode(q); } catch { items = []; } }
      else { const r = await fetch("/api/geocode?q=" + encodeURIComponent(q)); items = r.ok ? await r.json() : []; }
      box.innerHTML = "";
      if (!items.length) { box.appendChild(el("li", "", "No places found. Try the map or coordinates.")); box.hidden = false; return; }
      items.forEach((it) => {
        const li = el("li", "", it.name);
        li.addEventListener("click", () => { box.hidden = true; $("#q").value = it.name.split(",")[0]; goTo(it.lat, it.lon, 15, true); });
        box.appendChild(li);
      });
      box.hidden = false;
    } catch { /* ignore */ }
  }, 350);
});
document.addEventListener("click", (e) => { if (!e.target.closest(".search")) $("#q-results").hidden = true; });

function goTo(lat, lon, zoom = 17, dropPin = false) {
  map.setView([lat, lon], zoom);
  if (dropPin) { S.pin = L.latLng(lat, lon); S.verts = []; S.closed = false; setMode(null); refreshAfterEdit(); }
}
function parseCoords(text) {
  let m = text.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) || text.match(/(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  let lat = parseFloat(m[1]), lon = parseFloat(m[2]);
  if (Math.abs(lat) > 33 && Math.abs(lon) < 6) [lat, lon] = [lon, lat];
  return lat >= -5 && lat <= 5.2 && lon >= 33.8 && lon <= 42 ? [lat, lon] : null;
}
function goCoords() {
  const c = parseCoords($("#coords").value);
  if (!c) return showError("Those coordinates are not in Kenya, or not in the format -0.3031, 36.0800 (latitude, longitude).");
  showError(""); goTo(c[0], c[1], 17, true);
}
$("#coords-go").addEventListener("click", goCoords);
$("#coords").addEventListener("keydown", (e) => { if (e.key === "Enter") goCoords(); });
$("#t-gps").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Your browser can't share its location.");
  navigator.geolocation.getCurrentPosition(
    (p) => goTo(p.coords.latitude, p.coords.longitude, 18, true),
    () => toast("Couldn't get your location. Allow location access, or drop a pin instead."),
    { enableHighAccuracy: true, timeout: 15000 }
  );
});

// ───────────────────────────── check
function clearResult() {
  S.result = null; findingsLayer.clearLayers(); S.findingLayers.clear(); $("#results").hidden = true;
}
$("#btn-check").addEventListener("click", runCheck);
async function runCheck() {
  const g = geom(); if (!g) return;
  showError(""); $("#loading").hidden = false; $("#btn-check").disabled = true;
  try {
    let data;
    if (S.static) data = await PlotEngine.check(g);
    else {
      const r = await fetch("/api/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ geometry: g }) });
      data = null; try { data = await r.json(); } catch { /* ignore */ }
      if (!r.ok) throw new Error((data && typeof data.detail === "string" && data.detail) || "The check failed. Try again.");
    }
    S.result = data; renderResult(data); drawFindings(data); setHash();
  } catch (e) { showError(e.message); }
  finally { $("#loading").hidden = true; updateInfo(); }
}

function drawFindings(res) {
  findingsLayer.clearLayers(); S.findingLayers.clear();
  const bounds = polyLayer ? polyLayer.getBounds() : pinMarker ? L.latLngBounds([S.pin, S.pin]) : null;
  for (const f of res.findings) {
    if (!f.geometry) continue;
    const c = SEV[f.severity].color;
    const layer = L.geoJSON(f.geometry, { style: { color: c, weight: 4, opacity: 0.95, fillColor: c, fillOpacity: 0.18 }, pointToLayer: (_, ll) => L.circleMarker(ll, { radius: 7, color: c }) });
    layer.bindTooltip(f.title, { sticky: true });
    layer.addTo(findingsLayer); S.findingLayers.set(f.id, layer);
  }
  if (bounds) map.fitBounds(bounds.pad(2.5), { maxZoom: 17 });
}

function renderResult(res) {
  $("#results").hidden = false;
  const sum = $("#summary"); sum.className = "summary " + res.overall.level; sum.innerHTML = "";
  sum.appendChild(el("h4", "", res.overall.label));
  sum.appendChild(el("p", "", res.overall.message));
  const pills = el("div", "pills");
  for (const k of ["high", "review", "info"]) if (res.counts[k]) pills.appendChild(el("span", "pill " + k, `${res.counts[k]} ${SEV[k].label.toLowerCase()}`));
  if (pills.children.length) sum.appendChild(pills);

  const notes = $("#notes"); notes.innerHTML = "";
  if (res.demo) notes.appendChild(el("div", "note warn", "Demo mode: the map features here are invented for trying the app. They are not real."));
  if (res.plot.is_point) notes.appendChild(el("div", "note", "You marked a single point. Draw the boundary for more accurate distances."));
  if (res.coverage.sparse && !res.demo) notes.appendChild(el("div", "note warn", "Very little is mapped around this plot, so an absence of flags means little here. Maps in some areas are incomplete."));
  if (!res.terrain.available) notes.appendChild(el("div", "note", "Ground height data was unavailable, so slope and low-ground checks were skipped."));

  const list = $("#findings"); list.innerHTML = "";
  res.findings.forEach((f, i) => {
    const d = el("details", "finding " + f.severity); if (f.severity === "high" || i === 0) d.open = true;
    const s = el("summary"); s.appendChild(el("span", "badge " + f.severity, SEV[f.severity].label)); s.appendChild(el("span", "", f.title)); d.appendChild(s);
    const b = el("div", "fbody"); b.appendChild(el("p", "", f.detail)); b.appendChild(el("p", "rule", "How this was judged: " + f.rule));
    if (f.geometry) { const btn = el("button", "btn small", "Show on map"); btn.addEventListener("click", () => { const l = S.findingLayers.get(f.id); if (l) map.fitBounds(l.getBounds().extend(polyLayer ? polyLayer.getBounds() : S.pin).pad(0.3), { maxZoom: 18 }); }); b.appendChild(btn); }
    d.appendChild(b); list.appendChild(d);
  });
  if (!res.findings.length) list.appendChild(el("p", "fine", "Nothing flagged. Still do the steps under “Before you pay”."));

  const ch = $("#checks"); ch.innerHTML = "";
  for (const c of res.checks) {
    const li = el("li"); const icon = c.status === "clear" ? ["✓", "ok"] : c.status === "found" ? ["!", "bad"] : ["–", "na"];
    li.appendChild(el("span", icon[1], icon[0])); li.appendChild(el("span", "", c.label + (c.searched_m && c.status === "clear" ? ` (${c.searched_m} m)` : c.status === "unavailable" ? " (no data)" : "")));
    ch.appendChild(li);
  }
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

// ───────────────────────────── share / export / save
function hashFor() {
  if (S.pin) return `#pin=${S.pin.lat.toFixed(6)},${S.pin.lng.toFixed(6)}`;
  if (S.closed) return "#poly=" + S.verts.map((v) => `${v.lat.toFixed(6)},${v.lng.toFixed(6)}`).join(";");
  return "";
}
function setHash() { const h = hashFor(); history.replaceState(null, "", h || location.pathname); }
function loadHash() {
  const h = location.hash.slice(1); if (!h) return false;
  try {
    if (h.startsWith("pin=")) { const [a, b] = h.slice(4).split(",").map(Number); if (isFinite(a) && isFinite(b)) { S.pin = L.latLng(a, b); map.setView(S.pin, 17); refresh(); return true; } }
    if (h.startsWith("poly=")) {
      const v = h.slice(5).split(";").map((p) => p.split(",").map(Number)).filter((p) => p.length === 2 && p.every(isFinite)).slice(0, 500);
      if (v.length >= 3) { S.verts = v.map((p) => L.latLng(p[0], p[1])); S.closed = true; map.fitBounds(L.latLngBounds(S.verts).pad(1.5), { maxZoom: 17 }); refresh(); return true; }
    }
  } catch { /* ignore bad link */ }
  return false;
}
$("#a-link").addEventListener("click", async () => { try { await navigator.clipboard.writeText(location.href); toast("Link copied."); } catch { toast("Couldn't copy. Copy the address bar instead."); } });
$("#a-geojson").addEventListener("click", () => {
  if (!S.result) return;
  const feats = [{ type: "Feature", properties: { role: "plot", area_acres: S.result.plot.area_acres }, geometry: geom() }];
  for (const f of S.result.findings) if (f.geometry) feats.push({ type: "Feature", properties: { role: "flag", severity: f.severity, title: f.title, category: f.category }, geometry: f.geometry });
  const a = el("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify({ type: "FeatureCollection", features: feats }, null, 1)], { type: "application/geo+json" })); a.download = "plotscout-check.geojson"; a.click();
});

function savedList() { try { return JSON.parse(localStorage.getItem("plotscout:saved") || "[]"); } catch { return []; } }
function storeSaved(list) { try { localStorage.setItem("plotscout:saved", JSON.stringify(list.slice(0, 12))); } catch { toast("Couldn't save in this browser."); } }
$("#a-save").addEventListener("click", () => {
  if (!S.result) return;
  const name = (prompt("Name this check", $("#q").value || "My plot") || "").trim(); if (!name) return;
  const list = savedList(); list.unshift({ id: Date.now(), name: name.slice(0, 60), hash: hashFor(), level: S.result.overall.level, date: new Date().toISOString().slice(0, 10) });
  storeSaved(list); renderSaved(); toast("Saved.");
});
function renderSaved() {
  const list = savedList(), ul = $("#saved"); ul.innerHTML = ""; $("#saved-block").hidden = !list.length;
  for (const it of list) {
    const li = el("li"); const open = el("button", "open", `${it.name}  ·  ${SEV[it.level] ? SEV[it.level].label : "No flags"}  ·  ${it.date}`);
    open.addEventListener("click", () => { location.hash = it.hash; S.pin = null; S.verts = []; S.closed = false; clearResult(); if (loadHash()) runCheck(); });
    const del = el("button", "del", "✕"); del.title = "Delete"; del.addEventListener("click", () => { storeSaved(savedList().filter((x) => x.id !== it.id)); renderSaved(); });
    li.append(open, del); ul.appendChild(li);
  }
}

$("#a-report").addEventListener("click", () => {
  const r = S.result; if (!r) return;
  const ticks = todoState();
  const rows = r.findings.map((f) => `<div class="f ${f.severity}"><b>[${SEV[f.severity].label}] ${esc(f.title)}</b><p>${esc(f.detail)}</p><p class="m">How judged: ${esc(f.rule)}</p></div>`).join("") || "<p>Nothing flagged in the public map data.</p>";
  const checks = r.checks.map((c) => `<li>${c.status === "clear" ? "✓" : c.status === "found" ? "!" : "–"} ${esc(c.label)}</li>`).join("");
  const todo = CHECKLIST.map((c, i) => `<li>${ticks[i] ? "☑" : "☐"} <b>${esc(c[0])}</b><br><span class="m">${esc(c[1])}</span></li>`).join("");
  const url = `https://www.openstreetmap.org/?mlat=${r.plot.centroid.lat}&mlon=${r.plot.centroid.lon}#map=18/${r.plot.centroid.lat}/${r.plot.centroid.lon}`;
  const html = `<!doctype html><meta charset="utf-8"><title>PlotScout report</title><style>
  body{font:14px/1.5 system-ui,Arial,sans-serif;max-width:780px;margin:24px auto;padding:0 18px;color:#14201d}
  h1{margin:0}h2{margin-top:26px;border-bottom:1px solid #ccd;padding-bottom:4px;font-size:16px}.m{color:#5d6b67;font-size:12px}
  .f{border-left:5px solid #2f7fd1;padding:6px 12px;margin:10px 0;background:#f4f7fa}.f.high{border-color:#d62d20;background:#fdf0ee}.f.review{border-color:#e08a00;background:#fff7e6}
  .big{padding:12px 14px;border-radius:8px;background:#eee;margin:14px 0}ul{padding-left:18px}li{margin:5px 0}button{padding:8px 14px;font:inherit}@media print{button{display:none}}</style>
  <button onclick="print()">Print / save as PDF</button>
  <h1>PlotScout report</h1><p class="m">${new Date().toLocaleString()} ${r.demo ? "· DEMO DATA (invented features)" : ""}</p>
  <p>Location: ${r.plot.centroid.lat}, ${r.plot.centroid.lon} · ${r.plot.is_point ? "single point" : `${r.plot.area_acres} acres (${r.plot.area_ha} ha)`} · <a href="${url}">open map</a></p>
  <div class="big"><b>${esc(r.overall.label)}</b><br>${esc(r.overall.message)}</div>
  <h2>Flags</h2>${rows}<h2>What was checked</h2><ul>${checks}</ul>
  <h2>Before you pay</h2><ul style="list-style:none;padding:0">${todo}</ul>
  <h2>Important</h2><p class="m">${esc(r.disclaimer)}</p>`;
  const w = window.open("", "_blank"); if (!w) return toast("Allow pop-ups to open the report.");
  w.document.write(html); w.document.close();
});

// ───────────────────────────── checklist
function todoState() { try { return JSON.parse(localStorage.getItem("plotscout:todo") || "{}"); } catch { return {}; } }
function renderTodo() {
  const st = todoState(), ul = $("#todo"); ul.innerHTML = "";
  CHECKLIST.forEach((c, i) => {
    const li = el("li"); const cb = el("input"); cb.type = "checkbox"; cb.id = "td" + i; cb.checked = !!st[i];
    cb.addEventListener("change", () => { const s = todoState(); s[i] = cb.checked; try { localStorage.setItem("plotscout:todo", JSON.stringify(s)); } catch { /* ignore */ } });
    const lb = el("label"); lb.htmlFor = cb.id; lb.appendChild(document.createTextNode(c[0])); lb.appendChild(el("small", "", c[1]));
    li.append(cb, lb); ul.appendChild(li);
  });
}

// ───────────────────────────── boot
$("#btn-help").addEventListener("click", () => $("#help").showModal());
(async function boot() {
  renderTodo(); renderSaved();
  try {
    const r = await fetch("/api/status");
    const s = r.ok ? await r.json() : null;
    if (!s || typeof s.disclaimer !== "string") throw new Error("no server");
    S.demo = s.demo; $("#demo-pill").hidden = !s.demo; $("#legal").textContent = s.disclaimer;
  } catch {
    // No PlotScout server (for example GitHub Pages): run the checks in the browser instead.
    S.static = true; $("#legal").textContent = PlotEngine.RULES.DISCLAIMER;
  }
  if (loadHash()) runCheck();
  else if (!localStorage.getItem("plotscout:seen")) { try { localStorage.setItem("plotscout:seen", "1"); } catch { /* ignore */ } $("#help").showModal(); }
})();
