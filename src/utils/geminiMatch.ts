import type { LatLon, SatelliteCandidate } from '../types/skymatch';
import {
  getTileBounds,
  haversineMeters,
  latLonToTileXY,
  tileCenterLatLon,
  tileXYToLatLon,
} from './geo';

const DEFAULT_PUBLIC_EARTH_TILE_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export interface GeminiGridTile {
  tileIndex: number;
  tileX: number;
  tileY: number;
  tileZ: number;
  lat: number;
  lon: number;
  bounds: [[number, number], [number, number]];
  tileUrl: string;
}

export type GeminiLocationSource =
  | 'exif_gps'
  | 'gemini_search_tile_refined'
  | 'gemini_search_geocoded'
  | 'gemini_search'
  | 'local_tile_match';

export interface GeminiStage1SearchResult {
  placeName: string | null;
  geocodingQuery: string | null;
  cameraViewType: 'nadir_aerial' | 'oblique_aerial' | 'street_level' | 'unknown';
  detectedText: string[];
  visualClues: string[];
  lat: number | null;
  lon: number | null;
  searchConfidence: number;
  summary: string;
}

export interface GeocodedCandidate {
  provider: 'nominatim' | 'esri';
  lat: number;
  lon: number;
  displayName: string;
  isSpecific: boolean;
  score: number;
}

export interface GeminiStage2TileScore {
  tileIndex: number;
  score: number;
  matchedFeatures?: string[];
}

export interface GeminiStage2MatchPayload {
  bestTileIndex: number;
  visualMatchFound: boolean;
  subTileX?: number;
  subTileY?: number;
  confidence: number;
  uncertaintyM: number;
  headingDeg?: number | null;
  placeName?: string;
  reasoning: string;
  tileScores?: GeminiStage2TileScore[];
}

export interface GeminiMapMatchResponse {
  lat: number;
  lon: number;
  uncertaintyM: number;
  confidence: number;
  headingDeg: number | null;
  placeName: string;
  detectedText: string[];
  visualClues: string[];
  reasoning: string;
  matchedTileIndex: number;
  searchUsedCenter: LatLon;
  usedGlobalDiscovery: boolean;
  locationSource: GeminiLocationSource;
  satelliteCandidates: SatelliteCandidate[];
  groundingSources: Array<{ title: string; uri: string }>;
  latencyMs: number;
  model: string;
}

function isValidCoordinatePair(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -85 &&
    lat <= 85 &&
    lon >= -180 &&
    lon <= 180 &&
    !(Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
  );
}

/**
 * Validates that a custom satellite tile URL template uses HTTPS, includes {z}/{x}/{y},
 * and does not target private/loopback/link-local addresses (SSRF defense).
 */
export function isSafePublicTileTemplate(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (!/\{z\}/i.test(trimmed) || !/\{x\}/i.test(trimmed) || !/\{y\}/i.test(trimmed)) {
    return false;
  }

  const probe = trimmed
    .replace(/\{z\}/gi, '18')
    .replace(/\{x\}/gi, '1')
    .replace(/\{y\}/gi, '1')
    .replace(/\{s\}/gi, 'a');

  let parsed: URL;
  try {
    parsed = new URL(probe);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('[')
  ) {
    return false;
  }

  // Reject private IPv4 ranges and cloud metadata IP
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Builds a (2*radius+1)x(2*radius+1) grid of satellite tiles centered on `center`.
 * Default radius=1 creates a 3x3 grid (9 tiles) where tileIndex 4 is the center tile.
 */
export function buildEarthTileGrid(
  center: LatLon,
  zoom: number,
  radius = 1,
  customSatelliteUrl?: string | null,
): GeminiGridTile[] {
  const safeZoom = Math.max(12, Math.min(20, Math.round(zoom)));
  const safeRadius = Math.max(0, Math.min(3, Math.round(radius)));
  const template = isSafePublicTileTemplate(customSatelliteUrl)
    ? customSatelliteUrl!.trim()
    : DEFAULT_PUBLIC_EARTH_TILE_TEMPLATE;

  const centerTile = latLonToTileXY(center.lat, center.lon, safeZoom);
  const maxIndex = Math.pow(2, safeZoom);
  const tiles: GeminiGridTile[] = [];
  let tileIndex = 0;

  for (let dy = -safeRadius; dy <= safeRadius; dy++) {
    for (let dx = -safeRadius; dx <= safeRadius; dx++) {
      const x = ((centerTile.x + dx) % maxIndex + maxIndex) % maxIndex;
      const y = Math.max(0, Math.min(maxIndex - 1, centerTile.y + dy));
      const tileCenter = tileCenterLatLon(x, y, safeZoom);
      const bounds = getTileBounds(x, y, safeZoom);
      const tileUrl = template
        .replace(/\{z\}/gi, String(safeZoom))
        .replace(/\{x\}/gi, String(x))
        .replace(/\{y\}/gi, String(y))
        .replace(/\{s\}/gi, 'a');

      tiles.push({
        tileIndex,
        tileX: x,
        tileY: y,
        tileZ: safeZoom,
        lat: Number(tileCenter.lat.toFixed(7)),
        lon: Number(tileCenter.lon.toFixed(7)),
        bounds,
        tileUrl,
      });
      tileIndex += 1;
    }
  }

  return tiles;
}

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => v.length > 0),
    ),
  ).slice(0, 12);
}

/**
 * Parses the fenced or raw JSON geolocation response returned by Stage 1 Gemini Search Grounding.
 */
export function parseStage1SearchText(rawText: string): GeminiStage1SearchResult {
  const empty: GeminiStage1SearchResult = {
    placeName: null,
    geocodingQuery: null,
    cameraViewType: 'unknown',
    detectedText: [],
    visualClues: [],
    lat: null,
    lon: null,
    searchConfidence: 0,
    summary: '',
  };

  if (!rawText || typeof rawText !== 'string') return empty;

  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidateJson = fencedMatch
    ? fencedMatch[1].trim()
    : (() => {
        const firstBrace = rawText.indexOf('{');
        const lastBrace = rawText.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          return rawText.slice(firstBrace, lastBrace + 1);
        }
        return '';
      })();

  if (!candidateJson) {
    return {
      ...empty,
      summary: rawText.trim().slice(0, 260),
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(candidateJson) as Record<string, unknown>;
  } catch {
    return {
      ...empty,
      summary: rawText.trim().slice(0, 260),
    };
  }

  const placeName =
    typeof parsed.placeName === 'string' && parsed.placeName.trim().length > 0
      ? parsed.placeName.trim()
      : null;
  const geocodingQuery =
    typeof parsed.geocodingQuery === 'string' && parsed.geocodingQuery.trim().length > 0
      ? parsed.geocodingQuery.trim()
      : null;

  const rawView = typeof parsed.cameraViewType === 'string' ? parsed.cameraViewType.trim() : '';
  const cameraViewType: GeminiStage1SearchResult['cameraViewType'] =
    rawView === 'nadir_aerial' || rawView === 'oblique_aerial' || rawView === 'street_level'
      ? rawView
      : 'unknown';

  const latNum = typeof parsed.lat === 'number' ? parsed.lat : Number(parsed.lat);
  const lonNum = typeof parsed.lon === 'number' ? parsed.lon : Number(parsed.lon);
  const hasValidCoords =
    parsed.lat !== null &&
    parsed.lat !== undefined &&
    parsed.lon !== null &&
    parsed.lon !== undefined &&
    isValidCoordinatePair(latNum, lonNum);

  const rawConf = Number(parsed.searchConfidence);
  const searchConfidence = Number.isFinite(rawConf)
    ? Math.max(0, Math.min(1, Number(rawConf.toFixed(3))))
    : hasValidCoords
      ? 0.65
      : 0;

  const summary =
    typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 400) : '';

  return {
    placeName,
    geocodingQuery,
    cameraViewType,
    detectedText: normalizeStringArray(parsed.detectedText),
    visualClues: normalizeStringArray(parsed.visualClues),
    lat: hasValidCoords ? Number(latNum.toFixed(7)) : null,
    lon: hasValidCoords ? Number(lonNum.toFixed(7)) : null,
    searchConfidence,
    summary,
  };
}

/**
 * Reconciles Stage 1 Gemini coordinates with real-world geocoder candidates (OSM Nominatim / Esri).
 * - Adopts specific POI geocoder coordinates when Stage 1 omitted coords or gave approximate coords.
 * - Preserves high-precision Stage 1 coordinates if the geocoder only resolved a coarse city/region.
 */
export function reconcileStage1WithGeocoders(
  stage1: GeminiStage1SearchResult,
  candidates: GeocodedCandidate[],
): {
  lat: number | null;
  lon: number | null;
  usedGeocoder: boolean;
  geocoderProvider: 'nominatim' | 'esri' | null;
  effectiveConfidence: number;
} {
  const validCandidates = candidates
    .filter((c) => isValidCoordinatePair(c.lat, c.lon))
    .sort((a, b) => {
      if (a.isSpecific !== b.isSpecific) return a.isSpecific ? -1 : 1;
      return b.score - a.score;
    });

  const bestCandidate = validCandidates[0] ?? null;
  const hasStage1Coords =
    stage1.lat !== null &&
    stage1.lon !== null &&
    isValidCoordinatePair(stage1.lat, stage1.lon);

  if (!bestCandidate) {
    return {
      lat: hasStage1Coords ? stage1.lat : null,
      lon: hasStage1Coords ? stage1.lon : null,
      usedGeocoder: false,
      geocoderProvider: null,
      effectiveConfidence: stage1.searchConfidence,
    };
  }

  if (!hasStage1Coords) {
    const conf = bestCandidate.isSpecific
      ? Math.max(stage1.searchConfidence, Math.min(0.92, bestCandidate.score))
      : Math.max(stage1.searchConfidence, Math.min(0.65, bestCandidate.score * 0.75));
    return {
      lat: Number(bestCandidate.lat.toFixed(7)),
      lon: Number(bestCandidate.lon.toFixed(7)),
      usedGeocoder: true,
      geocoderProvider: bestCandidate.provider,
      effectiveConfidence: Number(conf.toFixed(3)),
    };
  }

  // Both Stage 1 and geocoder returned coordinates.
  if (!bestCandidate.isSpecific) {
    // Do not downgrade a pinpoint Stage 1 coordinate to a coarse city/country centroid.
    return {
      lat: stage1.lat,
      lon: stage1.lon,
      usedGeocoder: false,
      geocoderProvider: null,
      effectiveConfidence: stage1.searchConfidence,
    };
  }

  // Prefer the specific geocoder POI centroid when it is consistent with Stage 1 (within 25 km)
  // or when Stage 1 confidence is moderate.
  const distMeters = haversineMeters(
    stage1.lat!,
    stage1.lon!,
    bestCandidate.lat,
    bestCandidate.lon,
  );
  if (distMeters <= 25_000 || stage1.searchConfidence < 0.85) {
    return {
      lat: Number(bestCandidate.lat.toFixed(7)),
      lon: Number(bestCandidate.lon.toFixed(7)),
      usedGeocoder: true,
      geocoderProvider: bestCandidate.provider,
      effectiveConfidence: Number(
        Math.max(stage1.searchConfidence, Math.min(0.95, bestCandidate.score)).toFixed(3),
      ),
    };
  }

  return {
    lat: stage1.lat,
    lon: stage1.lon,
    usedGeocoder: false,
    geocoderProvider: null,
    effectiveConfidence: stage1.searchConfidence,
  };
}

/**
 * Extracts and deduplicates HTTP(S) Google Search grounding sources from Gemini response metadata.
 */
export function extractGroundingSources(
  chunks: unknown,
): Array<{ title: string; uri: string }> {
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const sources: Array<{ title: string; uri: string }> = [];

  for (const chunk of chunks) {
    const web = (chunk as { web?: { uri?: unknown; title?: unknown } })?.web;
    if (!web || typeof web.uri !== 'string') continue;
    const uri = web.uri.trim();
    if (!/^https?:\/\//i.test(uri) || seen.has(uri)) continue;
    seen.add(uri);
    const title =
      typeof web.title === 'string' && web.title.trim().length > 0
        ? web.title.trim()
        : uri;
    sources.push({ title, uri });
  }

  return sources.slice(0, 8);
}

/**
 * Resolves the final refined map coordinate and ranked satellite candidates from Stage 2 output.
 */
export function resolveRefinedMapMatch(
  tiles: GeminiGridTile[],
  stage2: GeminiStage2MatchPayload,
  targetCenter: LatLon,
  options?: {
    forceExactCenter?: boolean;
    preserveExactCenterWhenUnverified?: boolean;
    minTileScoreForRefinement?: number;
  },
): {
  lat: number;
  lon: number;
  confidence: number;
  uncertaintyM: number;
  headingDeg: number | null;
  reasoning: string;
  matchedTileIndex: number;
  usedTileRefinement: boolean;
  satelliteCandidates: SatelliteCandidate[];
} {
  const minScore = options?.minTileScoreForRefinement ?? 0.6;
  const scoreMap = new Map<number, number>();
  for (const item of stage2.tileScores ?? []) {
    if (typeof item.tileIndex === 'number' && Number.isFinite(item.score)) {
      scoreMap.set(item.tileIndex, Math.max(0, Math.min(1, item.score)));
    }
  }

  const centerTile =
    tiles.find((t) => t.tileIndex === 4) ?? tiles[Math.floor(tiles.length / 2)] ?? tiles[0];
  const requestedBest = tiles.find((t) => t.tileIndex === stage2.bestTileIndex) ?? centerTile;
  const bestTileScore = scoreMap.get(requestedBest.tileIndex) ?? stage2.confidence ?? 0.5;

  const canRefine =
    !options?.forceExactCenter &&
    Boolean(stage2.visualMatchFound) &&
    bestTileScore >= minScore;

  const shouldUseTileCoords =
    canRefine ||
    (!options?.forceExactCenter && !options?.preserveExactCenterWhenUnverified);

  let lat = targetCenter.lat;
  let lon = targetCenter.lon;
  let usedTileRefinement = false;

  if (shouldUseTileCoords && requestedBest) {
    const subX =
      typeof stage2.subTileX === 'number' && Number.isFinite(stage2.subTileX)
        ? Math.max(0.05, Math.min(0.95, stage2.subTileX))
        : 0.5;
    const subY =
      typeof stage2.subTileY === 'number' && Number.isFinite(stage2.subTileY)
        ? Math.max(0.05, Math.min(0.95, stage2.subTileY))
        : 0.5;
    const refined = tileXYToLatLon(
      requestedBest.tileX + subX,
      requestedBest.tileY + subY,
      requestedBest.tileZ,
    );
    if (isValidCoordinatePair(refined.lat, refined.lon)) {
      lat = Number(refined.lat.toFixed(7));
      lon = Number(refined.lon.toFixed(7));
      usedTileRefinement = Boolean(canRefine);
    }
  }

  const confidence = Number(
    Math.max(0.05, Math.min(0.98, Number(stage2.confidence) || 0.5)).toFixed(3),
  );
  const uncertaintyM = Number(
    Math.max(12, Math.min(250, Number(stage2.uncertaintyM) || 45)).toFixed(1),
  );
  const headingDeg =
    typeof stage2.headingDeg === 'number' &&
    Number.isFinite(stage2.headingDeg) &&
    stage2.headingDeg >= 0
      ? Number((((stage2.headingDeg % 360) + 360) % 360).toFixed(1))
      : null;

  const satelliteCandidates: SatelliteCandidate[] = tiles
    .map((tile) => {
      const score = Number((scoreMap.get(tile.tileIndex) ?? 0.1).toFixed(3));
      return {
        id: `gemini-tile-${tile.tileZ}-${tile.tileX}-${tile.tileY}`,
        tileX: tile.tileX,
        tileY: tile.tileY,
        tileZ: tile.tileZ,
        lat: tile.lat,
        lon: tile.lon,
        score,
        bounds: tile.bounds,
        tileUrl: tile.tileUrl,
      };
    })
    .sort((a, b) => b.score - a.score);

  return {
    lat,
    lon,
    confidence,
    uncertaintyM,
    headingDeg,
    reasoning:
      typeof stage2.reasoning === 'string' && stage2.reasoning.trim().length > 0
        ? stage2.reasoning.trim()
        : 'Matched photo against Earth satellite map tiles.',
    matchedTileIndex: requestedBest?.tileIndex ?? 4,
    usedTileRefinement,
    satelliteCandidates,
  };
}
