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
    assert.equal(isSafePublicTileTemplate('https://169.254.169.254/latest/{z}/{x}/{y}'), false);
    assert.equal(isSafePublicTileTemplate('https://10.0.0.5/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://192.168.1.10/{z}/{x}/{y}.png'), false);
    assert.equal(isSafePublicTileTemplate('https://example.com/missing-placeholders.png'), false);
  });
});

describe('buildEarthTileGrid', () => {
  it('generates a 3x3 grid of 9 Earth tiles with valid geographic bounds', () => {
    const tiles = buildEarthTileGrid({ lat: 28.612933, lon: 77.229493 }, 18, 1);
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
  it('parses fenced JSON geolocation payloads including geocodingQuery and cameraViewType', () => {
    const raw = [
      'Based on the monument arch, this is India Gate in New Delhi.',
      '```json',
      JSON.stringify({
        placeName: 'India Gate, New Delhi',
        geocodingQuery: 'India Gate, Kartavya Path, New Delhi, India',
        cameraViewType: 'street_level',
        detectedText: ['INDIA'],
        visualClues: ['sandstone triumphal arch', 'circular roundabout lawn'],
        lat: 28.6129,
        lon: 77.2295,
        searchConfidence: 0.94,
        summary: 'Identified India Gate war memorial in central New Delhi.',
      }),
      '```',
    ].join('\n');

    const parsed = parseStage1SearchText(raw);
    assert.equal(parsed.placeName, 'India Gate, New Delhi');
    assert.equal(parsed.geocodingQuery, 'India Gate, Kartavya Path, New Delhi, India');
    assert.equal(parsed.cameraViewType, 'street_level');
    assert.deepEqual(parsed.detectedText, ['INDIA']);
    assert.equal(parsed.lat, 28.6129);
    assert.equal(parsed.lon, 77.2295);
    assert.equal(parsed.searchConfidence, 0.94);
  });

  it('rejects out-of-range and (0, 0) coordinates gracefully', () => {
    const parsed1 = parseStage1SearchText('{"lat": 140.5, "lon": 77.5, "searchConfidence": 0.8}');
    assert.equal(parsed1.lat, null);
    assert.equal(parsed1.lon, null);

    const parsed2 = parseStage1SearchText('{"lat": 0, "lon": 0, "searchConfidence": 0.8}');
    assert.equal(parsed2.lat, null);
    assert.equal(parsed2.lon, null);
  });
});

describe('reconcileStage1WithGeocoders', () => {
  it('adopts exact POI geocoder coordinates when Stage 1 identifies a place name without coords', () => {
    const res = reconcileStage1WithGeocoders(
      {
        placeName: 'India Gate, New Delhi',
        geocodingQuery: 'India Gate, New Delhi, India',
        cameraViewType: 'street_level',
        detectedText: [],
        visualClues: [],
        lat: null,
        lon: null,
        searchConfidence: 0.82,
        summary: '',
      },
      [
        {
          provider: 'nominatim',
          lat: 28.6129332,
          lon: 77.2294928,
          displayName: 'India Gate, New Delhi',
          isSpecific: true,
          score: 0.92,
        },
      ],
    );

    assert.equal(res.usedGeocoder, true);
    assert.equal(res.geocoderProvider, 'nominatim');
    assert.equal(res.lat, 28.6129332);
    assert.equal(res.lon, 77.2294928);
  });

  it('refines approximate Stage 1 coordinates with exact specific geocoder POI centroid', () => {
    const res = reconcileStage1WithGeocoders(
      {
        placeName: 'India Gate, New Delhi',
        geocodingQuery: 'India Gate, New Delhi, India',
        cameraViewType: 'street_level',
        detectedText: [],
        visualClues: [],
        lat: 28.61,
        lon: 77.23,
        searchConfidence: 0.85,
        summary: '',
      },
      [
        {
          provider: 'nominatim',
          lat: 28.6129332,
          lon: 77.2294928,
          displayName: 'India Gate, New Delhi',
          isSpecific: true,
          score: 0.91,
        },
      ],
    );

    assert.equal(res.usedGeocoder, true);
    assert.equal(res.lat, 28.6129332);
    assert.equal(res.lon, 77.2294928);
  });

  it('preserves high-precision Stage 1 coordinates when geocoder only finds a coarse locality', () => {
    const res = reconcileStage1WithGeocoders(
      {
        placeName: 'Small Park Bench, New Delhi',
        geocodingQuery: 'New Delhi, India',
        cameraViewType: 'oblique_aerial',
        detectedText: [],
        visualClues: [],
        lat: 28.612945,
        lon: 77.229512,
        searchConfidence: 0.88,
        summary: '',
      },
      [
        {
          provider: 'esri',
          lat: 28.6448,
          lon: 77.2167,
          displayName: 'New Delhi, India',
          isSpecific: false,
          score: 0.85,
        },
      ],
    );

    assert.equal(res.usedGeocoder, false);
    assert.equal(res.lat, 28.612945);
    assert.equal(res.lon, 77.229512);
  });
});

describe('extractGroundingSources', () => {
  it('deduplicates and filters valid HTTP(S) grounding chunks', () => {
    const sources = extractGroundingSources([
      { web: { uri: 'https://example.com/place', title: 'India Gate' } },
      { web: { uri: 'https://example.com/place', title: 'Duplicate' } },
      { web: { uri: 'javascript:alert(1)', title: 'Bad URI' } },
      { maps: { uri: 'https://maps.google.com/?cid=123', title: 'Google Maps Pin' } },
    ]);
    assert.equal(sources.length, 2);
    assert.equal(sources[0].title, 'India Gate');
    assert.equal(sources[1].title, 'Google Maps Pin');
  });
});

describe('resolveRefinedMapMatch', () => {
  it('computes refined sub-tile lat/lon when visualMatchFound is true and score is high', () => {
    const tiles = buildEarthTileGrid({ lat: 28.612933, lon: 77.229493 }, 18, 1);
    const resolved = resolveRefinedMapMatch(
      tiles,
      {
        bestTileIndex: 4,
        visualMatchFound: true,
        subTileX: 0.25,
        subTileY: 0.75,
        confidence: 0.86,
        uncertaintyM: 22.5,
        headingDeg: 135,
        reasoning: 'Circular lawn and radial avenues match tile #4.',
        tileScores: [
          { tileIndex: 4, score: 0.93 },
          { tileIndex: 5, score: 0.62 },
          { tileIndex: 1, score: 0.51 },
          { tileIndex: 3, score: 0.44 },
          { tileIndex: 7, score: 0.39 },
        ],
      },
      { lat: 28.612933, lon: 77.229493 },
      { preserveExactCenterWhenUnverified: true },
    );

    const [[south, west], [north, east]] = tiles[4].bounds;
    assert.equal(resolved.usedTileRefinement, true);
    assert.ok(resolved.lat >= south && resolved.lat <= north);
    assert.ok(resolved.lon >= west && resolved.lon <= east);
    assert.equal(resolved.satelliteCandidates.length, 5);
    assert.equal(resolved.satelliteCandidates[0].tileX, tiles[4].tileX);
    assert.equal(resolved.satelliteCandidates[0].score, 0.93);
  });

  it('preserves exact geocoded/EXIF center when Stage 2 does not visually match a satellite tile', () => {
    const exactCenter = { lat: 28.6129332, lon: 77.2294928 };
    const tiles = buildEarthTileGrid(exactCenter, 18, 1);
    const resolved = resolveRefinedMapMatch(
      tiles,
      {
        bestTileIndex: 0,
        visualMatchFound: false,
        subTileX: 0.1,
        subTileY: 0.1,
        confidence: 0.2,
        uncertaintyM: 200,
        reasoning: 'Street-level photo cannot be visually matched to rooftops.',
        tileScores: [{ tileIndex: 0, score: 0.25 }],
      },
      exactCenter,
      { preserveExactCenterWhenUnverified: true },
    );

    assert.equal(resolved.usedTileRefinement, false);
    assert.equal(resolved.lat, 28.6129332);
    assert.equal(resolved.lon, 77.2294928);
  });
});
