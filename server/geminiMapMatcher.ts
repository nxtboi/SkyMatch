import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import type { LatLon } from '../src/types/skymatch';
import {
  buildEarthTileGrid,
  extractGroundingSources,
  parseStage1SearchText,
  reconcileStage1WithGeocoders,
  resolveRefinedMapMatch,
  type GeminiGridTile,
  type GeminiLocationSource,
  type GeminiMapMatchResponse,
  type GeminiStage1SearchResult,
  type GeminiStage2MatchPayload,
  type GeocodedCandidate,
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
  hasExplicitSearchCenter?: boolean;
  exifGps?: LatLon | null;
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

function parseValidLatLon(raw: LatLon | null | undefined): LatLon | null {
  if (!raw || typeof raw !== 'object') return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -85 ||
    lat > 85 ||
    lon < -180 ||
    lon > 180 ||
    (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
  ) {
    return null;
  }
  return { lat: Number(lat.toFixed(7)), lon: Number(lon.toFixed(7)) };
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new GeminiMatchHttpError(
          504,
          'GEMINI_TIMEOUT',
          `${label} timed out after ${Math.round(ms / 1000)}s.`,
        ),
      );
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function withTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
  const maxRetries = 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const mapped = mapGeminiSdkError(err);
      const isTransient =
        mapped.code !== 'MISSING_GEMINI_API_KEY' &&
        (mapped.status === 429 ||
          mapped.status === 500 ||
          mapped.status === 502 ||
          mapped.status === 503);
      if (!isTransient || attempt === maxRetries) {
        throw mapped;
      }
      const baseDelay = mapped.status === 429 ? 1600 : 1000;
      const delayMs = baseDelay * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw mapGeminiSdkError(lastErr);
}

const SPECIFIC_NOMINATIM_CLASSES = new Set([
  'amenity',
  'building',
  'historic',
  'leisure',
  'man_made',
  'office',
  'railway',
  'shop',
  'tourism',
  'aeroway',
  'bridge',
  'highway',
  'landuse',
  'natural',
  'waterway',
]);

const COARSE_NOMINATIM_TYPES = new Set([
  'country',
  'state',
  'province',
  'region',
  'county',
  'city',
  'municipality',
  'administrative',
  'district',
  'suburb',
  'town',
]);

const SPECIFIC_ESRI_ADDR_TYPES = new Set([
  'POI',
  'PointAddress',
  'Subaddress',
  'StreetAddress',
  'StreetInt',
  'StreetName',
  'BuildingName',
]);

async function fetchNominatimCandidates(query: string): Promise<GeocodedCandidate[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '3');
    url.searchParams.set('q', query);
    const resp = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SkyMatch-Geolocator/1.0',
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
      class?: string;
      type?: string;
      addresstype?: string;
      importance?: number;
    }>;
    if (!Array.isArray(data)) return [];
    return data
      .map((item) => {
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const cls = (item.class ?? '').toLowerCase();
        const type = (item.type ?? '').toLowerCase();
        const addrType = (item.addresstype ?? '').toLowerCase();
        const isCoarse =
          COARSE_NOMINATIM_TYPES.has(type) || COARSE_NOMINATIM_TYPES.has(addrType);
        const isSpecific = !isCoarse && (SPECIFIC_NOMINATIM_CLASSES.has(cls) || Boolean(addrType));
        const importance = typeof item.importance === 'number' ? item.importance : 0.5;
        return {
          provider: 'nominatim' as const,
          lat,
          lon,
          displayName: item.display_name ?? query,
          isSpecific,
          score: Math.min(0.98, Math.max(0.5, 0.55 + importance * 0.45)),
        };
      })
      .filter(Boolean) as GeocodedCandidate[];
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchEsriGeocoderCandidates(query: string): Promise<GeocodedCandidate[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL(
      'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates',
    );
    url.searchParams.set('f', 'json');
    url.searchParams.set('maxLocations', '3');
    url.searchParams.set('outFields', 'Match_addr,Addr_type,PlaceName');
    url.searchParams.set('singleLine', query);

    const resp = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SkyMatch-Geolocator/1.0',
      },
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      candidates?: Array<{
        address?: string;
        score?: number;
        location?: { x?: number; y?: number };
        attributes?: { Addr_type?: string; Match_addr?: string; PlaceName?: string };
      }>;
    };
    if (!Array.isArray(data.candidates)) return [];
    return data.candidates
      .map((item) => {
        const lat = Number(item.location?.y);
        const lon = Number(item.location?.x);
        const rawScore = Number(item.score ?? 0);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || rawScore < 72) return null;
        const addrType = item.attributes?.Addr_type ?? '';
        return {
          provider: 'esri' as const,
          lat,
          lon,
          displayName: item.attributes?.Match_addr || item.address || query,
          isSpecific: SPECIFIC_ESRI_ADDR_TYPES.has(addrType),
          score: Math.min(0.97, rawScore / 100),
        };
      })
      .filter(Boolean) as GeocodedCandidate[];
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
}

async function geocodePlaceCandidates(query: string): Promise<GeocodedCandidate[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 3) return [];
  const [nominatim, esri] = await Promise.all([
    fetchNominatimCandidates(trimmed),
    fetchEsriGeocoderCandidates(trimmed),
  ]);
  return [...nominatim, ...esri];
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
    'Primary photo',
  );
  const forward = normalizeImageInput(
    req.forwardImageBase64,
    req.forwardMimeType,
    'Secondary photo',
  );

  if (!downward && !forward) {
    throw new GeminiMatchHttpError(
      400,
      'MISSING_IMAGE',
      'Provide at least one photo or camera frame to search and match against Earth imagery.',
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
  const hasExplicitSearchCenter = Boolean(req.hasExplicitSearchCenter);
  const validExifGps = parseValidLatLon(req.exifGps);
  const zoom = Math.max(15, Math.min(19, Math.round(Number(req.zoom) || 18)));
  const useGlobalSearch = req.useGlobalSearch !== false;

  // Build neutral query image parts so street-level uploads aren't mislabeled as downward drone shots
  const queryParts: Part[] = [];
  if (downward) {
    queryParts.push({
      text: '[QUERY PHOTO 1 — inspect camera angle directly (may be street-level, oblique, or overhead aerial)]',
    });
    queryParts.push({
      inlineData: {
        mimeType: downward.mimeType,
        data: downward.data,
      },
    });
  }
  if (forward) {
    queryParts.push({
      text: '[QUERY PHOTO 2 — forward / oblique / street-level perspective]',
    });
    queryParts.push({
      inlineData: {
        mimeType: forward.mimeType,
        data: forward.data,
      },
    });
  }

  // Stage 1: Gemini Visual Image Search with Google Search Grounding (ZERO default Chi V bias!)
  let stage1: GeminiStage1SearchResult = {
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
  let groundingSources: Array<{ title: string; uri: string }> = [];

  if (useGlobalSearch || validExifGps) {
    const locationContextLine = validExifGps
      ? `The photo contains verified EXIF GPS metadata at lat=${validExifGps.lat.toFixed(6)}, lon=${validExifGps.lon.toFixed(6)}. Identify the exact real-world place, building, or landmark at those coordinates.`
      : hasExplicitSearchCenter
        ? `Optional user-selected map search hint (ONLY use if the photo itself has no stronger global location identity): lat=${searchCenter.lat.toFixed(6)}, lon=${searchCenter.lon.toFixed(6)}.`
        : 'IMPORTANT: Search GLOBALLY anywhere on Earth. Do NOT assume any default city or region—rely strictly on visual evidence inside the photo(s).';

    const stage1Prompt = [
      'You are an expert OSINT geospatial visual localization analyst.',
      'Carefully inspect every visual detail in the query photo(s) and tell the gps coordinates of centre of this image:',
      '1. Transcribe ALL readable signage, shop names, street signs, gate text, banners, logos, language/script, license plate formats, and building markings.',
      '2. Identify recognizable landmarks, monuments, campuses, bridges, intersections, skylines, architectural styles, road markings, and distinctive satellite-visible features (pools, solar panels, courtyards, stadiums, rivers, intersections).',
      '3. Actively run Google Search queries on the visible text, landmarks, and visual features to tell the gps coordinates of centre of this image with exact real-world latitude and longitude (to 5-6 decimal places).',
      locationContextLine,
      'Return your findings as a single valid JSON object inside a ```json``` block with this exact schema:',
      '{',
      '  "placeName": "Exact place, landmark, building, or street name with city & country, or null if truly unidentifiable",',
      '  "geocodingQuery": "Clean searchable address or landmark query for map geocoding (e.g. Specific Landmark, Street/Area, City, Country), or null",',
      '  "cameraViewType": "nadir_aerial | oblique_aerial | street_level",',
      '  "detectedText": ["exact visible sign text 1", "..."],',
      '  "visualClues": ["distinctive visual or satellite-visible feature 1", "..."],',
      '  "lat": <decimal latitude number or null>,',
      '  "lon": <decimal longitude number or null>,',
      '  "searchConfidence": <number from 0.0 to 1.0>,',
      '  "summary": "1-2 concrete sentences explaining the exact visual clues and search evidence that identified this location."',
      '}',
      'Never guess or invent coordinates if you cannot identify the location from the photo; set lat and lon to null and searchConfidence to 0.0.',
    ].join('\n');

    try {
      const stage1Resp = await withTimeout(
        withTransientRetry(() =>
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
        ),
        45_000,
        'Gemini global image search',
      );

      stage1 = parseStage1SearchText(stage1Resp.text ?? '');
      groundingSources = extractGroundingSources(
        stage1Resp.candidates?.[0]?.groundingMetadata?.groundingChunks,
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
    } catch (err) {
      const mapped = mapGeminiSdkError(err);
      // Only proceed past Stage 1 transient errors if we have EXIF GPS or an explicit user-set search center
      const canFallbackLocally = Boolean(validExifGps) || hasExplicitSearchCenter || !useGlobalSearch;
      if (
        !canFallbackLocally ||
        mapped.code === 'MISSING_GEMINI_API_KEY' ||
        (mapped.status !== 429 &&
          mapped.status !== 502 &&
          mapped.status !== 503 &&
          mapped.status !== 504)
      ) {
        throw mapped;
      }
    }
  }

  // Stage 1B: Exact Real-World Geocoding Verification (OSM Nominatim + Esri World Geocoder)
  let reconciled = {
    lat: stage1.lat,
    lon: stage1.lon,
    usedGeocoder: false,
    geocoderProvider: null as 'nominatim' | 'esri' | null,
    effectiveConfidence: stage1.searchConfidence,
  };

  if (!validExifGps && useGlobalSearch) {
    const queryToGeocode = stage1.geocodingQuery || stage1.placeName;
    if (queryToGeocode && (stage1.searchConfidence >= 0.25 || stage1.detectedText.length > 0)) {
      const geocodedCandidates = await geocodePlaceCandidates(queryToGeocode);
      reconciled = reconcileStage1WithGeocoders(stage1, geocodedCandidates);
    }
  }

  const usedGlobalDiscovery = Boolean(
    !validExifGps &&
      useGlobalSearch &&
      reconciled.lat !== null &&
      reconciled.lon !== null &&
      reconciled.effectiveConfidence >= 0.35,
  );

  // Determine exact search anchor — NEVER silently fall back to the default Chi V viewport
  // when Global Search is enabled and no explicit search center was set by the user.
  let targetCenter: LatLon;
  let anchorKind: 'exif_gps' | 'global_search' | 'explicit_search_center';

  if (validExifGps) {
    targetCenter = validExifGps;
    anchorKind = 'exif_gps';
  } else if (usedGlobalDiscovery && reconciled.lat !== null && reconciled.lon !== null) {
    targetCenter = { lat: reconciled.lat, lon: reconciled.lon };
    anchorKind = 'global_search';
  } else if (hasExplicitSearchCenter || !useGlobalSearch) {
    targetCenter = searchCenter;
    anchorKind = 'explicit_search_center';
  } else {
    throw new GeminiMatchHttpError(
      422,
      'LOCATION_NOT_FOUND',
      stage1.summary
        ? `Could not pinpoint exact coordinates globally: ${stage1.summary.slice(0, 180)} Upload a photo with clearer landmarks/signage, or click "Set search center" on the map to search a specific area.`
        : 'Could not determine the exact global location from this photo alone. Upload a photo with visible landmarks, signage, or GPS metadata, or click "Set search center" on the map to narrow the search area.',
    );
  }

  // Stage 2: Fetch a 3x3 grid of real Earth satellite map tiles around targetCenter & verify visually with Gemini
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
        'Below are real overhead Earth satellite map tiles surrounding the candidate location.',
        validExifGps
          ? `Photo EXIF GPS anchor: ${validExifGps.lat.toFixed(6)}, ${validExifGps.lon.toFixed(6)}`
          : '',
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
      'Set visualMatchFound=true ONLY if you clearly identify matching physical structures (building footprint, monument layout, courtyard, pool, road geometry, intersection, river/coastline) on one of the satellite tiles.',
      'If the photo is street-level or rooftops cannot be confidently matched from overhead imagery, set visualMatchFound=false rather than guessing a random tile.',
      'Score every provided tile from 0.0 (no match) to 1.0 (exact visual match).',
      'Pick bestTileIndex as the tile number that best contains the photographed location (default to center tile #4 if street-level/ambiguous).',
      'Provide subTileX (0.0 = west edge to 1.0 = east edge) and subTileY (0.0 = north edge to 1.0 = south edge) pinpointing the exact feature inside bestTileIndex.',
      'Estimate uncertaintyM (12 to 250 meters) and confidence (0.05 to 0.98).',
      'Keep reasoning to 1-2 concrete sentences naming the exact visual structures matched between the photo and map tile.',
    ].join(' '),
  });

  const stage2Resp = await withTimeout(
    withTransientRetry(() =>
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
              visualMatchFound: {
                type: Type.BOOLEAN,
                description:
                  'True ONLY if distinctive structures in the photo clearly match the satellite tile imagery.',
              },
              subTileX: {
                type: Type.NUMBER,
                description:
                  'Normalized east-west position inside bestTileIndex (0.0=west, 1.0=east).',
              },
              subTileY: {
                type: Type.NUMBER,
                description:
                  'Normalized north-south position inside bestTileIndex (0.0=north, 1.0=south).',
              },
              confidence: {
                type: Type.NUMBER,
                description: 'Visual satellite tile match confidence between 0.05 and 0.98.',
              },
              uncertaintyM: {
                type: Type.NUMBER,
                description: 'Estimated 1-sigma position uncertainty radius in meters (12..250).',
              },
              headingDeg: {
                type: Type.NUMBER,
                description:
                  'Estimated camera heading in degrees clockwise from north (0..359), or -1 if unknown.',
              },
              placeName: {
                type: Type.STRING,
                description: 'Concise place or area label for the matched map location.',
              },
              reasoning: {
                type: Type.STRING,
                description:
                  '1-2 sentences describing the exact visual match between the query image and Earth map tile.',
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
            required: [
              'bestTileIndex',
              'visualMatchFound',
              'confidence',
              'uncertaintyM',
              'reasoning',
              'tileScores',
            ],
          },
        },
      }),
    ),
    42_000,
    'Gemini Earth map tile matching',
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

  // Non-destructive coordinate resolution:
  // - EXIF GPS: always preserve exact camera GPS coordinates (meter-level accuracy).
  // - Street-level photo identified via Stage 1 + Geocoder: preserve exact POI/geocoded coordinate
  //   instead of letting top-down roof matching shift the pin onto a wrong adjacent block!
  // - Aerial/oblique global discovery: refine with Stage 2 sub-tile ONLY if Stage 2 visually verifies a strong match.
  // - Explicit local search center: allow Stage 2 tile refinement within the user's chosen search region.
  const forceExactCenter =
    anchorKind === 'exif_gps' ||
    (anchorKind === 'global_search' && stage1.cameraViewType === 'street_level');

  const resolved = resolveRefinedMapMatch(
    fetchedTileResults.map((item) => item.tile),
    parsedStage2,
    targetCenter,
    {
      forceExactCenter,
      preserveExactCenterWhenUnverified: anchorKind === 'global_search',
      minTileScoreForRefinement: 0.6,
    },
  );

  let locationSource: GeminiLocationSource;
  if (anchorKind === 'exif_gps') {
    locationSource = 'exif_gps';
  } else if (anchorKind === 'global_search') {
    if (resolved.usedTileRefinement) {
      locationSource = 'gemini_search_tile_refined';
    } else if (reconciled.usedGeocoder) {
      locationSource = 'gemini_search_geocoded';
    } else {
      locationSource = 'gemini_search';
    }
  } else {
    locationSource = 'local_tile_match';
  }

  // Calibrate overall confidence & uncertainty honestly across Stage 1 + Geocoder + Stage 2
  let finalConfidence = resolved.confidence;
  let finalUncertaintyM = resolved.uncertaintyM;
  let finalReasoning = resolved.reasoning;

  if (anchorKind === 'exif_gps') {
    finalConfidence = Math.max(0.95, resolved.confidence);
    finalUncertaintyM = Math.min(12, resolved.uncertaintyM);
    finalReasoning = stage1.summary
      ? `Pinned from embedded photo EXIF GPS. ${stage1.summary}`
      : `Pinned directly from embedded photo EXIF GPS (${resolved.lat.toFixed(6)}, ${resolved.lon.toFixed(6)}).`;
  } else if (anchorKind === 'global_search' && !resolved.usedTileRefinement) {
    finalConfidence = Number(
      Math.max(resolved.confidence, reconciled.effectiveConfidence).toFixed(3),
    );
    finalUncertaintyM = reconciled.usedGeocoder
      ? Math.min(resolved.uncertaintyM, 35)
      : Math.min(resolved.uncertaintyM, 85);
    if (stage1.summary) {
      finalReasoning = reconciled.usedGeocoder
        ? `${stage1.summary} Coordinates refined to exact map landmark via ${reconciled.geocoderProvider === 'nominatim' ? 'OpenStreetMap' : 'Esri'} geocoding.`
        : stage1.summary;
    }
  }

  const stage2FeatureClues =
    (parsedStage2.tileScores ?? [])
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
    uncertaintyM: finalUncertaintyM,
    confidence: finalConfidence,
    headingDeg: resolved.headingDeg,
    placeName,
    detectedText: stage1.detectedText,
    visualClues: mergedClues,
    reasoning: finalReasoning,
    matchedTileIndex: resolved.matchedTileIndex,
    searchUsedCenter: targetCenter,
    usedGlobalDiscovery: usedGlobalDiscovery || Boolean(validExifGps),
    locationSource,
    satelliteCandidates: resolved.satelliteCandidates,
    groundingSources,
    latencyMs: Math.max(1, Date.now() - startedAt),
    model: GEMINI_MODEL,
  };
}
