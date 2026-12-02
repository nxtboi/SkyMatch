import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEarthTileGrid,
  extractGroundingSources,
  isSafePublicTileTemplate,
  parseStage1SearchText,
  reconcileStage1WithGeocoders,
  resolveRefinedMapMatch,
} from './geminiMatch';

describe('isSafePublicTileTemplate', () => {
  it('accepts public HTTPS XYZ templates and rejects SSRF / non-HTTPS / private hosts', () => {
    assert.equal(
      isSafePublicTileTemplate(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ),
      true,
    );
    assert.equal(isSafePublicTileTemplate('http://localhost:8080/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://127.0.0.1/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://169.254.169.254/{z}/{x}/{y}'), false);
    assert.equal(isSafePublicTileTemplate('https://10.0.0.5/{z}/{x}/{y}'), false);
    assert.equal(isSafePublicTileTemplate('https://example.com/no-placeholders'), false);
  });
});

describe('buildEarthTileGrid', () => {
  it('generates a 3x3 grid of 9 Earth tiles with valid geographic bounds', () => {
    const tiles = buildEarthTileGrid({ lat: 28.4322, lon: 77.5044 }, 18, 1);
    assert.equal(tiles.length, 9);
    assert.equal(tiles[4].tileIndex, 4);
    assert.ok(tiles[4].bounds[0][0] < tiles[4].bounds[1][0]);
    assert.ok(tiles[4].bounds[0][1] < tiles[4].bounds[1][1]);
    assert.ok(tiles[4].tileUrl.startsWith('https://server.arcgisonline.com/'));
  });
});

describe('parseStage1SearchText', () => {
  it('parses fenced JSON geolocation payloads including geocodingQuery and cameraViewType', () => {
    const raw = [
      'Here are the results:',
      '```json',
      JSON.stringify({
        placeName: 'India Gate, New Delhi, India',
        geocodingQuery: 'India Gate, New Delhi, India',
        cameraViewType: 'oblique_aerial',
        detectedText: ['INDIA GATE'],
        visualClues: ['Sandstone arch', 'Circular roundabout'],
        lat: 28.612912,
        lon: 77.22951,
        searchConfidence: 0.94,
        summary: 'Matched sandstone war memorial arch at Kartavya Path.',
      }),
      '```',
    ].join('\n');

    const parsed = parseStage1SearchText(raw);
    assert.equal(parsed.placeName, 'India Gate, New Delhi, India');
    assert.equal(parsed.geocodingQuery, 'India Gate, New Delhi, India');
    assert.equal(parsed.cameraViewType, 'oblique_aerial');
    assert.equal(parsed.lat, 28.612912);
    assert.equal(parsed.lon, 77.22951);
    assert.equal(parsed.searchConfidence, 0.94);
    assert.deepEqual(parsed.detectedText, ['INDIA GATE']);
  });

  it('rejects out-of-range and (0, 0) coordinates gracefully', () => {
    const parsed = parseStage1SearchText(
      '{"placeName":"Unknown","lat":0,"lon":0,"searchConfidence":0.1,"summary":"Unsure"}',
    );
    assert.equal(parsed.lat, null);
    assert.equal(parsed.lon, null);
  });
});

describe('reconcileStage1WithGeocoders', () => {
  it('adopts exact POI geocoder coordinates when Stage 1 identifies a place name without coords', () => {
    const stage1 = parseStage1SearchText(
      '{"placeName":"Eiffel Tower, Paris","lat":null,"lon":null,"searchConfidence":0.7,"summary":"Tower"}',
    );
    const reconciled = reconcileStage1WithGeocoders(stage1, [
      {
        provider: 'nominatim',
        lat: 48.85837,
        lon: 2.294481,
        displayName: 'Eiffel Tower, Paris, France',
        isSpecific: true,
        score: 0.95,
      },
    ]);
    assert.equal(reconciled.usedGeocoder, true);
    assert.equal(reconciled.lat, 48.85837);
    assert.equal(reconciled.lon, 2.294481);
  });

  it('preserves high-precision Stage 1 coordinates when geocoder only finds a coarse locality', () => {
    const stage1 = parseStage1SearchText(
      '{"placeName":"Specific Tower, Paris","lat":48.85837,"lon":2.294481,"searchConfidence":0.9,"summary":"Tower"}',
    );
    const reconciled = reconcileStage1WithGeocoders(stage1, [
      {
        provider: 'nominatim',
        lat: 48.8566,
        lon: 2.3522,
        displayName: 'Paris, France',
        isSpecific: false,
        score: 0.9,
      },
    ]);
    assert.equal(reconciled.usedGeocoder, false);
    assert.equal(reconciled.lat, 48.85837);
    assert.equal(reconciled.lon, 2.294481);
  });
});

describe('extractGroundingSources', () => {
  it('deduplicates and filters valid HTTP(S) grounding chunks', () => {
    const sources = extractGroundingSources([
      { web: { title: 'Wiki', uri: 'https://en.wikipedia.org/wiki/India_Gate' } },
      { web: { title: 'Wiki Dup', uri: 'https://en.wikipedia.org/wiki/India_Gate' } },
      { web: { title: 'Bad', uri: 'javascript:alert(1)' } },
    ]);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].title, 'Wiki');
  });
});

describe('resolveRefinedMapMatch', () => {
  it('computes refined sub-tile lat/lon when visualMatchFound is true and score is high', () => {
    const center = { lat: 28.612912, lon: 77.22951 };
    const tiles = buildEarthTileGrid(center, 18, 1);
    const resolved = resolveRefinedMapMatch(
      tiles,
      {
        bestTileIndex: 4,
        visualMatchFound: true,
        subTileX: 0.75,
        subTileY: 0.25,
        confidence: 0.91,
        uncertaintyM: 18,
        headingDeg: 45,
        reasoning: 'Matched archway and radial avenues.',
        tileScores: [{ tileIndex: 4, score: 0.91 }],
      },
      center,
      { preserveExactCenterWhenUnverified: true },
    );
    assert.equal(resolved.usedTileRefinement, true);
    assert.equal(resolved.matchedTileIndex, 4);
    assert.equal(resolved.satelliteCandidates.length, 9);
  });

  it('preserves exact geocoded/EXIF center when Stage 2 does not visually match a satellite tile', () => {
    const center = { lat: 28.612912, lon: 77.22951 };
    const tiles = buildEarthTileGrid(center, 18, 1);
    const resolved = resolveRefinedMapMatch(
      tiles,
      {
        bestTileIndex: 2,
        visualMatchFound: false,
        subTileX: 0.1,
        subTileY: 0.9,
        confidence: 0.4,
        uncertaintyM: 50,
        reasoning: 'Street-level photo; keeping geocoded anchor.',
        tileScores: [{ tileIndex: 2, score: 0.4 }],
      },
      center,
      { preserveExactCenterWhenUnverified: true },
    );
    assert.equal(resolved.usedTileRefinement, false);
    assert.equal(resolved.lat, center.lat);
    assert.equal(resolved.lon, center.lon);
  });
});
