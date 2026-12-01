import type {
  EstimateSource,
  GpsFix,
  LatLon,
  LocalizerEstimate,
  SatelliteCandidate,
  StreetViewCandidate,
} from '../types/skymatch';
import { haversineMeters, normalizeHeadingDeg } from './geo';

export const CNN_INPUT_SIZE = 48;
export const CNN_EMBEDDING_DIM = 128;

export type CnnVisualInputSource =
  | 'uploaded_photo'
  | 'live_camera'
  | 'sample_feed'
  | 'inactive';

export interface ResolveCnnSlotSourcesArgs {
  hasDownwardPhoto: boolean;
  hasForwardPhoto: boolean;
  downwardCameraLive: boolean;
  forwardCameraLive: boolean;
  useSampleWhenNoCamera: boolean;
}

/**
 * Resolves the active visual input source for each CNN branch.
 * Uploaded photos always take priority for their slot, and when either slot uses
 * an uploaded photo, the other slot will not mix in unrelated built-in sample frames.
 */
export function resolveCnnSlotSources(args: ResolveCnnSlotSourcesArgs): {
  downward: CnnVisualInputSource;
  forward: CnnVisualInputSource;
} {
  const anyUploadedPhoto = args.hasDownwardPhoto || args.hasForwardPhoto;

  const downward: CnnVisualInputSource = args.hasDownwardPhoto
    ? 'uploaded_photo'
    : args.downwardCameraLive
      ? 'live_camera'
      : !anyUploadedPhoto && args.useSampleWhenNoCamera
        ? 'sample_feed'
        : 'inactive';

  const forward: CnnVisualInputSource = args.hasForwardPhoto
    ? 'uploaded_photo'
    : args.forwardCameraLive
      ? 'live_camera'
      : !anyUploadedPhoto && args.useSampleWhenNoCamera
        ? 'sample_feed'
        : 'inactive';

  return { downward, forward };
}

/**
 * Layer 1: 12 multi-orientation & opponent-color 3x3x3 convolutional kernels.
 * Each filter is [R_3x3 (9), G_3x3 (9), B_3x3 (9)] = 27 weights.
 */
function buildConv1Kernels(): Float32Array[] {
  const makeGrayKernel = (k: number[]): Float32Array => {
    const out = new Float32Array(27);
    for (let i = 0; i < 9; i++) {
      out[i] = k[i] * 0.299;
      out[9 + i] = k[i] * 0.587;
      out[18 + i] = k[i] * 0.114;
    }
    return out;
  };

  const makeChannelKernel = (
    rScale: number,
    gScale: number,
    bScale: number,
    spatial: number[],
  ): Float32Array => {
    const out = new Float32Array(27);
    for (let i = 0; i < 9; i++) {
      out[i] = spatial[i] * rScale;
      out[9 + i] = spatial[i] * gScale;
      out[18 + i] = spatial[i] * bScale;
    }
    return out;
  };

  const box = [
    1 / 9, 1 / 9, 1 / 9,
    1 / 9, 1 / 9, 1 / 9,
    1 / 9, 1 / 9, 1 / 9,
  ];

  return [
    // 0: Horizontal Sobel edge (roads / horizons)
    makeGrayKernel([-1, -2, -1, 0, 0, 0, 1, 2, 1]),
    // 1: Vertical Sobel edge (streets / building facades)
    makeGrayKernel([-1, 0, 1, -2, 0, 2, -1, 0, 1]),
    // 2: 45-degree diagonal edge
    makeGrayKernel([0, 1, 2, -1, 0, 1, -2, -1, 0]),
    // 3: 135-degree diagonal edge
    makeGrayKernel([-2, -1, 0, -1, 0, 1, 0, 1, 2]),
    // 4: Positive Laplacian (bright rooftops / crosswalks / streetlamps)
    makeGrayKernel([0, -1, 0, -1, 4, -1, 0, -1, 0]),
    // 5: Negative Laplacian (dark windows / asphalt shadows)
    makeGrayKernel([0, 1, 0, 1, -4, 1, 0, 1, 0]),
    // 6: Vegetation / tree canopy (excess green: 2G - R - B)
    makeChannelKernel(-0.5, 1.0, -0.5, box),
    // 7: Sky / water dominance (excess blue: 2B - R - G)
    makeChannelKernel(-0.5, -0.5, 1.0, box),
    // 8: Brick / warm facade dominance (R - B)
    makeChannelKernel(1.0, 0.15, -0.85, box),
    // 9: Concrete / sunlit highlight luminance
    makeChannelKernel(0.33, 0.34, 0.33, box),
    // 10: High-contrast vertical chromatic transition (sky-to-street)
    makeChannelKernel(-0.3, 0.0, 0.6, [1, 1, 1, 0, 0, 0, -1, -1, -1]),
    // 11: Dark asphalt / water low-luminance complement
    makeChannelKernel(-0.33, -0.34, -0.33, box),
  ];
}

/**
 * Layer 2: 16 cross-channel 3x3 convolutional kernels operating on the 12-channel
 * Layer-1 pooled feature map (24x24x12 -> 24x24x16 -> MaxPool 2x2 -> 12x12x16).
 */
interface Conv2Spec {
  channelWeights: Float32Array; // length 12
  spatialKernel: Float32Array; // length 9
}

function buildConv2Kernels(): Conv2Spec[] {
  const spatialPatterns: number[][] = [
    [0.11, 0.11, 0.11, 0.11, 0.12, 0.11, 0.11, 0.11, 0.11], // smooth aggregation
    [-0.5, -0.5, -0.5, 0, 0, 0, 0.5, 0.5, 0.5], // vertical gradient
    [-0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 0, 0.5], // horizontal gradient
    [0, -0.5, 0, -0.5, 2.0, -0.5, 0, -0.5, 0], // center-surround
  ];

  // 16 deterministic cross-channel compositions combining edges + textures + colors
  const channelMixes: number[][] = [
    [0.9, 0.9, 0.2, 0.2, 0.4, 0, 0, 0, 0, 0, 0, 0], // orthogonal road grid
    [0.2, 0.2, 0.9, 0.9, 0.3, 0, 0, 0, 0, 0, 0, 0], // diagonal streets
    [0.6, 0, 0, 0, 0.4, 0, 0.8, 0, 0, 0, 0, 0], // tree-lined horizontal avenue
    [0, 0.6, 0, 0, 0.4, 0, 0.8, 0, 0, 0, 0, 0], // tree-lined vertical avenue
    [0, 0, 0, 0, 0.5, 0.5, 0, 0.9, 0, 0, 0.7, 0], // waterfront / sky-horizon edge
    [0.4, 0.4, 0, 0, 0.6, 0, 0, 0, 0.9, 0.2, 0, 0], // brick/urban block facades
    [0, 0, 0, 0, 0.8, 0.2, 0, 0, 0, 0.8, 0, 0], // bright concrete / crosswalk markings
    [0.5, 0.5, 0.4, 0.4, 0, 0.8, 0, 0, 0, 0, 0, 0.5], // shadowed urban canyon
    [0, 0, 0, 0, 0, 0, 1.0, 0.3, -0.3, 0.2, 0, 0], // park / dense foliage
    [0, 0, 0, 0, 0, 0, -0.2, 1.0, -0.2, 0.2, 0.6, 0], // open bay / sky vista
    [0.7, -0.3, 0, 0, 0.3, 0, 0, 0.4, 0, 0.5, 0.5, 0], // bridge / upper skyline
    [-0.3, 0.7, 0, 0, 0.3, 0.3, 0, 0, 0.6, 0.2, 0, 0], // tall facade verticals
    [0, 0, 0.7, -0.3, 0.5, 0, 0.3, 0, 0.3, 0, 0, 0], // oblique boulevard perspective
    [0, 0, -0.3, 0.7, 0.5, 0, 0.3, 0, 0.3, 0, 0, 0], // reverse oblique perspective
    [0.3, 0.3, 0.3, 0.3, 0.9, 0.6, 0, 0, 0, 0.3, 0, 0], // high-frequency intersection detail
    [0, 0, 0, 0, 0, 0.4, 0.2, 0.5, 0.3, 0.4, 0.4, 0.4], // balanced tonal signature
  ];

  return channelMixes.map((mix, idx) => ({
    channelWeights: Float32Array.from(mix),
    spatialKernel: Float32Array.from(spatialPatterns[idx % spatialPatterns.length]),
  }));
}

const CONV1_KERNELS = buildConv1Kernels();
const CONV2_KERNELS = buildConv2Kernels();

/**
 * Forward pass of SkyMatch's 2-layer Conv2D visual place-recognition CNN.
 * Input: RGBA pixel array of size width x height (recommended 48x48).
 * Output: L2-normalized 128-D Float32Array visual descriptor embedding.
 */
export function extractCnnEmbedding(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Float32Array {
  const c1Channels = CONV1_KERNELS.length; // 12
  const c2Channels = CONV2_KERNELS.length; // 16

  // Normalize RGB channels to [0, 1]
  const area = width * height;
  const rPlane = new Float32Array(area);
  const gPlane = new Float32Array(area);
  const bPlane = new Float32Array(area);
  for (let i = 0; i < area; i++) {
    const o = i * 4;
    rPlane[i] = rgba[o] / 255;
    gPlane[i] = rgba[o + 1] / 255;
    bPlane[i] = rgba[o + 2] / 255;
  }

  // Layer 1: Conv2D (3x3, stride 1, zero-pad 1) + ReLU + MaxPool 2x2
  const p1W = Math.max(2, Math.floor(width / 2));
  const p1H = Math.max(2, Math.floor(height / 2));
  const p1Area = p1W * p1H;
  const pool1 = new Float32Array(c1Channels * p1Area);
  const conv1GlobalAvg = new Float32Array(c1Channels);
  const conv1GlobalStd = new Float32Array(c1Channels);

  for (let c = 0; c < c1Channels; c++) {
    const k = CONV1_KERNELS[c];
    const chOffset = c * p1Area;
    let sum = 0;
    let sumSq = 0;

    for (let py = 0; py < p1H; py++) {
      for (let px = 0; px < p1W; px++) {
        let maxVal = 0;
        for (let dy = 0; dy < 2; dy++) {
          const y = py * 2 + dy;
          if (y >= height) continue;
          for (let dx = 0; dx < 2; dx++) {
            const x = px * 2 + dx;
            if (x >= width) continue;

            let acc = c === 11 ? 0.55 : 0; // bias for dark-complement channel
            let ki = 0;
            for (let ky = -1; ky <= 1; ky++) {
              const sy = y + ky;
              for (let kx = -1; kx <= 1; kx++) {
                const sx = x + kx;
                if (sy >= 0 && sy < height && sx >= 0 && sx < width) {
                  const idx = sy * width + sx;
                  acc +=
                    rPlane[idx] * k[ki] +
                    gPlane[idx] * k[9 + ki] +
                    bPlane[idx] * k[18 + ki];
                }
                ki++;
              }
            }
            if (acc > maxVal) maxVal = acc; // ReLU + MaxPool fused
          }
        }
        pool1[chOffset + py * p1W + px] = maxVal;
        sum += maxVal;
        sumSq += maxVal * maxVal;
      }
    }

    const mean = sum / p1Area;
    conv1GlobalAvg[c] = mean;
    conv1GlobalStd[c] = Math.sqrt(Math.max(0, sumSq / p1Area - mean * mean));
  }

  // Layer 2: Conv2D (3x3, 12 -> 16) + ReLU + MaxPool 2x2
  const p2W = Math.max(2, Math.floor(p1W / 2));
  const p2H = Math.max(2, Math.floor(p1H / 2));
  const p2Area = p2W * p2H;
  const pool2 = new Float32Array(c2Channels * p2Area);

  for (let oc = 0; oc < c2Channels; oc++) {
    const { channelWeights, spatialKernel } = CONV2_KERNELS[oc];
    const outOffset = oc * p2Area;

    // Pre-mix 12 channels into a single 2D map for separable cross-channel efficiency
    const mixed = new Float32Array(p1Area);
    for (let ic = 0; ic < c1Channels; ic++) {
      const w = channelWeights[ic];
      if (w === 0) continue;
      const inOffset = ic * p1Area;
      for (let i = 0; i < p1Area; i++) {
        mixed[i] += pool1[inOffset + i] * w;
      }
    }

    for (let py = 0; py < p2H; py++) {
      for (let px = 0; px < p2W; px++) {
        let maxVal = 0;
        for (let dy = 0; dy < 2; dy++) {
          const y = py * 2 + dy;
          if (y >= p1H) continue;
          for (let dx = 0; dx < 2; dx++) {
            const x = px * 2 + dx;
            if (x >= p1W) continue;

            let acc = 0;
            let ki = 0;
            for (let ky = -1; ky <= 1; ky++) {
              const sy = y + ky;
              for (let kx = -1; kx <= 1; kx++) {
                const sx = x + kx;
                if (sy >= 0 && sy < p1H && sx >= 0 && sx < p1W) {
                  acc += mixed[sy * p1W + sx] * spatialKernel[ki];
                }
                ki++;
              }
            }
            if (acc > maxVal) maxVal = acc; // ReLU + MaxPool fused
          }
        }
        pool2[outOffset + py * p2W + px] = maxVal;
      }
    }
  }

  // Layer 3: Spatial Pyramid Pooling -> 128-D descriptor
  // [0..23]: Layer-1 global mean (12) + std (12)
  // [24..55]: Layer-2 global avg (16) + global max (16)
  // [56..119]: Layer-2 2x2 spatial quadrant averages (4 * 16 = 64)
  // [120..127]: Top/bottom & left/right chromatic/structural balance (8)
  const embedding = new Float32Array(CNN_EMBEDDING_DIM);
  let cursor = 0;

  for (let c = 0; c < c1Channels; c++) {
    embedding[cursor++] = conv1GlobalAvg[c];
  }
  for (let c = 0; c < c1Channels; c++) {
    embedding[cursor++] = conv1GlobalStd[c];
  }

  const halfW = Math.max(1, Math.floor(p2W / 2));
  const halfH = Math.max(1, Math.floor(p2H / 2));
  const qSums = new Float32Array(4 * c2Channels);
  const qCounts = new Float32Array(4);

  for (let oc = 0; oc < c2Channels; oc++) {
    const offset = oc * p2Area;
    let sum = 0;
    let maxV = 0;
    for (let y = 0; y < p2H; y++) {
      const qy = y < halfH ? 0 : 1;
      for (let x = 0; x < p2W; x++) {
        const qx = x < halfW ? 0 : 1;
        const val = pool2[offset + y * p2W + x];
        sum += val;
        if (val > maxV) maxV = val;
        const qIdx = qy * 2 + qx;
        qSums[qIdx * c2Channels + oc] += val;
        if (oc === 0) qCounts[qIdx] += 1;
      }
    }
    embedding[cursor++] = sum / p2Area;
    embedding[cursor + c2Channels - 1] = maxV * 0.5;
  }
  cursor += c2Channels; // advance past global max block (now at 56)

  for (let q = 0; q < 4; q++) {
    const denom = Math.max(1, qCounts[q]);
    for (let oc = 0; oc < c2Channels; oc++) {
      embedding[cursor++] = qSums[q * c2Channels + oc] / denom;
    }
  }

  // Final 8 structural top/bottom horizon ratios (helps distinguish Street View sky vs ground)
  const midRow = Math.floor(height / 2);
  let topR = 0, topG = 0, topB = 0, botR = 0, botG = 0, botB = 0;
  const topCount = Math.max(1, midRow * width);
  const botCount = Math.max(1, (height - midRow) * width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (y < midRow) {
        topR += rPlane[i];
        topG += gPlane[i];
        topB += bPlane[i];
      } else {
        botR += rPlane[i];
        botG += gPlane[i];
        botB += bPlane[i];
      }
    }
  }
  embedding[cursor++] = topR / topCount;
  embedding[cursor++] = topG / topCount;
  embedding[cursor++] = topB / topCount;
  embedding[cursor++] = botR / botCount;
  embedding[cursor++] = botG / botCount;
  embedding[cursor++] = botB / botCount;
  embedding[cursor++] = Math.max(0, topB / topCount - botB / botCount);
  embedding[cursor++] = Math.max(0, botG / botCount - topG / topCount);

  // Zero-mean standardization (LayerNorm) across descriptor dims before L2 normalization
  // so distinct visual scenes span the full hypersphere instead of clustering in the positive orthant
  let embMean = 0;
  for (let i = 0; i < embedding.length; i++) {
    embMean += embedding[i];
  }
  embMean /= embedding.length;

  let normSq = 0;
  for (let i = 0; i < embedding.length; i++) {
    const centered = embedding[i] - embMean;
    embedding[i] = centered;
    normSq += centered * centered;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-8) {
    for (let i = 0; i < embedding.length; i++) {
      embedding[i] /= norm;
    }
  }

  return embedding;
}

/**
 * Cosine similarity between two L2-normalized CNN embeddings, clamped to [0, 1].
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA * normB);
  if (denom < 1e-8) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

export interface IndexedSatelliteTile {
  id: string;
  tileX: number;
  tileY: number;
  tileZ: number;
  lat: number;
  lon: number;
  tileUrl: string;
  bounds?: [[number, number], [number, number]];
  embedding: Float32Array;
}

export interface IndexedStreetViewScene {
  id: string;
  lat: number;
  lon: number;
  headingDeg: number;
  fovDeg: number;
  thumbnailUrl: string;
  captureLabel: string;
  embedding: Float32Array;
}

export function rankSatelliteTilesByCnn(
  queryEmbedding: Float32Array,
  tileIndex: IndexedSatelliteTile[],
  topK = 8,
): SatelliteCandidate[] {
  const scored = tileIndex.map((tile) => ({
    id: tile.id,
    tileX: tile.tileX,
    tileY: tile.tileY,
    tileZ: tile.tileZ,
    lat: tile.lat,
    lon: tile.lon,
    tileUrl: tile.tileUrl,
    bounds: tile.bounds,
    score: Number(cosineSimilarity(queryEmbedding, tile.embedding).toFixed(3)),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export function rankStreetViewByCnn(
  queryEmbedding: Float32Array,
  svIndex: IndexedStreetViewScene[],
  topK = 5,
): StreetViewCandidate[] {
  const scored = svIndex.map((scene) => ({
    id: scene.id,
    lat: scene.lat,
    lon: scene.lon,
    headingDeg: scene.headingDeg,
    fovDeg: scene.fovDeg,
    thumbnailUrl: scene.thumbnailUrl,
    captureLabel: scene.captureLabel,
    score: Number(cosineSimilarity(queryEmbedding, scene.embedding).toFixed(3)),
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

function weightedCentroid(
  items: Array<{ lat: number; lon: number; score: number }>,
  temperature = 14,
): { lat: number; lon: number; topScore: number; spreadM: number } | null {
  if (items.length === 0) return null;
  const maxScore = items[0].score;
  let wSum = 0;
  let latSum = 0;
  let lonSum = 0;
  const weights: number[] = [];

  for (const item of items) {
    const w = Math.exp((item.score - maxScore) * temperature);
    weights.push(w);
    wSum += w;
    latSum += item.lat * w;
    lonSum += item.lon * w;
  }

  const lat = latSum / wSum;
  const lon = lonSum / wSum;

  let spreadSum = 0;
  for (let i = 0; i < items.length; i++) {
    const d = haversineMeters(lat, lon, items[i].lat, items[i].lon);
    spreadSum += d * (weights[i] / wSum);
  }

  return {
    lat,
    lon,
    topScore: maxScore,
    spreadM: spreadSum,
  };
}

export interface FuseCnnArgs {
  satelliteMatches: SatelliteCandidate[];
  streetViewMatches: StreetViewCandidate[];
  searchCenter: LatLon;
  searchTileZoom: number;
  searchRadiusM: number;
  prevEstimate: LocalizerEstimate | null;
  gpsFix: GpsFix | null;
  timestampMs: number;
  cycleLatencyMs: number;
  minConfidenceThreshold?: number;
}

/**
 * Fuses top-K Earth View satellite CNN matches (downward camera) and
 * Street View CNN matches (forward camera) into a SkyMatch LocalizerEstimate.
 */
export function fuseCnnMatchesToEstimate({
  satelliteMatches,
  streetViewMatches,
  searchCenter,
  searchTileZoom,
  searchRadiusM,
  prevEstimate,
  gpsFix,
  timestampMs,
  cycleLatencyMs,
  minConfidenceThreshold = 0.28,
}: FuseCnnArgs): LocalizerEstimate {
  const downEst = weightedCentroid(satelliteMatches.slice(0, 4));
  const fwdEst = weightedCentroid(streetViewMatches.slice(0, 3));

  const downValid = Boolean(downEst && downEst.topScore >= minConfidenceThreshold);
  const fwdValid = Boolean(fwdEst && fwdEst.topScore >= minConfidenceThreshold);

  let source: EstimateSource = 'predicted';
  let lat = prevEstimate?.lat ?? searchCenter.lat;
  let lon = prevEstimate?.lon ?? searchCenter.lon;
  let headingDeg = prevEstimate?.headingDeg ?? 0;
  let confidence = 0.22;
  let uncertaintyM = prevEstimate ? Math.min(65, prevEstimate.uncertaintyM + 4.5) : 28;

  if (downValid && fwdValid && downEst && fwdEst) {
    source = 'fused';
    const wDown = Math.max(0.25, downEst.topScore);
    const wFwd = Math.max(0.25, fwdEst.topScore);
    const totalW = wDown + wFwd;
    lat = (downEst.lat * wDown + fwdEst.lat * wFwd) / totalW;
    lon = (downEst.lon * wDown + fwdEst.lon * wFwd) / totalW;
    headingDeg = normalizeHeadingDeg(streetViewMatches[0].headingDeg);
    confidence = Number(((downEst.topScore + fwdEst.topScore) / 2).toFixed(2));
    uncertaintyM = Number(
      Math.max(4.5, Math.min(35, (1 - confidence) * 24 + (downEst.spreadM + fwdEst.spreadM) * 0.08)).toFixed(1),
    );
  } else if (downValid && downEst) {
    source = 'downward';
    lat = downEst.lat;
    lon = downEst.lon;
    confidence = Number(downEst.topScore.toFixed(2));
    uncertaintyM = Number(
      Math.max(7.5, Math.min(42, (1 - confidence) * 32 + downEst.spreadM * 0.12)).toFixed(1),
    );
  } else if (fwdValid && fwdEst) {
    source = 'forward';
    lat = fwdEst.lat;
    lon = fwdEst.lon;
    headingDeg = normalizeHeadingDeg(streetViewMatches[0].headingDeg);
    confidence = Number(fwdEst.topScore.toFixed(2));
    uncertaintyM = Number(
      Math.max(8.5, Math.min(45, (1 - confidence) * 34 + fwdEst.spreadM * 0.14)).toFixed(1),
    );
  }

  // Smooth EMA with previous estimate when nearby so map tracks fluidly
  if (prevEstimate && source !== 'predicted') {
    const jumpM = haversineMeters(prevEstimate.lat, prevEstimate.lon, lat, lon);
    if (jumpM > 2 && jumpM < 250) {
      lat = prevEstimate.lat * 0.35 + lat * 0.65;
      lon = prevEstimate.lon * 0.35 + lon * 0.65;
    }
  }

  const speedMs =
    prevEstimate && timestampMs > prevEstimate.timestampMs
      ? Number(
          Math.min(
            25,
            haversineMeters(prevEstimate.lat, prevEstimate.lon, lat, lon) /
              Math.max(0.2, (timestampMs - prevEstimate.timestampMs) / 1000),
          ).toFixed(1),
        )
      : 0;

  return {
    id: `cnn-${timestampMs}`,
    timestampMs,
    lat,
    lon,
    altitudeM: prevEstimate?.altitudeM ?? 42.0,
    headingDeg,
    speedMs,
    uncertaintyM,
    source,
    confidence,
    searchCenter,
    searchTileZoom,
    searchRadiusM,
    gpsFix,
    satelliteCandidates: satelliteMatches,
    streetViewCandidates: streetViewMatches,
    cycleLatencyMs: Math.max(1, Math.round(cycleLatencyMs)),
  };
}
