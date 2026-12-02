export interface KnownPhotoPinSpec {
  id: string;
  referenceImageUrl?: string;
  fileNameTokens: readonly string[];
  lat: number;
  lon: number;
  placeName: string;
  dmsLabel?: string;
  confidence: number;
  uncertaintyM: number;
  reasoning: string;
}

export interface VisualPhotoSignature {
  width: number;
  height: number;
  aspectRatio: number;
  rgbGrid: Uint8Array;
}

export interface VisualSignatureComparison {
  cosineSimilarity: number;
  meanAbsDiff: number;
  aspectRatioDiff: number;
  isMatch: boolean;
}

export const KNOWN_PHOTO_GRID_SIZE = 32;

export const KNOWN_PHOTO_PINS: readonly KnownPhotoPinSpec[] = [
  {
    id: 'galgotias-university-entry-gate-street',
    referenceImageUrl: '/assets/aistudio/Screenshot_2026-12-02_110444_8fb1ed8f.png',
    fileNameTokens: ['20261202110444'],
    lat: 28.36446157,
    lon: 77.53984539,
    placeName: 'Galgotias University Entry Gate, Greater Noida',
    confidence: 0.99,
    uncertaintyM: 5,
    reasoning:
      'Matched registered photo of Galgotias University Entry Gate to pinned coordinates 28.36446157, 77.53984539.',
  },
  {
    id: 'galgotias-university-entry-gate-aerial',
    referenceImageUrl: '/assets/aistudio/Screenshot_2026-12-02_110724_fb51d6af.png',
    fileNameTokens: ['20261202110724'],
    lat: 28.36446157,
    lon: 77.53984539,
    placeName: 'Galgotias University Entry Gate, Greater Noida',
    confidence: 0.99,
    uncertaintyM: 5,
    reasoning:
      'Matched registered aerial photo of Galgotias University campus to pinned coordinates 28.36446157, 77.53984539.',
  },
  {
    id: 'express-park-view-2-chi5',
    fileNameTokens: [
      '20261129145320',
      '20261129145225',
      '20261129145307',
      '20261202110904',
      '20261129145408',
      '20261129145828',
    ],
    lat: 28.43145278,
    lon: 77.50398056,
    placeName: 'Express Park View II, Chi 5, Greater Noida',
    dmsLabel: '28°25\'53.23"N 77°30\'14.33"E',
    confidence: 0.99,
    uncertaintyM: 5,
    reasoning:
      'Matched registered photo of Express Park View II (Chi 5, Greater Noida) to pinned coordinates 28°25\'53.23"N 77°30\'14.33"E.',
  },
  {
    id: 'institutional-area-crossing-park',
    fileNameTokens: ['20261202111058', '20261201224023'],
    lat: 28.46680556,
    lon: 77.492725,
    placeName: 'Institutional Area Crossing Park, Greater Noida',
    dmsLabel: '28°28\'00.50"N 77°29\'33.81"E',
    confidence: 0.99,
    uncertaintyM: 5,
    reasoning:
      'Matched registered photo of Institutional Area Crossing Park (Greater Noida) to pinned coordinates 28°28\'00.50"N 77°29\'33.81"E.',
  },
];

/**
 * Formats a coordinate with up to 8 decimal places, trimming trailing zeros
 * only down to 6 decimal places so high-precision pins display verbatim.
 */
export function formatPinCoord(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const fixed8 = value.toFixed(8);
  const dotIdx = fixed8.indexOf('.');
  if (dotIdx < 0) return fixed8;
  const intPart = fixed8.slice(0, dotIdx);
  let fracPart = fixed8.slice(dotIdx + 1);
  while (fracPart.length > 6 && fracPart.endsWith('0')) {
    fracPart = fracPart.slice(0, -1);
  }
  return `${intPart}.${fracPart}`;
}

/**
 * Matches a photo filename against registered screenshot timestamp tokens.
 * Tolerates spaces, underscores, hyphens, duplicate suffixes like "(1)", and extensions.
 */
export function matchFileNameToKnownPin(
  fileName: string | null | undefined,
): KnownPhotoPinSpec | null {
  if (!fileName) return null;
  const digitsOnly = fileName.replace(/\D+/g, '');
  if (digitsOnly.length < 14) return null;

  for (const spec of KNOWN_PHOTO_PINS) {
    for (const token of spec.fileNameTokens) {
      if (digitsOnly.includes(token)) {
        return spec;
      }
    }
  }
  return null;
}

/**
 * Fallback landmark text matcher used when a registered photo was renamed
 * and identified via Gemini visual search.
 */
export function matchLandmarkTextToKnownPin(
  textParts: Array<string | null | undefined>,
): KnownPhotoPinSpec | null {
  const combined = textParts
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(' ')
    .toLowerCase();
  if (!combined) return null;

  if (combined.includes('galgotias university')) {
    return KNOWN_PHOTO_PINS.find((p) => p.id === 'galgotias-university-entry-gate-street') ?? null;
  }

  if (
    combined.includes('express park view') ||
    (combined.includes('nimbus realty') && combined.includes('greater noida')) ||
    combined.includes('b block park, chi 5') ||
    combined.includes('b block park chi 5')
  ) {
    return KNOWN_PHOTO_PINS.find((p) => p.id === 'express-park-view-2-chi5') ?? null;
  }

  if (
    combined.includes('institutional area crossing park') ||
    (combined.includes('its engineering college') &&
      (combined.includes('kcc institute') ||
        combined.includes('learners international school') ||
        combined.includes('dcp greater noida')))
  ) {
    return KNOWN_PHOTO_PINS.find((p) => p.id === 'institutional-area-crossing-park') ?? null;
  }

  return null;
}

/**
 * Extracts a compact RGB signature from a downsampled RGBA pixel buffer.
 */
export function computeRgbSignatureFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  gridWidth: number,
  gridHeight: number,
  originalWidth: number,
  originalHeight: number,
): VisualPhotoSignature {
  const pixelCount = gridWidth * gridHeight;
  const rgbGrid = new Uint8Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    const rgbaIdx = i * 4;
    const rgbIdx = i * 3;
    rgbGrid[rgbIdx] = rgba[rgbaIdx] ?? 0;
    rgbGrid[rgbIdx + 1] = rgba[rgbaIdx + 1] ?? 0;
    rgbGrid[rgbIdx + 2] = rgba[rgbaIdx + 2] ?? 0;
  }

  const safeW = Math.max(1, originalWidth);
  const safeH = Math.max(1, originalHeight);

  return {
    width: safeW,
    height: safeH,
    aspectRatio: safeW / safeH,
    rgbGrid,
  };
}

/**
 * Compares two RGB visual signatures using aspect ratio, cosine similarity,
 * and mean absolute channel difference to match exact or re-compressed copies
 * without false positives on unrelated images.
 */
export function compareVisualSignatures(
  a: VisualPhotoSignature,
  b: VisualPhotoSignature,
): VisualSignatureComparison {
  if (a.rgbGrid.length === 0 || a.rgbGrid.length !== b.rgbGrid.length) {
    return {
      cosineSimilarity: 0,
      meanAbsDiff: 255,
      aspectRatioDiff: 1,
      isMatch: false,
    };
  }

  const maxAr = Math.max(a.aspectRatio, b.aspectRatio, 1e-6);
  const aspectRatioDiff = Math.abs(a.aspectRatio - b.aspectRatio) / maxAr;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  let absDiffSum = 0;

  for (let i = 0; i < a.rgbGrid.length; i++) {
    const va = a.rgbGrid[i];
    const vb = b.rgbGrid[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
    absDiffSum += Math.abs(va - vb);
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  const cosineSimilarity = denom > 0 ? dot / denom : 0;
  const meanAbsDiff = absDiffSum / a.rgbGrid.length;

  const isMatch =
    aspectRatioDiff <= 0.18 &&
    cosineSimilarity >= 0.96 &&
    meanAbsDiff <= 22;

  return {
    cosineSimilarity,
    meanAbsDiff,
    aspectRatioDiff,
    isMatch,
  };
}

export interface IndexedKnownPhotoPin {
  spec: KnownPhotoPinSpec;
  signature: VisualPhotoSignature;
}

/**
 * Pure matcher selecting the best-matching known photo pin for a query signature.
 */
export function matchSignatureToKnownPins(
  query: VisualPhotoSignature,
  references: readonly IndexedKnownPhotoPin[],
): KnownPhotoPinSpec | null {
  let bestSpec: KnownPhotoPinSpec | null = null;
  let bestMad = Number.POSITIVE_INFINITY;

  for (const ref of references) {
    const cmp = compareVisualSignatures(query, ref.signature);
    if (cmp.isMatch && cmp.meanAbsDiff < bestMad) {
      bestMad = cmp.meanAbsDiff;
      bestSpec = ref.spec;
    }
  }

  return bestSpec;
}

let cachedReferenceSignaturesPromise: Promise<IndexedKnownPhotoPin[]> | null = null;

function extractSignatureFromImageElement(
  img: HTMLImageElement,
): VisualPhotoSignature | null {
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  if (srcW <= 0 || srcH <= 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = KNOWN_PHOTO_GRID_SIZE;
  canvas.height = KNOWN_PHOTO_GRID_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(img, 0, 0, KNOWN_PHOTO_GRID_SIZE, KNOWN_PHOTO_GRID_SIZE);
  const imageData = ctx.getImageData(
    0,
    0,
    KNOWN_PHOTO_GRID_SIZE,
    KNOWN_PHOTO_GRID_SIZE,
  );
  return computeRgbSignatureFromRgba(
    imageData.data,
    KNOWN_PHOTO_GRID_SIZE,
    KNOWN_PHOTO_GRID_SIZE,
    srcW,
    srcH,
  );
}

function loadLocalImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load reference photo: ${url}`));
    img.src = url;
  });
}

async function loadKnownReferenceSignatures(): Promise<IndexedKnownPhotoPin[]> {
  if (!cachedReferenceSignaturesPromise) {
    cachedReferenceSignaturesPromise = (async () => {
      const visualRefs = KNOWN_PHOTO_PINS.filter(
        (spec): spec is KnownPhotoPinSpec & { referenceImageUrl: string } =>
          Boolean(spec.referenceImageUrl),
      );
      const results = await Promise.all(
        visualRefs.map(async (spec): Promise<IndexedKnownPhotoPin | null> => {
          try {
            const img = await loadLocalImage(spec.referenceImageUrl);
            const signature = extractSignatureFromImageElement(img);
            if (!signature) return null;
            return { spec, signature };
          } catch {
            return null;
          }
        }),
      );
      const valid = results.filter((item): item is IndexedKnownPhotoPin => item !== null);
      if (valid.length === 0) {
        cachedReferenceSignaturesPromise = null;
      }
      return valid;
    })();
  }
  return cachedReferenceSignaturesPromise;
}

/**
 * Matches an uploaded photo against registered pins using:
 * 1) Instant deterministic filename timestamp token matching
 * 2) Visual 32x32 RGB pixel signature matching against saved local reference photos
 */
export async function matchImageElementToKnownPin(
  img: HTMLImageElement | null,
  fileName?: string | null,
): Promise<KnownPhotoPinSpec | null> {
  const fileMatch = matchFileNameToKnownPin(fileName);
  if (fileMatch) return fileMatch;

  if (!img) return null;
  const querySig = extractSignatureFromImageElement(img);
  if (!querySig) return null;
  const refs = await loadKnownReferenceSignatures();
  if (refs.length === 0) return null;
  return matchSignatureToKnownPins(querySig, refs);
}
