import type { LatLon, SatelliteCandidate } from '../types/skymatch';
import { getTileBounds, latLonToTileXY, tileCenterLatLon } from './geo';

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

export interface GeminiStage1SearchResult {
  placeName: string | null;
  detectedText: string[];
  visualClues: string[];
  lat: number | null;
  lon: number | null;
  searchConfidence: number;
  summary: string;
}

export interface GeminiStage2TileRanking {
  tileIndex: number;
  score: number;
  matchedFeatures?: string[];
}

export interface GeminiStage2MatchPayload {
  bestTileIndex: number;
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
  satelliteCandidates: SatelliteCandidate[];
  groundingSources: GeminiGroundingSource[];
  latencyMs: number;
  model: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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

/**
 * Parses Stage 1 Google Search-grounded text output from Gemini into validated coordinates & clues.
 */
export function parseStage1SearchText(rawText: string): GeminiStage1SearchResult {
  const empty: GeminiStage1SearchResult = {
    placeName: null,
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
    rawLon <= 180;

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

  return {
    placeName:
      typeof obj.placeName === 'string' && obj.placeName.trim().length > 0
        ? obj.placeName.trim()
        : null,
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

/**
 * Resolves Gemini's Stage 2 multimodal map-tile ranking into refined coordinates,
 * ranked SatelliteCandidate entries (with bounds for map tile outlines), and bounded metrics.
 */
export function resolveRefinedMapMatch(
  gridTiles: GeminiGridTile[],
  stage2: GeminiStage2MatchPayload,
  fallbackCenter: LatLon,
): {
  lat: number;
  lon: number;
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

  let refinedLat = fallbackCenter.lat;
  let refinedLon = fallbackCenter.lon;

  if (winningTile) {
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

  return {
    lat: Number(refinedLat.toFixed(7)),
    lon: Number(refinedLon.toFixed(7)),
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
