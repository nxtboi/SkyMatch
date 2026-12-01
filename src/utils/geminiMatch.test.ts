import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEarthTileGrid,
  extractGroundingSources,
  isSafePublicTileTemplate,
  parseStage1SearchText,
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
    assert.equal(isSafePublicTileTemplate('https://169.254.169.254/latest/{z}/{x}/{y}'), false);
    assert.equal(isSafePublicTileTemplate('https://10.0.0.5/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://192.168.1.10/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://example.com/missing-placeholders.png'), false);
  });
});

describe('buildEarthTileGrid', () => {
  it('generates a 3x3 grid of 9 Earth tiles with valid geographic bounds', () => {
    const tiles = buildEarthTileGrid({ lat: 28.432211, lon: 77.504362 }, 18, 1);
    assert.equal(tiles.length, 9);
    assert.equal(tiles[4].tileIndex, 4);
    for (const tile of tiles) {
      assert.equal(tile.tileZ, 18);
      const [[south, west], [north, east]] = tile.bounds;
      assert.ok(north > south, 'north bound should exceed south bound');
      assert.ok(east > west, 'east bound should exceed west bound');
      assert.ok(tile.tileUrl.includes(`/${tile.tileZ}/${tile.tileY}/${tile.tileX}`));
    }
  });
});

describe('parseStage1SearchText', () => {
  it('parses fenced JSON geolocation payloads from Gemini Search responses', () => {
    const raw = [
      'Based on the visible signage "EXPRESS PARK VIEW", this is in Greater Noida.',
      '```json',
      JSON.stringify({
        placeName: 'Express Park View, Sector CHI V, Greater Noida',
        detectedText: ['EXPRESS PARK VIEW', 'NIMBUS REALTY'],
        visualClues: ['turquoise swimming pool', 'rooftop solar panels'],
        lat: 28.432211,
        lon: 77.504362,
        searchConfidence: 0.91,
        summary: 'Located Express Park View residential complex via gate signage.',
      }),
      '```',
    ].join('\n');

    const parsed = parseStage1SearchText(raw);
    assert.equal(parsed.placeName, 'Express Park View, Sector CHI V, Greater Noida');
    assert.deepEqual(parsed.detectedText, ['EXPRESS PARK VIEW', 'NIMBUS REALTY']);
    assert.equal(parsed.lat, 28.432211);
    assert.equal(parsed.lon, 77.504362);
    assert.equal(parsed.searchConfidence, 0.91);
  });

  it('rejects out-of-range coordinates gracefully', () => {
    const parsed = parseStage1SearchText('{"lat": 140.5, "lon": 77.5, "searchConfidence": 0.8}');
    assert.equal(parsed.lat, null);
    assert.equal(parsed.lon, null);
  });
});

describe('extractGroundingSources', () => {
  it('deduplicates and filters valid HTTP(S) grounding chunks', () => {
    const sources = extractGroundingSources([
      { web: { uri: 'https://example.com/place', title: 'Express Park View' } },
      { web: { uri: 'https://example.com/place', title: 'Duplicate' } },
      { web: { uri: 'javascript:alert(1)', title: 'Bad URI' } },
      { maps: { uri: 'https://maps.google.com/?cid=123', title: 'Google Maps Pin' } },
    ]);
    assert.equal(sources.length, 2);
    assert.equal(sources[0].title, 'Express Park View');
    assert.equal(sources[1].title, 'Google Maps Pin');
  });
});

describe('resolveRefinedMapMatch', () => {
  it('computes refined sub-tile lat/lon inside the winning Earth tile bounds and ranks top-5 candidates', () => {
    const tiles = buildEarthTileGrid({ lat: 28.432211, lon: 77.504362 }, 18, 1);
    const resolved = resolveRefinedMapMatch(
      tiles,
      {
        bestTileIndex: 4,
        subTileX: 0.25,
        subTileY: 0.75,
        confidence: 0.86,
        uncertaintyM: 22.5,
        headingDeg: 135,
        reasoning: 'Pool geometry and adjacent curved service road match tile #4.',
        tileScores: [
          { tileIndex: 4, score: 0.93 },
          { tileIndex: 5, score: 0.62 },
          { tileIndex: 1, score: 0.51 },
          { tileIndex: 3, score: 0.44 },
          { tileIndex: 7, score: 0.39 },
        ],
      },
      { lat: 28.432211, lon: 77.504362 },
    );

    const [[south, west], [north, east]] = tiles[4].bounds;
    assert.ok(resolved.lat >= south && resolved.lat <= north);
    assert.ok(resolved.lon >= west && resolved.lon <= east);
    assert.equal(resolved.satelliteCandidates.length, 5);
    assert.equal(resolved.satelliteCandidates[0].tileX, tiles[4].tileX);
    assert.equal(resolved.satelliteCandidates[0].score, 0.93);
    assert.equal(resolved.confidence, 0.86);
    assert.equal(resolved.uncertaintyM, 22.5);
    assert.equal(resolved.headingDeg, 135);
  });
});
