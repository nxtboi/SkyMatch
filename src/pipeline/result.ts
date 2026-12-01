import type { LatLon } from '../types/skymatch';
import { formatLatLonDMS, haversineMeters } from '../utils/geo';
import type { WeightedTileCandidate } from './matcher';

export const PASS_THRESHOLD_METERS = 50;

export interface SkyMatchResult {
  lat: number;
  lon: number;
  uncertainty_m: number;
  confidence: number;
  sources_used: string[];
  top_tiles: WeightedTileCandidate[];
  timestamp: string;
}

export interface ScoredTestRun {
  id: string;
  result: SkyMatchResult;
  reference: LatLon;
  referenceLabel: string;
  error_m: number;
  passed: boolean;
  ocrText: string;
  matchedLandmarks: string[];
  rejectedJump: boolean;
  jumpDistanceM: number;
  gateThresholdM: number;
  dtSec: number;
  sourceErrors: string[];
}

export function buildSkyMatchResult(params: {
  lat: number;
  lon: number;
  uncertainty_m: number;
  confidence: number;
  sources_used: string[];
  top_tiles: WeightedTileCandidate[];
  timestampMs?: number;
}): SkyMatchResult {
  return {
    lat: Number(params.lat.toFixed(7)),
    lon: Number(params.lon.toFixed(7)),
    uncertainty_m: Number(Math.max(1, params.uncertainty_m).toFixed(1)),
    confidence: Number(Math.max(0, Math.min(1, params.confidence)).toFixed(3)),
    sources_used: [...params.sources_used],
    top_tiles: params.top_tiles.slice(0, 5),
    timestamp: new Date(params.timestampMs ?? Date.now()).toISOString(),
  };
}

/**
 * Scores a localization result against a known reference coordinate.
 * Marks the run PASS if the haversine distance error is 50 m or less.
 */
export function scoreLocalizationRun(
  result: Pick<SkyMatchResult, 'lat' | 'lon'>,
  reference: LatLon,
  thresholdMeters = PASS_THRESHOLD_METERS,
): { error_m: number; passed: boolean } {
  const error_m = Number(
    haversineMeters(result.lat, result.lon, reference.lat, reference.lon).toFixed(2),
  );
  return {
    error_m,
    passed: error_m <= thresholdMeters,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Formats scored runs into RFC 4180 CSV with required columns:
 * timestamp,estimate,reference,error_m,confidence,sources_used
 */
export function buildResultsCsv(runs: ScoredTestRun[]): string {
  const header = 'timestamp,estimate,reference,error_m,confidence,sources_used';
  const lines = runs.map((run) => {
    const estimateStr = `${run.result.lat.toFixed(6)}, ${run.result.lon.toFixed(6)} (${formatLatLonDMS(run.result.lat, run.result.lon)})`;
    const referenceStr = `${run.reference.lat.toFixed(6)}, ${run.reference.lon.toFixed(6)}`;
    const sourcesStr = run.result.sources_used.join(' | ');
    return [
      escapeCsvCell(run.result.timestamp),
      escapeCsvCell(estimateStr),
      escapeCsvCell(referenceStr),
      run.error_m.toFixed(2),
      run.result.confidence.toFixed(3),
      escapeCsvCell(sourcesStr),
    ].join(',');
  });
  return [header, ...lines].join('\n');
}

export function downloadResultsCsv(runs: ScoredTestRun[], filename = 'skymatch-test-results.csv'): void {
  if (typeof document === 'undefined' || runs.length === 0) return;
  const csv = buildResultsCsv(runs);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
