import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import type { LatLon } from '../src/types/skymatch';
import {
  buildEarthTileGrid,
  extractGroundingSources,
  parseStage1SearchText,
  resolveRefinedMapMatch,
  type GeminiGridTile,
  type GeminiMapMatchResponse,
  type GeminiStage1SearchResult,
  type GeminiStage2MatchPayload,
} from '../src/utils/geminiMatch';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 8 * 1024 * 1024; // ~6 MB decoded per image

export interface GeminiMatchMapRequest {
  downwardImageBase64?: string | null;
  downwardMimeType?: string | null;
  forwardImageBase64?: string | null;
  forwardMimeType?: string | null;
  searchCenter: LatLon;
  zoom?: number;
  useGlobalSearch?: boolean;
  customSatelliteUrl?: string | null;
}

export class GeminiMatchHttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiMatchHttpError(
      503,
      'MISSING_GEMINI_API_KEY',
      'GEMINI_API_KEY is not configured on the server. Please configure it in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function normalizeImageInput(
  rawBase64: string | null | undefined,
  rawMimeType: string | null | undefined,
  label: string,
): { data: string; mimeType: string } | null {
  if (!rawBase64 || typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    return null;
  }
  let data = rawBase64.trim();
  let mimeType =
    typeof rawMimeType === 'string' && rawMimeType.trim()
      ? rawMimeType.trim().toLowerCase()
      : 'image/jpeg';

  const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(data);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase();
    data = dataUrlMatch[2];
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new GeminiMatchHttpError(
      400,
      'INVALID_IMAGE_MIME',
      `${label} must be JPEG, PNG, or WebP (received ${mimeType}).`,
    );
  }

  if (data.length > MAX_BASE64_LENGTH) {
    throw new GeminiMatchHttpError(
      413,
      'IMAGE_TOO_LARGE',
      `${label} exceeds the maximum allowed payload size.`,
    );
  }

  return { data, mimeType };
}

function mapGeminiSdkError(err: unknown): GeminiMatchHttpError {
  if (err instanceof GeminiMatchHttpError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const statusMatch = /\b(400|401|403|404|429|500|502|503|504)\b/.exec(rawMessage);
  const statusFromErr =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : statusMatch
        ? Number(statusMatch[1])
        : 502;

  if (
    statusFromErr === 400 ||
    statusFromErr === 401 ||
    statusFromErr === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMessage)
  ) {
    return new GeminiMatchHttpError(
      statusFromErr === 403 ? 403 : 400,
      'GEMINI_AUTH_ERROR',
      'Gemini API authentication or permission failed. Please check your GEMINI_API_KEY in Settings > Secrets.',
    );
  }

  if (statusFromErr === 429 || /RESOURCE_EXHAUSTED/i.test(rawMessage)) {
    return new GeminiMatchHttpError(
      429,
      'GEMINI_RATE_LIMITED',
      'Gemini API rate limit or quota exceeded. Wait a moment or check your billing quota in Settings > Secrets.',
    );
  }

  if (statusFromErr === 404 || /NOT_FOUND/i.test(rawMessage)) {
    return new GeminiMatchHttpError(
      502,
      'GEMINI_MODEL_NOT_FOUND',
      `Gemini model "${GEMINI_MODEL}" returned NOT_FOUND: ${rawMessage}`,
    );
  }

  return new GeminiMatchHttpError(
    statusFromErr >= 400 && statusFromErr < 600 ? statusFromErr : 502,
    'GEMINI_UPSTREAM_ERROR',
    `Gemini visual matching failed: ${rawMessage.slice(0, 220)}`,
  );
}

async function withTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const mapped = mapGeminiSdkError(err);
    if (
      mapped.status === 429 ||
      mapped.status === 500 ||
      mapped.status === 502 ||
      mapped.status === 503
    ) {
      const delayMs = mapped.status === 429 ? 1800 : 650;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        return await fn();
      } catch (retryErr) {
        throw mapGeminiSdkError(retryErr);
      }
    }
    throw mapped;
  }
}

async function fetchTileAsBase64(
  tile: GeminiGridTile,
): Promise<{ tile: GeminiGridTile; base64: string; mimeType: string } | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6500);
  try {
    const resp = await fetch(tile.tileUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SkyMatch-EarthMatcher/1.0',
      },
    });
    if (!resp.ok) return null;
    const contentType = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const mimeType = ALLOWED_MIME_TYPES.has(contentType) ? contentType : 'image/jpeg';
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength < 200) return null;
    return {
      tile,
      base64: buf.toString('base64'),
      mimeType,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function runGeminiImageSearchAndMapMatch(
  req: GeminiMatchMapRequest,
): Promise<GeminiMapMatchResponse> {
  const startedAt = Date.now();
  const ai = getGeminiClient();

  const downward = normalizeImageInput(
    req.downwardImageBase64,
    req.downwardMimeType,
    'Downward image',
  );
  const forward = normalizeImageInput(
    req.forwardImageBase64,
    req.forwardMimeType,
    'Forward image',
  );

  if (!downward && !forward) {
    throw new GeminiMatchHttpError(
      400,
      'MISSING_IMAGE',
      'Provide at least one downward or forward photo to search and match against Earth imagery.',
    );
  }

  const centerLat = Number(req.searchCenter?.lat);
  const centerLon = Number(req.searchCenter?.lon);
  if (
    !Number.isFinite(centerLat) ||
    !Number.isFinite(centerLon) ||
    centerLat < -85 ||
    centerLat > 85 ||
    centerLon < -180 ||
    centerLon > 180
  ) {
    throw new GeminiMatchHttpError(
      400,
      'INVALID_SEARCH_CENTER',
      'A valid searchCenter { lat, lon } is required.',
    );
  }

  const searchCenter: LatLon = { lat: centerLat, lon: centerLon };
  const zoom = Math.max(15, Math.min(19, Math.round(Number(req.zoom) || 18)));
  const useGlobalSearch = req.useGlobalSearch !== false;

  // Build shared query image parts
  const queryParts: Part[] = [];
  if (downward) {
    queryParts.push({ text: '[QUERY DOWNWARD / AERIAL PHOTO]' });
    queryParts.push({
      inlineData: {
        mimeType: downward.mimeType,
        data: downward.data,
      },
    });
  }
  if (forward) {
    queryParts.push({ text: '[QUERY FORWARD / STREET-LEVEL PHOTO]' });
    queryParts.push({
      inlineData: {
        mimeType: forward.mimeType,
        data: forward.data,
      },
    });
  }

  // Stage 1: Gemini Visual Image Search with Google Search Grounding
  let stage1: GeminiStage1SearchResult = {
    placeName: null,
    detectedText: [],
    visualClues: [],
    lat: null,
    lon: null,
    searchConfidence: 0,
    summary: '',
  };
  let groundingSources: Array<{ title: string; uri: string }> = [];

  if (useGlobalSearch) {
    const stage1Prompt = [
      'You are a precision geospatial image search & geolocation analyst.',
      'Examine the provided query photo(s) carefully:',
      '1. Transcribe any visible signage, gate text, business names, street markers, building markings, or landmarks.',
      '2. List distinctive top-down visual features useful for matching against satellite map imagery (e.g. swimming pools, solar panel rows, curved roads, roof shapes, parks, bridges, intersections, water bodies).',
      '3. Use Google Search to locate the exact real-world place and its WGS-84 latitude/longitude coordinates.',
      `Current map hint (ONLY use if the image has no distinctive global identity): lat=${searchCenter.lat.toFixed(6)}, lon=${searchCenter.lon.toFixed(6)}.`,
      'Return your findings as a single valid JSON object inside a ```json``` block with this exact schema:',
      '{',
      '  "placeName": "Specific place or neighborhood name, or null if unknown",',
      '  "detectedText": ["visible sign text 1", "..."],',
      '  "visualClues": ["distinctive satellite-visible feature 1", "..."],',
      '  "lat": 28.432211,',
      '  "lon": 77.504362,',
      '  "searchConfidence": 0.85,',
      '  "summary": "1-2 sentence explanation of how the location was identified."',
      '}',
      'If you cannot determine coordinates reliably from the image, set lat and lon to null and searchConfidence to 0.0.',
    ].join('\n');

    try {
      const stage1Resp = await withTransientRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: {
            parts: [...queryParts, { text: stage1Prompt }],
          },
          config: {
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        }),
      );

      stage1 = parseStage1SearchText(stage1Resp.text ?? '');
      groundingSources = extractGroundingSources(
        stage1Resp.candidates?.[0]?.groundingMetadata?.groundingChunks,
      );
      // Brief spacing before Stage 2 multimodal map comparison to avoid burst RPM limits
      await new Promise((resolve) => setTimeout(resolve, 400));
    } catch (err) {
      const mapped = mapGeminiSdkError(err);
      // If optional Google Search grounding hits a transient 429 rate limit, still proceed
      // with real Gemini Stage 2 multimodal comparison against the Earth satellite tiles.
      if (mapped.status !== 429) {
        throw mapped;
      }
    }
  }

  const usedGlobalDiscovery = Boolean(
    useGlobalSearch &&
      stage1.lat !== null &&
      stage1.lon !== null &&
      stage1.searchConfidence >= 0.4,
  );

  const targetCenter: LatLon =
    usedGlobalDiscovery && stage1.lat !== null && stage1.lon !== null
      ? { lat: stage1.lat, lon: stage1.lon }
      : searchCenter;

  // Stage 2: Fetch a 3x3 grid of real Earth satellite map tiles around targetCenter & match visually with Gemini
  const gridTiles = buildEarthTileGrid(targetCenter, zoom, 1, req.customSatelliteUrl);
  const fetchedTileResults = (await Promise.all(gridTiles.map(fetchTileAsBase64))).filter(
    (item): item is NonNullable<typeof item> => item !== null,
  );

  if (fetchedTileResults.length === 0) {
    throw new GeminiMatchHttpError(
      502,
      'EARTH_TILES_UNAVAILABLE',
      'Could not fetch Earth satellite map tiles around the target coordinates to compare against the photo.',
    );
  }

  const stage2Parts: Part[] = [
    ...queryParts,
    {
      text: [
        'Below are real overhead Earth satellite map tiles surrounding the candidate search area.',
        stage1.placeName ? `Stage 1 Search identified place: ${stage1.placeName}` : '',
        stage1.detectedText.length > 0
          ? `Visible signage/text detected: ${stage1.detectedText.join(', ')}`
          : '',
        stage1.visualClues.length > 0
          ? `Visual clues to look for on the map tiles: ${stage1.visualClues.join(', ')}`
          : '',
        'Compare the query photo(s) directly against every numbered Earth satellite map tile below.',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];

  for (const item of fetchedTileResults) {
    stage2Parts.push({
      text: `[MAP TILE #${item.tile.tileIndex} | z${item.tile.tileZ}/${item.tile.tileX}/${item.tile.tileY} | center ${item.tile.lat.toFixed(6)}, ${item.tile.lon.toFixed(6)}]`,
    });
    stage2Parts.push({
      inlineData: {
        mimeType: item.mimeType,
        data: item.base64,
      },
    });
  }

  stage2Parts.push({
    text: [
      'Visually align the query photo(s) with the Earth satellite map tiles above.',
      'Score every provided tile from 0.0 (no match) to 1.0 (exact visual match).',
      'Pick bestTileIndex as the tile number that best contains the photographed location.',
      'Provide subTileX (0.0 = west edge to 1.0 = east edge) and subTileY (0.0 = north edge to 1.0 = south edge) pinpointing the exact feature inside bestTileIndex.',
      'Estimate uncertaintyM (12 to 250 meters) and confidence (0.05 to 0.98).',
      'Keep reasoning to 1-2 concrete sentences naming the exact visual structures matched between the photo and map tile.',
    ].join(' '),
  });

  const stage2Resp = await withTransientRetry(() =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: { parts: stage2Parts },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            bestTileIndex: {
              type: Type.INTEGER,
              description: 'Index of the best matching map tile (0..8).',
            },
            subTileX: {
              type: Type.NUMBER,
              description: 'Normalized east-west position inside bestTileIndex (0.0=west, 1.0=east).',
            },
            subTileY: {
              type: Type.NUMBER,
              description: 'Normalized north-south position inside bestTileIndex (0.0=north, 1.0=south).',
            },
            confidence: {
              type: Type.NUMBER,
              description: 'Overall localization match confidence between 0.05 and 0.98.',
            },
            uncertaintyM: {
              type: Type.NUMBER,
              description: 'Estimated 1-sigma position uncertainty radius in meters (12..250).',
            },
            headingDeg: {
              type: Type.NUMBER,
              description: 'Estimated camera heading in degrees clockwise from north (0..359), or -1 if unknown.',
            },
            placeName: {
              type: Type.STRING,
              description: 'Concise place or area label for the matched map location.',
            },
            reasoning: {
              type: Type.STRING,
              description: '1-2 sentences describing the exact visual match between the query image and Earth map tile.',
            },
            tileScores: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  tileIndex: { type: Type.INTEGER },
                  score: { type: Type.NUMBER },
                  matchedFeatures: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['tileIndex', 'score'],
              },
            },
          },
          required: ['bestTileIndex', 'confidence', 'uncertaintyM', 'reasoning', 'tileScores'],
        },
      },
    }),
  );

  let parsedStage2: GeminiStage2MatchPayload;
  try {
    parsedStage2 = JSON.parse((stage2Resp.text ?? '{}').trim()) as GeminiStage2MatchPayload;
  } catch {
    throw new GeminiMatchHttpError(
      502,
      'GEMINI_INVALID_JSON',
      'Gemini returned an unreadable JSON payload during map-image matching.',
    );
  }

  if (typeof parsedStage2.headingDeg === 'number' && parsedStage2.headingDeg < 0) {
    parsedStage2.headingDeg = null;
  }

  const resolved = resolveRefinedMapMatch(
    fetchedTileResults.map((item) => item.tile),
    parsedStage2,
    targetCenter,
  );

  const stage2FeatureClues = (parsedStage2.tileScores ?? [])
    .find((t) => t.tileIndex === resolved.matchedTileIndex)
    ?.matchedFeatures?.filter((s) => typeof s === 'string' && s.trim().length > 0) ?? [];

  const mergedClues = Array.from(new Set([...stage2FeatureClues, ...stage1.visualClues])).slice(
    0,
    8,
  );

  const placeName =
    stage1.placeName ||
    (typeof parsedStage2.placeName === 'string' && parsedStage2.placeName.trim().length > 0
      ? parsedStage2.placeName.trim()
      : `${resolved.lat.toFixed(5)}, ${resolved.lon.toFixed(5)}`);

  return {
    lat: resolved.lat,
    lon: resolved.lon,
    uncertaintyM: resolved.uncertaintyM,
    confidence: resolved.confidence,
    headingDeg: resolved.headingDeg,
    placeName,
    detectedText: stage1.detectedText,
    visualClues: mergedClues,
    reasoning: resolved.reasoning,
    matchedTileIndex: resolved.matchedTileIndex,
    searchUsedCenter: targetCenter,
    usedGlobalDiscovery,
    satelliteCandidates: resolved.satelliteCandidates,
    groundingSources,
    latencyMs: Math.max(1, Date.now() - startedAt),
    model: GEMINI_MODEL,
  };
}
