import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FeedMode,
  LatLon,
  LocalizerEstimate,
  SatelliteCandidate,
  StreetViewCandidate,
  TileProviderSettings,
} from '../types/skymatch';
import type { UseDualCameraInputResult } from './useDualCameraInput';
import {
  CNN_EMBEDDING_DIM,
  CNN_INPUT_SIZE,
  extractCnnEmbedding,
  fuseCnnMatchesToEstimate,
  rankSatelliteTilesByCnn,
  rankStreetViewByCnn,
  resolveCnnSlotSources,
  type CnnVisualInputSource,
  type IndexedSatelliteTile,
  type IndexedStreetViewScene,
} from '../utils/cnnMatcher';
import {
  DEMO_START_POINT,
  DOWNWARD_CAMERA_IMAGE,
  FORWARD_CAMERA_IMAGE,
  STREETVIEW_THUMB_EAST,
  STREETVIEW_THUMB_NORTH,
} from '../utils/demoFlight';
import {
  destinationPoint,
  getTileBounds,
  latLonToTileXY,
  tileCenterLatLon,
} from '../utils/geo';
import { extractExifGpsFromFile } from '../utils/exifGps';

const STREETVIEW_GALLERY_SPEC = [
  {
    id: 'sv-ref-north',
    northM: 95,
    eastM: 55,
    headingDeg: 28,
    captureLabel: '4th St Northbound Corridor',
    url: STREETVIEW_THUMB_NORTH,
  },
  {
    id: 'sv-ref-east',
    northM: 18,
    eastM: 135,
    headingDeg: 92,
    captureLabel: 'Channel St East Plaza',
    url: STREETVIEW_THUMB_EAST,
  },
  {
    id: 'sv-ref-south',
    northM: 145,
    eastM: 215,
    headingDeg: 176,
    captureLabel: "Lefty O'Doul Drawbridge South",
    url: '/src/assets/images/streetview_match_south_1795877935190.jpg',
  },
  {
    id: 'sv-ref-west',
    northM: 170,
    eastM: -35,
    headingDeg: 245,
    captureLabel: 'King St Transit Boulevard',
    url: '/src/assets/images/streetview_match_west_1795877936801.jpg',
  },
  {
    id: 'sv-ref-park',
    northM: -25,
    eastM: 195,
    headingDeg: 64,
    captureLabel: 'Mission Creek Waterfront Park',
    url: '/src/assets/images/streetview_match_park_1795877936234.jpg',
  },
  {
    id: 'sv-ref-pier',
    northM: -85,
    eastM: 310,
    headingDeg: 132,
    captureLabel: 'Pier 50 Harbor Promenade',
    url: '/src/assets/images/streetview_match_pier_1795877937662.jpg',
  },
];

export interface UploadedCnnPhoto {
  url: string;
  fileName: string;
  width: number;
  height: number;
}

export interface CnnMatchTelemetry {
  isIndexing: boolean;
  indexedSatelliteCount: number;
  targetSatelliteCount: number;
  indexedStreetViewCount: number;
  targetStreetViewCount: number;
  lastInferenceMs: number | null;
  embeddingDim: number;
  downwardInputSource: CnnVisualInputSource;
  forwardInputSource: CnnVisualInputSource;
  topSatelliteMatch: SatelliteCandidate | null;
  topStreetViewMatch: StreetViewCandidate | null;
  downwardFramePreviewUrl: string | null;
  forwardFramePreviewUrl: string | null;
  indexError: string | null;
}

export interface CapturedQueryImages {
  downwardBase64: string | null;
  forwardBase64: string | null;
  downwardSource: CnnVisualInputSource;
  forwardSource: CnnVisualInputSource;
  exifGps: LatLon | null;
}

export interface UseCnnVisualLocalizerResult {
  cnnRunning: boolean;
  setCnnRunning: (running: boolean) => void;
  toggleCnnRunning: () => void;
  useSampleWhenNoCamera: boolean;
  setUseSampleWhenNoCamera: (enabled: boolean) => void;
  uploadedPhotos: {
    downward: UploadedCnnPhoto | null;
    forward: UploadedCnnPhoto | null;
  };
  uploadError: string | null;
  uploadPhotoForSlot: (slot: 'downward' | 'forward', file: File) => Promise<void>;
  clearUploadedPhoto: (slot: 'downward' | 'forward') => void;
  runSingleMatchNow: () => void;
  captureQueryImagesForGemini: () => CapturedQueryImages;
  telemetry: CnnMatchTelemetry;
  reindexImagery: () => void;
}

function loadImageCors(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load imagery: ${url}`));
    img.src = url;
  });
}

function resolveSatelliteTileUrl(
  x: number,
  y: number,
  z: number,
  settings: TileProviderSettings,
): string {
  if (settings.useCustomSatellite && settings.customSatelliteUrl.trim()) {
    return settings.customSatelliteUrl
      .trim()
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y))
      .replace('{s}', 'a');
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
}

function resolveStreetViewUrl(
  lat: number,
  lon: number,
  headingDeg: number,
  fallbackUrl: string,
  settings: TileProviderSettings,
): string {
  if (settings.useCustomStreetView && settings.customStreetViewUrl.trim()) {
    return settings.customStreetViewUrl
      .trim()
      .replace('{lat}', lat.toFixed(6))
      .replace('{lon}', lon.toFixed(6))
      .replace('{heading}', String(Math.round(headingDeg)));
  }
  return fallbackUrl;
}

function extractEmbeddingFromDrawable(
  drawable: HTMLVideoElement | HTMLImageElement,
  canvas: HTMLCanvasElement,
  cropShiftPx = 0,
): { embedding: Float32Array; previewDataUrl: string } | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const srcW =
    drawable instanceof HTMLVideoElement ? drawable.videoWidth : drawable.naturalWidth;
  const srcH =
    drawable instanceof HTMLVideoElement ? drawable.videoHeight : drawable.naturalHeight;
  if (srcW === 0 || srcH === 0) return null;

  const minSide = Math.min(srcW, srcH);
  const maxShift = Math.max(0, Math.floor((srcW - minSide) / 2));
  const sx = Math.max(0, Math.min(srcW - minSide, Math.floor((srcW - minSide) / 2) + (cropShiftPx % Math.max(1, maxShift + 1))));
  const sy = Math.max(0, Math.floor((srcH - minSide) / 2));

  ctx.drawImage(drawable, sx, sy, minSide, minSide, 0, 0, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const imageData = ctx.getImageData(0, 0, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  const embedding = extractCnnEmbedding(imageData.data, CNN_INPUT_SIZE, CNN_INPUT_SIZE);
  return {
    embedding,
    previewDataUrl: canvas.toDataURL('image/jpeg', 0.72),
  };
}

function encodeDrawableToJpegBase64(
  drawable: HTMLVideoElement | HTMLImageElement,
  maxDimension = 512,
): string | null {
  const srcW =
    drawable instanceof HTMLVideoElement ? drawable.videoWidth : drawable.naturalWidth;
  const srcH =
    drawable instanceof HTMLVideoElement ? drawable.videoHeight : drawable.naturalHeight;
  if (srcW === 0 || srcH === 0) return null;

  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = targetW;
  tempCanvas.height = targetH;
  const ctx = tempCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(drawable, 0, 0, targetW, targetH);
  const dataUrl = tempCanvas.toDataURL('image/jpeg', 0.82);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

interface UseCnnVisualLocalizerArgs {
  feedMode: FeedMode;
  startPoint: LatLon | null;
  currentEstimate: LocalizerEstimate | null;
  tileSettings: TileProviderSettings;
  cameras: UseDualCameraInputResult;
  getVideoElement: (slot: 'downward' | 'forward') => HTMLVideoElement | null;
  ingestEstimate: (estimate: LocalizerEstimate, options?: { immediate?: boolean }) => void;
}

export function useCnnVisualLocalizer({
  feedMode,
  startPoint,
  currentEstimate,
  tileSettings,
  cameras,
  getVideoElement,
  ingestEstimate,
}: UseCnnVisualLocalizerArgs): UseCnnVisualLocalizerResult {
  const [cnnRunning, setCnnRunning] = useState<boolean>(true);
  const [useSampleWhenNoCamera, setUseSampleWhenNoCamera] = useState<boolean>(true);
  const [reindexNonce, setReindexNonce] = useState<number>(0);
  const [uploadedPhotos, setUploadedPhotos] = useState<{
    downward: UploadedCnnPhoto | null;
    forward: UploadedCnnPhoto | null;
  }>({ downward: null, forward: null });
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [telemetry, setTelemetry] = useState<CnnMatchTelemetry>({
    isIndexing: false,
    indexedSatelliteCount: 0,
    targetSatelliteCount: 25,
    indexedStreetViewCount: 0,
    targetStreetViewCount: STREETVIEW_GALLERY_SPEC.length,
    lastInferenceMs: null,
    embeddingDim: CNN_EMBEDDING_DIM,
    downwardInputSource: 'inactive',
    forwardInputSource: 'inactive',
    topSatelliteMatch: null,
    topStreetViewMatch: null,
    downwardFramePreviewUrl: null,
    forwardFramePreviewUrl: null,
    indexError: null,
  });

  const satIndexRef = useRef<IndexedSatelliteTile[]>([]);
  const svIndexRef = useRef<IndexedStreetViewScene[]>([]);
  const sampleImagesRef = useRef<{
    downward: HTMLImageElement | null;
    forward: HTMLImageElement | null;
  }>({ downward: null, forward: null });
  const uploadedImagesRef = useRef<{
    downward: HTMLImageElement | null;
    forward: HTMLImageElement | null;
  }>({ downward: null, forward: null });
  const uploadedUrlsRef = useRef<{
    downward: string | null;
    forward: string | null;
  }>({ downward: null, forward: null });
  const uploadedExifRef = useRef<{
    downward: LatLon | null;
    forward: LatLon | null;
  }>({ downward: null, forward: null });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const currentEstimateRef = useRef<LocalizerEstimate | null>(currentEstimate);
  const cycleTickRef = useRef<number>(0);
  const pendingUploadMatchRef = useRef<boolean>(false);

  currentEstimateRef.current = currentEstimate;

  const searchCenter = startPoint ?? DEMO_START_POINT;

  // Revoke any session object URLs cleanly on unmount
  useEffect(() => {
    return () => {
      if (uploadedUrlsRef.current.downward) {
        URL.revokeObjectURL(uploadedUrlsRef.current.downward);
      }
      if (uploadedUrlsRef.current.forward) {
        URL.revokeObjectURL(uploadedUrlsRef.current.forward);
      }
    };
  }, []);

  const ensureCanvas = useCallback((): HTMLCanvasElement => {
    if (!canvasRef.current) {
      const c = document.createElement('canvas');
      c.width = CNN_INPUT_SIZE;
      c.height = CNN_INPUT_SIZE;
      canvasRef.current = c;
    }
    return canvasRef.current;
  }, []);

  // Preload fallback sample drone frames once for testing when hardware webcams aren't active
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadImageCors(DOWNWARD_CAMERA_IMAGE).catch(() => null),
      loadImageCors(FORWARD_CAMERA_IMAGE).catch(() => null),
    ]).then(([downImg, fwdImg]) => {
      if (cancelled) return;
      sampleImagesRef.current = { downward: downImg, forward: fwdImg };
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Index 5x5 real Earth View satellite tiles + georeferenced Street View imagery around searchCenter
  useEffect(() => {
    if (feedMode !== 'cnn') return;
    let cancelled = false;

    const indexReferenceImagery = async () => {
      const canvas = ensureCanvas();
      const centerTile = latLonToTileXY(
        searchCenter.lat,
        searchCenter.lon,
        tileSettings.searchTileZoom,
      );

      const gridRadius = 2; // 5x5 = 25 Earth View satellite tiles
      const tileCoords: Array<{ x: number; y: number; z: number }> = [];
      for (let dy = -gridRadius; dy <= gridRadius; dy++) {
        for (let dx = -gridRadius; dx <= gridRadius; dx++) {
          tileCoords.push({
            x: centerTile.x + dx,
            y: centerTile.y + dy,
            z: tileSettings.searchTileZoom,
          });
        }
      }

      setTelemetry((prev) => ({
        ...prev,
        isIndexing: true,
        indexedSatelliteCount: 0,
        targetSatelliteCount: tileCoords.length,
        indexedStreetViewCount: 0,
        targetStreetViewCount: STREETVIEW_GALLERY_SPEC.length,
        indexError: null,
      }));

      // 1. Index Street View scenes first (local assets load in milliseconds)
      const builtSv: IndexedStreetViewScene[] = [];
      for (const spec of STREETVIEW_GALLERY_SPEC) {
        if (cancelled) return;
        const northPt = destinationPoint(searchCenter.lat, searchCenter.lon, 0, spec.northM);
        const pos = destinationPoint(northPt.lat, northPt.lon, 90, spec.eastM);
        const imgUrl = resolveStreetViewUrl(
          pos.lat,
          pos.lon,
          spec.headingDeg,
          spec.url,
          tileSettings,
        );
        try {
          const img = await loadImageCors(imgUrl);
          if (cancelled) return;
          const res = extractEmbeddingFromDrawable(img, canvas);
          if (res) {
            builtSv.push({
              id: spec.id,
              lat: pos.lat,
              lon: pos.lon,
              headingDeg: spec.headingDeg,
              fovDeg: 54,
              thumbnailUrl: imgUrl,
              captureLabel: spec.captureLabel,
              embedding: res.embedding,
            });
          }
        } catch {
          // If custom Street View endpoint fails CORS/auth, fall back to local bundled view
          if (imgUrl !== spec.url) {
            try {
              const fallbackImg = await loadImageCors(spec.url);
              if (cancelled) return;
              const res = extractEmbeddingFromDrawable(fallbackImg, canvas);
              if (res) {
                builtSv.push({
                  id: spec.id,
                  lat: pos.lat,
                  lon: pos.lon,
                  headingDeg: spec.headingDeg,
                  fovDeg: 54,
                  thumbnailUrl: spec.url,
                  captureLabel: spec.captureLabel,
                  embedding: res.embedding,
                });
              }
            } catch {
              // skip unavailable image
            }
          }
        }
      }
      if (cancelled) return;
      svIndexRef.current = builtSv;
      setTelemetry((prev) => ({
        ...prev,
        indexedStreetViewCount: builtSv.length,
      }));

      // 2. Fetch and encode real Earth View satellite tiles in small parallel batches
      const builtSat: IndexedSatelliteTile[] = [];
      let satErrors = 0;
      const batchSize = 5;

      for (let i = 0; i < tileCoords.length; i += batchSize) {
        if (cancelled) return;
        const batch = tileCoords.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async ({ x, y, z }) => {
            const tileUrl = resolveSatelliteTileUrl(x, y, z, tileSettings);
            try {
              const img = await loadImageCors(tileUrl);
              const res = extractEmbeddingFromDrawable(img, canvas);
              if (!res) return null;
              const center = tileCenterLatLon(x, y, z);
              const bounds = getTileBounds(x, y, z);
              return {
                id: `earth-${z}-${x}-${y}`,
                tileX: x,
                tileY: y,
                tileZ: z,
                lat: center.lat,
                lon: center.lon,
                bounds,
                tileUrl,
                embedding: res.embedding,
              } satisfies IndexedSatelliteTile;
            } catch {
              satErrors += 1;
              return null;
            }
          }),
        );

        if (cancelled) return;
        for (const item of results) {
          if (item) builtSat.push(item);
        }
        satIndexRef.current = [...builtSat];
        setTelemetry((prev) => ({
          ...prev,
          indexedSatelliteCount: builtSat.length,
        }));
      }

      if (cancelled) return;
      setTelemetry((prev) => ({
        ...prev,
        isIndexing: false,
        indexError:
          builtSat.length === 0 && satErrors > 0
            ? 'Earth View satellite tiles could not be decoded for CNN matching (CORS or network blocked).'
            : null,
      }));
      if (pendingUploadMatchRef.current) {
        pendingUploadMatchRef.current = false;
        runCycleCallbackRef.current?.();
      }
    };

    void indexReferenceImagery();
    return () => {
      cancelled = true;
    };
  }, [
    ensureCanvas,
    feedMode,
    reindexNonce,
    searchCenter.lat,
    searchCenter.lon,
    tileSettings.customSatelliteUrl,
    tileSettings.customStreetViewUrl,
    tileSettings.searchTileZoom,
    tileSettings.useCustomSatellite,
    tileSettings.useCustomStreetView,
  ]);

  const executeMatchCycle = useCallback(
    (options?: { immediate?: boolean }) => {
      const satIndex = satIndexRef.current;
      const svIndex = svIndexRef.current;
      if (satIndex.length === 0 && svIndex.length === 0) {
        if (options?.immediate) {
          pendingUploadMatchRef.current = true;
        }
        return;
      }

      const canvas = ensureCanvas();
      const startPerf = performance.now();
      cycleTickRef.current += 1;

      const downVideo = getVideoElement('downward');
      const fwdVideo = getVideoElement('forward');
      const downCamReady = Boolean(
        cameras.downward.status === 'live' &&
          downVideo &&
          downVideo.readyState >= 2 &&
          downVideo.videoWidth > 0,
      );
      const fwdCamReady = Boolean(
        cameras.forward.status === 'live' &&
          fwdVideo &&
          fwdVideo.readyState >= 2 &&
          fwdVideo.videoWidth > 0,
      );

      const resolvedSources = resolveCnnSlotSources({
        hasDownwardPhoto: Boolean(uploadedImagesRef.current.downward),
        hasForwardPhoto: Boolean(uploadedImagesRef.current.forward),
        downwardCameraLive: downCamReady,
        forwardCameraLive: fwdCamReady,
        useSampleWhenNoCamera,
      });

      let downResult: { embedding: Float32Array; previewDataUrl: string } | null = null;
      if (resolvedSources.downward === 'uploaded_photo' && uploadedImagesRef.current.downward) {
        downResult = extractEmbeddingFromDrawable(uploadedImagesRef.current.downward, canvas, 0);
      } else if (resolvedSources.downward === 'live_camera' && downVideo) {
        downResult = extractEmbeddingFromDrawable(downVideo, canvas, 0);
      } else if (resolvedSources.downward === 'sample_feed' && sampleImagesRef.current.downward) {
        downResult = extractEmbeddingFromDrawable(
          sampleImagesRef.current.downward,
          canvas,
          (cycleTickRef.current * 11) % 36,
        );
      }

      let fwdResult: { embedding: Float32Array; previewDataUrl: string } | null = null;
      if (resolvedSources.forward === 'uploaded_photo' && uploadedImagesRef.current.forward) {
        fwdResult = extractEmbeddingFromDrawable(uploadedImagesRef.current.forward, canvas, 0);
      } else if (resolvedSources.forward === 'live_camera' && fwdVideo) {
        fwdResult = extractEmbeddingFromDrawable(fwdVideo, canvas, 0);
      } else if (resolvedSources.forward === 'sample_feed' && sampleImagesRef.current.forward) {
        fwdResult = extractEmbeddingFromDrawable(
          sampleImagesRef.current.forward,
          canvas,
          (cycleTickRef.current * 9) % 36,
        );
      }

      if (!downResult && !fwdResult) {
        setTelemetry((prev) => ({
          ...prev,
          downwardInputSource: 'inactive',
          forwardInputSource: 'inactive',
        }));
        return;
      }

      const satMatches =
        downResult && satIndex.length > 0
          ? rankSatelliteTilesByCnn(downResult.embedding, satIndex, 8)
          : [];
      const svMatches =
        fwdResult && svIndex.length > 0
          ? rankStreetViewByCnn(fwdResult.embedding, svIndex, 5)
          : [];

      const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
      const estimate = fuseCnnMatchesToEstimate({
        satelliteMatches: satMatches,
        streetViewMatches: svMatches,
        searchCenter,
        searchTileZoom: tileSettings.searchTileZoom,
        searchRadiusM: tileSettings.searchRadiusM,
        // For an explicit photo upload match, avoid blending with an unrelated older position
        prevEstimate: options?.immediate ? null : currentEstimateRef.current,
        gpsFix: null,
        timestampMs: Date.now(),
        cycleLatencyMs: latencyMs,
      });

      ingestEstimate(estimate, { immediate: Boolean(options?.immediate) });

      setTelemetry((prev) => ({
        ...prev,
        lastInferenceMs: latencyMs,
        downwardInputSource: downResult ? resolvedSources.downward : 'inactive',
        forwardInputSource: fwdResult ? resolvedSources.forward : 'inactive',
        topSatelliteMatch: satMatches[0] ?? null,
        topStreetViewMatch: svMatches[0] ?? null,
        downwardFramePreviewUrl: downResult?.previewDataUrl ?? prev.downwardFramePreviewUrl,
        forwardFramePreviewUrl: fwdResult?.previewDataUrl ?? prev.forwardFramePreviewUrl,
      }));
    },
    [
      cameras.downward.status,
      cameras.forward.status,
      ensureCanvas,
      getVideoElement,
      ingestEstimate,
      searchCenter,
      tileSettings.searchRadiusM,
      tileSettings.searchTileZoom,
      useSampleWhenNoCamera,
    ],
  );

  const runCycleCallbackRef = useRef<(() => void) | null>(null);
  runCycleCallbackRef.current = () => executeMatchCycle({ immediate: true });

  // 1 Hz Live Video / Uploaded Photo -> CNN Inference & Earth View / Street View Matching Loop
  useEffect(() => {
    if (feedMode !== 'cnn' || !cnnRunning) return;

    const initialTimer = setTimeout(() => executeMatchCycle(), 450);
    const intervalId = setInterval(() => executeMatchCycle(), 1000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalId);
    };
  }, [cnnRunning, executeMatchCycle, feedMode]);

  const uploadPhotoForSlot = useCallback(
    async (slot: 'downward' | 'forward', file: File) => {
      setUploadError(null);
      if (file.type && !file.type.startsWith('image/')) {
        setUploadError(`"${file.name}" is not a supported image file. Please select a JPEG, PNG, or WebP photo.`);
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      try {
        const [decodedImg, exifGps] = await Promise.all([
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              if (img.naturalWidth === 0 || img.naturalHeight === 0) {
                reject(new Error('Image has zero dimensions.'));
              } else {
                resolve(img);
              }
            };
            img.onerror = () => reject(new Error('Failed to decode uploaded photo.'));
            img.src = objectUrl;
          }),
          extractExifGpsFromFile(file),
        ]);

        const prevUrl = uploadedUrlsRef.current[slot];
        if (prevUrl) {
          URL.revokeObjectURL(prevUrl);
        }

        uploadedUrlsRef.current[slot] = objectUrl;
        uploadedImagesRef.current[slot] = decodedImg;
        uploadedExifRef.current[slot] = exifGps;

        setUploadedPhotos((prev) => ({
          ...prev,
          [slot]: {
            url: objectUrl,
            fileName: file.name,
            width: decodedImg.naturalWidth,
            height: decodedImg.naturalHeight,
          },
        }));

        // Run an immediate CNN match pass against the indexed Earth View / Street View imagery
        executeMatchCycle({ immediate: true });
      } catch {
        URL.revokeObjectURL(objectUrl);
        setUploadError(`Could not decode "${file.name}". Try a standard JPG, PNG, or WebP image.`);
      }
    },
    [executeMatchCycle],
  );

  const clearUploadedPhoto = useCallback(
    (slot: 'downward' | 'forward') => {
      const prevUrl = uploadedUrlsRef.current[slot];
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl);
        uploadedUrlsRef.current[slot] = null;
      }
      uploadedImagesRef.current[slot] = null;
      uploadedExifRef.current[slot] = null;
      setUploadError(null);
      setUploadedPhotos((prev) => ({
        ...prev,
        [slot]: null,
      }));
    },
    [],
  );

  const runSingleMatchNow = useCallback(() => {
    executeMatchCycle({ immediate: true });
  }, [executeMatchCycle]);

  const captureQueryImagesForGemini = useCallback((): CapturedQueryImages => {
    const downVideo = getVideoElement('downward');
    const fwdVideo = getVideoElement('forward');
    const downCamReady = Boolean(
      cameras.downward.status === 'live' &&
        downVideo &&
        downVideo.readyState >= 2 &&
        downVideo.videoWidth > 0,
    );
    const fwdCamReady = Boolean(
      cameras.forward.status === 'live' &&
        fwdVideo &&
        fwdVideo.readyState >= 2 &&
        fwdVideo.videoWidth > 0,
    );

    const resolved = resolveCnnSlotSources({
      hasDownwardPhoto: Boolean(uploadedImagesRef.current.downward),
      hasForwardPhoto: Boolean(uploadedImagesRef.current.forward),
      downwardCameraLive: downCamReady,
      forwardCameraLive: fwdCamReady,
      useSampleWhenNoCamera,
    });

    const getDrawable = (
      slot: 'downward' | 'forward',
      source: CnnVisualInputSource,
    ): HTMLVideoElement | HTMLImageElement | null => {
      if (source === 'uploaded_photo') return uploadedImagesRef.current[slot];
      if (source === 'live_camera') return slot === 'downward' ? downVideo : fwdVideo;
      if (source === 'sample_feed') return sampleImagesRef.current[slot];
      return null;
    };

    const downDrawable = getDrawable('downward', resolved.downward);
    const fwdDrawable = getDrawable('forward', resolved.forward);

    return {
      downwardBase64: downDrawable ? encodeDrawableToJpegBase64(downDrawable) : null,
      forwardBase64: fwdDrawable ? encodeDrawableToJpegBase64(fwdDrawable) : null,
      downwardSource: downDrawable ? resolved.downward : 'inactive',
      forwardSource: fwdDrawable ? resolved.forward : 'inactive',
      exifGps: uploadedExifRef.current.downward ?? uploadedExifRef.current.forward ?? null,
    };
  }, [cameras.downward.status, cameras.forward.status, getVideoElement, useSampleWhenNoCamera]);

  const toggleCnnRunning = useCallback(() => {
    setCnnRunning((prev) => !prev);
  }, []);

  const reindexImagery = useCallback(() => {
    setReindexNonce((n) => n + 1);
  }, []);

  return {
    cnnRunning,
    setCnnRunning,
    toggleCnnRunning,
    useSampleWhenNoCamera,
    setUseSampleWhenNoCamera,
    uploadedPhotos,
    uploadError,
    uploadPhotoForSlot,
    clearUploadedPhoto,
    runSingleMatchNow,
    captureQueryImagesForGemini,
    telemetry,
    reindexImagery,
  };
}
