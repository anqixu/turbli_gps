const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./load");

const js = load(["PROJECTIONS", "greatCircle", "unwrapLongitudes", "paddedBbox", "decodeGrid", "interpolateStops", "TURBULENCE_LUT", "LUT_STEPS"]);

test("every projection's inverse undoes its forward", () => {
  for (const [name, projection] of Object.entries(js.PROJECTIONS)) {
    for (const [lon, lat] of [[-122.3, 47.4], [121.2, 25.1], [0, 0], [179, -60]]) {
      const [x, y] = projection.forward(lon, lat);
      const [lon2, lat2] = projection.inverse(x, y);
      assert.ok(Math.abs(lon2 - lon) < 1e-9 && Math.abs(lat2 - lat) < 1e-9, `${name} ${lon},${lat}`);
    }
  }
});

test("a great circle across the date line runs continuously past 180", () => {
  const line = js.greatCircle({ lon: -122.31, lat: 47.45 }, { lon: 121.23, lat: 25.08 });
  const lons = line.map(([lon]) => lon);
  assert.ok(lons.every((lon, i) => i === 0 || Math.abs(lon - lons[i - 1]) < 10), "no jumps");
  assert.ok(Math.abs(lons.at(-1) - (121.23 - 360)) < 1e-6, "ends at TPE one turn west");
});

test("unwrapLongitudes removes jumps over the date line", () => {
  assert.deepEqual(js.unwrapLongitudes([[170, 0], [-175, 0], [-160, 0]]).map(([lon]) => lon), [170, 185, 200]);
});

test("grid values decode from base64 bytes", () => {
  const grid = js.decodeGrid({ rows: 1, cols: 3, values: Buffer.from([0, 12, 255]).toString("base64") });
  assert.deepEqual([...grid.values], [0, 12, 255]);
});

test("turbulence colours: smooth air transparent, light translucent, moderate opaque", () => {
  const alpha = value => js.TURBULENCE_LUT[value * js.LUT_STEPS * 4 + 3];
  assert.equal(alpha(0), 0);
  assert.equal(alpha(12), 0);
  assert.ok(Math.abs(alpha(16) - 127.5) < 1);
  assert.equal(alpha(30), 255);
});
