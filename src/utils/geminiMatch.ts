import type { LatLon, SatelliteCandidate } from '../types/skymatch';
import { getTileBounds, haversineMeters, latLonToTileXY, tileCenterLatLon } from './geo';

export const DEFAULT_EARTH_SATELLITE_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export interface GeminiGroundingSource {
  title: string;
  uri: string;
}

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

export type CameraViewType = 'nadir_aerial' | 'oblique_aerial' | 'street_level' | 'unknown';

export type GeminiLocationSource =
  | 'exif_gps'
  | 'gemini_search_geocoded'
  | 'gemini_search_tile_refined'
  | 'gemini_search'
  | 'local_tile_match';

export interface GeminiStage1SearchResult {
  placeName: string | null;
  geocodingQuery: string | null;
  cameraViewType: CameraViewType;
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
  /** True when the candidate points to a specific building, monument, POI, street, or address rather than a broad city/state. */
  isSpecific: boolean;
  /** Normalized quality score in [0, 1]. */
  score: number;
}

export interface GeminiStage2TileRanking {
  tileIndex: number;
  score: number;
  matchedFeatures?: string[];
}

export interface GeminiStage2MatchPayload {
  bestTileIndex: number;
  visualMatchFound?: boolean;
  subTileX?: number;
  subTileY?: number;
  confidence: number;
  uncertaintyM: number;
  headingDeg?: number | null;
  placeName?: string;
  reasoning: string;
  tileScores: GeminiStage2TileRanking[];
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
  groundingSources: GeminiGroundingSource[];
  latencyMs: number;
  model: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function countDecimalPlaces(val: number): number {
  const s = String(val);
  const dot = s.indexOf('.');
  if (dot < 0) return 0;
  return s.slice(dot + 1).replace(/0+$/, '').length;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv6 private / link-local ranges
  if (lower.includes(':')) {
    if (
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower === '::' ||
      lower === '::1'
    ) {
      return true;
    }
  }

  // IPv4 literal checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

/**
 * Validates that a custom XYZ tile template is safe for server-side fetching
 * (HTTPS only, public host, contains {z}, {x}, {y} placeholders).
 */
export function isSafePublicTileTemplate(templateUrl: string): boolean {
  const trimmed = templateUrl.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (!trimmed.includes('{z}') || !trimmed.includes('{x}') || !trimmed.includes('{y}')) {
    return false;
  }

  const sampleUrl = trimmed
    .replaceAll('{z}', '18')
    .replaceAll('{x}', '100')
    .replaceAll('{y}', '100')
    .replaceAll('{s}', 'a');

  try {
    const parsed = new URL(sampleUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrLocalHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function resolveSafeEarthTileUrl(
  x: number,
  y: number,
  z: number,
  customTemplate?: string | null,
): string {
  const template =
    customTemplate && isSafePublicTileTemplate(customTemplate)
      ? customTemplate.trim()
      : DEFAULT_EARTH_SATELLITE_TEMPLATE;

  return template
    .replaceAll('{z}', String(z))
    .replaceAll('{x}', String(x))
    .replaceAll('{y}', String(y))
    .replaceAll('{s}', 'a');
}

/**
 * Builds a square grid of Earth satellite tiles (default 3x3 = 9 tiles) around center.
 */
export function buildEarthTileGrid(
  center: LatLon,
  zoom: number,
  gridRadius = 1,
  customTemplate?: string | null,
): GeminiGridTile[] {
  const safeZoom = Math.max(12, Math.min(19, Math.round(zoom)));
  const safeRadius = Math.max(1, Math.min(2, Math.round(gridRadius)));
  const maxTileIdx = (1 << safeZoom) - 1;
  const centerTile = latLonToTileXY(center.lat, center.lon, safeZoom);

  const tiles: GeminiGridTile[] = [];
  let idx = 0;
  for (let dy = -safeRadius; dy <= safeRadius; dy++) {
    for (let dx = -safeRadius; dx <= safeRadius; dx++) {
      const tileX = ((centerTile.x + dx) % (maxTileIdx + 1) + (maxTileIdx + 1)) % (maxTileIdx + 1);
      const tileY = clamp(centerTile.y + dy, 0, maxTileIdx);
      const tileCenter = tileCenterLatLon(tileX, tileY, safeZoom);
      const bounds = getTileBounds(tileX, tileY, safeZoom);
      tiles.push({
        tileIndex: idx,
        tileX,
        tileY,
        tileZ: safeZoom,
        lat: tileCenter.lat,
        lon: tileCenter.lon,
        bounds,
        tileUrl: resolveSafeEarthTileUrl(tileX, tileY, safeZoom, customTemplate),
      });
      idx += 1;
    }
  }
  return tiles;
}

function tryParseJsonCandidate(candidate: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed snippet
  }
  return null;
}

function normalizeCameraViewType(raw: unknown): CameraViewType {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'nadir_aerial' || normalized === 'nadir' || normalized === 'top_down') {
    return 'nadir_aerial';
  }
  if (normalized === 'oblique_aerial' || normalized === 'aerial') {
    return 'oblique_aerial';
  }
  if (normalized === 'street_level' || normalized === 'ground' || normalized === 'street') {
    return 'street_level';
  }
  return 'unknown';
}

/**
 * Parses Stage 1 Google Search-grounded text output from Gemini into validated coordinates & clues.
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
    summary: rawText.trim().slice(0, 320),
  };

  if (!rawText || !rawText.trim()) return empty;

  let obj: Record<string, unknown> | null = tryParseJsonCandidate(rawText.trim());

  if (!obj) {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
    if (fenced?.[1]) {
      obj = tryParseJsonCandidate(fenced[1].trim());
    }
  }

  if (!obj) {
    const firstBrace = rawText.indexOf('{');
    const lastBrace = rawText.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      obj = tryParseJsonCandidate(rawText.slice(firstBrace, lastBrace + 1));
    }
  }

  if (!obj) return empty;

  const rawLat = typeof obj.lat === 'number' ? obj.lat : Number(obj.lat);
  const rawLon = typeof obj.lon === 'number' ? obj.lon : Number(obj.lon);
  const validCoords =
    obj.lat !== null &&
    obj.lon !== null &&
    obj.lat !== '' &&
    obj.lon !== '' &&
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLon) &&
    rawLat >= -85 &&
    rawLat <= 85 &&
    rawLon >= -180 &&
    rawLon <= 180 &&
    !(Math.abs(rawLat) < 1e-6 && Math.abs(rawLon) < 1e-6);

  const rawConf =
    typeof obj.searchConfidence === 'number'
      ? obj.searchConfidence
      : typeof obj.confidence === 'number'
        ? obj.confidence
        : Number(obj.searchConfidence ?? obj.confidence ?? 0);

  const toStringList = (val: unknown): string[] =>
    Array.isArray(val)
      ? val
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
          .slice(0, 10)
      : [];

  const placeName =
    typeof obj.placeName === 'string' && obj.placeName.trim().length > 0
      ? obj.placeName.trim()
      : null;

  const geocodingQuery =
    typeof obj.geocodingQuery === 'string' && obj.geocodingQuery.trim().length > 0
      ? obj.geocodingQuery.trim()
      : placeName;

  return {
    placeName,
    geocodingQuery,
    cameraViewType: normalizeCameraViewType(obj.cameraViewType),
    detectedText: toStringList(obj.detectedText),
    visualClues: toStringList(obj.visualClues),
    lat: validCoords ? rawLat : null,
    lon: validCoords ? rawLon : null,
    searchConfidence: Number.isFinite(rawConf) ? clamp(rawConf, 0, 1) : 0,
    summary:
      typeof obj.summary === 'string' && obj.summary.trim().length > 0
        ? obj.summary.trim()
        : empty.summary,
  };
}

/**
 * Reconciles Gemini Stage 1 search coordinates with live real-world geocoder candidates
 * (OSM Nominatim & Esri World Geocoder) so landmark/building pins land on the exact physical spot.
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
  const validCandidates = candidates.filter(
    (c) =>
      Number.isFinite(c.lat) &&
      Number.isFinite(c.lon) &&
      c.lat >= -85 &&
      c.lat <= 85 &&
      c.lon >= -180 &&
      c.lon <= 180 &&
      c.score >= 0.45,
  );

  // Rank: prefer specific POI/building/address hits, then Nominatim exact centroids, then score
  const sorted = [...validCandidates].sort((a, b) => {
    if (a.isSpecific !== b.isSpecific) return a.isSpecific ? -1 : 1;
    const scoreDiff = b.score - a.score;
    if (Math.abs(scoreDiff) > 0.08) return scoreDiff;
    if (a.provider !== b.provider) return a.provider === 'nominatim' ? -1 : 1;
    return scoreDiff;
  });

  const best = sorted[0] ?? null;

  // Case 1: Stage 1 identified the place name but returned no coordinates — adopt geocoder hit
  if (stage1.lat === null || stage1.lon === null) {
    if (best && (stage1.searchConfidence >= 0.3 || Boolean(stage1.placeName))) {
      return {
        lat: Number(best.lat.toFixed(7)),
        lon: Number(best.lon.toFixed(7)),
        usedGeocoder: true,
        geocoderProvider: best.provider,
        effectiveConfidence: clamp(
          Math.max(stage1.searchConfidence, best.isSpecific ? 0.78 : 0.6),
          0,
          0.95,
        ),
      };
    }
    return {
      lat: null,
      lon: null,
      usedGeocoder: false,
      geocoderProvider: null,
      effectiveConfidence: stage1.searchConfidence,
    };
  }

  // Case 2: Stage 1 returned coordinates — check if geocoder gives a sharper, consistent location
  if (best) {
    const stage1Center: LatLon = { lat: stage1.lat, lon: stage1.lon };
    const distM = haversineMeters(stage1.lat, stage1.lon, best.lat, best.lon);
    const stage1Decimals = Math.min(
      countDecimalPlaces(stage1.lat),
      countDecimalPlaces(stage1.lon),
    );
    const stage1IsCoarse = stage1Decimals <= 2 || stage1.searchConfidence < 0.72;

    // Prefer specific building/POI geocoder coordinate when consistent with Stage 1 region
    if (best.isSpecific && (distM <= 35_000 || (stage1IsCoarse && distM <= 150_000))) {
      return {
        lat: Number(best.lat.toFixed(7)),
        lon: Number(best.lon.toFixed(7)),
        usedGeocoder: true,
        geocoderProvider: best.provider,
        effectiveConfidence: clamp(Math.max(stage1.searchConfidence, 0.8), 0, 0.96),
      };
    }

    // Even a non-specific geocoder hit helps if Stage 1 had coarse rounded coords and they agree closely
    if (stage1IsCoarse && distM <= 15_000) {
      return {
        lat: Number(best.lat.toFixed(7)),
        lon: Number(best.lon.toFixed(7)),
        usedGeocoder: true,
        geocoderProvider: best.provider,
        effectiveConfidence: clamp(Math.max(stage1.searchConfidence, 0.65), 0, 0.9),
      };
    }
  }

  return {
    lat: Number(stage1.lat.toFixed(7)),
    lon: Number(stage1.lon.toFixed(7)),
    usedGeocoder: false,
    geocoderProvider: null,
    effectiveConfidence: stage1.searchConfidence,
  };
}

/**
 * Extracts deduplicated valid HTTP(S) web/maps source links from Gemini groundingChunks.
 */
export function extractGroundingSources(groundingChunks: unknown): GeminiGroundingSource[] {
  if (!Array.isArray(groundingChunks)) return [];
  const seen = new Set<string>();
  const results: GeminiGroundingSource[] = [];

  for (const chunk of groundingChunks) {
    if (!chunk || typeof chunk !== 'object') continue;
    const record = chunk as Record<string, unknown>;
    const web = record.web as { uri?: unknown; title?: unknown } | undefined;
    const maps = record.maps as { uri?: unknown; title?: unknown } | undefined;
    const sourceObj = web ?? maps;
    if (!sourceObj || typeof sourceObj.uri !== 'string') continue;

    try {
      const parsed = new URL(sourceObj.uri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (seen.has(parsed.href)) continue;
      seen.add(parsed.href);
      const fallbackTitle = parsed.hostname.replace(/^www\./, '');
      results.push({
        uri: parsed.href,
        title:
          typeof sourceObj.title === 'string' && sourceObj.title.trim().length > 0
            ? sourceObj.title.trim()
            : fallbackTitle,
      });
    } catch {
      // skip invalid URLs
    }
  }

  return results.slice(0, 8);
}

export interface ResolveRefinedMatchOptions {
  /** Always keep fallbackCenter directly (e.g., exact EXIF GPS or street-level geocoded POI). */
  forceExactCenter?: boolean;
  /** Keep fallbackCenter unless Stage 2 reports a verified visual match above minTileScoreForRefinement. */
  preserveExactCenterWhenUnverified?: boolean;
  minTileScoreForRefinement?: number;
}

/**
 * Resolves Gemini's Stage 2 multimodal map-tile ranking into refined coordinates,
 * ranked SatelliteCandidate entries, and bounded metrics.
 */
export function resolveRefinedMapMatch(
  gridTiles: GeminiGridTile[],
  stage2: GeminiStage2MatchPayload,
  fallbackCenter: LatLon,
  options: ResolveRefinedMatchOptions = {},
): {
  lat: number;
  lon: number;
  usedTileRefinement: boolean;
  uncertaintyM: number;
  confidence: number;
  headingDeg: number | null;
  matchedTileIndex: number;
  satelliteCandidates: SatelliteCandidate[];
  reasoning: string;
} {
  const tileByIndex = new Map<number, GeminiGridTile>();
  for (const tile of gridTiles) {
    tileByIndex.set(tile.tileIndex, tile);
  }

  const scoreByIndex = new Map<number, number>();
  for (const item of stage2.tileScores ?? []) {
    if (
      Number.isInteger(item.tileIndex) &&
      tileByIndex.has(item.tileIndex) &&
      Number.isFinite(item.score)
    ) {
      scoreByIndex.set(item.tileIndex, clamp(item.score, 0, 1));
    }
  }

  const rankedTiles = [...gridTiles]
    .map((tile) => ({
      tile,
      score: scoreByIndex.get(tile.tileIndex) ?? 0.1,
    }))
    .sort((a, b) => b.score - a.score);

  const requestedBest = tileByIndex.get(stage2.bestTileIndex);
  const winningTile = requestedBest ?? rankedTiles[0]?.tile ?? null;
  const matchedTileIndex = winningTile ? winningTile.tileIndex : 0;
  const winningTileScore = winningTile
    ? scoreByIndex.get(winningTile.tileIndex) ?? rankedTiles[0]?.score ?? 0
    : 0;

  const minScore = options.minTileScoreForRefinement ?? 0.58;
  const visualMatchVerified =
    stage2.visualMatchFound !== false && winningTileScore >= minScore;

  const shouldUseTileCoords =
    !options.forceExactCenter &&
    Boolean(winningTile) &&
    (!options.preserveExactCenterWhenUnverified || visualMatchVerified);

  let refinedLat = fallbackCenter.lat;
  let refinedLon = fallbackCenter.lon;

  if (shouldUseTileCoords && winningTile) {
    const [[south, west], [north, east]] = winningTile.bounds;
    const hasSubTile =
      typeof stage2.subTileX === 'number' &&
      Number.isFinite(stage2.subTileX) &&
      typeof stage2.subTileY === 'number' &&
      Number.isFinite(stage2.subTileY);

    if (hasSubTile) {
      const u = clamp(stage2.subTileX as number, 0.05, 0.95);
      const v = clamp(stage2.subTileY as number, 0.05, 0.95);
      // u = 0 is west edge, 1 is east edge; v = 0 is north edge, 1 is south edge
      refinedLon = west + u * (east - west);
      refinedLat = north - v * (north - south);
    } else {
      refinedLat = winningTile.lat;
      refinedLon = winningTile.lon;
    }
  }

  const topK = rankedTiles.slice(0, 5);
  const weightSum = topK.reduce((acc, item) => acc + Math.exp(item.score * 6), 0) || 1;
  const satelliteCandidates: SatelliteCandidate[] = topK.map(({ tile, score }) => ({
    id: `gemini-tile-${tile.tileZ}-${tile.tileX}-${tile.tileY}`,
    tileX: tile.tileX,
    tileY: tile.tileY,
    tileZ: tile.tileZ,
    lat: tile.lat,
    lon: tile.lon,
    score: Number(score.toFixed(4)),
    weight: Number((Math.exp(score * 6) / weightSum).toFixed(4)),
    bounds: tile.bounds,
    tileUrl: tile.tileUrl,
  }));

  const confidence = Number(
    clamp(Number.isFinite(stage2.confidence) ? stage2.confidence : 0.5, 0.05, 0.98).toFixed(3),
  );
  const uncertaintyM = Number(
    clamp(
      Number.isFinite(stage2.uncertaintyM) ? stage2.uncertaintyM : 45,
      10,
      350,
    ).toFixed(1),
  );
  const headingDeg =
    typeof stage2.headingDeg === 'number' && Number.isFinite(stage2.headingDeg)
      ? Number((((stage2.headingDeg % 360) + 360) % 360).toFixed(1))
      : null;

  const finalLat =
    Number.isFinite(refinedLat) && refinedLat >= -85 && refinedLat <= 85
      ? refinedLat
      : fallbackCenter.lat;
  const finalLon =
    Number.isFinite(refinedLon) && refinedLon >= -180 && refinedLon <= 180
      ? refinedLon
      : fallbackCenter.lon;

  return {
    lat: Number(finalLat.toFixed(7)),
    lon: Number(finalLon.toFixed(7)),
    usedTileRefinement: shouldUseTileCoords,
    uncertaintyM,
    confidence,
    headingDeg,
    matchedTileIndex,
    satelliteCandidates,
    reasoning:
      typeof stage2.reasoning === 'string' && stage2.reasoning.trim().length > 0
        ? stage2.reasoning.trim()
        : 'Matched query imagery against surrounding Earth satellite tiles using Gemini visual analysis.',
  };
}
