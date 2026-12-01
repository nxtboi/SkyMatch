import type { LatLon, StreetViewCandidate } from '../types/skymatch';
import { destinationPoint, haversineMeters } from '../utils/geo';
import { embedVisualFrame, loadImageCrossOrigin, type EmbedderBackend } from './embedder';
import { cosineSimilarity, cosineToUnitScore } from './matcher';

export interface SignLandmark {
  id: string;
  name: string;
  keywords: string[];
  lat: number;
  lon: number;
  headingDeg: number;
  radiusM: number;
}

export interface OcrLandmarkMatch {
  landmark: SignLandmark;
  matchedTerms: string[];
  matchScore: number; // 0..1
}

export interface StreetViewPanoramaSample {
  id: string;
  lat: number;
  lon: number;
  headingDeg: number;
  fovDeg?: number;
  imageUrl: string;
  captureLabel: string;
}

export interface ForwardBranchResult {
  ocrRawText: string;
  ocrConfidence: number;
  ocrMatches: OcrLandmarkMatch[];
  ocrWarning: string | null;
  narrowedSearchCenter: LatLon | null;
  narrowedSearchRadiusM: number | null;
  estimatedPosition: LatLon | null;
  uncertaintyM: number;
  confidence: number;
  candidates: StreetViewCandidate[];
  backendUsed: EmbedderBackend;
  streetViewError: string | null;
  usedOcr: boolean;
  usedStreetView: boolean;
}

export type StreetViewProviderMode = 'fixture' | 'google_static' | 'custom_template';

function normalizeOcrString(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenEditDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

/**
 * Pure OCR sign-text matching against georeferenced landmarks.
 * Tolerates 1-character OCR substitution/insertion errors on words >= 4 chars.
 */
export function matchOcrTextToLandmarks(
  ocrText: string,
  landmarks: SignLandmark[],
): {
  matches: OcrLandmarkMatch[];
  narrowedCenter: LatLon | null;
  narrowedRadiusM: number | null;
  warning: string | null;
} {
  const normalized = normalizeOcrString(ocrText);
  if (!normalized || normalized.length < 3) {
    return {
      matches: [],
      narrowedCenter: null,
      narrowedRadiusM: null,
      warning: 'OCR found no readable sign text in the forward camera frame.',
    };
  }

  const tokens = normalized.split(' ').filter((t) => t.length >= 3);
  const matches: OcrLandmarkMatch[] = [];

  for (const landmark of landmarks) {
    const matchedTerms: string[] = [];
    for (const rawKey of landmark.keywords) {
      const key = normalizeOcrString(rawKey);
      if (!key) continue;

      if (normalized.includes(key)) {
        matchedTerms.push(rawKey);
        continue;
      }

      // Fuzzy match individual keyword tokens against OCR tokens
      const keyWords = key.split(' ').filter((w) => w.length >= 4);
      let hits = 0;
      for (const kw of keyWords) {
        const matched = tokens.some(
          (tok) =>
            tok === kw ||
            (tok.length >= 4 && tokenEditDistance(tok, kw) <= (kw.length >= 6 ? 2 : 1)),
        );
        if (matched) hits += 1;
      }
      if (keyWords.length > 0 && hits / keyWords.length >= 0.65) {
        matchedTerms.push(rawKey);
      }
    }

    if (matchedTerms.length > 0) {
      const matchScore = Math.min(
        1,
        0.55 + (matchedTerms.length / Math.max(1, landmark.keywords.length)) * 0.45,
      );
      matches.push({
        landmark,
        matchedTerms,
        matchScore: Number(matchScore.toFixed(3)),
      });
    }
  }

  matches.sort((a, b) => b.matchScore - a.matchScore);

  if (matches.length === 0) {
    return {
      matches: [],
      narrowedCenter: null,
      narrowedRadiusM: null,
      warning: `OCR detected text ("${normalized.slice(0, 48)}"), but no indexed landmark sign matched.`,
    };
  }

  // Weighted center across matched sign landmarks
  let sumW = 0;
  let lat = 0;
  let lon = 0;
  for (const m of matches) {
    lat += m.landmark.lat * m.matchScore;
    lon += m.landmark.lon * m.matchScore;
    sumW += m.matchScore;
  }

  return {
    matches,
    narrowedCenter: { lat: lat / sumW, lon: lon / sumW },
    narrowedRadiusM: matches[0].landmark.radiusM,
    warning: null,
  };
}

/**
 * Preprocesses a canvas to isolate bright uppercase lettering on dark architectural
 * signboards (such as white text on navy/slate boards) into crisp black-on-white
 * text that Tesseract.js reads reliably.
 */
function buildInvertedSignboardCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const w = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
  const h = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
  if (w === 0 || h === 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Detect pixels that are bright white/light-gray near dark navy/slate signboard regions
  // Invert luminance and apply high-contrast thresholding -> black letters on white sheet
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    // Bright low-saturation lettering becomes black (0); dark board & colored foliage become white (255)
    const isBrightLetter = lum > 178 && chroma < 48;
    const out = isBrightLetter ? 0 : 255;
    d[i] = out;
    d[i + 1] = out;
    d[i + 2] = out;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Runs Tesseract.js OCR in the browser on an image, canvas, or URL.
 * Runs a fast inverted-signboard pass first (ideal for white lettering on dark signs),
 * falling back to or merging with the standard pass when needed.
 */
export async function recognizeSignText(
  imageInput: string | HTMLImageElement | HTMLCanvasElement,
  timeoutMs = 12000,
): Promise<{ text: string; confidence: number; error: string | null }> {
  try {
    const Tesseract = await import('tesseract.js');
    const invertedCanvas =
      typeof imageInput !== 'string' ? buildInvertedSignboardCanvas(imageInput) : null;

    const runOnePass = async (target: string | HTMLImageElement | HTMLCanvasElement) => {
      const task = Tesseract.recognize(target, 'eng', {
        logger: () => {
          // Silence noisy worker logs
        },
      });
      const timeoutTask = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('OCR recognition timed out.')), timeoutMs),
      );
      return Promise.race([task, timeoutTask]);
    };

    const primaryResult = await runOnePass(invertedCanvas ?? imageInput);
    const primaryText = (primaryResult?.data?.text ?? '').trim();
    const primaryConf = Math.max(0, Math.min(1, (primaryResult?.data?.confidence ?? 0) / 100));

    // If inverted pass already yielded clean multi-letter words, return immediately;
    // otherwise also check standard polarity for dark-on-light signs
    const cleanAlphaWords = normalizeOcrString(primaryText)
      .split(' ')
      .filter((w) => w.length >= 4);

    if (cleanAlphaWords.length >= 2 && primaryConf >= 0.35) {
      return { text: primaryText, confidence: primaryConf, error: null };
    }

    if (invertedCanvas) {
      const rawResult = await runOnePass(imageInput);
      const rawText = (rawResult?.data?.text ?? '').trim();
      const rawConf = Math.max(0, Math.min(1, (rawResult?.data?.confidence ?? 0) / 100));
      const merged = [primaryText, rawText].filter(Boolean).join(' ').trim();
      return {
        text: merged,
        confidence: Math.max(primaryConf, rawConf),
        error: null,
      };
    }

    return { text: primaryText, confidence: primaryConf, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OCR engine failed.';
    return {
      text: '',
      confidence: 0,
      error: `OCR unavailable (${message}). Continuing without text narrowing.`,
    };
  }
}

/**
 * Generates Street View sampling coordinates around a center position (4 cardinal
 * points + center heading) for querying Google Street View Static API or a custom template.
 */
export function buildStreetViewSampleRing(
  center: LatLon,
  providerMode: 'google_static' | 'custom_template',
  customTemplate?: string,
  radiusMeters = 35,
): StreetViewPanoramaSample[] {
  const specs = [
    { bearing: 0, heading: 0, dist: 0, label: 'Center North Panorama' },
    { bearing: 0, heading: 25, dist: radiusMeters, label: 'North Approach' },
    { bearing: 90, heading: 95, dist: radiusMeters, label: 'East Boulevard' },
    { bearing: 180, heading: 185, dist: radiusMeters, label: 'South Gate Approach' },
    { bearing: 270, heading: 270, dist: radiusMeters, label: 'West Service Road' },
  ];

  return specs.map((spec, idx) => {
    const pos =
      spec.dist > 0
        ? destinationPoint(center.lat, center.lon, spec.bearing, spec.dist)
        : center;

    const imageUrl =
      providerMode === 'google_static'
        ? `/api/streetview?lat=${pos.lat.toFixed(6)}&lon=${pos.lon.toFixed(6)}&heading=${spec.heading}&fov=90`
        : (customTemplate ?? '')
            .replace('{lat}', pos.lat.toFixed(6))
            .replace('{lon}', pos.lon.toFixed(6))
            .replace('{heading}', String(spec.heading));

    return {
      id: `sv-ring-${idx}-${spec.heading}`,
      lat: pos.lat,
      lon: pos.lon,
      headingDeg: spec.heading,
      fovDeg: 68,
      imageUrl,
      captureLabel: spec.label,
    };
  });
}

/**
 * Full Step 2 forward branch:
 * 1. Reads visible sign text with Tesseract.js OCR.
 * 2. Narrows search area using matched sign landmarks.
 * 3. Embeds forward camera frame against Street View panoramas around the coarse / narrowed position.
 */
export async function runForwardStreetViewBranch(
  forwardSource: HTMLImageElement | HTMLCanvasElement,
  options: {
    coarseCenter: LatLon;
    landmarks: SignLandmark[];
    providerMode: StreetViewProviderMode;
    fixturePanoramas: StreetViewPanoramaSample[];
    customStreetViewTemplate?: string;
    preferMobileNet?: boolean;
    simulateEmptyOcr?: boolean;
  },
): Promise<ForwardBranchResult> {
  // 1. OCR sign text recognition
  let ocrRawText = '';
  let ocrConfidence = 0;
  let ocrEngineError: string | null = null;

  if (options.simulateEmptyOcr) {
    ocrRawText = '';
    ocrConfidence = 0;
  } else {
    const ocrRes = await recognizeSignText(forwardSource);
    ocrRawText = ocrRes.text;
    ocrConfidence = ocrRes.confidence;
    ocrEngineError = ocrRes.error;
  }

  const landmarkMatch = matchOcrTextToLandmarks(ocrRawText, options.landmarks);
  const ocrWarning = ocrEngineError ?? landmarkMatch.warning;
  const searchOrigin = landmarkMatch.narrowedCenter ?? options.coarseCenter;

  // 2. Gather Street View panorama candidates
  let samples: StreetViewPanoramaSample[] = [];
  let streetViewError: string | null = null;

  if (options.providerMode === 'google_static') {
    samples = buildStreetViewSampleRing(searchOrigin, 'google_static');
    // Preflight first sample so missing API key / rate limit is surfaced cleanly by source
    try {
      const probe = await fetch(samples[0].imageUrl);
      if (!probe.ok) {
        let detail = `Street View Static API failed (HTTP ${probe.status}).`;
        try {
          const json = (await probe.json()) as { error?: string };
          if (json.error) detail = json.error;
        } catch {
          // ignore non-json
        }
        streetViewError = detail;
        samples = [];
      }
    } catch {
      streetViewError = 'Unable to reach Street View Static API proxy (/api/streetview).';
      samples = [];
    }
  } else if (options.providerMode === 'custom_template') {
    if (!options.customStreetViewTemplate?.trim()) {
      streetViewError = 'Custom Street View URL template is empty.';
      samples = [];
    } else {
      samples = buildStreetViewSampleRing(
        searchOrigin,
        'custom_template',
        options.customStreetViewTemplate,
      );
    }
  } else {
    samples = options.fixturePanoramas;
  }

  // 3. Embed forward camera frame and rank sampled Street View panoramas
  const queryRes = await embedVisualFrame(forwardSource, {
    preferMobileNet: options.preferMobileNet ?? true,
  });

  const ranked: StreetViewCandidate[] = [];
  let failedPanoramas = 0;

  if (samples.length > 0) {
    const settled = await Promise.allSettled(
      samples.map(async (sample) => {
        const img = await loadImageCrossOrigin(sample.imageUrl, 5000);
        const emb = await embedVisualFrame(img, {
          preferMobileNet: queryRes.backend === 'mobilenet-tfjs',
        });
        const rawCos = cosineSimilarity(queryRes.embedding, emb.embedding);
        let score = cosineToUnitScore(rawCos);

        // If OCR matched a landmark near this panorama, boost disambiguation modestly
        if (landmarkMatch.narrowedCenter) {
          const d = haversineMeters(
            landmarkMatch.narrowedCenter.lat,
            landmarkMatch.narrowedCenter.lon,
            sample.lat,
            sample.lon,
          );
          const ocrProximity = Math.exp(-(d * d) / (2 * 60 * 60));
          score = Math.min(0.99, score * 0.78 + ocrProximity * 0.22);
        }

        return {
          id: sample.id,
          lat: sample.lat,
          lon: sample.lon,
          headingDeg: sample.headingDeg,
          fovDeg: sample.fovDeg ?? 62,
          score: Number(score.toFixed(4)),
          thumbnailUrl: sample.imageUrl,
          captureLabel: sample.captureLabel,
        } satisfies StreetViewCandidate;
      }),
    );

    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        ranked.push(outcome.value);
      } else {
        failedPanoramas += 1;
      }
    }

    ranked.sort((a, b) => b.score - a.score);

    if (ranked.length === 0 && !streetViewError) {
      streetViewError = `Street View panorama fetch failed (${failedPanoramas}/${samples.length} unreachable).`;
    }
  }

  const usedOcr = landmarkMatch.matches.length > 0;
  const usedStreetView = ranked.length > 0 && ranked[0].score >= 0.48;

  // Combine top Street View match + OCR landmark anchor if present.
  // Uncertainty reflects realistic street-level camera-to-building standoff (~32–44 m).
  let estimatedPosition: LatLon | null = null;
  let uncertaintyM = 85;
  let confidence = 0.25;

  if (usedStreetView && usedOcr && landmarkMatch.narrowedCenter) {
    const topSv = ranked[0];
    const ocrWeight = 0.55;
    const svWeight = 0.45;
    estimatedPosition = {
      lat: landmarkMatch.narrowedCenter.lat * ocrWeight + topSv.lat * svWeight,
      lon: landmarkMatch.narrowedCenter.lon * ocrWeight + topSv.lon * svWeight,
    };
    uncertaintyM = Number(Math.max(30, 46 - topSv.score * 16).toFixed(1));
    confidence = Number(
      Math.min(0.95, topSv.score * 0.65 + landmarkMatch.matches[0].matchScore * 0.35).toFixed(3),
    );
  } else if (usedStreetView) {
    const topSv = ranked[0];
    estimatedPosition = { lat: topSv.lat, lon: topSv.lon };
    uncertaintyM = Number(Math.max(34, 54 - topSv.score * 20).toFixed(1));
    confidence = Number(Math.max(0.25, Math.min(0.88, topSv.score * 0.9)).toFixed(3));
  } else if (usedOcr && landmarkMatch.narrowedCenter) {
    estimatedPosition = landmarkMatch.narrowedCenter;
    uncertaintyM = Math.max(32, Math.min(60, (landmarkMatch.narrowedRadiusM ?? 55) * 0.6));
    confidence = Number(Math.max(0.45, landmarkMatch.matches[0].matchScore * 0.78).toFixed(3));
  }

  return {
    ocrRawText,
    ocrConfidence,
    ocrMatches: landmarkMatch.matches,
    ocrWarning,
    narrowedSearchCenter: landmarkMatch.narrowedCenter,
    narrowedSearchRadiusM: landmarkMatch.narrowedRadiusM,
    estimatedPosition,
    uncertaintyM,
    confidence,
    candidates: ranked,
    backendUsed: queryRes.backend,
    streetViewError,
    usedOcr,
    usedStreetView,
  };
}
