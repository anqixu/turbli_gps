// View extents as [minLon, minLat, maxLon, maxLat]. The route region's extent
// comes from the route itself.
const REGIONS = {
  us: { file: "us-states.geojson", bbox: [-127, 22, -64, 51] },
  europe: { file: "europe.geojson", bbox: [-25, 30, 50, 72] },
  asia: { file: "world.geojson", bbox: [60, -10, 150, 56] },
  natl: { file: "world.geojson", bbox: [-130, 28, 28, 72] },
  world: { file: "world.geojson", bbox: [-180, -75, 180, 82] },
  route: { file: "world.geojson", bbox: null }
};
const IMAGE_REGIONS = ["us", "europe", "world"];
// Drawn in every region: Natural Earth 1:50m countries, with the US, Canada
// and China split into provinces and states (built by tools/build_outlines.py).
const OUTLINES_FILE = "countries.geojson";
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const SENSITIVITY = IS_ANDROID ? 0.7 : 1.0;

const state = {
  // The outlines drawn: every country, with US, Canadian and Chinese
  // provinces. fitGeojson is the region's own outline file, which autofit
  // matches against Turbli's images.
  geojson: null,
  fitGeojson: null,
  geojsonCache: new Map(),
  // Projection bounds and the fit of those bounds into the viewBox.
  frame: null,
  projection: "mercator",
  grid: null,
  route: null,
  // The route in map units ({ lines: [[cls, Float64Array xy]], airports }),
  // projected to screen px by renderRouteOverlay on every view change.
  routeShapes: null,
  // One label per state or country: its <text> node, anchor and size in map units.
  labels: [],
  mode: "view",
  imageTransform: { ...IDENTITY_TRANSFORM },
  viewTransform: loadViewTransform(),
  activeSource: null,
  serverState: null,
  overlayNatural: { width: 0, height: 0 },
  // Rendered map plane size in CSS px; cached so gestures never force a layout read.
  planeSize: { width: MAP_WIDTH, height: MAP_HEIGHT },
  // The map units drawn: the plane plus enough around it to fill the screen
  // (a portrait phone shows far more than the plane's 1000 x 620 band), with
  // room to pan. { x0, y0, x1, y1 }; grid and labels are drawn over it.
  drawExtent: { x0: 0, y0: 0, x1: MAP_WIDTH, y1: MAP_HEIGHT },
  watchId: null,
  lastFix: null,
  lastPositionRenderAt: 0,
  // While following, every fix recentres the map; panning or zooming the map
  // stops following, and the locate button resumes it.
  following: false,
  positionRenderTimer: null,
  pointerMap: new Map(),
  gesture: null,
  panelGesture: null,
  suppressPanelClick: false,
  saveTimer: null,
  // The legend shows while a mouse hovers it or after a tap pins it open.
  legendHovered: false,
  legendPinned: false,
  // The 3-hour slot in which a stale grid was last refreshed, so a refresh
  // that fails offline is not retried every 30 s.
  refreshedSlot: null,
  // Batches of forecasts queued or being saved, and the queue itself.
  downloading: 0,
  downloadQueue: Promise.resolve(),
  // Flights entered, as legs; see loadFlights.
  flights: [],
  // Numbers forecast fetches, so a response to a superseded one is dropped.
  fetchSeq: 0,
  // Forecasts stored on the server, which show offline: keys from cacheKey().
  cached: new Set(),
  // Set while an alignment save should not announce itself (autofit success).
  quietSave: false,
  toastTimer: null
};

const el = {
  app: document.querySelector(".app"),
  map: document.querySelector("#map"),
  plane: document.querySelector("#mapPlane"),
  panel: document.querySelector("#panel"),
  panelHandle: document.querySelector("#panelHandle"),
  world: document.querySelector("#worldLayer"),
  svg: document.querySelector("#mapSvg"),
  gridCanvas: document.querySelector("#gridCanvas"),
  gridBackground: document.querySelector("#gridBackground"),
  background: document.querySelector("#backgroundInput"),
  routeSvg: document.querySelector("#routeSvg"),
  routeInput: document.querySelector("#routeInput"),
  fetchKind: document.querySelector("#fetchKindSelect"),
  autofit: document.querySelector("#autofitButton"),
  overlay: document.querySelector("#overlayImage"),
  dot: document.querySelector("#positionDot"),
  accuracy: document.querySelector("#accuracyRing"),
  altitudeRing: document.querySelector("#altitudeRing"),
  pasteHint: document.querySelector("#pasteHint"),
  modeToggle: document.querySelector("#modeToggle"),
  uploadButton: document.querySelector("#uploadButton"),
  upload: document.querySelector("#uploadInput"),
  locate: document.querySelector("#locateButton"),
  fit: document.querySelector("#fitButton"),
  resetImage: document.querySelector("#resetImageButton"),
  scale: document.querySelector("#scaleInput"),
  rotation: document.querySelector("#rotationInput"),
  x: document.querySelector("#xInput"),
  y: document.querySelector("#yInput"),
  status: document.querySelector("#statusLine"),
  toast: document.querySelector("#toast"),
  source: document.querySelector("#sourceValue"),
  scrape: document.querySelector("#scrapeValue"),
  forecast: document.querySelector("#forecastValue"),
  sourceAltitude: document.querySelector("#sourceAltitudeValue"),
  downloadAll: document.querySelector("#downloadAllButton"),
  update: document.querySelector("#updateButton"),
  autoFlight: document.querySelector("#autoFlightInput"),
  flightList: document.querySelector("#flightList"),
  forecastChip: document.querySelector("#forecastChip"),
  timeStops: document.querySelector("#timeStops"),
  timePrev: document.querySelector("#timePrev"),
  timeNext: document.querySelector("#timeNext"),
  levelStepper: document.querySelector("#levelStepper"),
  region: document.querySelector("#regionSelect"),
  altitudeFetch: document.querySelector("#altitudeFetchSelect"),
  leadFetch: document.querySelector("#leadFetchSelect"),
  opacity: document.querySelector("#opacityInput"),
  legend: document.querySelector("#legend"),
  legendButton: document.querySelector("#legendButton"),
  legendCard: document.querySelector("#legendCard"),
  legendClose: document.querySelector("#legendClose"),
  legendScale: document.querySelector("#legendScale"),
  legendRoute: document.querySelector("#legendRoute"),
  legendLines: document.querySelector("#legendLines"),
  legendHistogramBox: document.querySelector("#legendHistogramBox"),
  legendHistogram: document.querySelector("#legendHistogram"),
  legendHistogramNote: document.querySelector("#legendHistogramNote"),
  forecastTime: document.querySelector("#forecastTimeValue"),
  routeThickness: document.querySelector("#routeThicknessInput"),
  labelSvg: document.querySelector("#labelSvg"),
  labelOpacity: document.querySelector("#labelInput"),
  wireframe: document.querySelector("#wireframeInput")
};

const fields = {
  coord: document.querySelector("#coordValue"),
  altitude: document.querySelector("#altitudeValue"),
  fixAge: document.querySelector("#fixAgeValue")
};

// Seconds a toast stays up. Warnings stay longer and can be tapped away.
const TOAST_SECONDS = { info: 3, warning: 8 };

// Shows message in the panel's status line and, because the panel is usually
// collapsed (always on phones), as a toast over the map. toast: false updates
// only the status line.
function setStatus(message, { kind = "info", toast = true } = {}) {
  el.status.value = message;
  if (!toast || !message) return;
  el.toast.textContent = message;
  el.toast.classList.toggle("is-warning", kind === "warning");
  el.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(hideToast, TOAST_SECONDS[kind] * 1000);
}

function setWarning(message) {
  setStatus(message, { kind: "warning" });
}

function hideToast() {
  clearTimeout(state.toastTimer);
  el.toast.hidden = true;
}

// Runs task while polling the server's download progress into the status line.
async function withProgress(task) {
  let running = true;
  (async () => {
    while (running) {
      await new Promise(resolve => setTimeout(resolve, 250));
      try {
        const progress = await api("/api/progress");
        if (running && progress.label) setStatus(progressText(progress));
      } catch {}
    }
  })();
  try {
    return await task();
  } finally {
    running = false;
  }
}

// A failed autofit leaves a badge on its button and the reason on hover.
function setAutofitWarning(message) {
  const title = message ? `Autofit failed: ${message}` : "Autofit outlines to image";
  el.autofit.classList.toggle("has-warning", Boolean(message));
  el.autofit.title = title;
  el.autofit.setAttribute("aria-label", title);
}

// A corrupt saved view (say {"scale": "abc"}) is repaired, not applied as is.
function loadViewTransform() {
  try {
    return normalizeTransform({ ...IDENTITY_TRANSFORM, ...JSON.parse(localStorage.getItem("turbliGpsViewTransform") || "{}") });
  } catch {
    return { ...IDENTITY_TRANSFORM };
  }
}

// Storage can be full or refused; the map must still follow the fingers.
function saveViewTransform() {
  try {
    localStorage.setItem("turbliGpsViewTransform", JSON.stringify(state.viewTransform));
  } catch {}
}

function signedMeters(value) {
  return Number.isFinite(value) ? `±${value.toFixed(0)} m` : "";
}

function decimals(value, digits = 3) {
  return Number.isFinite(value) ? value.toFixed(digits) : "--";
}

function activeTransform() {
  return state.mode === "view" ? state.viewTransform : state.imageTransform;
}

function setActiveTransform(next, autosave = true) {
  const normalized = normalizeTransform(next);
  if (state.mode === "view") {
    state.viewTransform = normalized;
    saveViewTransform();
  } else {
    state.imageTransform = normalized;
    if (autosave) scheduleAlignmentSave();
  }
  applyTransforms();
}

function regionBbox() {
  if (el.region.value === "route" && state.route) return paddedBbox(state.route.points);
  return REGIONS[el.region.value]?.bbox || REGIONS.world.bbox;
}

// Fits the region's projected extent into the viewBox with a margin.
function screenFrame(projection) {
  const [minLon, minLat, maxLon, maxLat] = regionBbox();
  const [minX, minY] = PROJECTIONS[projection].forward(minLon, minLat);
  const [maxX, maxY] = PROJECTIONS[projection].forward(maxLon, maxLat);
  const pad = 24;
  const width = MAP_WIDTH - pad * 2;
  const height = MAP_HEIGHT - pad * 2;
  const scale = Math.min(width / (maxX - minX), height / (maxY - minY));
  return {
    projection,
    minX,
    maxY,
    scale,
    ox: pad + (width - (maxX - minX) * scale) / 2,
    oy: pad + (height - (maxY - minY) * scale) / 2
  };
}

// [lon, lat] degrees to [x, y] map units (y down).
function lonLatToScreen(lon, lat, frame = state.frame) {
  const [x, y] = PROJECTIONS[frame.projection].forward(lon, lat);
  return [frame.ox + (x - frame.minX) * frame.scale, frame.oy + (frame.maxY - y) * frame.scale];
}

function screenToLonLat(sx, sy, frame = state.frame) {
  return PROJECTIONS[frame.projection].inverse(
    frame.minX + (sx - frame.ox) / frame.scale,
    frame.maxY - (sy - frame.oy) / frame.scale
  );
}

function mapUnitsToPixels(x, y) {
  return {
    x: x / MAP_WIDTH * state.planeSize.width,
    y: y / MAP_HEIGHT * state.planeSize.height
  };
}

function pixelsToMapUnits(dx, dy) {
  return {
    x: dx / state.planeSize.width * MAP_WIDTH,
    y: dy / state.planeSize.height * MAP_HEIGHT
  };
}

function centerViewOnSvgPoint(sx, sy) {
  const point = mapUnitsToPixels(sx, sy);
  const dx = point.x - state.planeSize.width / 2;
  const dy = point.y - state.planeSize.height / 2;
  const rotated = rotatePoint(dx, dy, state.viewTransform.rotation);
  state.viewTransform = {
    ...state.viewTransform,
    x: -rotated.x * state.viewTransform.scale,
    y: -rotated.y * state.viewTransform.scale
  };
  saveViewTransform();
  applyTransforms();
}

function geometryToPath(geometry, offset = 0) {
  const parts = [];
  const drawRing = ring => {
    ring.forEach(([lon, lat], index) => {
      const [x, y] = lonLatToScreen(lon + offset, lat);
      parts.push(`${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`);
    });
    parts.push("Z");
  };
  if (geometry.type === "Polygon") geometry.coordinates.forEach(drawRing);
  if (geometry.type === "MultiPolygon") geometry.coordinates.forEach(poly => poly.forEach(drawRing));
  return parts.join(" ");
}

function svgElement(name, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

// A point inside the feature's largest polygon, in map units, and that
// polygon's width: the middle of the widest span across it at the height of
// its centroid. Unlike the centroid itself, this is never outside a curved
// state such as Florida or Michigan.
function geometryPolygons(geometry) {
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
}

function labelAnchor(geometry, offset = 0) {
  let best = null;
  for (const polygon of geometryPolygons(geometry)) {
    const rings = polygon.map(ring => ring.map(([lon, lat]) => lonLatToScreen(lon + offset, lat)));
    const area = Math.abs(ringArea(rings[0]));
    if (!best || area > best.area) best = { rings, area };
  }
  if (!best || !best.area) return null;
  const outer = best.rings[0];
  let cx = 0, cy = 0, twice = 0;
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
    const cross = outer[j][0] * outer[i][1] - outer[i][0] * outer[j][1];
    twice += cross;
    cx += (outer[j][0] + outer[i][0]) * cross;
    cy += (outer[j][1] + outer[i][1]) * cross;
  }
  const centroid = [cx / (3 * twice), cy / (3 * twice)];
  const crossings = [];
  for (const ring of best.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x0, y0] = ring[j];
      const [x1, y1] = ring[i];
      if ((y0 > centroid[1]) !== (y1 > centroid[1])) crossings.push(x0 + (centroid[1] - y0) / (y1 - y0) * (x1 - x0));
    }
  }
  crossings.sort((a, b) => a - b);
  let x = centroid[0];
  let widest = 0;
  for (let i = 0; i + 1 < crossings.length; i += 2) {
    if (crossings[i + 1] - crossings[i] > widest) {
      widest = crossings[i + 1] - crossings[i];
      x = (crossings[i] + crossings[i + 1]) / 2;
    }
  }
  const xs = outer.map(point => point[0]);
  return { x, y: centroid[1], width: Math.max(widest, 0.6 * (Math.max(...xs) - Math.min(...xs))) };
}

// Longitude range of each feature, cached.
const featureLonRanges = new WeakMap();

function featureLonRange(feature) {
  if (!featureLonRanges.has(feature)) {
    let min = Infinity;
    let max = -Infinity;
    for (const polygon of geometryPolygons(feature.geometry)) {
      for (const [lon] of polygon[0]) {
        min = Math.min(min, lon);
        max = Math.max(max, lon);
      }
    }
    featureLonRanges.set(feature, [min, max]);
  }
  return featureLonRanges.get(feature);
}

// Longitude shifts at which to draw a feature. A route across the date line
// spans longitudes past 180 (SEA-TPE runs to -240), so lands on its far side
// are drawn again one turn east or west. Features within a quarter turn of
// the region are drawn, so panning a little does not reach empty map.
function featureOffsets(feature) {
  const [minLon, , maxLon] = regionBbox();
  const [low, high] = featureLonRange(feature);
  return [-360, 0, 360].filter(offset => low + offset <= maxLon + 90 && high + offset >= minLon - 90);
}

function buildLabels() {
  state.labels = [];
  for (const feature of state.geojson.features) {
    const code = featureCode(feature.properties);
    if (!code) continue;
    const { lx, ly } = feature.properties;
    for (const offset of featureOffsets(feature)) {
      const anchor = labelAnchor(feature.geometry, offset);
      if (!anchor) continue;
      // Natural Earth's label point, where there is one, suits the eye better.
      if (Number.isFinite(lx) && Number.isFinite(ly)) [anchor.x, anchor.y] = lonLatToScreen(lx + offset, ly);
      const node = svgElement("text", { class: "region-label" });
      node.textContent = code;
      // Chinese characters are about twice as wide as Latin capitals.
      const textWidth = [...code].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 12 : 8), 0);
      state.labels.push({ node, ...anchor, textWidth });
    }
  }
  el.labelSvg.replaceChildren(...state.labels.map(label => label.node));
}

// Places the labels in screen px. A label shows only where its state or
// country is wider on screen than the label, so zooming in reveals small ones,
// and only inside the drawn extent, where the grid is drawn.
function renderLabels() {
  if (!state.labels.length) return;
  const toPx = mapUnitsToViewPixels();
  const pxPerUnit = state.viewTransform.scale * state.planeSize.width / MAP_WIDTH;
  for (const label of state.labels) {
    const { x0, y0, x1, y1 } = state.drawExtent;
    const inside = label.x >= x0 && label.y >= y0 && label.x <= x1 && label.y <= y1;
    const fits = inside && label.width * pxPerUnit > label.textWidth + 4;
    label.node.style.display = fits ? "" : "none";
    if (!fits) continue;
    const [x, y] = toPx(label.x, label.y);
    label.node.setAttribute("x", x.toFixed(1));
    label.node.setAttribute("y", y.toFixed(1));
  }
}

function renderMap() {
  state.frame = screenFrame(state.projection);
  el.svg.innerHTML = "";
  // Countries first, then the province and state dividers over them.
  const features = [...state.geojson.features].sort(
    (a, b) => (a.properties?.kind === "province") - (b.properties?.kind === "province")
  );
  for (const feature of features) {
    const province = feature.properties?.kind === "province";
    for (const offset of featureOffsets(feature)) {
      const path = svgElement("path", { class: province ? "state province" : "state", d: geometryToPath(feature.geometry, offset) });
      path.dataset.name = feature.properties?.name || "";
      el.svg.appendChild(path);
    }
  }
  buildLabels();
  drawRoute();
  drawGrid();
  applyTransforms();
  if (state.lastFix) updatePosition(state.lastFix);
}

function transformCss(transform, center = false, mapRelative = false) {
  const prefix = center ? "translate(-50%, -50%) " : "";
  const offset = mapRelative ? mapUnitsToPixels(transform.x, transform.y) : transform;
  return `${prefix}translate(${offset.x}px, ${offset.y}px) scale(${transform.scale}) rotate(${transform.rotation}deg)`;
}

function updateMapPlaneSize() {
  const rect = el.map.getBoundingClientRect();
  const aspect = MAP_WIDTH / MAP_HEIGHT;
  let width = rect.width;
  let height = width / aspect;
  if (height > rect.height) {
    height = rect.height;
    width = height * aspect;
  }
  state.planeSize = { width: Math.max(1, width), height: Math.max(1, height) };
  el.plane.style.width = `${state.planeSize.width}px`;
  el.plane.style.height = `${state.planeSize.height}px`;
  const extent = drawExtentFor(rect.width, rect.height, state.planeSize);
  const old = state.drawExtent;
  if (extent.x0 !== old.x0 || extent.y0 !== old.y0 || extent.x1 !== old.x1 || extent.y1 !== old.y1) {
    state.drawExtent = extent;
    placeExtentLayers();
    // The grid follows on the next frame, so a resize does not stall a gesture.
    if (state.grid) requestAnimationFrame(drawGrid);
  }
}

// Sizes the grid canvas and white background to the drawn extent, as
// percentages of the plane so they follow it through every transform.
function placeExtentLayers() {
  const { x0, y0, x1, y1 } = state.drawExtent;
  for (const node of [el.gridCanvas, el.gridBackground]) {
    Object.assign(node.style, {
      left: `${x0 / MAP_WIDTH * 100}%`,
      top: `${y0 / MAP_HEIGHT * 100}%`,
      width: `${(x1 - x0) / MAP_WIDTH * 100}%`,
      height: `${(y1 - y0) / MAP_HEIGHT * 100}%`,
      right: "auto",
      bottom: "auto"
    });
  }
}

// Canvas pixels per map unit for the grid: 1, or less when the extent is
// large, so a tall phone screen does not cost tens of megabytes.
const GRID_MAX_PIXELS = 1.6e6;

// Route lines, drawn in this order so the flown track lies on top. Colour
// tells whose line it is (white: geometry, pink: this flight, lime: the
// previous flight) and the dash tells plan from flight. label(route) is the
// legend entry.
const ROUTE_LINES = [
  ["greatCircle", "route-great-circle", () => "Great circle (shortest)"],
  ["previous", "route-previous", route => `Previous flight${route.previousDeparture ? `, ${new Date(route.previousDeparture * 1000).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}`],
  ["filed", "route-filed", () => "Filed route (plan)"],
  ["track", "route-track", () => "This flight, flown"]
];

// Projects the route into map units for the current projection. The lines are
// drawn by renderRouteOverlay, above the map rather than inside it.
function drawRoute() {
  state.routeShapes = null;
  if (state.route) {
    const project = points => Float64Array.from(points.flatMap(([lon, lat]) => lonLatToScreen(lon, lat)));
    const ends = state.route.ends.map(([lon, lat]) => lonLatToScreen(lon, lat));
    state.routeShapes = {
      lines: ROUTE_LINES.filter(([name]) => state.route.lines[name])
        .map(([name, cls]) => [cls, project(state.route.lines[name])]),
      airports: [[...ends[0], state.route.from.code], [...ends[1], state.route.to.code]]
    };
  }
  renderRouteOverlay();
}

// Map units to px in the map element, through the view transform: the world
// layer is scaled and rotated about the plane's centre, then translated.
function mapUnitsToViewPixels() {
  const { width, height } = state.planeSize;
  const { x: tx, y: ty, scale, rotation } = state.viewTransform;
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians) * scale;
  const sin = Math.sin(radians) * scale;
  const kx = width / MAP_WIDTH;
  const ky = height / MAP_HEIGHT;
  const cx = el.map.clientWidth / 2 + tx;
  const cy = el.map.clientHeight / 2 + ty;
  return (x, y) => {
    const dx = x * kx - width / 2;
    const dy = y * ky - height / 2;
    return [cx + cos * dx - sin * dy, cy + sin * dx + cos * dy];
  };
}

function renderRouteOverlay() {
  const shapes = state.routeShapes;
  if (!shapes) {
    el.routeSvg.replaceChildren();
    return;
  }
  const toPx = mapUnitsToViewPixels();
  const thickness = Number(el.routeThickness.value) || 1;
  const nodes = shapes.lines.map(([cls, xy]) => {
    const parts = [];
    for (let i = 0; i < xy.length; i += 2) {
      const [x, y] = toPx(xy[i], xy[i + 1]);
      parts.push(`${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return svgElement("path", { class: `route-line ${cls}`, d: parts.join("") });
  });
  for (const [ux, uy, code] of shapes.airports) {
    const [x, y] = toPx(ux, uy);
    nodes.push(svgElement("circle", { class: "route-airport", cx: x, cy: y, r: 2 + 2 * thickness }));
    const label = svgElement("text", { class: "route-label", x: x + 7, y: y - 7 });
    label.textContent = code;
    nodes.push(label);
  }
  el.routeSvg.replaceChildren(...nodes);
}

function drawGrid() {
  const active = Boolean(state.grid);
  el.app.classList.toggle("grid-active", active);
  el.gridCanvas.hidden = !active;
  updateLayerStyles();
  if (active) {
    const { x0, y0, x1, y1 } = state.drawExtent;
    const k = Math.min(1, Math.sqrt(GRID_MAX_PIXELS / ((x1 - x0) * (y1 - y0))));
    const width = Math.round((x1 - x0) * k);
    const height = Math.round((y1 - y0) * k);
    renderGrid(el.gridCanvas, state.grid, width, height, (px, py) => screenToLonLat(x0 + px / k, y0 + py / k));
  }
  drawLegendHistogram();
}

// Share of the region's area at each EDR x 100 value, 0 to 40 (higher values
// count as 40), as bars over the colour bar. Cells are weighted by cos(lat),
// their true area. Bar heights use a square root so the rare turbulent values
// still show beside the smooth air that covers most of any map.
function drawLegendHistogram() {
  const grid = state.grid;
  el.legendHistogramBox.hidden = !grid;
  if (!grid) return;
  const [minLon, minLat, maxLon, maxLat] = regionBbox();
  const bins = new Float64Array(41);
  let total = 0;
  for (let r = 0; r < grid.rows; r++) {
    const lat = grid.lat0 + r * grid.step;
    if (lat < minLat || lat > maxLat) continue;
    const weight = Math.cos(lat * Math.PI / 180);
    for (let c = 0; c < grid.cols; c++) {
      const lon = grid.lon0 + c * grid.step;
      // Route extents may run past 180 degrees, so compare on the bbox's own turn.
      const wrapped = minLon + ((((lon - minLon) % 360) + 360) % 360);
      if (wrapped > maxLon) continue;
      bins[Math.min(40, grid.values[r * grid.cols + c])] += weight;
      total += weight;
    }
  }
  const canvas = el.legendHistogram;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!total) {
    el.legendHistogramNote.textContent = "No grid cells in this region";
    return;
  }
  const peak = Math.sqrt(Math.max(...bins) / total);
  const barWidth = canvas.width / 41;
  bins.forEach((weight, value) => {
    const height = Math.round(canvas.height * Math.sqrt(weight / total) / peak);
    if (!height) return;
    const l = value * LUT_STEPS * 4;
    const [red, green, blue] = TURBULENCE_LUT.subarray(l, l + 3);
    ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
    ctx.fillRect(value * barWidth, canvas.height - height, Math.max(1, barWidth - 0.5), height);
  });
  const share = from => bins.slice(from).reduce((sum, weight) => sum + weight, 0) / total;
  const percent = value => `${value < 0.001 && value > 0 ? "<0.1" : (value * 100).toFixed(1)}%`;
  el.legendHistogramNote.textContent = `Area of this region: ${percent(share(20))} at 20+, ${percent(share(32))} at 32+`;
}

async function setProjection(projection) {
  if (!PROJECTIONS[projection] || projection === state.projection) return;
  state.projection = projection;
  renderMap();
}

// Grid background and outline colour follow how light the layers under the
// outlines are, so outlines stay readable on Turbli's white or the dark map.
function updateLayerStyles() {
  const root = document.documentElement.style;
  const background = state.grid ? Number(el.background.value) : 0;
  const imageLight = hasImage() ? Number(el.opacity.value) : 0;
  root.setProperty("--grid-background", background);
  root.setProperty("--outline-color", Math.max(background, imageLight) > 0.45 ? "#2f3b44" : "#80909b");
  el.app.classList.toggle("image-active", hasImage());
  el.gridBackground.hidden = !state.grid;
  el.overlay.style.opacity = el.opacity.value;
  el.gridCanvas.style.opacity = el.opacity.value;
  drawLegendScale(background);
}

// Draws the turbulence colour bar as the grid shows it: the dark map, the white
// background at its opacity, then Turbli's colours at the grid's opacity.
// The bar spans EDR x 100 from 0 to 40, as on turbli.com.
function drawLegendScale(background) {
  const canvas = el.legendScale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#151b20";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = `rgba(255, 255, 255, ${background})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const opacity = Number(el.opacity.value);
  for (let x = 0; x < canvas.width; x++) {
    const l = Math.round(((x + 0.5) / canvas.width) * 40 * LUT_STEPS) * 4;
    const [r, g, b, a] = TURBULENCE_LUT.subarray(l, l + 4);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(a / 255) * opacity})`;
    ctx.fillRect(x, 0, 1, canvas.height);
  }
}

// Lists the route lines on the map, each with a sample of its style.
function updateLegendLines() {
  const drawn = ROUTE_LINES.filter(([name]) => state.route?.lines[name]);
  el.legendRoute.hidden = !drawn.length;
  el.legendLines.replaceChildren(
    ...drawn.map(([, cls, label]) => {
      const item = document.createElement("li");
      const sample = svgElement("svg", { viewBox: "0 0 36 10", "aria-hidden": "true" });
      sample.appendChild(svgElement("line", { class: `route-line ${cls}`, x1: 3, y1: 5, x2: 33, y2: 5 }));
      item.append(sample, label(state.route));
      return item;
    })
  );
}

function updateLegend() {
  const open = state.legendHovered || state.legendPinned;
  el.legendCard.hidden = !open;
  el.legendButton.setAttribute("aria-expanded", String(open));
}

function bindLegend() {
  // Gestures on the legend must not pan or zoom the map under it.
  for (const type of ["pointerdown", "wheel", "dblclick"]) {
    el.legend.addEventListener(type, event => event.stopPropagation());
  }
  el.legend.addEventListener("pointerenter", event => {
    if (event.pointerType !== "mouse") return;
    state.legendHovered = true;
    updateLegend();
  });
  el.legend.addEventListener("pointerleave", event => {
    if (event.pointerType !== "mouse") return;
    state.legendHovered = false;
    updateLegend();
  });
  el.legendButton.addEventListener("click", () => {
    state.legendPinned = !state.legendPinned;
    updateLegend();
  });
  el.legendClose.addEventListener("click", () => {
    state.legendPinned = state.legendHovered = false;
    updateLegend();
  });
  document.addEventListener("pointerdown", event => {
    if (!state.legendPinned || el.legend.contains(event.target)) return;
    state.legendPinned = false;
    updateLegend();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || el.legendCard.hidden) return;
    state.legendPinned = state.legendHovered = false;
    updateLegend();
  });
}

function loadViewSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem("turbliGpsViewSettings") || "{}");
    if (saved.opacity != null) el.opacity.value = saved.opacity;
    if (saved.background != null) el.background.value = saved.background;
    if (saved.wireframe != null) el.wireframe.value = saved.wireframe;
    if (saved.routeThickness != null) el.routeThickness.value = saved.routeThickness;
    if (saved.labels != null) el.labelOpacity.value = saved.labels;
  } catch {}
}

function saveViewSettings() {
  try {
    localStorage.setItem("turbliGpsViewSettings", JSON.stringify({
      opacity: el.opacity.value,
      background: el.background.value,
      wireframe: el.wireframe.value,
      routeThickness: el.routeThickness.value,
      labels: el.labelOpacity.value
    }));
  } catch {}
}

function applyThickness() {
  const root = document.documentElement.style;
  root.setProperty("--wireframe-thickness", `${el.wireframe.value}px`);
  root.setProperty("--route-thickness", el.routeThickness.value);
  root.setProperty("--label-opacity", el.labelOpacity.value);
  renderRouteOverlay();
}

// Valid time, in ms, of the selected forecast hour's frame.
function selectedFrameTime(leadHours = Number(el.leadFetch.value), now = Date.now()) {
  return frameTime(leadHours, now);
}

// The time of the forecast shown, if it is the one selected, else of the selection.
function shownForecastTime() {
  const source = state.activeSource;
  const lead = source?.turbli?.leadHours;
  if (source?.forecastTime && (lead == null || lead === Number(el.leadFetch.value))) {
    const valid = Date.parse(source.forecastTime);
    if (Number.isFinite(valid)) return valid;
  }
  return selectedFrameTime();
}

// A grid on screen that is no longer the selected hour's frame (Now has
// rolled over, or the page opened on an old one) is fetched again, once per
// 3-hour slot. Offline, the server finds it in its cache if it was saved.
function refreshStaleGrid() {
  const source = state.activeSource;
  if (source?.kind !== "turbli_grid") return;
  const slot = selectedFrameTime(0);
  if (state.refreshedSlot === slot) return;
  if (Date.parse(source.forecastTime) === selectedFrameTime()) return;
  state.refreshedSlot = slot;
  fetchTurbliSource().catch(error => setWarning(`Could not refresh the forecast: ${error.message}`));
}

// The on-map chip: "FL330 · Mon 14:00 PST · +3 h" for the forecast shown.
function updateForecastChip() {
  const source = state.activeSource;
  const valid = Date.parse(source?.forecastTime || "");
  el.forecastChip.hidden = !Number.isFinite(valid);
  if (el.forecastChip.hidden) return;
  const feet = source.turbli?.altitudeFeet;
  const level = feet ? `FL${Math.round(feet / 100)} \u00b7 ` : "";
  const age = forecastAge(valid);
  el.forecastChip.textContent = `${level}${formatLocalTime(valid)} \u00b7 ${hoursFromNow(valid)}`;
  el.forecastChip.dataset.age = age;
  el.forecastChip.title = { current: "Forecast for now", future: "Forecast ahead", expired: "Forecast has passed", old: "Forecast is hours old" }[age];
}

// The scrubber and stepper drive the hidden selects, which stay the one
// record of the choice: picking a stop sets its select and fires "change".
function chooseOption(select, value) {
  if (select.value === String(value)) return;
  select.value = String(value);
  select.dispatchEvent(new Event("change"));
}

function radioButton(className, value, onPick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.setAttribute("role", "radio");
  button.dataset.value = value;
  button.addEventListener("click", () => onPick(value));
  return button;
}

// One stop per forecast hour, built once from the select's options.
function buildTimeScrubber() {
  el.timeStops.replaceChildren(
    ...[...el.leadFetch.options].map(option => radioButton("time-stop", option.value, value => chooseOption(el.leadFetch, value)))
  );
  const step = delta => {
    const index = Math.max(0, Math.min(el.leadFetch.options.length - 1, el.leadFetch.selectedIndex + delta));
    chooseOption(el.leadFetch, el.leadFetch.options[index].value);
  };
  el.timePrev.addEventListener("click", () => step(-1));
  el.timeNext.addEventListener("click", () => step(1));
  el.timeStops.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  });
}

// Labels each stop "Now" or "+3 h" over its local time, naming the day where
// it changes, and marks the selected one.
function updateTimeScrubber() {
  let lastDay = null;
  for (const stop of el.timeStops.children) {
    const lead = Number(stop.dataset.value);
    const time = new Date(selectedFrameTime(lead));
    const day = time.toLocaleDateString([], { weekday: "short" });
    const clock = time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const top = document.createElement("b");
    top.textContent = lead ? `+${lead} h` : "Now";
    const bottom = document.createElement("span");
    bottom.textContent = day !== lastDay ? `${day} ${clock}` : clock;
    lastDay = day;
    stop.replaceChildren(top, bottom);
    const selected = stop.dataset.value === el.leadFetch.value;
    const saved = isCached(time.getTime());
    stop.setAttribute("aria-checked", String(selected));
    stop.classList.toggle("is-cached", saved);
    stop.tabIndex = selected ? 0 : -1;
    stop.setAttribute("aria-label", `${top.textContent}, ${formatLocalTime(time.getTime())}${saved ? ", saved offline" : ""}`);
    stop.title = saved ? "Saved: shows offline" : "";
  }
  const index = el.leadFetch.selectedIndex;
  el.timePrev.disabled = index <= 0;
  el.timeNext.disabled = index >= el.leadFetch.options.length - 1;
  el.timeStops.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// "grid|<valid ms>|<feet>" or "image|<valid ms>|<feet>|<region>".
function cacheKey(kind, validMs, feet, region) {
  return kind === "grid" ? `grid|${validMs}|${feet}` : `image|${validMs}|${feet}|${region}`;
}

// Whether the forecast valid at validMs, at feet, is stored for the data
// kind and region now chosen, so it shows without internet.
function isCached(validMs, feet = Number(el.altitudeFetch.value)) {
  const kind = el.fetchKind.value === "grid" ? "grid" : "image";
  return state.cached.has(cacheKey(kind, validMs, feet, el.region.value));
}

// Reads which forecasts the server has stored, then re-marks the controls.
// Called at start and after every fetch; a failure leaves the marks as they were.
async function loadCachedForecasts() {
  try {
    const cached = await api("/api/turbli/cached");
    state.cached = new Set([
      ...cached.grid.map(item => cacheKey("grid", Date.parse(item.validTime), item.altitudeFeet)),
      ...cached.image.map(item => cacheKey("image", Date.parse(item.validTime), item.altitudeFeet, item.region))
    ]);
  } catch {
    return;
  }
  updateTimeScrubber();
  updateLevelStepper();
  renderFlights();
}

// Flight levels, highest first, as a pilot reads them.
function buildLevelStepper() {
  const options = [...el.altitudeFetch.options].reverse();
  el.levelStepper.replaceChildren(
    ...options.map(option => {
      const button = radioButton("level-stop", option.value, value => chooseOption(el.altitudeFetch, value));
      button.textContent = String(Math.round(Number(option.value) / 100));
      button.setAttribute("aria-label", `Flight level ${button.textContent}, ${option.textContent}`);
      return button;
    })
  );
}

function updateLevelStepper() {
  const gpsFeet = state.lastFix?.coords && Number.isFinite(state.lastFix.coords.altitude)
    ? state.lastFix.coords.altitude * FEET_PER_METER
    : null;
  const stops = [...el.levelStepper.children];
  const nearest = gpsFeet == null ? null : stops.reduce((best, stop) =>
    Math.abs(stop.dataset.value - gpsFeet) < Math.abs(best.dataset.value - gpsFeet) ? stop : best);
  const valid = selectedFrameTime();
  for (const stop of stops) {
    const saved = isCached(valid, Number(stop.dataset.value));
    stop.setAttribute("aria-checked", String(stop.dataset.value === el.altitudeFetch.value));
    stop.classList.toggle("is-gps", stop === nearest);
    stop.classList.toggle("is-cached", saved);
    stop.title = [stop === nearest ? "Nearest your GPS altitude" : "", saved ? "Saved: shows offline" : ""].filter(Boolean).join("; ");
  }
}

// Labels each forecast option with its local valid time, and shows the
// selected one with its offset from now. Runs every 30 s, as Now moves.
function updateForecastTimes() {
  refreshStaleGrid();
  updateForecastChip();
  updateTimeScrubber();
  updateLevelStepper();
  renderFlights();
  for (const option of el.leadFetch.options) {
    const lead = Number(option.value);
    const time = formatLocalTime(selectedFrameTime(lead), { zone: false });
    option.textContent = `${lead ? `+${lead} h` : "Now"} · ${time}`;
  }
  const valid = shownForecastTime();
  el.forecastTime.value = `${formatLocalTime(valid)} (${hoursFromNow(valid)})`;
}

// "valid Mon 12:00 PST, expires Mon 15:00 PST": a frame stands until the next one.
function validityText(forecastTime) {
  const valid = Date.parse(forecastTime);
  if (!Number.isFinite(valid)) return forecastTime ? `valid ${forecastTime}` : "";
  return `valid ${formatLocalTime(valid)}, expires ${formatLocalTime(valid + FRAME_MS)}`;
}

function hasImage() {
  return el.overlay.style.display === "block" && state.overlayNatural.width > 0;
}

function overlayBaseSizeUnits() {
  const width = OVERLAY_BASE_WIDTH;
  const natural = state.overlayNatural;
  const ratio = natural.width > 0 && natural.height > 0 ? natural.height / natural.width : 0.62;
  return {
    width,
    height: width * ratio
  };
}

function updateOverlayGeometry() {
  const size = overlayBaseSizeUnits();
  const topLeft = mapUnitsToPixels(MAP_WIDTH / 2, MAP_HEIGHT / 2);
  const pixelSize = mapUnitsToPixels(size.width, size.height);
  el.overlay.style.left = `${topLeft.x}px`;
  el.overlay.style.top = `${topLeft.y}px`;
  el.overlay.style.width = `${pixelSize.x}px`;
  el.overlay.style.height = `${pixelSize.y}px`;
}

function syncDotToTransformedPosition() {
  if (el.accuracy.hidden) return;
  const mapRect = el.map.getBoundingClientRect();
  const anchor = el.accuracy.getBoundingClientRect();
  el.dot.style.left = `${anchor.left + anchor.width / 2 - mapRect.left}px`;
  el.dot.style.top = `${anchor.top + anchor.height / 2 - mapRect.top}px`;
}

function applyTransforms() {
  updateMapPlaneSize();
  el.world.style.transform = transformCss(state.viewTransform);
  renderRouteOverlay();
  renderLabels();
  updateOverlayGeometry();
  el.overlay.style.transform = transformCss(state.imageTransform, true, true);
  el.dot.style.transform = "translate(-50%, -50%)";
  if (state.lastFix) syncDotToTransformedPosition();
  const current = activeTransform();
  el.scale.value = current.scale;
  el.rotation.value = ((current.rotation + 180) % 360 + 360) % 360 - 180;
  el.x.value = Math.round(current.x);
  el.y.value = Math.round(current.y);
  // The emoji shows what dragging moves: the map, or the pasted image.
  const modeTitle = state.mode === "view" ? "Dragging moves the map; tap to move the image" : "Dragging moves the image; tap to move the map";
  el.modeToggle.textContent = state.mode === "view" ? "\u{1F5FA}\uFE0F" : "\u{1F5BC}\uFE0F";
  el.modeToggle.title = modeTitle;
  el.modeToggle.setAttribute("aria-label", modeTitle);
  el.modeToggle.setAttribute("aria-pressed", state.mode === "view" ? "true" : "false");
}

function chooseTransformForSource(source) {
  const bank = state.serverState?.transforms || {};
  return {
    ...IDENTITY_TRANSFORM,
    ...(bank.uploads?.[source.fileHash]
      || bank.sources?.[source.id]
      || bank.families?.[source.family]
      || {})
  };
}

function isLoadableImageSource(source) {
  return Boolean(source?.url) && !/^https?:\/\/[^/]*turbli\.com\//i.test(source.url);
}

function clearOverlay() {
  el.overlay.removeAttribute("src");
  el.overlay.style.display = "none";
  state.overlayNatural = { width: 0, height: 0 };
  el.pasteHint.hidden = false;
  updateLayerStyles();
}

async function setSource(source) {
  state.activeSource = source;
  if (!source) return;
  el.source.textContent = source.name || source.id;
  el.scrape.textContent = source.scrapeTime || "--";
  el.forecast.textContent = source.forecastTime ? validityText(source.forecastTime) : "--";
  updateForecastTimes();
  el.sourceAltitude.textContent = source.altitudeText || "--";

  setAutofitWarning(null);
  if (source.kind === "turbli_grid") {
    clearOverlay();
    el.pasteHint.hidden = true;
    const response = await fetch(source.url);
    if (!response.ok) throw new Error(`Turbli grid failed to load: ${response.status}`);
    state.grid = decodeGrid(await response.json());
    if (state.projection === "mercator") drawGrid();
    else await setProjection("mercator");
    return;
  }
  state.grid = null;
  drawGrid();

  if (source.turbli?.region && source.turbli.region !== el.region.value) {
    el.region.value = source.turbli.region;
    await selectRegion(source.turbli.region);
  }

  if (!isLoadableImageSource(source)) {
    clearOverlay();
    setStatus(source.fetchNote || "Turbli image could not be loaded");
    return;
  }
  el.overlay.src = source.url;
  el.overlay.style.display = "block";
  el.pasteHint.hidden = true;
  const saved = chooseTransformForSource(source);
  state.imageTransform = normalizeTransform(saved);
  if (saved.projection && saved.projection !== state.projection) await setProjection(saved.projection);
  else applyTransforms();
}

function sourceUrl(source = state.activeSource) {
  return source?.remoteUrl || source?.url || "";
}

function coordinateText(position = state.lastFix) {
  if (!position) return "--";
  const c = position.coords;
  return `${String(c.latitude)}, ${String(c.longitude)}`;
}

function coordinateDisplayText(position = state.lastFix) {
  if (!position) return "--";
  const c = position.coords;
  const accuracy = signedMeters(c.accuracy);
  return `${decimals(c.latitude)}, ${decimals(c.longitude)}${accuracy ? ` (${accuracy})` : ""}`;
}

function altitudeDisplayText(position = state.lastFix) {
  if (!position) return "--";
  const c = position.coords;
  if (!Number.isFinite(c.altitude)) return "--";
  const accuracy = signedMeters(c.altitudeAccuracy);
  return `${kmAndFeet(c.altitude)}${accuracy ? ` (${accuracy})` : ""}`;
}

// Grades the last fix by its age. Runs on every fix and once a second, so the
// dot greys out when fixes stop, whether GPS was stopped or lost its signal.
function updateFixFreshness(now = Date.now()) {
  if (!state.lastFix) return;
  const age = now - (state.lastFix.timestamp || now);
  const grade = fixGrade(age);
  for (const node of [el.dot, el.accuracy, fields.fixAge]) node.dataset.fix = grade;
  fields.fixAge.textContent = formatAge(age);
  el.dot.title = `GPS fix ${formatAge(age)}`;
}

// A fix's longitude on the side of the date line the region is drawn on.
function wrapLonToRegion(lon) {
  return wrapLon(lon, regionBbox());
}

function projectedAccuracyRadius(c, lon, sx, sy) {
  if (!Number.isFinite(c.accuracy) || c.accuracy <= 0) return 0;
  const latitudeFactor = Math.max(0.05, Math.cos(c.latitude * Math.PI / 180));
  const lonOffset = c.accuracy / (111320 * latitudeFactor);
  const latOffset = c.accuracy / 110540;
  const [eastX, eastY] = lonLatToScreen(lon + lonOffset, c.latitude);
  const [northX, northY] = lonLatToScreen(lon, c.latitude + latOffset);
  const east = mapUnitsToPixels(eastX, eastY);
  const north = mapUnitsToPixels(northX, northY);
  const center = mapUnitsToPixels(sx, sy);
  return Math.max(
    Math.hypot(east.x - center.x, east.y - center.y),
    Math.hypot(north.x - center.x, north.y - center.y)
  );
}

async function copyCoordinates() {
  const text = coordinateText();
  if (text === "--") return;
  await copyText(text, "Coordinates copied");
}

async function copyText(text, message) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  setStatus(message);
}

async function copySourceUrl() {
  await copyText(sourceUrl(), "Source URL copied");
}

function updatePosition(position) {
  state.lastFix = position;
  const c = position.coords;
  const coords = coordinateDisplayText(position);
  fields.coord.textContent = coords;
  fields.altitude.textContent = altitudeDisplayText(position);
  updateFixFreshness();
  updateLevelStepper();

  const lon = wrapLonToRegion(c.longitude);
  const [sx, sy] = lonLatToScreen(lon, c.latitude);
  const px = sx / MAP_WIDTH * 100;
  const py = sy / MAP_HEIGHT * 100;
  el.dot.hidden = false;
  el.accuracy.hidden = false;
  el.altitudeRing.hidden = !Number.isFinite(c.altitudeAccuracy);
  const hRadius = Math.max(0, Math.min(260, projectedAccuracyRadius(c, lon, sx, sy)));
  el.accuracy.style.left = `${px}%`;
  el.accuracy.style.top = `${py}%`;
  el.accuracy.style.width = `${hRadius * 2}px`;
  el.accuracy.style.height = `${hRadius * 2}px`;
  const altRadius = Math.max(16, Math.min(240, (c.altitudeAccuracy || 0) * 0.35));
  el.altitudeRing.style.left = `${px}%`;
  el.altitudeRing.style.top = `${py}%`;
  el.altitudeRing.style.width = `${altRadius * 2}px`;
  el.altitudeRing.style.height = `${altRadius * 2}px`;
  syncDotToTransformedPosition();

  if (state.following) centerViewOnSvgPoint(sx, sy);
}

// Draws at most one fix every 500 ms. A fix that arrives sooner is drawn when
// the interval ends, so the last fix of a burst is never left undrawn.
function handlePositionUpdate(position) {
  state.lastFix = position;
  if (state.positionRenderTimer) return;
  const wait = state.lastPositionRenderAt + 500 - performance.now();
  const render = () => {
    state.positionRenderTimer = null;
    state.lastPositionRenderAt = performance.now();
    updatePosition(state.lastFix);
  };
  if (wait > 0) state.positionRenderTimer = setTimeout(render, wait);
  else render();
}

// The locate button: off, on, or on and following (filled).
function updateLocateButton() {
  const active = state.watchId != null;
  const following = active && state.following;
  el.locate.classList.toggle("is-active", active);
  el.locate.classList.toggle("is-following", following);
  el.locate.setAttribute("aria-pressed", String(following));
  const title = !active ? "Start GPS and follow" : following ? "Stop GPS" : "Centre on my position";
  el.locate.title = title;
  el.locate.setAttribute("aria-label", title);
}

function setFollowing(following) {
  if (state.following === following) return;
  state.following = following;
  updateLocateButton();
}

function stopGpsWatch() {
  if (state.watchId == null) return;
  navigator.geolocation.clearWatch(state.watchId);
  state.watchId = null;
  state.following = false;
  updateLocateButton();
  setStatus("GPS watch stopped");
}

function startGpsWatch() {
  state.watchId = navigator.geolocation.watchPosition(handlePositionUpdate, handlePositionError, {
    enableHighAccuracy: true,
    maximumAge: 1000,
    timeout: 15000
  });
  state.following = true;
  updateLocateButton();
  setStatus("GPS on, following your position");
}

// Off: start and follow. On but panned away: recentre and follow. Following: stop.
function onLocateClick() {
  if (!navigator.geolocation) {
    setStatus("Browser geolocation is unavailable");
    return;
  }
  if (state.mode === "image") {
    state.mode = "view";
    applyTransforms();
  }
  if (state.watchId == null) return startGpsWatch();
  if (state.following) return stopGpsWatch();
  setFollowing(true);
  if (state.lastFix) updatePosition(state.lastFix);
}

// A slow fix (common in a cabin) is not worth a warning: the dot's colour
// already shows its age. Only a refusal stops the watch and warns.
function handlePositionError(error) {
  if (error.code === error.PERMISSION_DENIED) {
    stopGpsWatch();
    setWarning(`GPS not allowed: ${error.message}`);
  } else {
    setStatus(`Waiting for GPS: ${error.message}`, { toast: false });
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `${response.status} ${response.statusText}`);
  return payload;
}

// fresh has the server re-read Turbli's run list now, to find a newer run.
async function fetchTurbliSource(force = false, fresh = false) {
  const grid = el.fetchKind.value === "grid";
  if (!grid && !IMAGE_REGIONS.includes(el.region.value)) {
    throw new Error("Turbli publishes map images only for the US, Europe and World; use the turbulence grid");
  }
  const payload = {
    latest: true,
    altitudeFeet: Number(el.altitudeFetch.value),
    leadHours: Number(el.leadFetch.value),
    region: el.region.value,
    force,
    fresh
  };
  const label = grid ? "Turbli grid" : "Turbli image";
  // Only the latest request is shown: a slower, earlier one (say for the
  // altitude picked before this one) must not replace it when it lands.
  const request = ++state.fetchSeq;
  setStatus(`Fetching ${label}...`);
  const source = await withProgress(() => api(grid ? "/api/turbli/grid" : "/api/turbli/fetch", {
    method: "POST",
    body: JSON.stringify(payload)
  }));
  if (request !== state.fetchSeq) return;
  // Show the source this request returned, not whichever the server marked
  // active last; the state is re-read only for saved alignments.
  state.serverState = await api("/api/state");
  if (request !== state.fetchSeq) return;
  await setSource(source);
  loadCachedForecasts();
  setStatus(`${label} ${source.cacheHit ? "loaded from cache" : "fetched and cached"}, ${validityText(source.forecastTime)}`);
}

// Saves the grid for each lead (hours from Now), every altitude in each, so
// they show offline. Frames already saved from the latest run are not
// downloaded again; ones from an older run are replaced by the newer run's.
// fresh has the server re-read Turbli's run list first. Batches queue, so a
// second flight entered while the first is saving is saved after it.
function downloadForecasts(leads, options) {
  state.downloading++;
  el.downloadAll.disabled = el.update.disabled = true;
  const run = state.downloadQueue.then(() => saveForecastBatch(leads, options)).finally(() => {
    state.downloading--;
    el.downloadAll.disabled = el.update.disabled = state.downloading > 0;
  });
  state.downloadQueue = run.catch(() => {});
  return run;
}

async function saveForecastBatch(leads, { what, fresh = false }) {
  const altitudeFeet = Number(el.altitudeFetch.value);
  const failed = [];
  // Two hours can share a frame, when Now is a run's first frame.
  const frames = new Set();
  const downloaded = new Set();
  try {
    for (const [index, lead] of leads.entries()) {
      setStatus(`Saving forecasts for ${what}: ${index + 1} of ${leads.length}`, { toast: index === 0 });
      try {
        const body = { latest: true, altitudeFeet, leadHours: lead, fresh: fresh && index === 0 };
        const source = await api("/api/turbli/grid", { method: "POST", body: JSON.stringify(body) });
        frames.add(source.forecastTime);
        if (!source.cacheHit) downloaded.add(source.forecastTime);
      } catch (error) {
        failed.push(`+${lead} h: ${error.message}`);
      }
    }
    if (el.fetchKind.value === "grid") await fetchTurbliSource();
  } finally {
    await loadCachedForecasts();
  }
  const saved = `${frames.size} forecast frame${frames.size === 1 ? "" : "s"} for ${what}, ${downloaded.size} newly downloaded`;
  if (failed.length) setWarning(`Saved ${saved}; ${failed.length} hour${failed.length === 1 ? "" : "s"} failed: ${failed[0]}`);
  else setStatus(`Saved ${saved}`);
}

function downloadAllForecasts() {
  const leads = [];
  for (let lead = 0; lead <= LAST_LEAD_HOURS; lead += 3) leads.push(lead);
  return downloadForecasts(leads, { what: "offline use" });
}

// Every flight entered is kept as a leg, with its route, so a multi-leg
// trip has each leg's forecasts saved and can be shown again offline.
function loadFlights() {
  try {
    const legs = JSON.parse(localStorage.getItem("turbliGpsFlights") || "[]");
    return Array.isArray(legs) ? legs.filter(leg => leg?.flight && leg.from && leg.to && leg.route) : [];
  } catch {
    return [];
  }
}

function saveFlights() {
  try {
    localStorage.setItem("turbliGpsFlights", JSON.stringify(state.flights));
  } catch {}
}

function addFlight(leg) {
  state.flights = mergeLegs(state.flights, leg);
  saveFlights();
  renderFlights();
}

function removeFlight(leg) {
  state.flights = state.flights.filter(other => other !== leg);
  saveFlights();
  renderFlights();
}

// "3/5 saved": the leg's forecast hours still ahead that are saved for the
// chosen level, or "landed" once none are ahead.
function legSavedText(leg) {
  const leads = leadsForWindow(flightWindow(leg));
  if (!leads.length) return flightWindow(leg)[1] < Date.now() ? "landed" : `beyond +${LAST_LEAD_HOURS} h`;
  const feet = Number(el.altitudeFetch.value);
  const saved = leads.filter(lead => state.cached.has(cacheKey("grid", selectedFrameTime(lead), feet))).length;
  return `${saved}/${leads.length} saved`;
}

function renderFlights() {
  el.flightList.hidden = !state.flights.length;
  el.flightList.replaceChildren(
    ...state.flights.map(leg => {
      const item = document.createElement("li");
      const show = document.createElement("button");
      show.type = "button";
      show.className = "flight-show";
      show.title = "Show this flight's route";
      const [start, end] = flightWindow(leg);
      const when = document.createElement("small");
      const saved = document.createElement("span");
      saved.className = "flight-saved";
      saved.textContent = legSavedText(leg);
      when.append(`${formatLocalTime(start)} \u2013 ${formatLocalTime(end, { zone: false })} \u00b7 `, saved);
      show.append(`${leg.flight} ${leg.from.code}\u2013${leg.to.code}`, when);
      show.addEventListener("click", () => showFlight(leg).catch(error => setWarning(error.message)));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "flight-remove";
      remove.textContent = "\u00d7";
      remove.setAttribute("aria-label", `Forget ${leg.flight}`);
      remove.title = "Forget this flight (its saved forecasts stay)";
      remove.addEventListener("click", () => removeFlight(leg));
      item.append(show, remove);
      return item;
    })
  );
}

// Shows a leg's route from what was saved when it was entered: no network.
async function showFlight(leg) {
  saveRoute(leg.route);
  el.routeInput.value = leg.route.text;
  el.region.value = "route";
  await selectRegion("route");
  setStatus(`${leg.flight} ${leg.from.code} to ${leg.to.code}`);
}

// After a flight number is entered, saves the forecasts for its hours in the
// air, when the setting is on (the default).
function autoSaveFlightForecasts(leg) {
  if (!el.autoFlight.checked) return;
  const leads = leadsForWindow(flightWindow(leg));
  if (!leads.length) {
    setStatus(`${leg.flight}: no forecasts to save; it has landed, or is beyond Turbli's +${LAST_LEAD_HOURS} h`, { toast: false });
    return;
  }
  downloadForecasts(leads, { what: leg.flight }).catch(error => setWarning(error.message));
}

// The update button (🔃), which is also how a forecast is first fetched:
// re-reads Turbli's run list and, with flights entered, pulls every leg's
// remaining forecasts that are missing or from an older run; then fetches
// the forecast chosen on screen (a grid is shown by the save already).
async function updateForecasts() {
  const leads = itineraryLeads(state.flights);
  if (leads.length) {
    const what = state.flights.length === 1 ? `the rest of ${state.flights[0].flight}` : `your ${state.flights.length} flights`;
    await downloadForecasts(leads, { what, fresh: true });
    if (el.fetchKind.value === "grid") return;
  }
  await fetchTurbliSource(false, true);
}

// Builds the drawable route: the great circle plus saved.lines, keyed by
// ROUTE_LINES name, each [lon, lat] points unwrapped to the same side of the
// antimeridian as the departure.
function routeFromLines(saved) {
  const start = [saved.from.lon, saved.from.lat];
  const lines = { greatCircle: greatCircle(saved.from, saved.to) };
  for (const [name] of ROUTE_LINES) {
    const points = saved.lines?.[name];
    if (name !== "greatCircle" && points?.length >= 2) lines[name] = unwrapLongitudes([start, ...points]).slice(1);
  }
  const ends = unwrapLongitudes([start, ...lines.greatCircle, [saved.to.lon, saved.to.lat]]);
  return { ...saved, lines, ends: [ends[0], ends[ends.length - 1]], points: Object.values(lines).flat() };
}

function saveRoute(saved) {
  state.route = routeFromLines(saved);
  updateLegendLines();
  try {
    localStorage.setItem("turbliGpsRoute", JSON.stringify(saved));
  } catch {}
}

// Text with a digit is a flight number (LH490); airport codes never have one.
function isFlightNumber(text) {
  return /\d/.test(text);
}

async function setRoute(text) {
  if (isFlightNumber(text)) return setFlight(text);
  setStatus(`Looking up ${text}...`);
  const route = await withProgress(() => api("/api/route", { method: "POST", body: JSON.stringify({ route: text }) }));
  saveRoute({ text, from: route.from, to: route.to, lines: {} });
  el.region.value = "route";
  await selectRegion("route");
  setStatus(`Route ${route.from.code} (${route.from.name}) to ${route.to.code} (${route.to.name})`);
}

function formatEpoch(seconds) {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function setFlight(text) {
  setStatus(`Looking up flight ${text}...`);
  const flight = await withProgress(() => api("/api/flight", { method: "POST", body: JSON.stringify({ flight: text }) }));
  const { planned, track, previous } = flight.paths;
  // Without a filed route FlightAware's waypoints are only a coarse great
  // circle, which the great-circle line already shows.
  const lines = { filed: flight.filedRoute ? planned : undefined, track, previous };
  const saved = {
    text,
    flight: flight.iataIdent,
    from: flight.from,
    to: flight.to,
    previousDeparture: flight.previousDeparture,
    departure: flight.departure,
    arrival: flight.arrival,
    lines
  };
  saveRoute(saved);
  const leg = { flight: flight.iataIdent, departure: flight.departure, arrival: flight.arrival, from: flight.from, to: flight.to, route: saved };
  addFlight(leg);
  el.region.value = "route";
  await selectRegion("route");
  const departure = flight.departure ? `, departs ${formatEpoch(flight.departure)}` : "";
  const filed = flight.filedRoute ? "filed route found" : "no filed route";
  setStatus(`${flight.iataIdent} ${flight.from.code} to ${flight.to.code}, ${flight.status}${departure}, ${filed}`);
  autoSaveFlightForecasts(leg);
}

function loadRoute() {
  try {
    const saved = JSON.parse(localStorage.getItem("turbliGpsRoute") || "null");
    // Lines saved under older names are dropped; the great circle is always drawn.
    return saved && routeFromLines(saved);
  } catch {
    return null;
  }
}

// Outline points, in map units, as the given projection would draw them:
// rings densified every few units, clipped to the viewBox, then thinned.
function modelPoints(projection) {
  const frame = screenFrame(projection);
  const points = [];
  const add = (x, y) => {
    if (x >= 0 && y >= 0 && x <= MAP_WIDTH && y <= MAP_HEIGHT) points.push(x, y);
  };
  const visitRing = ring => {
    let previous = null;
    for (const [lon, lat] of ring) {
      const point = lonLatToScreen(lon, lat, frame);
      if (previous) {
        const steps = Math.max(1, Math.ceil(Math.hypot(point[0] - previous[0], point[1] - previous[1]) / 3));
        for (let i = 1; i <= steps; i++) {
          add(previous[0] + (point[0] - previous[0]) * i / steps, previous[1] + (point[1] - previous[1]) * i / steps);
        }
      }
      previous = point;
    }
  };
  for (const feature of state.fitGeojson.features) {
    const geometry = feature.geometry;
    if (geometry.type === "Polygon") geometry.coordinates.forEach(visitRing);
    if (geometry.type === "MultiPolygon") geometry.coordinates.forEach(poly => poly.forEach(visitRing));
  }
  const stride = Math.max(1, Math.ceil(points.length / 2 / 2500));
  const thinned = [];
  for (let i = 0; i < points.length; i += 2 * stride) thinned.push(points[i], points[i + 1]);
  return Float64Array.from(thinned);
}

// Aligns the outlines with the overlay image. Success is silent; failure keeps
// the current alignment and shows a warning on the autofit button.
async function autofitOverlay() {
  if (!hasImage()) {
    setStatus("Paste, drop, or upload a map image first");
    return;
  }
  const previousStatus = el.status.value;
  const { naturalWidth: width, naturalHeight: height } = el.overlay;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(el.overlay, 0, 0);
  const image = ctx.getImageData(0, 0, width, height);
  const models = Object.keys(PROJECTIONS).map(projection => ({ projection, points: modelPoints(projection) }));
  // An existing alignment (this image's, or inherited from the last aligned
  // image) seeds a local fit, which suits screenshots of the same Turbli view.
  const init = isAligned(state.imageTransform)
    ? { ...fitFromTransform(state.imageTransform, width, height), projection: state.projection }
    : null;
  const fit = await autofitImage(image, models, (_, projection) => {
    setStatus(`Autofitting ${PROJECTIONS[projection].label} outlines...`, { toast: false });
  }, init);
  if (!fit.ok) {
    const reason = `outlines matched only ${Math.round(Math.max(0, fit.match) * 100)}%; pick the region the image shows, or align by hand`;
    setAutofitWarning(reason);
    setWarning(`Autofit failed: ${reason}`);
    return;
  }
  setAutofitWarning(null);
  state.imageTransform = transformFromFit(fit, width, height);
  if (fit.projection !== state.projection) await setProjection(fit.projection);
  else applyTransforms();
  state.quietSave = true;
  scheduleAlignmentSave();
  setStatus(previousStatus, { toast: false });
}

function whenOverlayLoaded() {
  if (el.overlay.complete && el.overlay.naturalWidth) return Promise.resolve();
  return new Promise((resolve, reject) => {
    el.overlay.addEventListener("load", resolve, { once: true });
    el.overlay.addEventListener("error", reject, { once: true });
  });
}

async function loadState() {
  state.serverState = await api("/api/state");
  const sources = state.serverState.sources?.sources || {};
  const activeId = state.serverState.sources?.activeSourceId;
  if (activeId && sources[activeId]) await setSource(sources[activeId]);
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function uploadFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  setStatus("Uploading image...");
  const dataUrl = await readFileAsDataUrl(file);
  const source = await api("/api/upload", {
    method: "POST",
    body: JSON.stringify({ name: file.name || "pasted-image.png", dataUrl })
  });
  await loadState();
  setStatus("Image ready. Alignment autosaves.");
  // An image without its own saved alignment is fitted straight away, and only
  // a failure is reported. A load failure is reported by the overlay's handler.
  if (!state.serverState.transforms?.uploads?.[source.fileHash]) {
    await whenOverlayLoaded().then(autofitOverlay, () => {});
  }
}

function scheduleAlignmentSave() {
  if (!state.activeSource) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveAlignment, 450);
}

async function saveAlignment() {
  const quiet = state.quietSave;
  state.quietSave = false;
  if (!state.activeSource) return;
  try {
    await api("/api/transform", {
      method: "POST",
      body: JSON.stringify({
        sourceId: state.activeSource.id,
        family: state.activeSource.family,
        fileHash: state.activeSource.fileHash,
        transform: { ...state.imageTransform, projection: state.projection }
      })
    });
    if (!quiet) setStatus("Alignment saved");
  } catch (error) {
    setWarning(`Autosave failed: ${error.message}`);
  }
}

function gestureDistance(points) {
  const [a, b] = points;
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function gestureAngle(points) {
  const [a, b] = points;
  return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
}

function gestureMidpoint(points) {
  return { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
}

// Gestures work in the moved layer's own pixel frame: client px for the map
// view, and world-layer px (before the view transform) for the image. In that
// frame a layer's transform maps a point q to origin + t + scale * R(rotation)
// * (q - pivot), so keeping a chosen point under the fingers is plain algebra.
// read() and write() convert the active transform's x, y to and from frame px.
function gestureFrame() {
  const rect = el.plane.getBoundingClientRect();
  const planeCentre = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  if (state.mode === "view") {
    return { origin: planeCentre, toFrame: (x, y) => ({ x, y }), read: t => ({ ...t }), write: t => t };
  }
  const view = state.viewTransform;
  const centre = { x: state.planeSize.width / 2, y: state.planeSize.height / 2 };
  return {
    origin: centre,
    toFrame: (x, y) => {
      const local = rotatePoint(x - planeCentre.x - view.x, y - planeCentre.y - view.y, -view.rotation);
      return { x: centre.x + local.x / view.scale, y: centre.y + local.y / view.scale };
    },
    read: t => ({ ...t, ...mapUnitsToPixels(t.x, t.y) }),
    write: t => ({ ...t, ...pixelsToMapUnits(t.x, t.y) })
  };
}

// Finger travel is damped on Android, as before.
function dampedPoint(start, now) {
  return { x: start.x + (now.x - start.x) * SENSITIVITY, y: start.y + (now.y - start.y) * SENSITIVITY };
}

function beginGesture(event) {
  if (state.mode === "view") setFollowing(false);
  const points = [...state.pointerMap.values()];
  const frame = gestureFrame();
  const transform = frame.read(activeTransform());
  if (points.length >= 2) {
    // The point between the fingers at the start of a pinch is its pivot.
    const centre = gestureMidpoint(points);
    state.gesture = {
      kind: "pinch",
      frame,
      transform,
      centre,
      anchor: frame.toFrame(centre.x, centre.y),
      distance: Math.max(1, gestureDistance(points)),
      angle: gestureAngle(points)
    };
  } else if (points.length === 1) {
    state.gesture = {
      kind: event.button === 2 ? "rotate" : "drag",
      frame,
      transform,
      start: points[0],
      anchor: frame.toFrame(points[0].x, points[0].y)
    };
  }
}

function updateGesture(event) {
  const g = state.gesture;
  if (!g) return;
  const points = [...state.pointerMap.values()];
  let next;
  if (g.kind === "pinch" && points.length >= 2) {
    const moved = dampedPoint(g.centre, gestureMidpoint(points));
    const turn = ((gestureAngle(points) - g.angle + 540) % 360) - 180;
    next = pivotTransform(
      g.transform, g.frame.origin, g.anchor, g.frame.toFrame(moved.x, moved.y),
      gestureDistance(points) / g.distance, turn * SENSITIVITY
    );
  } else if (g.kind === "rotate") {
    const degrees = (event.clientX - g.start.x) * 0.35 * SENSITIVITY;
    next = pivotTransform(g.transform, g.frame.origin, g.anchor, g.anchor, 1, degrees);
  } else {
    const moved = dampedPoint(g.start, { x: event.clientX, y: event.clientY });
    const to = g.frame.toFrame(moved.x, moved.y);
    next = { ...g.transform, x: g.transform.x + to.x - g.anchor.x, y: g.transform.y + to.y - g.anchor.y };
  }
  setActiveTransform(g.frame.write(next));
}

function bindMapGestures() {
  el.map.addEventListener("contextmenu", event => event.preventDefault());
  el.map.addEventListener("pointerdown", event => {
    if (state.mode === "image" && !hasImage()) {
      setStatus("Paste, drop, or upload an image first");
      return;
    }
    event.preventDefault();
    el.map.setPointerCapture(event.pointerId);
    state.pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
    beginGesture(event);
    el.map.classList.add("is-dragging");
  });
  el.map.addEventListener("pointermove", event => {
    if (!state.pointerMap.has(event.pointerId)) return;
    state.pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
    updateGesture(event);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    el.map.addEventListener(type, event => {
      state.pointerMap.delete(event.pointerId);
      if (state.pointerMap.size === 0) {
        state.gesture = null;
        el.map.classList.remove("is-dragging");
        if (state.mode === "image") scheduleAlignmentSave();
      } else {
        beginGesture(event);
      }
    });
  }
  el.map.addEventListener("wheel", event => {
    if (state.mode === "image" && !hasImage()) return;
    event.preventDefault();
    // Zoom about the cursor.
    if (state.mode === "view") setFollowing(false);
    const frame = gestureFrame();
    const at = frame.toFrame(event.clientX, event.clientY);
    const zoom = Math.exp(-event.deltaY * 0.0015);
    setActiveTransform(frame.write(pivotTransform(frame.read(activeTransform()), frame.origin, at, at, zoom, 0)));
  }, { passive: false });
  el.map.addEventListener("dragover", event => {
    event.preventDefault();
  });
  el.map.addEventListener("drop", async event => {
    event.preventDefault();
    const file = [...event.dataTransfer.files].find(item => item.type.startsWith("image/"));
    await uploadFile(file).catch(e => setWarning(e.message));
  });
}

function setPanelCollapsed(collapsed) {
  el.app.classList.toggle("panel-collapsed", collapsed);
  el.panelHandle.setAttribute("aria-expanded", collapsed ? "false" : "true");
}

function beginPanelGesture(event) {
  state.panelGesture = { x: event.clientX, y: event.clientY };
}

function endPanelGesture(event) {
  const start = state.panelGesture;
  state.panelGesture = null;
  if (!start) return null;
  return {
    dx: event.clientX - start.x,
    dy: event.clientY - start.y,
    mobile: window.matchMedia("(max-width: 820px)").matches
  };
}

function bindPanelHandle() {
  el.panelHandle.addEventListener("click", () => {
    if (state.suppressPanelClick) {
      state.suppressPanelClick = false;
      return;
    }
    setPanelCollapsed(!el.app.classList.contains("panel-collapsed"));
  });
  el.panelHandle.addEventListener("pointerdown", event => {
    beginPanelGesture(event);
    el.panelHandle.setPointerCapture(event.pointerId);
  });
  el.panelHandle.addEventListener("pointerup", event => {
    const swipe = endPanelGesture(event);
    if (!swipe) return;
    const travel = swipe.mobile ? swipe.dy : swipe.dx;
    if (Math.abs(travel) > 36) {
      setPanelCollapsed(travel > 0);
      state.suppressPanelClick = true;
    }
  });
  el.panelHandle.addEventListener("pointercancel", () => {
    state.panelGesture = null;
  });
  el.panel.addEventListener("pointerdown", event => {
    if (event.target !== el.panelHandle) beginPanelGesture(event);
  });
  el.panel.addEventListener("pointerup", event => {
    if (event.target === el.panelHandle) return;
    const swipe = endPanelGesture(event);
    if (!swipe) return;
    const [along, across] = swipe.mobile ? [swipe.dy, swipe.dx] : [swipe.dx, swipe.dy];
    if (along > 48 && Math.abs(along) > Math.abs(across) * 1.4) setPanelCollapsed(true);
  });
}

function bindEvents() {
  bindLegend();
  bindPanelHandle();
  el.toast.addEventListener("click", hideToast);
  el.modeToggle.addEventListener("click", () => {
    state.mode = state.mode === "image" ? "view" : "image";
    applyTransforms();
    setStatus(state.mode === "view" ? "Move Wireframe Map mode" : "Move Image mode");
  });
  el.fit.addEventListener("click", () => {
    state.viewTransform = { ...IDENTITY_TRANSFORM };
    saveViewTransform();
    applyTransforms();
  });
  el.locate.addEventListener("click", onLocateClick);
  el.overlay.addEventListener("load", () => {
    state.overlayNatural = {
      width: el.overlay.naturalWidth,
      height: el.overlay.naturalHeight
    };
    updateLayerStyles();
    applyTransforms();
  });
  el.overlay.addEventListener("error", () => {
    const failedUrl = sourceUrl();
    clearOverlay();
    setWarning(failedUrl ? `Image failed to load: ${failedUrl}` : "Image failed to load");
  });
  fields.coord.addEventListener("click", copyCoordinates);
  el.source.addEventListener("click", copySourceUrl);
  el.uploadButton.addEventListener("click", () => el.upload.click());
  el.upload.addEventListener("change", async () => {
    await uploadFile(el.upload.files?.[0]).catch(e => setWarning(e.message));
    el.upload.value = "";
  });
  el.resetImage.addEventListener("click", () => {
    state.imageTransform = { ...IDENTITY_TRANSFORM };
    applyTransforms();
    scheduleAlignmentSave();
    setStatus("Image position reset");
  });
  document.addEventListener("paste", async event => {
    const file = [...event.clipboardData.items]
      .find(item => item.type.startsWith("image/"))
      ?.getAsFile();
    if (file) {
      event.preventDefault();
      await uploadFile(file).catch(e => setWarning(e.message));
    }
  });
  el.update.addEventListener("click", () => {
    updateForecasts().catch(error => setWarning(error.message));
  });
  el.autoFlight.addEventListener("change", () => {
    try {
      localStorage.setItem("turbliGpsAutoFlight", el.autoFlight.checked ? "on" : "off");
    } catch {}
  });
  el.downloadAll.addEventListener("click", () => {
    downloadAllForecasts().catch(error => setWarning(error.message));
  });
  el.autofit.addEventListener("click", () => {
    autofitOverlay().catch(error => setWarning(`Autofit failed: ${error.message}`));
  });
  el.region.addEventListener("change", () => {
    if (el.region.value === "route" && !state.route) setStatus("Type a route like SEA-MUC or a flight like LH490");
    selectRegion(el.region.value)
      .then(() => setStatus(`Map switched to ${el.region.selectedOptions[0].textContent}`))
      .catch(error => setWarning(error.message));
  });
  el.routeInput.addEventListener("change", () => {
    if (el.routeInput.value.trim()) setRoute(el.routeInput.value.trim()).catch(error => setWarning(error.message));
  });
  buildTimeScrubber();
  buildLevelStepper();
  // Saved marks depend on the data kind and, for map images, the region.
  for (const input of [el.fetchKind, el.region]) input.addEventListener("change", () => updateForecastTimes());
  // A Turbli forecast on screen follows the chosen hour and level; a pasted
  // image has no other hours to show.
  for (const input of [el.altitudeFetch, el.leadFetch]) {
    input.addEventListener("change", () => {
      updateForecastTimes();
      if (state.activeSource?.turbli) fetchTurbliSource().catch(error => setWarning(error.message));
    });
  }
  for (const input of [el.opacity, el.background]) {
    input.addEventListener("input", () => {
      updateLayerStyles();
      saveViewSettings();
    });
  }
  for (const input of [el.wireframe, el.routeThickness, el.labelOpacity]) {
    input.addEventListener("input", () => {
      applyThickness();
      saveViewSettings();
    });
  }

  // Set initial values
  loadViewSettings();
  try {
    el.autoFlight.checked = localStorage.getItem("turbliGpsAutoFlight") !== "off";
  } catch {}
  updateLayerStyles();
  applyThickness();
  updateForecastTimes();
  setInterval(updateForecastTimes, 30000);
  setInterval(() => updateFixFreshness(), 1000);

  // Each control changes only its own value, so editing X does not snap a
  // pinched scale or rotation to the sliders' ranges, or round Y.
  for (const [input, key] of [[el.scale, "scale"], [el.rotation, "rotation"], [el.x, "x"], [el.y, "y"]]) {
    input.addEventListener("input", () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) setActiveTransform({ ...activeTransform(), [key]: value });
    });
  }
  bindMapGestures();
  const relayout = () => {
    applyTransforms();
    if (state.lastFix) updatePosition(state.lastFix);
  };
  // The map fills the viewport, so observing it also covers window resizes.
  if ("ResizeObserver" in window) {
    new ResizeObserver(relayout).observe(el.map);
  } else {
    window.addEventListener("resize", relayout);
  }
}

async function loadGeojson(file) {
  if (!state.geojsonCache.has(file)) {
    const response = await fetch(`/data/${file}`);
    if (!response.ok) throw new Error(`Map outline failed to load: ${response.status}`);
    state.geojsonCache.set(file, await response.json());
  }
  return state.geojsonCache.get(file);
}

async function selectRegion(region) {
  [state.geojson, state.fitGeojson] = await Promise.all([
    loadGeojson(OUTLINES_FILE),
    loadGeojson((REGIONS[region] || REGIONS.us).file)
  ]);
  try {
    localStorage.setItem("turbliGpsRegion", region);
  } catch {}
  renderMap();
}

async function start() {
  bindEvents();
  state.route = loadRoute();
  state.flights = loadFlights();
  renderFlights();
  if (state.route) el.routeInput.value = state.route.text;
  updateLegendLines();
  try {
    const region = localStorage.getItem("turbliGpsRegion");
    if (REGIONS[region]) el.region.value = region;
  } catch {}
  await selectRegion(el.region.value);
  await loadState();
  await loadCachedForecasts();
  setStatus("Ready", { toast: false });
}

start().catch(error => setWarning(error.message));
