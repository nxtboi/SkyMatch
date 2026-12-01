import { useCallback, useState } from 'react';
import type {
  LatLon,
  LocalizerEstimate,
  TileProviderSettings,
} from '../types/skymatch';
import type { CapturedQueryImages } from './useCnnVisualLocalizer';
import { DEMO_START_POINT } from '../utils/demoFlight';
import type { GeminiMapMatchResponse } from '../utils/geminiMatch';
import { haversineMeters } from '../utils/geo';

export interface UseGeminiVisualMatchResult {
  isMatching: boolean;
  useGlobalSearch: boolean;
  setUseGlobalSearch: (enabled: boolean) => void;
  latestMatch: GeminiMapMatchResponse | null;
  error: string | null;
  clearError: () => void;
  runGeminiMatch: () => Promise<void>;
}

interface UseGeminiVisualMatchArgs {
  startPoint: LatLon | null;
  tileSettings: TileProviderSettings;
  captureQueryImages: () => CapturedQueryImages;
  setCnnRunning: (running: boolean) => void;
  ingestEstimate: (estimate: LocalizerEstimate, options?: { immediate?: boolean }) => void;
  jumpToEarthLocation: (lat: number, lon: number, zoom?: number) => void;
}

export function useGeminiVisualMatch({
  startPoint,
  tileSettings,
  captureQueryImages,
  setCnnRunning,
  ingestEstimate,
  jumpToEarthLocation,
}: UseGeminiVisualMatchArgs): UseGeminiVisualMatchResult {
  const [isMatching, setIsMatching] = useState<boolean>(false);
  const [useGlobalSearch, setUseGlobalSearch] = useState<boolean>(true);
  const [latestMatch, setLatestMatch] = useState<GeminiMapMatchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runGeminiMatch = useCallback(async () => {
    setError(null);
    const captured = captureQueryImages();
    if (!captured.downwardBase64 && !captured.forwardBase64) {
      setError(
        'No photo or camera frame is available to search. Upload a photo or enable a camera first.',
      );
      return;
    }

    const searchCenter = startPoint ?? DEMO_START_POINT;
    setIsMatching(true);

    try {
      const response = await fetch('/api/gemini/match-map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          downwardImageBase64: captured.downwardBase64,
          downwardMimeType: 'image/jpeg',
          forwardImageBase64: captured.forwardBase64,
          forwardMimeType: 'image/jpeg',
          searchCenter,
          zoom: tileSettings.searchTileZoom,
          useGlobalSearch,
          customSatelliteUrl: tileSettings.useCustomSatellite
            ? tileSettings.customSatelliteUrl
            : null,
        }),
      });

      const body = (await response.json().catch(() => null)) as
        | (GeminiMapMatchResponse & { error?: string })
        | { error?: string; code?: string }
        | null;

      if (!response.ok || !body || !('lat' in body) || typeof body.lat !== 'number') {
        const message =
          (body && 'error' in body && typeof body.error === 'string' && body.error) ||
          `Gemini visual matching failed (HTTP ${response.status}).`;
        setError(message);
        return;
      }

      const match = body as GeminiMapMatchResponse;
      setLatestMatch(match);

      // Pause 1 Hz local CNN loop so it doesn't overwrite Gemini's matched position 1 second later
      setCnnRunning(false);

      const jumpDistanceM = haversineMeters(
        searchCenter.lat,
        searchCenter.lon,
        match.lat,
        match.lon,
      );
      if (match.usedGlobalDiscovery || jumpDistanceM > 60) {
        jumpToEarthLocation(match.lat, match.lon, 18);
      }

      const estimateSource =
        captured.downwardBase64 && captured.forwardBase64
          ? 'fused'
          : captured.downwardBase64
            ? 'downward'
            : 'forward';

      const estimate: LocalizerEstimate = {
        id: `gemini-${Date.now()}`,
        timestampMs: Date.now(),
        lat: match.lat,
        lon: match.lon,
        altitudeM: 65,
        headingDeg: match.headingDeg ?? 0,
        speedMs: 0,
        uncertaintyM: match.uncertaintyM,
        source: estimateSource,
        confidence: match.confidence,
        searchCenter: match.searchUsedCenter,
        searchTileZoom: tileSettings.searchTileZoom,
        searchRadiusM: tileSettings.searchRadiusM,
        gpsFix: null,
        satelliteCandidates: match.satelliteCandidates,
        streetViewCandidates: [],
        cycleLatencyMs: match.latencyMs,
      };

      ingestEstimate(estimate, { immediate: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? `Network error contacting Gemini matcher: ${err.message}`
          : 'Network error contacting Gemini matcher.',
      );
    } finally {
      setIsMatching(false);
    }
  }, [
    captureQueryImages,
    ingestEstimate,
    jumpToEarthLocation,
    setCnnRunning,
    startPoint,
    tileSettings.customSatelliteUrl,
    tileSettings.searchRadiusM,
    tileSettings.searchTileZoom,
    tileSettings.useCustomSatellite,
    useGlobalSearch,
  ]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    isMatching,
    useGlobalSearch,
    setUseGlobalSearch,
    latestMatch,
    error,
    clearError,
    runGeminiMatch,
  };
}
