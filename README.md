# AeroTrack

Static web app for flight route planning, current-position tracking, and nearby traffic display.

This project was separated from the `SISAL PUERTO` website so it can evolve as its own GitHub Pages app.

## Files

- `index.html` is the app entry point.
- `css/mapa_style.css` contains the current UI styles.
- `JS/mapaProject/` contains the main Mapbox, route, tracking, and traffic modules.
- `JS/geojson/` contains aviation datasets used by the map and route tools.
- `JS/mapaProject/route_engine.js` resolves typed routes, fixes, airways, and distance calculations.
- `JS/mapaProject/route_suggester.js` builds an airway graph and suggests the shortest connected route between nearby departure and destination fixes.
- `JS/mapaProject/data_validator.js` checks the navigation database at load time and reports issues in the browser console.

## Local Use

Open `index.html` from a local static server. Browser geolocation and the service worker work best from `https://` or `localhost`.

## Suggested Routes

Enter the departure and destination ICAO codes in the FPL tab and select **Suggest Route**. AeroTrack connects each airport to its nearest airway fixes, finds the shortest connected path through the local airway network, fills the Route field, and processes the FPL automatically. The displayed comparison includes airport-access distance and the difference from the direct great-circle distance. Suggestions depend on the coverage and accuracy of the bundled navigation data and are not for operational navigation.

## Aviation Map Layers

Use the **Aviation** control on the map to display optional airspace, airway, VOR, and fix overlays. Mapbox Outdoors v12 provides a clean topographic base, while RNAV and conventional airways are loaded from local GeoJSON sources instead of legacy Mapbox Studio tilesets. Layer visibility is zoom-dependent to keep the mobile map readable. The experimental `VZ23` approach geometry is intentionally excluded from this mode.

## Docker

1. Copy the environment template and add your credentials:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Build and start the app:

   ```powershell
   docker compose up --build
   ```

3. Open `http://localhost:8080`.

To stop it, run `docker compose down`. Change `AEROTRACK_PORT` in `.env` if port 8080 is already in use.

For local development, Compose mounts the existing `config.local.js` without baking it into the image. That file is browser-facing: keep only Mapbox browser settings there, never a traffic API key. Without the local file, the image generates it from `MAPBOX_ACCESS_TOKEN` and `MAPBOX_STYLE`.

In Compose, Nginx forwards `GET /api/traffic?lat=20.936&lon=-89.659` to the private Node service. It returns simulated traffic only and does not need credentials. The backend can also run independently on localhost with `node backend/traffic.cjs` (port 8090).

For a future LAN deployment, Apache should proxy only `/api/traffic` to the Node service on loopback. Set `TRAFFIC_MODE=rapidapi` and `ADSB_RAPIDAPI_KEY_FILE` to a private credential file outside the web root. Without a key, live mode refuses to start; upstream errors do not fall back to simulated data. Do not publish this proxy openly.

Live traffic shares a 15-second cache by coordinates rounded to 0.1°, allows one upstream call every 15 seconds globally per backend, and caps attempts (including upstream failures) at 250 per UTC calendar day. A 429 includes `Retry-After`; the browser preserves last known traffic until it can retry. The counter survives restarts and starts a new daily count at UTC midnight without bypassing the global interval. Keep the existing budget file when upgrading from the 20-call trial: its count is conservatively attributed to the UTC day of the last call until the next day. Run only one backend instance per budget file. Docker live mode uses the `traffic-budget` volume; for systemd use a writable `StateDirectory=` and point `TRAFFIC_BUDGET_FILE` there. These limits do not include calls from other installations or API clients and do not enforce an account-wide RapidAPI quota.

The experimental `navcalc-c` command-line project is not required by the web app and is not built into this container.

## GitHub Pages and the hosted API

GitHub Pages serves the frontend. Run `node backend/traffic.cjs` on a separate HTTPS host for `/api/traffic` and `/api/weather/metar`. Set `AEROTRACK_WEB_ORIGIN` to the Pages origin, for example `https://example.github.io`, without the repository path. Use the host's required bind address in `TRAFFIC_HOST`. The process honors `TRAFFIC_PORT` or the platform's `PORT`.

In GitHub, set the repository variable `AEROTRACK_API_ORIGIN` to the backend's HTTPS origin. The Pages workflow writes that public URL into the browser configuration. Keep the RapidAPI credential only in the backend host's private configuration. Start with simulated traffic and verify both endpoints from Pages before enabling live traffic with a persistent budget file.

### Airport reference (local preview)

Open the Aviation map and select an aerodrome (for example MMPQ or MMMD). The popup compares its local catalog with NOAA/AWC Airport Info. The Docker proxy routes `GET /api/weather/airport?ids=MMPQ` to Node, independently of traffic mode. Node returns `{ airport: { icao, name, latitude, longitude, elevation, elevationUnit, source } }`, or `{ airport: null }` when no matching record exists. Provider failures return 502. The local airport data and METAR are not replaced.

Elevation in AWC Airport Info is interpreted in meters: the [Airport Info schema](https://aviationweather.gov/data/schema/openapi.yaml) gives KMCI as 313, matching the [FAA AIP](https://www.faa.gov/air_traffic/publications/atpubs/aip_html/part3_ad_2.0_missouri.html) elevation of 1026.9 ft (313 m rounded). The popup displays the raw meter value and approximate feet using 1 ft = 0.3048 m. This is reference data, not a replacement for the current AIP. Positive responses are cached for 24 hours, no-data responses for 10 minutes, and concurrent lookups for the same ICAO share one upstream request. Failures are not cached as valid results. Run `node --test` for offline fixture tests.

## Notes

- Runtime keys are loaded from `config.js` / `config.local.js`. Local-only secrets should stay out of Git.
- GitHub Pages builds `config.js` from repository secrets during deploy.
- Current near-term data cleanup: review duplicate fixes and airway references that point to missing fixes.
