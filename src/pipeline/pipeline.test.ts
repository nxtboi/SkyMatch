import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decimalToDMS,
  destinationPoint,
  formatLatLonDMS,
  getConfidenceUncertaintyStyle,
  getTileBounds,
  haversineMeters,
} from '../utils/geo';
import {
  build7x7TileGrid,
  cosineSimilarity,
  localizeCoarseFromEmbeddings,
  softmaxWeights,
} from './matcher';
import { matchOcrTextToLandmarks } from './streetview';
import {
  computeJumpGateMeters,
  ConstantVelocityKalman2D,
  fuseRawEstimates,
} from './fusion';
import {
  buildResultsCsv,
  buildSkyMatchResult,
  PASS_THRESHOLD_METERS,
  scoreLocalizationRun,
  type ScoredTestRun,
} from './result';
import {
  FIXTURE_SIGN_LANDMARKS,
  TEST_FIXTURE_REFERENCES,
} from './testFixture';

// ---------------------------------------------------------------------------
// 1. Geo math & DMS coordinate formatting
// ---------------------------------------------------------------------------

test('decimalToDMS and formatLatLonDMS match exact prompt example', () => {
  const formatted = formatLatLonDMS(28.431486, 77.503947);
  assert.equal(formatted, `28°25'53.35"N 77°30'14.21"E`);
  assert.equal(decimalToDMS(-33.8688, 'lat'), `33°52'07.68"S`);
  assert.equal(decimalToDMS(-122.4194, 'lon'), `122°25'09.84"W`);
});

test('build7x7TileGrid produces 49 tiles with valid bounding boxes around fixture centre', () => {
  const grid = build7x7TileGrid(TEST_FIXTURE_REFERENCES.downward, 18, 7);
  assert.equal(grid.length, 49);
  for (const tile of grid) {
    const [[south, west], [north, east]] = getTileBounds(tile.tileX, tile.tileY, tile.tileZ);
    assert.ok(north > south, 'north latitude must exceed south latitude');
    assert.ok(east > west, 'east longitude must exceed west longitude');
    assert.ok(tile.lat > south && tile.lat < north, 'tile center lat inside bounds');
    assert.ok(tile.lon > west && tile.lon < east, 'tile center lon inside bounds');
  }
});

test('getConfidenceUncertaintyStyle maps >0.7 green, 0.4-0.7 amber, <0.4 red', () => {
  assert.equal(getConfidenceUncertaintyStyle(0.85).color, '#16A34A');
  assert.equal(getConfidenceUncertaintyStyle(0.7).color, '#D97706');
  assert.equal(getConfidenceUncertaintyStyle(0.4).color, '#D97706');
  assert.equal(getConfidenceUncertaintyStyle(0.39).color, '#DC2626');
  assert.equal(getConfidenceUncertaintyStyle(0.2, true).dashArray, '6 6');
});

// ---------------------------------------------------------------------------
// 2. Coarse matcher (cosine similarity + top-5 softmax weighting)
// ---------------------------------------------------------------------------

test('softmaxWeights sum to 1 and weight highest similarity most strongly', () => {
  const weights = softmaxWeights([0.92, 0.81, 0.76, 0.72, 0.65], 0.08);
  const total = weights.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-6);
  assert.ok(weights[0] > weights[1] && weights[1] > weights[4]);
});

test('localizeCoarseFromEmbeddings selects top 5 tiles and converges near best tile', () => {
  const grid = build7x7TileGrid(TEST_FIXTURE_REFERENCES.downward, 18, 7);
  const targetTile = grid[24]; // exact center of 7x7 grid
  const query = new Float32Array([1, 0, 0, 0]);

  const embedded = grid.map((tile) => {
    const d = haversineMeters(targetTile.lat, targetTile.lon, tile.lat, tile.lon);
    const alignment = Math.exp(-d / 120);
    return {
      ...tile,
      embedding: new Float32Array([alignment, Math.sqrt(Math.max(0, 1 - alignment * alignment)), 0, 0]),
    };
  });

  const out = localizeCoarseFromEmbeddings(query, embedded, { topK: 5 });
  assert.ok(out !== null);
  assert.equal(out.topTiles.length, 5);
  assert.equal(out.topTiles[0].id, targetTile.id);
  const errM = haversineMeters(out.lat, out.lon, targetTile.lat, targetTile.lon);
  assert.ok(errM < 30, `expected coarse estimate within 30 m of center tile, got ${errM.toFixed(1)} m`);
  assert.ok(cosineSimilarity(query, query) > 0.999);
});

// ---------------------------------------------------------------------------
// 3. Forward branch OCR text narrowing
// ---------------------------------------------------------------------------

test('matchOcrTextToLandmarks matches EXPRESS PARK VIEW and NIMBUS REALTY and handles empty OCR', () => {
  const gateMatch = matchOcrTextToLandmarks(
    'WELCOME TO EXPRESS PARK VIEW GATE 1',
    FIXTURE_SIGN_LANDMARKS,
  );
  assert.equal(gateMatch.warning, null);
  assert.ok(gateMatch.matches.length >= 1);
  assert.equal(gateMatch.matches[0].landmark.id, 'lm-express-park-view');
  assert.ok(gateMatch.narrowedCenter !== null);

  const boardMatch = matchOcrTextToLandmarks('NIMBUS REALTY SALES', FIXTURE_SIGN_LANDMARKS);
  assert.equal(boardMatch.warning, null);
  assert.equal(boardMatch.matches[0].landmark.id, 'lm-nimbus-realty');

  const emptyMatch = matchOcrTextToLandmarks('   ', FIXTURE_SIGN_LANDMARKS);
  assert.equal(emptyMatch.matches.length, 0);
  assert.equal(emptyMatch.narrowedCenter, null);
  assert.ok(emptyMatch.warning !== null && emptyMatch.warning.includes('no readable sign text'));
});

// ---------------------------------------------------------------------------
// 4. Fusion + 2D Constant-Velocity Kalman Filter & Jump Rejection Gate
// ---------------------------------------------------------------------------

test('fuseRawEstimates weights tighter-uncertainty branch more strongly', () => {
  const fused = fuseRawEstimates(
    {
      lat: 28.4322,
      lon: 77.5044,
      uncertaintyM: 40,
      confidence: 0.7,
      sourceName: 'downward_satellite',
    },
    {
      lat: 28.4315,
      lon: 77.5040,
      uncertaintyM: 12,
      confidence: 0.9,
      sourceName: 'forward_ocr+streetview',
    },
  );
  assert.ok(fused !== null);
  assert.equal(fused.estimateSource, 'fused');
  assert.equal(fused.sourcesUsed.length, 2);
  // Forward branch has much smaller variance, so fused estimate must be closer to forward
  const distToForward = haversineMeters(fused.lat, fused.lon, 28.4315, 77.5040);
  const distToDownward = haversineMeters(fused.lat, fused.lon, 28.4322, 77.5044);
  assert.ok(distToForward < distToDownward);
});

test('computeJumpGateMeters enforces max(50, 4*sigma + 2*v*dt)', () => {
  assert.equal(computeJumpGateMeters(5, 2, 1), 50); // 4*5 + 2*2*1 = 24 -> clamped to 50
  assert.equal(computeJumpGateMeters(15, 5, 2), 80); // 4*15 + 2*5*2 = 80
});

test('ConstantVelocityKalman2D tracks real dt motion and rejects jumps beyond gate', () => {
  const kf = new ConstantVelocityKalman2D(1.0);
  const origin = { lat: 28.4322, lon: 77.5043 };
  const t0 = 1_700_000_000_000;

  // Step 0: initialize at origin
  const s0 = kf.step(
    {
      lat: origin.lat,
      lon: origin.lon,
      uncertaintyM: 10,
      confidence: 0.85,
      sourcesUsed: ['downward_satellite', 'forward_ocr'],
      estimateSource: 'fused',
    },
    t0,
  );
  assert.ok(s0 !== null);
  assert.equal(s0.rejectedJump, false);

  // Step 1: 2 seconds later, moved 12 m north (valid fix, well inside gate)
  const p1 = destinationPoint(origin.lat, origin.lon, 0, 12);
  const s1 = kf.step(
    {
      lat: p1.lat,
      lon: p1.lon,
      uncertaintyM: 10,
      confidence: 0.88,
      sourcesUsed: ['downward_satellite', 'forward_ocr'],
      estimateSource: 'fused',
    },
    t0 + 2000,
  );
  assert.ok(s1 !== null);
  assert.equal(s1.rejectedJump, false);
  assert.equal(s1.dtSec, 2);
  assert.ok(s1.vy > 0, 'northward velocity should be positive');

  // Step 2: 1 second later, wild outlier fix 450 m east -> MUST BE REJECTED
  const outlier = destinationPoint(p1.lat, p1.lon, 90, 450);
  const s2 = kf.step(
    {
      lat: outlier.lat,
      lon: outlier.lon,
      uncertaintyM: 12,
      confidence: 0.9,
      sourcesUsed: ['downward_satellite'],
      estimateSource: 'downward',
    },
    t0 + 3000,
  );
  assert.ok(s2 !== null);
  assert.equal(s2.rejectedJump, true, '450 m jump must be rejected by Kalman gate');
  assert.equal(s2.source, 'predicted');
  assert.ok(s2.jumpDistanceM > s2.gateThresholdM);
  // Output position should stay near predicted path, NOT jump 450 m east
  const distFromOutlier = haversineMeters(s2.lat, s2.lon, outlier.lat, outlier.lon);
  assert.ok(distFromOutlier > 350, 'rejected fix must not pull state to outlier');
});

// ---------------------------------------------------------------------------
// 5. Result object, pass/fail <= 50 m scoring, and CSV export
// ---------------------------------------------------------------------------

test('scoreLocalizationRun marks <= 50 m as PASS and > 50 m as FAIL', () => {
  const ref = TEST_FIXTURE_REFERENCES.downward;

  const exact = scoreLocalizationRun(ref, ref);
  assert.equal(exact.error_m, 0);
  assert.equal(exact.passed, true);

  const withinPass = destinationPoint(ref.lat, ref.lon, 45, 49.5);
  const passScore = scoreLocalizationRun(withinPass, ref);
  assert.ok(passScore.error_m <= PASS_THRESHOLD_METERS);
  assert.equal(passScore.passed, true);

  const exactBoundary = destinationPoint(ref.lat, ref.lon, 90, 50.0);
  const boundaryScore = scoreLocalizationRun(exactBoundary, ref);
  assert.ok(Math.abs(boundaryScore.error_m - 50) < 0.2);

  const beyondFail = destinationPoint(ref.lat, ref.lon, 180, 55);
  const failScore = scoreLocalizationRun(beyondFail, ref);
  assert.ok(failScore.error_m > PASS_THRESHOLD_METERS);
  assert.equal(failScore.passed, false);
});

test('buildResultsCsv emits required columns and valid values', () => {
  const result = buildSkyMatchResult({
    lat: 28.431486,
    lon: 77.503947,
    uncertainty_m: 18.4,
    confidence: 0.84,
    sources_used: ['downward_satellite', 'forward_ocr', 'forward_streetview'],
    top_tiles: [],
    timestampMs: Date.UTC(2026, 10, 29, 9, 0, 0),
  });
  const ref = TEST_FIXTURE_REFERENCES.downward;
  const score = scoreLocalizationRun(result, ref);
  const run: ScoredTestRun = {
    id: 'run-1',
    result,
    reference: ref,
    referenceLabel: ref.label,
    error_m: score.error_m,
    passed: score.passed,
    ocrText: 'EXPRESS PARK VIEW',
    matchedLandmarks: ['Express Park View Main Gate'],
    rejectedJump: false,
    jumpDistanceM: 0,
    gateThresholdM: 50,
    dtSec: 0,
    sourceErrors: [],
  };

  const csv = buildResultsCsv([run]);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'timestamp,estimate,reference,error_m,confidence,sources_used');
  assert.ok(lines[1].includes('2026-11-29T09:00:00.000Z'));
  assert.ok(lines[1].includes(`28°25'53.35""N 77°30'14.21""E`));
  assert.ok(lines[1].includes('28.432211, 77.504362'));
  assert.ok(lines[1].includes('downward_satellite | forward_ocr | forward_streetview'));
});
