# Turbli GPS

A dependency-light local web app for aligning Turbli turbulence forecast images over a GPS-aware US state map.

## Features

- Browser GPS watch with copyable latitude/longitude, altitude, and accuracy display.
- US state outline map using Web Mercator.
- Turbulence grid: Turbli's global clear-air turbulence (CAT) forecast drawn as a heatmap in the app's own projection, so it lines up exactly in any region.
- Regions for the US, Europe, Asia, the North Atlantic, the world, and any flight route typed as two airport codes (for example `SEA-MUC`), drawn as a great circle.
- Flight lookup: type a flight number (for example `LH490`) to draw its filed route, its track so far, and, before departure, the previous day's actual track, from FlightAware's public flight page.
- Flight forecasts: with "Save a flight's forecasts" on (the default), entering a flight number saves the turbulence grid for every forecast hour from its departure, or now, to its arrival, with every altitude, so the whole flight shows offline. Arrival is FlightAware's gate arrival time, else departure plus the filed en-route time, else a great-circle estimate at 830 km/h. The 🔃 update button re-reads Turbli's current run and pulls the flight's remaining hours that are missing or from an older run; without a flight it refreshes the forecast on screen. Every flight entered is kept as a leg of the trip, listed in the panel with how many of its hours are saved; a multi-leg trip has every leg's forecasts saved, downloads for a leg entered while another is saving wait their turn, the update button covers every leg still ahead, and tapping a leg shows its route again without network.
- A forecast time scrubber at the bottom of the map (Now to +24 h, labelled in local time, with step buttons) and a flight-level stepper at its right edge (FL150 to FL390, with ✈ marking the level nearest the GPS altitude). A green tick marks each hour, and each level of the chosen hour, that is saved on the server and so shows offline (`GET /api/turbli/cached` lists them). A chip at the top shows the forecast on screen and how current it is.
- Every country's outline in every region, with US states and Canadian and Chinese provinces drawn as fainter dividers. Routes across the date line (for example `SEA-TPE`) show the lands on both sides.
- Faint labels in the middle of each area: ISO codes for countries, postal codes for US states and Canadian provinces, and Chinese names (江苏, 四川) for Chinese provinces. They keep a fixed screen size while zooming; small areas get their label once zoomed in far enough. A Labels slider sets their opacity.
- Route lines drawn as an overlay above the map, so they keep the width set by the Route slider at any zoom.
- Legend with a histogram of turbulence over the current region, drawn in the colour scale's own colours.
- Turbli image overlay with drag, scale, rotation, paste, drop, and file upload support.
- Autofit, which aligns the outlines with a pasted or fetched map image and picks the image's projection.
- Local source and alignment persistence by image hash, source, and source family.
- No external Python packages required for the core server or browser client.

### Map controls

The rail of buttons uses one emoji each, with its full description in the tooltip:
⚙️ settings and details, 🗺️/🖼️ what dragging moves (the map or a pasted image), 📍 my location (start GPS and follow; tap again
to recentre, and while following to stop), 🏠 back to the whole region, 🔃 update forecasts, 💾 save every forecast hour for
offline use, 📋 paste or upload a Turbli image, 🎯 align the outlines to the image, and 🎨 the legend.

## Architecture

The application is split between a lightweight Python HTTP server backend and a Vanilla JS/CSS frontend. The backend handles local storage of images and transform matrices, as well as proxying fetch requests to Turbli.com. The frontend handles rendering the SVG map, overlaying the image, touch/mouse gesture transformations, and browser geolocation.

```mermaid
graph TD
    subgraph Frontend [Browser]
        UI[Vanilla HTML/CSS/JS]
        Map[SVG Map Rendering]
        Gestures[Touch/Mouse Gestures]
        GPS[Browser Geolocation API]
        UI <--> Map
        UI <--> Gestures
        UI <--> GPS
    end

    subgraph Backend [Python 3 Server]
        HTTP[http.server.ThreadingHTTPServer]
        App[TurbliApp Core Logic]
        Storage[JSON File Storage]
        HTTP <--> App
        App <--> Storage
    end

    subgraph External [External Services]
        Turbli[Turbli.com (Images)]
        FlightAware[FlightAware.com (Flights)]
    end

    UI <-->|JSON API / Static Files| HTTP
    App <-->|HTTPS GET| Turbli
    App <-->|HTTPS GET| FlightAware
```

### Data Flow: Fetching Turbli Image

```mermaid
sequenceDiagram
    participant User
    participant Browser
    participant Server
    participant Turbli
    
    User->>Browser: Tap 🔃 (update forecasts)
    Browser->>Server: POST /api/turbli/fetch {latest, region, altitudeFeet, leadHours}
    Server->>Turbli: GET /maps/<region>-turbulence-map/ (cached 10 min)
    Turbli-->>Server: Current run and frame list
    Server->>Server: Check local sources.json cache
    alt Cache Hit
        Server-->>Browser: Return cached image metadata & local URL
    else Cache Miss
        Server->>Turbli: GET remote image
        Turbli-->>Server: JPEG Image Bytes
        Server->>Server: Compute SHA256 & save to data/uploads/
        Server->>Server: Update sources.json
        Server-->>Browser: Return new image metadata & local URL
    end
    Browser->>Browser: Load image and apply its saved alignment
```

### Turbulence grid

turbli.com's interactive map loads one forecast hour at a time from
`POST /maps/interactive-turbulence-map/get_forecast_hour/` with form fields
`hour` (lead time) and `file_name` (the run's CAT hour, for example `009`).
The response is a global 1-degree grid (181 x 360, south row and west column
first) of EDR x 100 at every altitude. The server stores each altitude as a
byte array under `data/grids/`, so changing altitude needs no further download,
and the browser colours it with Turbli's own scale.

### Outlines

`static/data/countries.geojson` is built from Natural Earth's public-domain 1:50m countries and admin-1 states and provinces by `tools/build_outlines.py`, which simplifies them to about 3 km and keeps each area's label code and label point:

```bash
python3 tools/build_outlines.py ne_50m_admin_0_countries.geojson ne_50m_admin_1_states_provinces.geojson static/data/countries.geojson
```

Autofit still matches each region's original outline file (`us-states`, `europe` or `world`), so saved alignments are unaffected.

### Autofit

Autofit aligns the wireframe with a map image, either a Turbli map or a phone screenshot of turbli.com, by truncated chamfer matching:

1. Unsaturated pixels that are dark, or clearly darker than the brightest pixel within 2 px, form the line mask. The second test keeps the thin grey borders a browser leaves when it shrinks a Turbli map onto a phone screen; it demands near-zero chroma so the edges of Turbli's pale-blue turbulence do not pass for borders.
2. A distance transform of the mask becomes a score map that is 1 on a line and falls to 0 a few pixels away.
3. When the image already has an alignment, either its own or one inherited from the last aligned image, autofit first searches near it. It keeps the outlines that fall inside the image under that alignment, crops the image to their footprint, searches scale within 25% and shift within 8% of the crop exhaustively, and refines the best candidates. This handles zoomed-in screenshots that a global search cannot place.
4. Otherwise, or when the local fit fails, autofit searches globally. In a screenshot it first finds the band of rows tinted by turbulence colour, which is where the map sits, and ignores the page text around it. For Mercator, Miller and equirectangular outlines in turn, an exhaustive search over scale and translation on a small copy of that band finds candidate fits. The outlines must span 40% to 200% of it, which stops them shrinking onto one dense patch of lines.
5. A local pattern search over scale, rotation and translation refines each candidate on a larger copy.
6. The best fit's mean score is corrected for chance by subtracting the score map's own mean, which is what a random placement would earn. Without this, a map dense with borders passes with outlines that merely land near some line.
7. A match of at least 0.6 sets the overlay transform and the map projection, silently. A lower match leaves the alignment unchanged and shows a warning.

Autofit runs by itself when an image without its own saved alignment is pasted, dropped, or uploaded, so after aligning one screenshot by hand, later screenshots of the same view align themselves. Turbli's US and Europe maps match Mercator outlines and its World map matches Miller outlines. Select the region the image shows before running autofit.

Measured on Android-sized (1082 x 2402) screenshots of turbli.com's US, Europe and World pages, the outlines land within 0.5 to 1.1 px of ground truth from a global search, and within 0.5 to 0.6 px from a manual alignment that was about 115 px off. On pinch-zoomed screenshots the global search fails and says so, while the local fit lands within 1.4 to 3.6 px. On the original Turbli maps, correct region and image pairs match 0.75 to 0.96 and mismatched pairs 0.28 to 0.52.

### Turbli runs

Turbli serves its maps from `/databases/GTG_<date>_<HH>/figures/CAT_<hour>_<altitude>_<region>.jpg`.
The following facts about that layout drive the fetch logic:

- Only the current run exists. Older runs return the origin's own HTTP 403 page, which is not a bot block.
- A run labelled `HH` is published about two hours before `HH:00Z`, and turbli.com labels its `CAT_006` frame "Now". The app therefore dates `CAT_<hour>` at `HH:00Z - 6 h + hour`.
- The app's "Now" is the latest frame at or before the clock (0 to 2 h 59 m ago), and "+N h" counts from it. Frames are picked by valid time, not by their place in the page's list: turbli.com drops frames that have passed from the list, but their files stay online, and a run published early starts up to two hours ahead of the clock. The panel and its messages show valid times in the phone's own time zone.
- The grid endpoint's `hour` field only names the keys of its response (`cat_<hour>_<altitude>`); `file_name` picks the data.
- Frames run from `CAT_006` to `CAT_036` every 3 hours, at 15,000, 20,000, 25,000, 30,000, 33,000, 36,000 and 39,000 ft.
- The map page names the current run, so a fetch normally costs one page request and one image request. When the page is unavailable, the server reuses the last list it read, then looks in its own cache for any run's frame valid at the wanted time, and only then tries at most three run labels, newest first. So forecasts saved before a flight, for example with the 💾 "save every forecast hour" button (every hour from Now to +30 h, each with every altitude), show offline.
- Cloudflare rejects requests without a browser-like `User-Agent` (error 1010) and blocks hotlinking from other origins, so images are fetched by the server rather than by the browser. If Cloudflare blocks the server, the error says so; paste the image from turbli.com instead.

### Flight lookup

Free flight trackers were tested for paths that are known before a flight. Flightradar24's API and AirNav Radar answer scripts with a Cloudflare challenge (HTTP 403). adsbdb, adsb.lol and OpenSky return only a callsign's two airports, not its path. FlightAware's public flight page needs no key and embeds the flight as JSON (`trackpollBootstrap`), so the server reads that:

- `waypoints` is the filed flight plan decoded to positions, published hours before departure. FlightAware has filed routes for flights in FAA airspace (US departures and arrivals from the US). For others the flight plan names only the destination, the waypoints are a great circle, so the app draws no filed route and shows only its own great circle.
- `track` holds the ADS-B positions flown so far.
- `activityLog` lists the same flight number's recent flights. Before departure the server reads the latest arrived one, whose track shows the route the airline actually flies, which matters most when no route is filed. On 2026-10-16, Lufthansa 490 from Frankfurt to Seattle flew up to 330 km from the great circle.

Pages are keyed by ICAO ident (`DLH490`). The server first asks FlightAware's search box (`/ajax/ignoreall/omnisearch/flight.rvt`) for the airline flight matching the typed number, skipping tail numbers such as `B-6123`, so a lookup costs two page requests, or three before departure. FlightAware, like Turbli, rejects requests without a browser-like `User-Agent`.

## Installation

The core application has **no external dependencies** beyond Python 3 standard library.
However, to run the test suite with coverage, you need `pytest` and `pytest-cov`.

```bash
# Optional: Create a virtual environment for tests
python3 -m venv venv
source venv/bin/activate

# Install test dependencies (only needed for testing)
pip install pytest pytest-cov
```

## Run

You can run the server directly using Python or via the provided shell script.

```bash
# Using the helper script (default: 127.0.0.1:8765)
./run.sh

# Or directly with Python
python3 server.py --host 127.0.0.1 --port 8765
```

Open `http://127.0.0.1:8765` in your browser.

## Controls

- **Cloud:** fetches Turbli's turbulence grid, or its map image when Data is set to "Map image", for the selected altitude and forecast lead time ("Now" to +24 h). Changing altitude or lead time re-fetches the grid. The status line shows download progress; Turbli sends no `Content-Length`, so the percentage is estimated from the previous download of the same kind.
- **Target:** autofits the outlines to the current image. A badge on the button marks a failed fit; hover over it for the reason.
- **Route or flight:** type two airport codes, such as `SEA-MUC`, to draw the great circle, or a flight number, such as `LH490`, to draw the flight's paths; either way the view fits to it. Text with a digit is a flight number. The great circle is always drawn as a white dotted line. For a flight, the pink dashed line is its filed route, the pink solid line is its track flown so far, and the lime line is the previous flight's track; colour tells whose line it is and the dash tells plan from flight.
- **Compass:** starts or stops browser GPS tracking; it turns green while tracking.
- **Reset:** returns the map view to its default position.
- **Image:** toggles between aligning the image and moving the canvas.
- **Clipboard:** opens image upload; pasted or dropped images also work.
- **Hamburger:** expands or collapses the control pane.
- **Legend:** the button at the map's bottom right shows the turbulence colour scale (EDR x 100, 0 to 40, as on turbli.com, drawn at the current slider settings) and the route lines on the map, one entry each. It opens while the mouse is over it and closes when the mouse leaves; a tap or click keeps it open until you press ×, tap elsewhere, or press Esc.
- **Turbulence** and **Background** sliders: the opacity of the turbulence grid or map image, and of a white background under the grid that recreates turbli.com's look. The map outlines are always drawn on top.

Two-finger gestures zoom and rotate about the point between the fingers, and the mouse wheel zooms about the cursor, whether moving the map or the image.

Status messages, such as download progress and saved alignments, appear as a toast at the top of the screen, because the control pane is usually collapsed and always is on phones. Warnings stay up for 8 seconds; tap a toast to dismiss it.

## Data

Runtime data is written under `data/` and is intentionally ignored by git:

- `data/uploads/` stores uploaded or fetched images.
- `data/sources.json` tracks available image sources.
- `data/transforms.json` stores overlay alignments and their projection.
- `data/grids/` stores turbulence grids, one file per run, forecast hour and altitude.
- `data/airports.json` caches Turbli's airport list for route lookup.

The app does not need secrets or API keys. Flight lookups send only the flight number to FlightAware. Browser geolocation is handled locally and is not sent to any third-party service by this app.

## Tests

The project includes a robust test suite covering both business logic and HTTP routing.

```bash
# Run tests with coverage
python3 -m pytest --cov=turbli_gps --cov-report=term-missing tests/

# Run the browser logic's tests (Node 18+, no packages)
node --test tests/js/*.test.js

# Check JS syntax
node --check static/app.js
```

The page's pure logic (projections, great circles, grid decoding and colours,
forecast times and ages, GPS fix grades, transforms and the autofit fit
conversions) lives in `static/geo.js`, `grid.js`, `autofit.js` and `core.js`,
free of the DOM, so `tests/js/load.js` runs those scripts in a Node sandbox
as the browser would. `static/app.js` holds the page itself.
