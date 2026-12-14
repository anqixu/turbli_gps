// Pure logic shared by the page scripts, kept free of the page (no DOM, no
// app state) so tests/js can run it under node. Loaded after geo.js and
// autofit.js (rotateScale), before app.js.

const IDENTITY_TRANSFORM = { x: 0, y: 0, scale: 1, rotation: 0 };

// Map units: the SVG viewBox, which every layer shares.
const MAP_WIDTH = 1000;

const MAP_HEIGHT = 620;

// Overlay images are laid out 500 map units wide before their own transform.
const OVERLAY_BASE_WIDTH = 500;

function formatMegabytes(bytes) {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

// Status text for the server's download progress. Turbli sends no
// Content-Length, so the percentage comes from the last download's size.
function progressText(progress) {
  if (!progress.received) return `${progress.label}...`;
  const total = progress.total || progress.estimate;
  if (!total) return `${progress.label}: ${formatMegabytes(progress.received)}`;
  const percent = Math.min(99, Math.round(100 * progress.received / total));
  return `${progress.label}: ${formatMegabytes(progress.received)} of ${progress.total ? "" : "~"}${formatMegabytes(total)} (${percent}%)`;
}

const FEET_PER_METER = 3.28084;

// Altitude in km and ft, e.g. "10.67 km · 35,010 ft".
function kmAndFeet(value) {
  if (!Number.isFinite(value)) return "--";
  return `${(value / 1000).toFixed(2)} km · ${Math.round(value * FEET_PER_METER).toLocaleString()} ft`;
}

function clampScale(value) {
  return Math.max(0.05, Math.min(12, value));
}

function normalizeTransform(next) {
  return {
    x: Number(next.x) || 0,
    y: Number(next.y) || 0,
    scale: clampScale(Number(next.scale) || 1),
    rotation: Number(next.rotation) || 0
  };
}

function rotatePoint(x, y, degrees) {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos
  };
}

// Postal codes for the US map; other maps label countries by ISO code.
const US_STATE_CODES = {
  Alabama: "AL", Alaska: "AK", Arizona: "AZ", Arkansas: "AR", California: "CA", Colorado: "CO",
  Connecticut: "CT", Delaware: "DE", "District of Columbia": "DC", Florida: "FL", Georgia: "GA",
  Hawaii: "HI", Idaho: "ID", Illinois: "IL", Indiana: "IN", Iowa: "IA", Kansas: "KS", Kentucky: "KY",
  Louisiana: "LA", Maine: "ME", Maryland: "MD", Massachusetts: "MA", Michigan: "MI", Minnesota: "MN",
  Mississippi: "MS", Missouri: "MO", Montana: "MT", Nebraska: "NE", Nevada: "NV", "New Hampshire": "NH",
  "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND",
  Ohio: "OH", Oklahoma: "OK", Oregon: "OR", Pennsylvania: "PA", "Puerto Rico": "PR", "Rhode Island": "RI",
  "South Carolina": "SC", "South Dakota": "SD", Tennessee: "TN", Texas: "TX", Utah: "UT", Vermont: "VT",
  Virginia: "VA", Washington: "WA", "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY"
};

function featureCode(properties = {}) {
  if (properties.code != null) return properties.code;
  const code = US_STATE_CODES[properties.name] || properties.ISO2 || properties.iso_a2;
  return code && code !== "-99" ? code : properties.postal || "";
}

// Signed area of a ring in map units (shoelace).
function ringArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return area / 2;
}

// Map units to draw so the plane, fitted into a box of boxWidth x boxHeight
// px, fills it at the initial zoom, plus a quarter of the plane on each side.
function drawExtentFor(boxWidth, boxHeight, plane) {
  const marginX = Math.round(MAP_WIDTH * (Math.max(0, boxWidth / plane.width - 1) / 2 + 0.25));
  const marginY = Math.round(MAP_HEIGHT * (Math.max(0, boxHeight / plane.height - 1) / 2 + 0.25));
  return { x0: -marginX, y0: -marginY, x1: MAP_WIDTH + marginX, y1: MAP_HEIGHT + marginY };
}

const HOUR_MS = 3600000;

// Turbli's frames are 3 hours apart, on UTC hours divisible by 3.
const FRAME_MS = 3 * HOUR_MS;

// A time in the phone's own time zone, e.g. "Mon 14:00 PST".
function formatLocalTime(ms, { zone = true } = {}) {
  return new Date(ms).toLocaleString([], {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(zone ? { timeZoneName: "short" } : {})
  });
}

// Hours from now, rounded, as "+3 h", "-2 h" or "0 h".
function hoursFromNow(ms, now = Date.now()) {
  const hours = Math.round((ms - now) / HOUR_MS);
  return `${hours > 0 ? "+" : hours < 0 ? "−" : ""}${Math.abs(hours)} h`;
}

// How current a forecast valid at `valid` is: "current" for its 3 hours,
// "future" before, "expired" for 6 hours after, then "old".
function forecastAge(valid, now = Date.now()) {
  if (now < valid) return "future";
  if (now < valid + FRAME_MS) return "current";
  return now < valid + 3 * FRAME_MS ? "expired" : "old";
}

// How old a GPS fix may get before the dot turns amber, then grey. In a plane
// fixes come less often than on the ground, so the first step is generous.
const FIX_GRADES = [[15000, "fresh"], [120000, "aging"], [Infinity, "stale"]];

function fixGrade(ageMs) {
  return FIX_GRADES.find(([limit]) => ageMs < limit)[1];
}

// "now", "8 s ago", "3 min ago", "2 h ago".
function formatAge(ageMs) {
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 2) return "now";
  if (seconds < 90) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

// Converts a fit (natural image px = a * R(theta) * map units + b) into the
// overlay transform, whose image centre sits at the viewBox centre plus (x, y).
function transformFromFit(fit, width, height) {
  const unitsPerPixel = OVERLAY_BASE_WIDTH / width;
  const [cx, cy] = rotateScale(width / 2 - fit.bx, height / 2 - fit.by, -fit.theta, 1 / fit.a);
  return normalizeTransform({
    x: cx - MAP_WIDTH / 2,
    y: cy - MAP_HEIGHT / 2,
    scale: 1 / (fit.a * unitsPerPixel),
    rotation: -fit.theta * 180 / Math.PI
  });
}

// Inverse of transformFromFit: the overlay transform as a fit in natural px.
function fitFromTransform(transform, width, height) {
  const theta = -transform.rotation * Math.PI / 180;
  const a = width / (OVERLAY_BASE_WIDTH * transform.scale);
  const [u, v] = rotateScale(transform.x + MAP_WIDTH / 2, transform.y + MAP_HEIGHT / 2, theta, a);
  return { a, theta, bx: width / 2 - u, by: height / 2 - v };
}

function isAligned(transform) {
  return transform.x !== 0 || transform.y !== 0 || transform.scale !== 1 || transform.rotation !== 0;
}

// Scales start by k and rotates it by degrees about the frame point `from`,
// then moves that point to `to`.
function pivotTransform(start, origin, from, to, k, degrees) {
  const scale = clampScale(start.scale * k);
  const ratio = scale / start.scale;
  const v = rotatePoint(from.x - origin.x - start.x, from.y - origin.y - start.y, degrees);
  return {
    scale,
    rotation: start.rotation + degrees,
    x: to.x - origin.x - ratio * v.x,
    y: to.y - origin.y - ratio * v.y
  };
}

// The valid time, in ms, of the "Now + lead" frame: Now is the last frame at
// or before the clock, so 0 to 2 h 59 m ago. The server picks frames the same way.
function frameTime(leadHours, now = Date.now()) {
  return Math.floor(now / FRAME_MS) * FRAME_MS + leadHours * HOUR_MS;
}

// Moves lon by whole turns to the side of the date line a region is drawn on:
// a route across it spans longitudes past 180 (SEA-TPE reaches -253), so a
// fix at 170 belongs at -190. bbox is [minLon, minLat, maxLon, maxLat].
function wrapLon(lon, bbox) {
  const centre = (bbox[0] + bbox[2]) / 2;
  return lon + 360 * Math.round((centre - lon) / 360);
}

// Forecasts reach this many hours past Now (Turbli's CAT_036 from a run whose
// CAT_006 is Now).
const LAST_LEAD_HOURS = 30;

// Great-circle distance in km between { lat, lon } points.
function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// A flight's time in the air, in ms, as [start, end]: its departure and
// arrival (epoch seconds) where known. Without an arrival, the flight is
// assumed to take its great-circle distance at 830 km/h plus 30 minutes;
// without a departure, to leave now.
function flightWindow(flight, now = Date.now()) {
  const start = flight.departure ? flight.departure * 1000 : now;
  const estimate = (distanceKm(flight.from, flight.to) / 830 + 0.5) * HOUR_MS;
  const end = flight.arrival ? flight.arrival * 1000 : start + estimate;
  return [start, end];
}

// The forecast hours (leads from Now) covering [start, end]: from the frame
// in force at the later of start and now, to the first frame at or after
// end, within the forecasts Turbli publishes. Empty once the flight is over.
function leadsForWindow([start, end], now = Date.now()) {
  const nowFrame = frameTime(0, now);
  if (end < nowFrame) return [];
  const first = Math.max(0, Math.floor((Math.max(start, now) - nowFrame) / FRAME_MS) * 3);
  const last = Math.min(LAST_LEAD_HOURS, Math.ceil((end - nowFrame) / FRAME_MS) * 3);
  const leads = [];
  for (let lead = first; lead <= last; lead += 3) leads.push(lead);
  return leads;
}

// Flights entered, as legs { flight, departure, arrival, from, to, ... }:
// adds leg (replacing the same flight on the same departure), drops legs
// that landed over 12 hours before now, and sorts by departure.
function mergeLegs(legs, leg, now = Date.now()) {
  const same = other => other.flight === leg.flight && (other.departure || null) === (leg.departure || null);
  return [...legs.filter(other => !same(other)), leg]
    .filter(other => flightWindow(other, now)[1] > now - 12 * HOUR_MS)
    .sort((a, b) => (a.departure || 0) - (b.departure || 0));
}

// The forecast hours covering every leg still ahead, without repeats.
function itineraryLeads(legs, now = Date.now()) {
  const leads = new Set(legs.flatMap(leg => leadsForWindow(flightWindow(leg, now), now)));
  return [...leads].sort((a, b) => a - b);
}
