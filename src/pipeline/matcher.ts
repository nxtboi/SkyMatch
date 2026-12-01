import type { LatLon, SatelliteCandidate } from '../types/skymatch';
import {
  getTileBounds,
  haversineMeters,
  latLonToTileXY,
  tileCenterLatLon,
} from '../utils/geo';
import {
  embedVisualFrame,
  loadImageCrossOrigin,
  type EmbedderBackend,
} from './embedder';

export const DEFAULT_ESRI_SATELLITE_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export interface GridTileSpec {
  id: string;
  tileX: number;
  tileY: number;
  tileZ: number;
  lat: number;
  lon: number;
  bounds: [[number, number], [number, number]];
  tileUrl: string;
}

export interface EmbeddedTile extends GridTileSpec {
  embedding: Float32Array;
}

export interface WeightedTileCandidate extends SatelliteCandidate {
  weight: number;
  bounds: [[number, number], [number, number]];
}

export interface CoarseLocalizationResult {
  lat: number;
  lon: number;
  uncertaintyM: number;
  confidence: number;
  topTiles: WeightedTileCandidate[];
  allRankedTiles: SatelliteCandidate[];
  gridSize: number;
  fetchedTileCount: number;
  failedTileCount: number;
  backendUsed: EmbedderBackend;
  error: string | null;
}

export type SatelliteProviderMode = 'esri' | 'custom_template' | 'google_static';

export interface CoarseMatchOptions {
  searchCenter: LatLon;
  zoom?: number;
  gridSize?: number;
  topK?: number;
  softmaxTemperature?: number;
  providerMode?: SatelliteProviderMode;
  customUrlTemplate?: string;
  preferMobileNet?: boolean;
  priorHintCenter?: LatLon | null;
  priorHintStrength?: number;
}

/**
 * Cosine similarity between two equal-length vectors, mapped into [0, 1] when requested
 * or raw [-1, 1] by default.
 */
export function cosineSimilarity(
  a: Float32Array | number[],
  b: Float32Array | number[],
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA * normB);
  if (denom < 1e-10) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

export function cosineToUnitScore(cos: number): number {
  return Math.max(0, Math.min(1, (cos + 1) * 0.5));
}

/**
 * Formats a satellite tile URL from either Esri XYZ, custom template ({z},{x},{y}),
 * or server-side Google Maps Static API proxy (/api/satellite-static).
 */
export function buildSatelliteTileUrl(
  tileX: number,
  tileY: number,
  tileZ: number,
  center: LatLon,
  providerMode: SatelliteProviderMode,
  customTemplate?: string,
): string {
  if (providerMode === 'google_static') {
    return `/api/satellite-static?lat=${center.lat.toFixed(6)}&lon=${center.lon.toFixed(6)}&zoom=${tileZ}`;
  }
  const template =
    providerMode === 'custom_template' && customTemplate?.trim()
      ? customTemplate.trim()
      : DEFAULT_ESRI_SATELLITE_TEMPLATE;
  return template
    .replace('{z}', String(tileZ))
    .replace('{x}', String(tileX))
    .replace('{y}', String(tileY));
}

/**
 * Builds a gridSize x gridSize (default 7x7 = 49 tiles) XYZ tile grid centered on searchCenter.
 */
export function build7x7TileGrid(
  searchCenter: LatLon,
  zoom = 18,
  gridSize = 7,
  providerMode: SatelliteProviderMode = 'esri',
  customTemplate?: string,
): GridTileSpec[] {
  const centerTile = latLonToTileXY(searchCenter.lat, searchCenter.lon, zoom);
  const half = Math.floor(gridSize / 2);
  const tiles: GridTileSpec[] = [];

  for (let dy = -half; dy <= half; dy++) {
    for (let dx = -half; dx <= half; dx++) {
      const tx = centerTile.x + dx;
      const ty = centerTile.y + dy;
      const center = tileCenterLatLon(tx, ty, zoom);
      const bounds = getTileBounds(tx, ty, zoom);
      tiles.push({
        id: `sat-${zoom}-${tx}-${ty}`,
        tileX: tx,
        tileY: ty,
        tileZ: zoom,
        lat: center.lat,
        lon: center.lon,
        bounds,
        tileUrl: buildSatelliteTileUrl(
          tx,
          ty,
          zoom,
          center,
          providerMode,
          customTemplate,
        ),
      });
    }
  }
  return tiles;
}

/**
 * Computes normalized softmax weights for top-K tile scores.
 */
export function softmaxWeights(scores: number[], temperature = 0.08): number[] {
  if (scores.length === 0) return [];
  const temp = Math.max(1e-4, temperature);
  const maxScore = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - maxScore) / temp));
  const sum = exps.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) {
    return scores.map(() => 1 / scores.length);
  }
  return exps.map((e) => e / sum);
}

/**
 * Pure coarse localization step: ranks embedded satellite tiles by cosine similarity
 * to the downward camera embedding, selects the top K (default 5), and computes
 * a softmax-weighted position and spatial uncertainty radius.
 */
export function localizeCoarseFromEmbeddings(
  queryEmbedding: Float32Array | number[],
  tiles: Array<{
    id: string;
    tileX: number;
    tileY: number;
    tileZ: number;
    lat: number;
    lon: number;
    bounds: [[number, number], [number, number]];
    tileUrl?: string;
    embedding: Float32Array | number[];
  }>,
  options?: {
    topK?: number;
    softmaxTemperature?: number;
    priorHintCenter?: LatLon | null;
    priorHintStrength?: number;
  },
): Omit<CoarseLocalizationResult, 'gridSize' | 'fetchedTileCount' | 'failedTileCount' | 'backendUsed' | 'error'> | null {
  if (tiles.length === 0) return null;

  const topK = Math.max(1, options?.topK ?? 5);
  const temp = options?.softmaxTemperature ?? 0.08;
  const priorCenter = options?.priorHintCenter ?? null;
  const priorStrength = options?.priorHintStrength ?? 0;

  const scored = tiles.map((tile) => {
    const rawCos = cosineSimilarity(queryEmbedding, tile.embedding);
    let score = cosineToUnitScore(rawCos);
    if (priorCenter && priorStrength > 0) {
      const distM = haversineMeters(priorCenter.lat, priorCenter.lon, tile.lat, tile.lon);
      // Soft Gaussian geographic prior (sigma = 110 m) when OCR or coarse prior narrows search
      const geoPrior = Math.exp(-(distM * distM) / (2 * 110 * 110));
      score = Math.max(0, Math.min(1, score * (1 - priorStrength) + geoPrior * priorStrength));
    }
    return {
      ...tile,
      score: Number(score.toFixed(4)),
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const topSlice = scored.slice(0, Math.min(topK, scored.length));
  const weights = softmaxWeights(
    topSlice.map((t) => t.score),
    temp,
  );

  let estLat = 0;
  let estLon = 0;
  const topTiles: WeightedTileCandidate[] = topSlice.map((tile, idx) => {
    const weight = Number(weights[idx].toFixed(4));
    estLat += tile.lat * weights[idx];
    estLon += tile.lon * weights[idx];
    return {
      id: tile.id,
      tileX: tile.tileX,
      tileY: tile.tileY,
      tileZ: tile.tileZ,
      lat: tile.lat,
      lon: tile.lon,
      score: tile.score,
      weight,
      bounds: tile.bounds,
      tileUrl: tile.tileUrl,
    };
  });

  // Weighted spatial dispersion across top-5 tiles + base tile resolution error
  let weightedSpreadSq = 0;
  for (let i = 0; i < topTiles.length; i++) {
    const d = haversineMeters(estLat, estLon, topTiles[i].lat, topTiles[i].lon);
    weightedSpreadSq += weights[i] * d * d;
  }
  const spreadM = Math.sqrt(weightedSpreadSq);
  const topScore = topTiles[0]?.score ?? 0;
  const secondScore = topTiles[1]?.score ?? topScore * 0.9;
  const margin = Math.max(0, topScore - secondScore);

  const uncertaintyM = Number(
    Math.max(12, Math.min(160, 12 + spreadM * 0.28 + (1 - topScore) * 32)).toFixed(1),
  );
  const confidence = Number(
    Math.max(0.15, Math.min(0.96, topScore * 0.85 + Math.min(0.15, margin * 1.4))).toFixed(3),
  );

  return {
    lat: estLat,
    lon: estLon,
    uncertaintyM,
    confidence,
    topTiles,
    allRankedTiles: scored.slice(0, 12).map((t) => ({
      id: t.id,
      tileX: t.tileX,
      tileY: t.tileY,
      tileZ: t.tileZ,
      lat: t.lat,
      lon: t.lon,
      score: t.score,
      bounds: t.bounds,
      tileUrl: t.tileUrl,
    })),
  };
}

/**
 * Full Step 1 runtime pipeline:
 * 1. Builds 7x7 tile grid around searchCenter (49 tiles).
 * 2. Fetches tiles in bounded parallel batches and embeds each with MobileNet (TF.js).
 * 3. Embeds the downward drone camera image with the same model.
 * 4. Ranks by cosine similarity and softmax-averages the top 5 tiles.
 */
export async function runCoarseSatelliteMatch(
  downwardSource: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  options: CoarseMatchOptions,
): Promise<CoarseLocalizationResult> {
  const zoom = options.zoom ?? 18;
  const gridSize = options.gridSize ?? 7;
  const providerMode = options.providerMode ?? 'esri';
  const grid = build7x7TileGrid(
    options.searchCenter,
    zoom,
    gridSize,
    providerMode,
    options.customUrlTemplate,
  );

  // If using Google Static Maps proxy, preflight one request to detect missing API key or 429 cleanly
  if (providerMode === 'google_static') {
    try {
      const probe = await fetch(grid[Math.floor(grid.length / 2)].tileUrl);
      if (!probe.ok) {
        let detail = `Google Maps Static API failed (HTTP ${probe.status}).`;
        try {
          const json = (await probe.json()) as { error?: string };
          if (json.error) detail = json.error;
        } catch {
          // Non-JSON error body
        }
        return {
          lat: options.searchCenter.lat,
          lon: options.searchCenter.lon,
          uncertaintyM: 120,
          confidence: 0.15,
          topTiles: [],
          allRankedTiles: [],
          gridSize,
          fetchedTileCount: 0,
          failedTileCount: grid.length,
          backendUsed: 'local-conv2d',
          error: detail,
        };
      }
    } catch {
      return {
        lat: options.searchCenter.lat,
        lon: options.searchCenter.lon,
        uncertaintyM: 120,
        confidence: 0.15,
        topTiles: [],
        allRankedTiles: [],
        gridSize,
        fetchedTileCount: 0,
        failedTileCount: grid.length,
        backendUsed: 'local-conv2d',
        error: 'Unable to reach Google Maps Static API proxy (/api/satellite-static).',
      };
    }
  }

  const queryRes = await embedVisualFrame(downwardSource, {
    preferMobileNet: options.preferMobileNet ?? true,
  });

  const embeddedTiles: EmbeddedTile[] = [];
  let failedTileCount = 0;

  // Bounded concurrency of 7 tiles per wave (7 waves for 7x7 = 49 tiles)
  const batchSize = 7;
  for (let i = 0; i < grid.length; i += batchSize) {
    const wave = grid.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      wave.map(async (tile) => {
        const img = await loadImageCrossOrigin(tile.tileUrl, 5000);
        const embRes = await embedVisualFrame(img, {
          preferMobileNet: queryRes.backend === 'mobilenet-tfjs',
        });
        return {
          ...tile,
          embedding: embRes.embedding,
        };
      }),
    );

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        embeddedTiles.push(outcome.value);
      } else {
        failedTileCount += 1;
      }
    }
  }

  if (embeddedTiles.length === 0) {
    return {
      lat: options.searchCenter.lat,
      lon: options.searchCenter.lon,
      uncertaintyM: 140,
      confidence: 0.1,
      topTiles: [],
      allRankedTiles: [],
      gridSize,
      fetchedTileCount: 0,
      failedTileCount,
      backendUsed: queryRes.backend,
      error:
        'No satellite tiles could be loaded or matched (check network connectivity, CORS headers, or tile provider rate limits).',
    };
  }

  const localized = localizeCoarseFromEmbeddings(queryRes.embedding, embeddedTiles, {
    topK: options.topK ?? 5,
    softmaxTemperature: options.softmaxTemperature ?? 0.08,
    priorHintCenter: options.priorHintCenter ?? null,
    priorHintStrength: options.priorHintStrength ?? 0,
  });

  if (!localized) {
    return {
      lat: options.searchCenter.lat,
      lon: options.searchCenter.lon,
      uncertaintyM: 140,
      confidence: 0.1,
      topTiles: [],
      allRankedTiles: [],
      gridSize,
      fetchedTileCount: embeddedTiles.length,
      failedTileCount,
      backendUsed: queryRes.backend,
      error: 'No matching satellite tiles were found in the 7×7 search grid.',
    };
  }

  return {
    ...localized,
    gridSize,
    fetchedTileCount: embeddedTiles.length,
    failedTileCount,
    backendUsed: queryRes.backend,
    error:
      failedTileCount > grid.length / 2
        ? `Satellite tile provider partially failed (${failedTileCount}/${grid.length} tiles unavailable).`
        : null,
  };
}
