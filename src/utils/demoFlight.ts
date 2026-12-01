import type {
  EstimateSource,
  LatLon,
  LocalizerEstimate,
  SatelliteCandidate,
  StreetViewCandidate,
} from '../types/skymatch';
import {
  destinationPoint,
  latLonToTileXY,
  normalizeHeadingDeg,
  tileCenterLatLon,
} from './geo';

export const DEMO_START_POINT: LatLon = {
  lat: 37.7739,
  lon: -122.3935,
};

export const DOWNWARD_CAMERA_IMAGE =
  '/src/assets/images/downward_drone_feed_1795857891221.jpg';
export const FORWARD_CAMERA_IMAGE =
  '/src/assets/images/forward_drone_feed_1795857892101.jpg';
export const STREETVIEW_THUMB_NORTH =
  '/src/assets/images/streetview_match_north_1795857893550.jpg';
export const STREETVIEW_THUMB_EAST =
  '/src/assets/images/streetview_match_east_1795857898257.jpg';

export interface DemoFlightStep {
  stepIndex: number;
  lat: number;
  lon: number;
  headingDeg: number;
  altitudeM: number;
  speedMs: number;
  uncertaintyM: number;
  source: EstimateSource;
  confidence: number;
  gpsOffsetLatM: number;
  gpsOffsetLonM: number;
}

function pseudoNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

function bearingBetween(a: LatLon, b: LatLon): number {
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return normalizeHeadingDeg((Math.atan2(y, x) * 180) / Math.PI);
}

/**
 * Generates a deterministic 90-step urban survey loop around Mission Bay, San Francisco,
 * exercising all 5 SkyMatch localization sources including a dead-reckoning segment where
 * uncertainty visibly grows over consecutive cycles.
 */
export function generateDemoFlightPlan(
  origin: LatLon = DEMO_START_POINT,
  totalSteps = 90,
): DemoFlightStep[] {
  // Perimeter waypoints in meters (North, East) relative to origin
  const controlWaypoints: [number, number][] = [
    [0, 0],
    [130, 85],
    [245, 215],
    [320, 355],
    [255, 470],
    [125, 495],
    [15, 390],
    [-45, 235],
    [-20, 95],
    [0, 0],
  ];

  const latLonWaypoints: LatLon[] = controlWaypoints.map(([northM, eastM]) => {
    const northPt = destinationPoint(origin.lat, origin.lon, 0, northM);
    return destinationPoint(northPt.lat, northPt.lon, 90, eastM);
  });

  const coords: LatLon[] = [];
  const segCount = latLonWaypoints.length - 1;
  for (let i = 0; i < totalSteps; i++) {
    const progress = (i / totalSteps) * segCount;
    const segIdx = Math.min(segCount - 1, Math.floor(progress));
    const localT = progress - segIdx;
    const a = latLonWaypoints[segIdx];
    const b = latLonWaypoints[segIdx + 1];
    coords.push({
      lat: a.lat + (b.lat - a.lat) * localT,
      lon: a.lon + (b.lon - a.lon) * localT,
    });
  }

  let deadReckoningStreak = 0;

  return coords.map((pos, idx) => {
    const nextPos = coords[(idx + 1) % coords.length];
    const headingDeg = bearingBetween(pos, nextPos);

    let source: EstimateSource = 'fused';
    let uncertaintyM = 5.2 + Math.abs(pseudoNoise(idx + 3)) * 2.1;
    let confidence = 0.89 + pseudoNoise(idx + 7) * 0.06;

    // Exercise all 5 source modes across the loop
    const phase = idx % totalSteps;
    if (phase >= 14 && phase <= 21) {
      source = 'downward';
      uncertaintyM = 9.5 + Math.abs(pseudoNoise(idx + 11)) * 3.0;
      confidence = 0.78 + pseudoNoise(idx + 13) * 0.05;
      deadReckoningStreak = 0;
    } else if (phase >= 28 && phase <= 35) {
      source = 'forward';
      uncertaintyM = 11.4 + Math.abs(pseudoNoise(idx + 17)) * 3.5;
      confidence = 0.74 + pseudoNoise(idx + 19) * 0.05;
      deadReckoningStreak = 0;
    } else if (phase >= 42 && phase <= 46) {
      source = 'telemetry_only';
      uncertaintyM = 17.5 + Math.abs(pseudoNoise(idx + 23)) * 3.8;
      confidence = 0.56 + pseudoNoise(idx + 29) * 0.04;
      deadReckoningStreak = 0;
    } else if (phase >= 47 && phase <= 56) {
      // Dead reckoning: uncertainty grows noticeably every step
      source = 'predicted';
      deadReckoningStreak += 1;
      uncertaintyM = 18 + deadReckoningStreak * 4.4;
      confidence = Math.max(0.22, 0.52 - deadReckoningStreak * 0.03);
    } else {
      deadReckoningStreak = 0;
    }

    // Correlated + high-frequency GPS offset (3-9 meters from vision estimate)
    const driftAngle = (idx * 17) % 360;
    const driftMag = 3.2 + Math.abs(pseudoNoise(idx * 2 + 5)) * 5.1;
    const gpsOffsetLatM = Math.cos((driftAngle * Math.PI) / 180) * driftMag;
    const gpsOffsetLonM = Math.sin((driftAngle * Math.PI) / 180) * driftMag;

    return {
      stepIndex: idx,
      lat: pos.lat,
      lon: pos.lon,
      headingDeg,
      altitudeM: Number((42 + Math.sin(idx * 0.2) * 3.4).toFixed(1)),
      speedMs: Number((8.4 + Math.cos(idx * 0.35) * 1.3).toFixed(1)),
      uncertaintyM: Number(uncertaintyM.toFixed(1)),
      source,
      confidence: Number(Math.max(0.15, Math.min(0.99, confidence)).toFixed(2)),
      gpsOffsetLatM,
      gpsOffsetLonM,
    };
  });
}

export function buildDemoEstimate(
  step: DemoFlightStep,
  options: {
    timestampMs: number;
    gpsEnabled: boolean;
    searchTileZoom: number;
    searchRadiusM: number;
  },
): LocalizerEstimate {
  const { timestampMs, gpsEnabled, searchTileZoom, searchRadiusM } = options;

  let gpsFix = null;
  if (gpsEnabled) {
    const northShift = destinationPoint(step.lat, step.lon, 0, step.gpsOffsetLatM);
    const gpsCoord = destinationPoint(northShift.lat, northShift.lon, 90, step.gpsOffsetLonM);
    gpsFix = {
      lat: gpsCoord.lat,
      lon: gpsCoord.lon,
      valid: true,
      satellites: 11 + (step.stepIndex % 4),
      hdop: Number((0.9 + Math.abs(pseudoNoise(step.stepIndex + 41)) * 0.6).toFixed(2)),
      timestampMs,
    };
  }

  // Generate top-K downward satellite tile candidates around current tile
  const centerTile = latLonToTileXY(step.lat, step.lon, searchTileZoom);
  const candidateOffsets: [number, number, number][] = [
    [0, 0, 0.93],
    [1, 0, 0.81],
    [0, -1, 0.76],
    [-1, 0, 0.68],
    [1, 1, 0.59],
    [-1, -1, 0.51],
    [2, -1, 0.44],
    [-2, 1, 0.37],
  ];

  const satelliteCandidates: SatelliteCandidate[] =
    step.source === 'predicted'
      ? []
      : candidateOffsets.map(([dx, dy, baseScore], idx) => {
          const tileX = centerTile.x + dx;
          const tileY = centerTile.y + dy;
          const center = tileCenterLatLon(tileX, tileY, searchTileZoom);
          const jitter = pseudoNoise(step.stepIndex * 11 + idx * 7) * 0.04;
          const score = Number(Math.max(0.25, Math.min(0.98, baseScore + jitter)).toFixed(3));
          return {
            id: `sat-${tileX}-${tileY}-${searchTileZoom}`,
            tileX,
            tileY,
            tileZ: searchTileZoom,
            lat: center.lat,
            lon: center.lon,
            score,
          };
        });

  // Generate sampled Street View candidates with heading wedges
  const svBearings = [0, 35, -35, 80];
  const svDistances = [18, 36, 44, 62];
  const svBaseScores = [0.91, 0.77, 0.64, 0.46];

  const streetViewCandidates: StreetViewCandidate[] =
    step.source === 'predicted'
      ? []
      : svBearings.map((relBearing, idx) => {
          const placeBearing = normalizeHeadingDeg(step.headingDeg + relBearing);
          const pt = destinationPoint(step.lat, step.lon, placeBearing, svDistances[idx]);
          const camHeading = normalizeHeadingDeg(step.headingDeg + (idx % 2 === 0 ? 8 : -14));
          const score = Number(
            Math.max(
              0.28,
              Math.min(0.97, svBaseScores[idx] + pseudoNoise(step.stepIndex * 5 + idx * 13) * 0.05),
            ).toFixed(3),
          );
          return {
            id: `sv-${step.stepIndex}-${idx}`,
            lat: pt.lat,
            lon: pt.lon,
            headingDeg: camHeading,
            fovDeg: 54,
            score,
            thumbnailUrl: idx % 2 === 0 ? STREETVIEW_THUMB_NORTH : STREETVIEW_THUMB_EAST,
            captureLabel: idx % 2 === 0 ? 'Northbound Corridor View' : 'East Intersection Plaza',
          };
        });

  return {
    id: `est-${step.stepIndex}-${timestampMs}`,
    timestampMs,
    lat: step.lat,
    lon: step.lon,
    altitudeM: step.altitudeM,
    headingDeg: step.headingDeg,
    speedMs: step.speedMs,
    uncertaintyM: step.uncertaintyM,
    source: step.source,
    confidence: step.confidence,
    searchCenter: { lat: step.lat, lon: step.lon },
    searchTileZoom,
    searchRadiusM,
    gpsFix,
    satelliteCandidates,
    streetViewCandidates,
    cycleLatencyMs: Math.round(118 + Math.abs(pseudoNoise(step.stepIndex + 91)) * 42),
  };
}
