const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load");

const js = load([
  "frameTime", "forecastAge", "hoursFromNow", "fixGrade", "formatAge", "kmAndFeet", "wrapLon",
  "normalizeTransform", "clampScale", "pivotTransform", "transformFromFit", "fitFromTransform",
  "drawExtentFor", "featureCode", "ringArea", "progressText", "FRAME_MS", "HOUR_MS", "MAP_WIDTH", "MAP_HEIGHT"
]);

const utc = (h, m = 0) => Date.UTC(2026, 9, 13, h, m);

test("Now is the last 3-hour UTC frame at or before the clock", () => {
  assert.equal(js.frameTime(0, utc(11, 59)), utc(9));
  assert.equal(js.frameTime(0, utc(12, 0)), utc(12));
  assert.equal(js.frameTime(6, utc(10, 15)), utc(15));
});

test("forecast age: future, current for 3 h, expired for 6 h, then old", () => {
  const valid = utc(12);
  assert.equal(js.forecastAge(valid, utc(11)), "future");
  assert.equal(js.forecastAge(valid, utc(12)), "current");
  assert.equal(js.forecastAge(valid, utc(14, 59)), "current");
  assert.equal(js.forecastAge(valid, utc(15)), "expired");
  assert.equal(js.forecastAge(valid, utc(20, 59)), "expired");
  assert.equal(js.forecastAge(valid, utc(21)), "old");
});

test("hours from now are rounded and signed", () => {
  assert.equal(js.hoursFromNow(utc(12), utc(9, 10)), "+3 h");
  assert.equal(js.hoursFromNow(utc(9), utc(10, 50)), "−2 h");
  assert.equal(js.hoursFromNow(utc(9), utc(9, 20)), "0 h");
});

test("GPS fix grades and ages", () => {
  assert.deepEqual([0, 14999, 15000, 119999, 120000].map(js.fixGrade), ["fresh", "fresh", "aging", "aging", "stale"]);
  assert.equal(js.formatAge(1000), "now");
  assert.equal(js.formatAge(8000), "8 s ago");
  assert.equal(js.formatAge(180000), "3 min ago");
  assert.equal(js.formatAge(2 * 3600000), "2 h ago");
});

test("altitude in km and ft", () => {
  assert.equal(js.kmAndFeet(10668), "10.67 km · 35,000 ft");
  assert.equal(js.kmAndFeet(null), "--");
});

test("longitudes wrap to the side of the date line the region is drawn on", () => {
  const seaTpe = [-253, 10, -108, 60];
  assert.equal(js.wrapLon(170, seaTpe), -190);
  assert.equal(js.wrapLon(-122, seaTpe), -122);
  assert.equal(js.wrapLon(121, seaTpe), -239);
  assert.equal(js.wrapLon(-100, [-127, 22, -64, 51]), -100);
});

test("normalizeTransform repairs corrupt values and clamps scale", () => {
  // Sandbox objects have their own prototype, so compare as JSON.
  assert.equal(JSON.stringify(js.normalizeTransform({ x: null, y: "3", scale: "abc", rotation: undefined })), JSON.stringify({ x: 0, y: 3, scale: 1, rotation: 0 }));
  assert.equal(js.clampScale(100), 12);
  assert.equal(js.clampScale(0.001), 0.05);
});

test("pivotTransform keeps the pivot point under the fingers", () => {
  const start = { x: 10, y: -5, scale: 2, rotation: 30 };
  const origin = { x: 100, y: 50 };
  const from = { x: 140, y: 70 };
  const next = js.pivotTransform(start, origin, from, from, 1.5, 20);
  // The layer maps q to origin + t + s R(r) (q - pivot); the point that was
  // under `from` must still be there. Recover it from the start transform.
  const rot = (x, y, deg) => {
    const r = deg * Math.PI / 180;
    return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
  };
  const [lx, ly] = rot((from.x - origin.x - start.x) / start.scale, (from.y - origin.y - start.y) / start.scale, -start.rotation);
  const [px, py] = rot(lx * next.scale, ly * next.scale, next.rotation);
  assert.ok(Math.abs(origin.x + next.x + px - from.x) < 1e-9);
  assert.ok(Math.abs(origin.y + next.y + py - from.y) < 1e-9);
  assert.equal(next.scale, 3);
  assert.equal(next.rotation, 50);
});

test("transformFromFit and fitFromTransform are inverses", () => {
  const transform = { x: 12.5, y: -40, scale: 1.7, rotation: -8 };
  const back = js.transformFromFit(js.fitFromTransform(transform, 1200, 800), 1200, 800);
  for (const key of Object.keys(transform)) assert.ok(Math.abs(back[key] - transform[key]) < 1e-9, key);
});

test("the drawn extent fills a tall screen with a quarter-plane margin", () => {
  const plane = { width: 388, height: 388 * js.MAP_HEIGHT / js.MAP_WIDTH };
  const extent = js.drawExtentFor(388, 857, plane);
  assert.equal(extent.x0, -250);
  assert.equal(extent.x1, js.MAP_WIDTH + 250);
  const shown = 857 / plane.height * js.MAP_HEIGHT;
  assert.ok(extent.y1 - extent.y0 >= shown, "covers the screen height");
});

test("feature codes: precomputed, US state names, ISO fallbacks", () => {
  assert.equal(js.featureCode({ code: "江苏" }), "江苏");
  assert.equal(js.featureCode({ name: "New York" }), "NY");
  assert.equal(js.featureCode({ ISO2: "FR" }), "FR");
  assert.equal(js.featureCode({ iso_a2: "-99", postal: "N" }), "N");
});

test("ring area is signed", () => {
  assert.equal(js.ringArea([[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]), 4);
  assert.equal(js.ringArea([[0, 0], [0, 2], [2, 2], [2, 0], [0, 0]]), -4);
});

test("download progress text", () => {
  assert.equal(js.progressText({ label: "Grid" }), "Grid...");
  assert.equal(js.progressText({ label: "Grid", received: 1048576, estimate: 4194304 }), "Grid: 1.0 MB of ~4.0 MB (25%)");
});

test("a flight's window uses its arrival, or else an estimate from distance", () => {
  const js2 = load(["flightWindow", "distanceKm"]);
  const sea = { lat: 47.45, lon: -122.31 };
  const muc = { lat: 48.35, lon: 11.79 };
  assert.ok(Math.abs(js2.distanceKm(sea, muc) - 8478) < 5);
  const dep = Date.UTC(2026, 9, 13, 18) / 1000;
  assert.deepEqual([...js2.flightWindow({ departure: dep, arrival: dep + 36000, from: sea, to: muc })], [dep * 1000, (dep + 36000) * 1000]);
  const [start, end] = js2.flightWindow({ departure: dep, from: sea, to: muc });
  assert.equal(start, dep * 1000);
  assert.ok(Math.abs((end - start) / 3600000 - (8478 / 830 + 0.5)) < 0.01);
});

test("forecast hours cover the flight from now, or departure, to arrival", () => {
  const js2 = load(["leadsForWindow"]);
  const now = utc(10, 15); // Now frame 09:00Z.
  // Departs 13:30Z, arrives 20:10Z: frames 12:00Z to 21:00Z.
  assert.deepEqual([...js2.leadsForWindow([utc(13, 30), utc(20, 10)], now)], [3, 6, 9, 12]);
  // In the air since 06:00Z: from Now.
  assert.deepEqual([...js2.leadsForWindow([utc(6), utc(11)], now)], [0, 3]);
  // Landed before the Now frame: nothing.
  assert.deepEqual([...js2.leadsForWindow([utc(2), utc(8)], now)], []);
  // A long flight two days out is cut at +30 h.
  assert.equal(Math.max(...js2.leadsForWindow([utc(12), utc(12) + 60 * 3600000], now)), 30);
});

test("an itinerary keeps every leg, replaces re-entered ones, and drops old ones", () => {
  const js2 = load(["mergeLegs", "itineraryLeads"]);
  const now = utc(10, 15); // Now frame 09:00Z.
  const sea = { lat: 47.45, lon: -122.31 };
  const sfo = { lat: 37.62, lon: -122.38 };
  const s = ms => ms / 1000;
  const leg1 = { flight: "AS1", departure: s(utc(12)), arrival: s(utc(14)), from: sea, to: sfo };
  const leg2 = { flight: "UA2", departure: s(utc(18)), arrival: s(utc(23)), from: sfo, to: sea };
  const old = { flight: "OLD", departure: s(utc(10) - 48 * 3600000), arrival: s(utc(12) - 48 * 3600000), from: sea, to: sfo };
  let legs = js2.mergeLegs([], leg2, now);
  legs = js2.mergeLegs(legs, leg1, now);
  legs = js2.mergeLegs(legs, { ...leg1, arrival: s(utc(15)) }, now);
  legs = js2.mergeLegs([...legs, old], leg2, now);
  assert.deepEqual([...legs.map(leg => leg.flight)], ["AS1", "UA2"]);
  assert.equal(legs[0].arrival, s(utc(15)));
  // AS1 12:00-15:00Z and UA2 18:00-23:00Z: frames 12Z to 15Z and 18Z to 00Z.
  assert.deepEqual([...js2.itineraryLeads(legs, now)], [3, 6, 9, 12, 15]);
});
