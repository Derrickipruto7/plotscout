# PlotScout

**Check a plot of land in Kenya before you pay for it.** Drop a pin or draw the plot on a map and PlotScout flags what public map data shows nearby: rivers and streams, wetlands, forests and protected areas, major roads, power lines, railway, airfields, the coast, steep ground and low ground near water.

> **Screening only, not a clearance.** PlotScout does **not** show who owns a plot or whether a title is genuine. It is not legal, survey or engineering advice. Map data can be incomplete or out of date. Always do an official land search, use a licensed surveyor and talk to an advocate. A "clear" result only means nothing was found in the data.

## Run it

Needs Python 3.10+.

- **Windows:** double-click `run.bat`
- **Mac/Linux:** `./run.sh`
- **Docker:** `docker compose up --build`

- **GitHub Codespaces (nothing to install, nothing runs on your PC):** push this repo to GitHub, click **Code → Codespaces → Create codespace**. It installs and starts the app and opens the map in a browser tab. If the tab doesn't open, use the **Ports** tab and click the globe next to port 8000. Map data is then fetched from GitHub's servers, not your network. Free accounts get a monthly allowance of Codespaces hours; stop the codespace when done.

Then open http://localhost:8000 (not needed for Codespaces). No account or API key is needed.

To try it with invented features and no internet, set `PLOTSCOUT_DEMO=1` in `.env`. Demo results are labelled DEMO and are **not real data**.

## Run it on GitHub Pages (no server, no install)

The `docs/` folder is a complete browser-only copy of the app. In your repo go to **Settings → Pages**, set **Source: Deploy from a branch**, **Branch: main**, **Folder: /docs**, and save. After a minute it's live at `https://<your-username>.github.io/<repo>/`.

In this mode your browser runs the checks itself and calls the public OpenStreetMap (Overpass), Open-Meteo and Nominatim services directly, so those services must be reachable from your network. If a network blocks them, the app says so. Try another network or your phone. When you change anything in `frontend/`, copy it into `docs/` again (`cp -r frontend/. docs/`).

## What it checks

| Check | Data |
|---|---|
| Rivers, streams, lakes, wetlands, forests, parks and reserves | OpenStreetMap (Overpass API) |
| Major roads, power lines, railway, airfields, coast | OpenStreetMap |
| Steep ground, low ground near water | Open-Meteo elevation (~90 m model, so coarse; flood is never rated above "review") |
| Place search | Nominatim |

Each flag is `high`, `review` or `info` and shows the distance and the rule used.

## The thresholds are indicative

All distances live in [`backend/rules.py`](backend/rules.py); edit them and every result follows.

- Riparian land: 6-30 m from the highest water mark under the EMCA Water Quality (2006) and Wetlands (2009) regulations; the Agriculture Act says 2-30 m. The laws differ.
- Power lines: KETRACO describes corridors of roughly 30-46 m cross-country and 8-13 m roadside, as averages, not limits.
- Roads, railway, coast: no verified figure; these are cautious screening distances. Ask the relevant authority for the real gazetted width.

## Privacy and data use

- No ownership or title data is used, and nothing from Ardhisasa is scraped.
- Saved checks and your checklist stay in your browser (localStorage).
- Map data is cached on disk for 24 h to be kind to the public services. Keep to the [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API), [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) and [Open-Meteo](https://open-meteo.com/en/terms) usage policies; for heavy use host your own.

## Develop

```
pip install -r requirements.txt pytest
pytest -q
uvicorn backend.main:app --reload
```

Layout: `backend/` (FastAPI, shapely), `frontend/` (plain JS + vendored Leaflet), `tests/`.

## Licences and attribution

MIT for this code. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Leaflet is BSD-2 (bundled in `frontend/vendor/leaflet`). Satellite layer: Esri World Imagery, subject to Esri's terms.
