import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BaseLayerId,
  BridgeConnectionStatus,
  FlightHistoryPoint,
  LatLon,
  LocalizerEstimate,
  MapLayerVisibility,
  TileProviderSettings,
} from '../types/skymatch';
import { DEMO_START_POINT } from '../utils/demoFlight';
import { appendFlightPoint, haversineMeters } from '../utils/geo';

export const MAX_FLIGHT_POINTS = 500;
export const MAP_THROTTLE_MS = 100; // Max 10 redraws per second
export const STALE_THRESHOLD_MS = 3000;

export const DEFAULT_LAYERS: MapLayerVisibility = {
  fusedMarker: true,
  uncertaintyCircle: true,
  flightPath: true,
  gpsTrack: true,
  errorLines: true,
  satelliteCandidates: true,
  streetViewCandidates: true,
  searchArea: true,
  headingArrow: true,
};

export const DEFAULT_TILE_SETTINGS: TileProviderSettings = {
  customSatelliteUrl:
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  customSatelliteAttribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
  useCustomSatellite: false,
  customStreetViewUrl: '',
  useCustomStreetView: false,
  searchAreaMode: 'grid7x7',
  searchRadiusM: 180,
  searchTileZoom: 18,
  bridgeUrl: 'ws://localhost:8765/localizer',
};

export interface TileLoadErrorState {
  failedCount: number;
  baseLayer: BaseLayerId;
  message: string;
}

export interface UseMapStateResult {
  currentEstimate: LocalizerEstimate | null;
  flightHistory: FlightHistoryPoint[];
  baseLayer: BaseLayerId;
  setBaseLayer: (layer: BaseLayerId) => void;
  layers: MapLayerVisibility;
  toggleLayer: (key: keyof MapLayerVisibility) => void;
  setAllLayers: (enabled: boolean) => void;
  followMode: boolean;
  setFollowMode: (enabled: boolean) => void;
  recenterNonce: number;
  recenterOnDrone: () => void;
  fitToFlightNonce: number;
  requestFitToFlight: () => void;
  mapJumpTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  jumpToEarthLocation: (lat: number, lon: number, zoom?: number) => void;
  startPoint: LatLon | null;
  setStartPoint: (point: LatLon) => void;
  isSettingStartPoint: boolean;
  setIsSettingStartPoint: (active: boolean) => void;
  clearConfirmOpen: boolean;
  openClearConfirm: () => void;
  cancelClearConfirm: () => void;
  confirmClearPath: () => void;
  legendOpen: boolean;
  setLegendOpen: (open: boolean) => void;
  layersPanelOpen: boolean;
  setLayersPanelOpen: (open: boolean) => void;
  cursorCoords: LatLon | null;
  setCursorCoords: (coords: LatLon | null) => void;
  isStale: boolean;
  staleAgeSec: number;
  lastEstimateReceivedAt: number | null;
  bridgeStatus: BridgeConnectionStatus;
  setBridgeStatus: (status: BridgeConnectionStatus) => void;
  tileError: TileLoadErrorState | null;
  reportTileError: (baseLayer: BaseLayerId) => void;
  dismissTileError: () => void;
  tileRetryNonce: number;
  retryTileLayer: () => void;
  tileSettings: TileProviderSettings;
  updateTileSettings: (patch: Partial<TileProviderSettings>) => void;
  ingestEstimate: (estimate: LocalizerEstimate, options?: { immediate?: boolean }) => void;
  seedHistory: (estimates: LocalizerEstimate[]) => void;
  resetEstimatesForWaiting: () => void;
  averageErrorMeters: number | null;
  latestErrorMeters: number | null;
}

function estimateToHistoryPoint(estimate: LocalizerEstimate): FlightHistoryPoint {
  const hasValidGps = Boolean(estimate.gpsFix && estimate.gpsFix.valid);
  const gpsLat = hasValidGps && estimate.gpsFix ? estimate.gpsFix.lat : null;
  const gpsLon = hasValidGps && estimate.gpsFix ? estimate.gpsFix.lon : null;
  const errorMeters =
    gpsLat !== null && gpsLon !== null
      ? Number(haversineMeters(estimate.lat, estimate.lon, gpsLat, gpsLon).toFixed(1))
      : null;

  return {
    id: estimate.id,
    timestampMs: estimate.timestampMs,
    lat: estimate.lat,
    lon: estimate.lon,
    headingDeg: estimate.headingDeg,
    uncertaintyM: estimate.uncertaintyM,
    source: estimate.source,
    gpsLat,
    gpsLon,
    errorMeters,
  };
}

export function useMapState(): UseMapStateResult {
  const [currentEstimate, setCurrentEstimate] = useState<LocalizerEstimate | null>(null);
  const [flightHistory, setFlightHistory] = useState<FlightHistoryPoint[]>([]);
  const [baseLayer, setBaseLayerState] = useState<BaseLayerId>('earth_hybrid');
  const [layers, setLayers] = useState<MapLayerVisibility>(DEFAULT_LAYERS);
  const [followMode, setFollowMode] = useState<boolean>(true);
  const [recenterNonce, setRecenterNonce] = useState<number>(0);
  const [fitToFlightNonce, setFitToFlightNonce] = useState<number>(0);
  const [mapJumpTarget, setMapJumpTarget] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);
  const [startPoint, setStartPointState] = useState<LatLon | null>({
    lat: 28.43221131,
    lon: 77.50436162,
  });
  const [isSettingStartPoint, setIsSettingStartPoint] = useState<boolean>(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState<boolean>(false);
  const [legendOpen, setLegendOpen] = useState<boolean>(false);
  const [layersPanelOpen, setLayersPanelOpen] = useState<boolean>(false);
  const [cursorCoords, setCursorCoords] = useState<LatLon | null>(null);
  const [lastEstimateReceivedAt, setLastEstimateReceivedAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [bridgeStatus, setBridgeStatus] = useState<BridgeConnectionStatus>('connected');
  const [tileError, setTileError] = useState<TileLoadErrorState | null>(null);
  const [tileRetryNonce, setTileRetryNonce] = useState<number>(0);
  const [tileSettings, setTileSettings] = useState<TileProviderSettings>(DEFAULT_TILE_SETTINGS);

  // Throttling refs: cap map state redraws to <= 10 Hz (100 ms interval)
  const lastFlushRef = useRef<number>(0);
  const pendingQueueRef = useRef<LocalizerEstimate[]>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingEstimates = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const batch = pendingQueueRef.current;
    if (batch.length === 0) return;
    pendingQueueRef.current = [];
    lastFlushRef.current = Date.now();

    const latest = batch[batch.length - 1];
    setCurrentEstimate(latest);
    setLastEstimateReceivedAt(Date.now());
    setFlightHistory((prev) => {
      let next = prev;
      for (const item of batch) {
        next = appendFlightPoint(next, estimateToHistoryPoint(item), MAX_FLIGHT_POINTS);
      }
      return next;
    });
  }, []);

  const ingestEstimate = useCallback(
    (estimate: LocalizerEstimate, options?: { immediate?: boolean }) => {
      pendingQueueRef.current.push(estimate);
      const elapsed = Date.now() - lastFlushRef.current;

      if (options?.immediate || elapsed >= MAP_THROTTLE_MS) {
        flushPendingEstimates();
      } else if (flushTimerRef.current === null) {
        flushTimerRef.current = setTimeout(flushPendingEstimates, MAP_THROTTLE_MS - elapsed);
      }
    },
    [flushPendingEstimates],
  );

  const seedHistory = useCallback((estimates: LocalizerEstimate[]) => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    pendingQueueRef.current = [];
    lastFlushRef.current = Date.now();

    if (estimates.length === 0) {
      setCurrentEstimate(null);
      setFlightHistory([]);
      setLastEstimateReceivedAt(null);
      return;
    }

    const capped = estimates.slice(-MAX_FLIGHT_POINTS);
    setFlightHistory(capped.map(estimateToHistoryPoint));
    setCurrentEstimate(capped[capped.length - 1]);
    setLastEstimateReceivedAt(Date.now());
  }, []);

  const resetEstimatesForWaiting = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    pendingQueueRef.current = [];
    setCurrentEstimate(null);
    setFlightHistory([]);
    setLastEstimateReceivedAt(null);
    setClearConfirmOpen(false);
  }, []);

  // Periodic staleness timer (updates twice per second)
  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
      }
    };
  }, []);

  const staleAgeMs =
    currentEstimate !== null && lastEstimateReceivedAt !== null
      ? Math.max(0, nowMs - lastEstimateReceivedAt)
      : 0;
  const isStale = currentEstimate !== null && staleAgeMs > STALE_THRESHOLD_MS;
  const staleAgeSec = Math.floor(staleAgeMs / 1000);

  const setBaseLayer = useCallback((layer: BaseLayerId) => {
    setBaseLayerState(layer);
    setTileError(null);
  }, []);

  const toggleLayer = useCallback((key: keyof MapLayerVisibility) => {
    setLayers((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  const setAllLayers = useCallback((enabled: boolean) => {
    setLayers({
      fusedMarker: enabled,
      uncertaintyCircle: enabled,
      flightPath: enabled,
      gpsTrack: enabled,
      errorLines: enabled,
      satelliteCandidates: enabled,
      streetViewCandidates: enabled,
      searchArea: enabled,
      headingArrow: enabled,
    });
  }, []);

  const recenterOnDrone = useCallback(() => {
    setFollowMode(true);
    setRecenterNonce((n) => n + 1);
  }, []);

  const requestFitToFlight = useCallback(() => {
    setFollowMode(false);
    setFitToFlightNonce((n) => n + 1);
  }, []);

  const setStartPoint = useCallback((point: LatLon) => {
    setStartPointState(point);
    setIsSettingStartPoint(false);
  }, []);

  const jumpToEarthLocation = useCallback((lat: number, lon: number, zoom?: number) => {
    setStartPointState({ lat, lon });
    setIsSettingStartPoint(false);
    setFollowMode(false);
    setMapJumpTarget((prev) => ({
      lat,
      lon,
      zoom,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, []);

  const openClearConfirm = useCallback(() => {
    setClearConfirmOpen(true);
  }, []);

  const cancelClearConfirm = useCallback(() => {
    setClearConfirmOpen(false);
  }, []);

  const confirmClearPath = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    pendingQueueRef.current = [];
    setFlightHistory([]);
    setCurrentEstimate(null);
    setLastEstimateReceivedAt(null);
    setClearConfirmOpen(false);
  }, []);

  const reportTileError = useCallback((failedLayer: BaseLayerId) => {
    setTileError((prev) => {
      const nextCount = prev && prev.baseLayer === failedLayer ? prev.failedCount + 1 : 1;
      return {
        failedCount: nextCount,
        baseLayer: failedLayer,
        message:
          'Some basemap tiles failed to load (network or rate limit). All drone overlays and vector layers remain active.',
      };
    });
  }, []);

  const dismissTileError = useCallback(() => {
    setTileError(null);
  }, []);

  const retryTileLayer = useCallback(() => {
    setTileError(null);
    setTileRetryNonce((n) => n + 1);
  }, []);

  const updateTileSettings = useCallback((patch: Partial<TileProviderSettings>) => {
    setTileSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const { averageErrorMeters, latestErrorMeters } = useMemo(() => {
    let sum = 0;
    let count = 0;
    let latest: number | null = null;
    for (const pt of flightHistory) {
      if (pt.errorMeters !== null) {
        sum += pt.errorMeters;
        count += 1;
        latest = pt.errorMeters;
      }
    }
    return {
      averageErrorMeters: count > 0 ? Number((sum / count).toFixed(1)) : null,
      latestErrorMeters: latest,
    };
  }, [flightHistory]);

  return {
    currentEstimate,
    flightHistory,
    baseLayer,
    setBaseLayer,
    layers,
    toggleLayer,
    setAllLayers,
    followMode,
    setFollowMode,
    recenterNonce,
    recenterOnDrone,
    fitToFlightNonce,
    requestFitToFlight,
    mapJumpTarget,
    jumpToEarthLocation,
    startPoint,
    setStartPoint,
    isSettingStartPoint,
    setIsSettingStartPoint,
    clearConfirmOpen,
    openClearConfirm,
    cancelClearConfirm,
    confirmClearPath,
    legendOpen,
    setLegendOpen,
    layersPanelOpen,
    setLayersPanelOpen,
    cursorCoords,
    setCursorCoords,
    isStale,
    staleAgeSec,
    lastEstimateReceivedAt,
    bridgeStatus,
    setBridgeStatus,
    tileError,
    reportTileError,
    dismissTileError,
    tileRetryNonce,
    retryTileLayer,
    tileSettings,
    updateTileSettings,
    ingestEstimate,
    seedHistory,
    resetEstimatesForWaiting,
    averageErrorMeters,
    latestErrorMeters,
  };
}
