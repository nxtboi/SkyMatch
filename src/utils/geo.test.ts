import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFlightPoint,
  buildFadedPathSegments,
  buildFovWedgePolygon,
  buildHeadingArrowCoords,
  computeFlightBounds,
  computeSearchGridBounds,
  destinationPoint,
  getUncertaintyStyle,
  haversineMeters,
  interpolateAngleDeg,
  interpolateLatLon,
  scoreToColor,
} from './geo';
import { buildDemoEstimate, DEMO_START_POINT, generateDemoFlightPlan } from './demoFlight';
import type { FlightHistoryPoint } from '../types/skymatch';

test('haversineMeters and destinationPoint are mutually consistent', () => {
  const start = DEMO_START_POINT;
  const target = destinationPoint(start.lat, start.lon, 90, 100);
  const dist = haversineMeters(start.lat, start.lon, target.lat, target.lon);
  assert.ok(Math.abs(dist - 100) < 0.2, `Expected ~100m, got ${dist}`);
});

test('interpolateAngleDeg takes shortest wrap-around arc across 0/360 degrees', () => {
  assert.equal(Math.round(interpolateAngleDeg(350, 10, 0.5)), 0);
  assert.equal(Math.round(interpolateAngleDeg(10, 350, 0.5)), 0);
  assert.equal(Math.round(interpolateAngleDeg(280, 80, 0.5)), 0);
});

test('interpolateLatLon clamps t to [0, 1]', () => {
  const a = { lat: 37.0, lon: -122.0 };
  const b = { lat: 38.0, lon: -121.0 };
  assert.deepEqual(interpolateLatLon(a, b, -0.5), a);
  assert.deepEqual(interpolateLatLon(a, b, 1.5), b);
  assert.deepEqual(interpolateLatLon(a, b, 0.5), { lat: 37.5, lon: -121.5 });
});

test('appendFlightPoint caps flight history at 500 points', () => {
  let history: FlightHistoryPoint[] = [];
  for (let i = 0; i < 525; i++) {
    history = appendFlightPoint(
      history,
      {
        id: `pt-${i}`,
        timestampMs: i * 1000,
        lat: 37.77 + i * 0.00001,
        lon: -122.39,
        headingDeg: 0,
        uncertaintyM: 6,
        source: 'fused',
        gpsLat: null,
        gpsLon: null,
        errorMeters: null,
      },
      500,
    );
  }
  assert.equal(history.length, 500);
  assert.equal(history[0].id, 'pt-25');
  assert.equal(history[499].id, 'pt-524');
});

test('buildFadedPathSegments fades older segments and keeps continuous chain', () => {
  const pts: FlightHistoryPoint[] = Array.from({ length: 40 }, (_, i) => ({
    id: `p-${i}`,
    timestampMs: i * 1000,
    lat: 37.77 + i * 0.0001,
    lon: -122.39,
    headingDeg: 45,
    uncertaintyM: 5,
    source: 'fused',
    gpsLat: null,
    gpsLon: null,
    errorMeters: null,
  }));

  const segments = buildFadedPathSegments(pts, 8);
  assert.equal(segments.length, 8);
  assert.ok(segments[0].opacity < segments[segments.length - 1].opacity);
  assert.equal(segments[segments.length - 1].opacity, 1);
  // Check continuity between consecutive segments
  for (let i = 1; i < segments.length; i++) {
    const prevEnd = segments[i - 1].positions[segments[i - 1].positions.length - 1];
    const currStart = segments[i].positions[0];
    assert.deepEqual(prevEnd, currStart);
  }
});

test('getUncertaintyStyle maps all 5 localization sources accurately', () => {
  assert.equal(getUncertaintyStyle('fused').color, '#16A34A');
  assert.equal(getUncertaintyStyle('downward').color, '#2563EB');
  assert.equal(getUncertaintyStyle('forward').color, '#7C3AED');
  assert.equal(getUncertaintyStyle('telemetry_only').color, '#EA580C');
  const predicted = getUncertaintyStyle('predicted');
  assert.equal(predicted.color, '#64748B');
  assert.ok(predicted.dashArray && predicted.dashArray.length > 0);
});

test('computeSearchGridBounds returns valid bounding box enclosing search center', () => {
  const [[south, west], [north, east]] = computeSearchGridBounds(
    DEMO_START_POINT.lat,
    DEMO_START_POINT.lon,
    18,
    7,
  );
  assert.ok(south < DEMO_START_POINT.lat && DEMO_START_POINT.lat < north);
  assert.ok(west < DEMO_START_POINT.lon && DEMO_START_POINT.lon < east);
});

test('heading arrow and FOV wedge geometry produce valid coordinates', () => {
  const arrow = buildHeadingArrowCoords(37.774, -122.393, 90, 30);
  assert.equal(arrow.shaft.length, 2);
  assert.equal(arrow.head.length, 3);
  const wedge = buildFovWedgePolygon(37.774, -122.393, 90, 50, 20, 6);
  assert.equal(wedge.length, 9); // origin + 7 arc points + closing origin
  assert.deepEqual(wedge[0], wedge[wedge.length - 1]);
});

test('scoreToColor differentiates low, mid, and high similarity scores', () => {
  assert.notEqual(scoreToColor(0.25), scoreToColor(0.6));
  assert.notEqual(scoreToColor(0.6), scoreToColor(0.92));
});

test('demo flight plan exercises all 5 sources and grows uncertainty during dead reckoning', () => {
  const plan = generateDemoFlightPlan(DEMO_START_POINT, 90);
  const sources = new Set(plan.map((step) => step.source));
  assert.ok(sources.has('fused'));
  assert.ok(sources.has('downward'));
  assert.ok(sources.has('forward'));
  assert.ok(sources.has('telemetry_only'));
  assert.ok(sources.has('predicted'));

  const predictedSteps = plan.filter((s) => s.source === 'predicted');
  assert.ok(predictedSteps.length >= 5);
  assert.ok(
    predictedSteps[predictedSteps.length - 1].uncertaintyM >
      predictedSteps[0].uncertaintyM + 15,
    'Expected uncertainty to grow visibly during dead reckoning',
  );

  const estWithGps = buildDemoEstimate(plan[0], {
    timestampMs: 1000,
    gpsEnabled: true,
    searchTileZoom: 18,
    searchRadiusM: 180,
  });
  assert.ok(estWithGps.gpsFix?.valid === true);
  assert.ok(estWithGps.satelliteCandidates.length > 0);
  assert.ok(estWithGps.streetViewCandidates.length > 0);

  const estNoGps = buildDemoEstimate(plan[0], {
    timestampMs: 1000,
    gpsEnabled: false,
    searchTileZoom: 18,
    searchRadiusM: 180,
  });
  assert.equal(estNoGps.gpsFix, null);

  const bounds = computeFlightBounds([], { lat: estWithGps.lat, lon: estWithGps.lon }, 20, null);
  assert.ok(bounds !== null);
});

test('parseEarthMapUrl parses Google Earth links, XYZ tile URLs, and rejects invalid inputs', async () => {
  const { parseEarthMapUrl } = await import('./geo');

  const earthWeb = parseEarthMapUrl(
    'https://earth.google.com/web/@28.43221131,77.50436162,210.5a,520d,35y,0h,0t,0r',
  );
  assert.equal(earthWeb.kind, 'earth_location');
  if (earthWeb.kind === 'earth_location') {
    assert.ok(Math.abs(earthWeb.lat - 28.43221131) < 1e-6);
    assert.ok(Math.abs(earthWeb.lon - 77.50436162) < 1e-6);
    assert.ok(typeof earthWeb.zoom === 'number' && earthWeb.zoom >= 15 && earthWeb.zoom <= 19);
  }

  const mapsZoom = parseEarthMapUrl('https://www.google.com/maps/@37.7749,-122.4194,17z');
  assert.deepEqual(mapsZoom, {
    kind: 'earth_location',
    lat: 37.7749,
    lon: -122.4194,
    zoom: 17,
  });

  const xyz = parseEarthMapUrl(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{Z}/{Y}/{X}',
  );
  assert.deepEqual(xyz, {
    kind: 'tile_template',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  });

  const invalid = parseEarthMapUrl('https://example.com/no-coords-here');
  assert.equal(invalid.kind, 'invalid');

  const outOfBounds = parseEarthMapUrl('https://earth.google.com/web/@95.0,200.0,100d');
  assert.equal(outOfBounds.kind, 'invalid');
});

