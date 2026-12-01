import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CNN_EMBEDDING_DIM,
  CNN_INPUT_SIZE,
  cosineSimilarity,
  extractCnnEmbedding,
  fuseCnnMatchesToEstimate,
  rankSatelliteTilesByCnn,
  rankStreetViewByCnn,
  type IndexedSatelliteTile,
  type IndexedStreetViewScene,
} from './cnnMatcher';

function makeSyntheticRgba(
  width: number,
  height: number,
  painter: (x: number, y: number) => [number, number, number],
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = painter(x, y);
      const o = (y * width + x) * 4;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = 255;
    }
  }
  return buf;
}

test('extractCnnEmbedding returns L2-normalized 128-D vector and discriminates visual scenes', () => {
  // Scene A: Green foliage & horizontal road (park/avenue)
  const parkScene = makeSyntheticRgba(CNN_INPUT_SIZE, CNN_INPUT_SIZE, (x, y) => {
    if (y > 20 && y < 28) return [70, 75, 82]; // dark horizontal road
    if (y % 4 === 0 && x % 4 === 0) return [30, 150, 45];
    return [45, 175, 60];
  });

  // Scene B: Blue bay water + bright vertical skyline towers
  const bayScene = makeSyntheticRgba(CNN_INPUT_SIZE, CNN_INPUT_SIZE, (x, y) => {
    if (y < 24) return [120, 185, 245]; // bright blue sky
    if (x % 8 < 4) return [210, 95, 70]; // warm vertical brick facade
    return [30, 90, 165]; // deep bay water
  });

  const embPark1 = extractCnnEmbedding(parkScene, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const embPark2 = extractCnnEmbedding(parkScene, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const embBay = extractCnnEmbedding(bayScene, CNN_INPUT_SIZE, CNN_INPUT_SIZE);

  assert.equal(embPark1.length, CNN_EMBEDDING_DIM);

  // Check L2 norm ~ 1.0
  let normSq = 0;
  for (let i = 0; i < embPark1.length; i++) normSq += embPark1[i] * embPark1[i];
  assert.ok(Math.abs(Math.sqrt(normSq) - 1) < 1e-4, `Expected unit L2 norm, got ${Math.sqrt(normSq)}`);

  const selfSim = cosineSimilarity(embPark1, embPark2);
  const crossSim = cosineSimilarity(embPark1, embBay);
  assert.ok(selfSim > 0.999, `Expected identical scene similarity ~1.0, got ${selfSim}`);
  assert.ok(crossSim < selfSim - 0.12, `Expected distinct scene similarity (${crossSim}) < self (${selfSim})`);
});

test('rankSatelliteTilesByCnn and rankStreetViewByCnn pick the true matching imagery first', () => {
  const urbanGrid = makeSyntheticRgba(CNN_INPUT_SIZE, CNN_INPUT_SIZE, (x, y) =>
    x % 6 === 0 || y % 6 === 0 ? [235, 235, 235] : [65, 70, 78],
  );
  const greenPark = makeSyntheticRgba(CNN_INPUT_SIZE, CNN_INPUT_SIZE, () => [38, 165, 58]);
  const waterHarbor = makeSyntheticRgba(CNN_INPUT_SIZE, CNN_INPUT_SIZE, () => [28, 95, 185]);

  const embGrid = extractCnnEmbedding(urbanGrid, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const embPark = extractCnnEmbedding(greenPark, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const embWater = extractCnnEmbedding(waterHarbor, CNN_INPUT_SIZE, CNN_INPUT_SIZE);

  const satIndex: IndexedSatelliteTile[] = [
    { id: 't-park', tileX: 1, tileY: 1, tileZ: 18, lat: 37.77, lon: -122.39, tileUrl: 'park.png', embedding: embPark },
    { id: 't-grid', tileX: 2, tileY: 2, tileZ: 18, lat: 37.775, lon: -122.392, tileUrl: 'grid.png', embedding: embGrid },
    { id: 't-water', tileX: 3, tileY: 3, tileZ: 18, lat: 37.778, lon: -122.388, tileUrl: 'water.png', embedding: embWater },
  ];

  const rankedSat = rankSatelliteTilesByCnn(embGrid, satIndex, 3);
  assert.equal(rankedSat[0].id, 't-grid');
  assert.ok(rankedSat[0].score > rankedSat[1].score);

  const svIndex: IndexedStreetViewScene[] = [
    {
      id: 'sv-grid',
      lat: 37.775,
      lon: -122.392,
      headingDeg: 45,
      fovDeg: 54,
      thumbnailUrl: 'sv1.jpg',
      captureLabel: 'Grid Ave',
      embedding: embGrid,
    },
    {
      id: 'sv-water',
      lat: 37.778,
      lon: -122.388,
      headingDeg: 180,
      fovDeg: 54,
      thumbnailUrl: 'sv2.jpg',
      captureLabel: 'Harbor View',
      embedding: embWater,
    },
  ];

  const rankedSv = rankStreetViewByCnn(embWater, svIndex, 2);
  assert.equal(rankedSv[0].id, 'sv-water');
  assert.ok(rankedSv[0].score > rankedSv[1].score);
});

test('fuseCnnMatchesToEstimate selects fused, downward, forward, and predicted sources properly', () => {
  const satMatch = [
    { id: 's1', tileX: 1, tileY: 1, tileZ: 18, lat: 37.775, lon: -122.392, score: 0.91 },
  ];
  const svMatch = [
    {
      id: 'v1',
      lat: 37.7752,
      lon: -122.3918,
      headingDeg: 120,
      score: 0.88,
      thumbnailUrl: 'v1.jpg',
      captureLabel: 'Corridor',
    },
  ];

  const fused = fuseCnnMatchesToEstimate({
    satelliteMatches: satMatch,
    streetViewMatches: svMatch,
    searchCenter: { lat: 37.774, lon: -122.393 },
    searchTileZoom: 18,
    searchRadiusM: 180,
    prevEstimate: null,
    gpsFix: null,
    timestampMs: 1000,
    cycleLatencyMs: 14,
  });
  assert.equal(fused.source, 'fused');
  assert.equal(fused.headingDeg, 120);
  assert.ok(fused.uncertaintyM < 15);

  const downwardOnly = fuseCnnMatchesToEstimate({
    satelliteMatches: satMatch,
    streetViewMatches: [],
    searchCenter: { lat: 37.774, lon: -122.393 },
    searchTileZoom: 18,
    searchRadiusM: 180,
    prevEstimate: null,
    gpsFix: null,
    timestampMs: 2000,
    cycleLatencyMs: 9,
  });
  assert.equal(downwardOnly.source, 'downward');

  const forwardOnly = fuseCnnMatchesToEstimate({
    satelliteMatches: [],
    streetViewMatches: svMatch,
    searchCenter: { lat: 37.774, lon: -122.393 },
    searchTileZoom: 18,
    searchRadiusM: 180,
    prevEstimate: null,
    gpsFix: null,
    timestampMs: 3000,
    cycleLatencyMs: 8,
  });
  assert.equal(forwardOnly.source, 'forward');

  const predicted = fuseCnnMatchesToEstimate({
    satelliteMatches: [],
    streetViewMatches: [],
    searchCenter: { lat: 37.774, lon: -122.393 },
    searchTileZoom: 18,
    searchRadiusM: 180,
    prevEstimate: fused,
    gpsFix: null,
    timestampMs: 4000,
    cycleLatencyMs: 2,
  });
  assert.equal(predicted.source, 'predicted');
  assert.ok(predicted.uncertaintyM > fused.uncertaintyM);
});

test('resolveCnnSlotSources prioritizes uploaded photos without mixing built-in sample frames', async () => {
  const { resolveCnnSlotSources } = await import('./cnnMatcher');

  assert.deepEqual(
    resolveCnnSlotSources({
      hasDownwardPhoto: true,
      hasForwardPhoto: false,
      downwardCameraLive: false,
      forwardCameraLive: false,
      useSampleWhenNoCamera: true,
    }),
    { downward: 'uploaded_photo', forward: 'inactive' },
  );

  assert.deepEqual(
    resolveCnnSlotSources({
      hasDownwardPhoto: false,
      hasForwardPhoto: true,
      downwardCameraLive: true,
      forwardCameraLive: false,
      useSampleWhenNoCamera: true,
    }),
    { downward: 'live_camera', forward: 'uploaded_photo' },
  );

  assert.deepEqual(
    resolveCnnSlotSources({
      hasDownwardPhoto: true,
      hasForwardPhoto: true,
      downwardCameraLive: true,
      forwardCameraLive: true,
      useSampleWhenNoCamera: false,
    }),
    { downward: 'uploaded_photo', forward: 'uploaded_photo' },
  );

  assert.deepEqual(
    resolveCnnSlotSources({
      hasDownwardPhoto: false,
      hasForwardPhoto: false,
      downwardCameraLive: false,
      forwardCameraLive: false,
      useSampleWhenNoCamera: true,
    }),
    { downward: 'sample_feed', forward: 'sample_feed' },
  );
});

