import type {
  EstimateSource,
  FlightHistoryPoint,
  LatLon,
  UncertaintyVisualStyle,
} from '../types/skymatch';

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function destinationPoint(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceMeters: number,
): LatLon {
  const angularDistance = distanceMeters / EARTH_RADIUS_M;
  const bearing = bearingDeg * DEG_TO_RAD;
  const lat1 = lat * DEG_TO_RAD;
  const lon1 = lon * DEG_TO_RAD;

  const sinLat2 =
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));

  const y = Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1);
  const x = Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2);
  const lon2 = lon1 + Math.atan2(y, x);

  return {
    lat: lat2 * RAD_TO_DEG,
    lon: (((lon2 * RAD_TO_DEG + 540) % 360) - 180),
  };
}

export function normalizeHeadingDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function interpolateAngleDeg(fromDeg: number, toDeg: number, t: number): number {
  const clampedT = Math.max(0, Math.min(1, t));
  const start = normalizeHeadingDeg(fromDeg);
  const end = normalizeHeadingDeg(toDeg);
  const delta = ((end - start + 540) % 360) - 180;
  return normalizeHeadingDeg(start + delta * clampedT);
}

export function interpolateLatLon(from: LatLon, to: LatLon, t: number): LatLon {
  const clampedT = Math.max(0, Math.min(1, t));
  return {
    lat: from.lat + (to.lat - from.lat) * clampedT,
    lon: from.lon + (to.lon - from.lon) * clampedT,
  };
}

export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

export function latLonToTileXY(
  lat: number,
  lon: number,
  zoom: number,
): { x: number; y: number; z: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = clampedLat * DEG_TO_RAD;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  );
  return { x, y, z: zoom };
}

export function tileXYToLatLon(x: number, y: number, zoom: number): LatLon {
  const n = Math.pow(2, zoom);
  const lon = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return {
    lat: latRad * RAD_TO_DEG,
    lon,
  };
}

export function tileCenterLatLon(x: number, y: number, zoom: number): LatLon {
  return tileXYToLatLon(x + 0.5, y + 0.5, zoom);
}

export function computeSearchGridBounds(
  centerLat: number,
  centerLon: number,
  zoom: number,
  gridSize = 7,
): [[number, number], [number, number]] {
  const centerTile = latLonToTileXY(centerLat, centerLon, zoom);
  const half = Math.floor(gridSize / 2);
  const minX = centerTile.x - half;
  const maxX = centerTile.x + (gridSize - half);
  const minY = centerTile.y - half;
  const maxY = centerTile.y + (gridSize - half);

  const northWest = tileXYToLatLon(minX, minY, zoom);
  const southEast = tileXYToLatLon(maxX, maxY, zoom);

  return [
    [southEast.lat, northWest.lon],
    [northWest.lat, southEast.lon],
  ];
}

export function buildHeadingArrowCoords(
  lat: number,
  lon: number,
  headingDeg: number,
  lengthMeters = 32,
): {
  shaft: [number, number][];
  head: [number, number][];
} {
  const tip = destinationPoint(lat, lon, headingDeg, lengthMeters);
  const barbLength = Math.max(7, lengthMeters * 0.28);
  const leftBarb = destinationPoint(tip.lat, tip.lon, normalizeHeadingDeg(headingDeg + 148), barbLength);
  const rightBarb = destinationPoint(tip.lat, tip.lon, normalizeHeadingDeg(headingDeg - 148), barbLength);

  return {
    shaft: [
      [lat, lon],
      [tip.lat, tip.lon],
    ],
    head: [
      [leftBarb.lat, leftBarb.lon],
      [tip.lat, tip.lon],
      [rightBarb.lat, rightBarb.lon],
    ],
  };
}

export function buildFovWedgePolygon(
  lat: number,
  lon: number,
  headingDeg: number,
  fovDeg = 54,
  radiusMeters = 24,
  steps = 8,
): [number, number][] {
  const coords: [number, number][] = [[lat, lon]];
  const startAngle = headingDeg - fovDeg / 2;
  for (let i = 0; i <= steps; i++) {
    const angle = normalizeHeadingDeg(startAngle + (fovDeg * i) / steps);
    const p = destinationPoint(lat, lon, angle, radiusMeters);
    coords.push([p.lat, p.lon]);
  }
  coords.push([lat, lon]);
  return coords;
}

export function scoreToColor(score: number): string {
  const s = Math.max(0, Math.min(1, score));
  if (s >= 0.82) return '#10B981'; // High match (emerald)
  if (s >= 0.68) return '#22C55E'; // Strong match (green)
  if (s >= 0.54) return '#F59E0B'; // Moderate match (amber)
  if (s >= 0.4) return '#F97316'; // Weak match (orange)
  return '#EF4444'; // Low match (red)
}

export function getUncertaintyStyle(source: EstimateSource): UncertaintyVisualStyle {
  switch (source) {
    case 'fused':
      return {
        color: '#16A34A',
        fillColor: '#16A34A',
        fillOpacity: 0.16,
        weight: 2,
        label: 'Fused (Downward + Forward)',
      };
    case 'downward':
      return {
        color: '#2563EB',
        fillColor: '#2563EB',
        fillOpacity: 0.16,
        weight: 2,
        label: 'Downward Satellite Only',
      };
    case 'forward':
      return {
        color: '#7C3AED',
        fillColor: '#7C3AED',
        fillOpacity: 0.16,
        weight: 2,
        label: 'Forward Street View Only',
      };
    case 'telemetry_only':
      return {
        color: '#EA580C',
        fillColor: '#EA580C',
        fillOpacity: 0.18,
        weight: 2,
        label: 'Telemetry Only',
      };
    case 'predicted':
      return {
        color: '#64748B',
        fillColor: '#64748B',
        fillOpacity: 0.12,
        weight: 2,
        dashArray: '6 6',
        label: 'Predicted (Dead Reckoning)',
      };
  }
}

export function appendFlightPoint(
  history: FlightHistoryPoint[],
  nextPoint: FlightHistoryPoint,
  maxPoints = 500,
): FlightHistoryPoint[] {
  if (history.length >= maxPoints) {
    return [...history.slice(history.length - maxPoints + 1), nextPoint];
  }
  return [...history, nextPoint];
}

export interface FadedPathSegment {
  id: string;
  positions: [number, number][];
  opacity: number;
}

export function buildFadedPathSegments(
  points: FlightHistoryPoint[],
  bucketCount = 10,
): FadedPathSegment[] {
  if (points.length < 2) return [];
  const totalTransitions = points.length - 1;
  const effectiveBuckets = Math.min(bucketCount, totalTransitions);
  const segments: FadedPathSegment[] = [];

  for (let b = 0; b < effectiveBuckets; b++) {
    const startIdx = Math.floor((b * totalTransitions) / effectiveBuckets);
    const endIdx = Math.floor(((b + 1) * totalTransitions) / effectiveBuckets);
    if (endIdx <= startIdx) continue;

    const positions: [number, number][] = [];
    for (let i = startIdx; i <= endIdx; i++) {
      positions.push([points[i].lat, points[i].lon]);
    }

    const ratio = effectiveBuckets === 1 ? 1 : b / (effectiveBuckets - 1);
    const opacity = Number((0.22 + ratio * 0.78).toFixed(2));
    segments.push({
      id: `seg-${b}-${startIdx}-${endIdx}`,
      positions,
      opacity,
    });
  }

  return segments;
}

export function computeFlightBounds(
  history: FlightHistoryPoint[],
  currentLatLon: LatLon | null,
  uncertaintyM: number,
  startPoint: LatLon | null,
): [[number, number], [number, number]] | null {
  const lats: number[] = [];
  const lons: number[] = [];

  for (const pt of history) {
    lats.push(pt.lat);
    lons.push(pt.lon);
    if (pt.gpsLat !== null && pt.gpsLon !== null) {
      lats.push(pt.gpsLat);
      lons.push(pt.gpsLon);
    }
  }

  if (currentLatLon) {
    const radius = Math.max(uncertaintyM, 20);
    const north = destinationPoint(currentLatLon.lat, currentLatLon.lon, 0, radius);
    const south = destinationPoint(currentLatLon.lat, currentLatLon.lon, 180, radius);
    const east = destinationPoint(currentLatLon.lat, currentLatLon.lon, 90, radius);
    const west = destinationPoint(currentLatLon.lat, currentLatLon.lon, 270, radius);
    lats.push(north.lat, south.lat, currentLatLon.lat);
    lons.push(east.lon, west.lon, currentLatLon.lon);
  }

  if (lats.length === 0 && startPoint) {
    const pad = 120;
    const north = destinationPoint(startPoint.lat, startPoint.lon, 0, pad);
    const south = destinationPoint(startPoint.lat, startPoint.lon, 180, pad);
    const east = destinationPoint(startPoint.lat, startPoint.lon, 90, pad);
    const west = destinationPoint(startPoint.lat, startPoint.lon, 270, pad);
    lats.push(north.lat, south.lat);
    lons.push(east.lon, west.lon);
  }

  if (lats.length === 0) return null;

  return [
    [Math.min(...lats), Math.min(...lons)],
    [Math.max(...lats), Math.max(...lons)],
  ];
}

export function formatCoord(value: number, decimals = 6): string {
  return value.toFixed(decimals);
}

/**
 * Converts a signed decimal degree value into degrees-minutes-seconds,
 * e.g. 28.431486 -> 28°25'53.35"N
 */
export function decimalToDMS(value: number, axis: 'lat' | 'lon'): string {
  const hemisphere =
    axis === 'lat' ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  const abs = Math.abs(value);
  let degrees = Math.floor(abs);
  const minutesFloat = (abs - degrees) * 60;
  let minutes = Math.floor(minutesFloat);
  let seconds = Number(((minutesFloat - minutes) * 60).toFixed(2));

  if (seconds >= 60) {
    seconds = 0;
    minutes += 1;
  }
  if (minutes >= 60) {
    minutes = 0;
    degrees += 1;
  }

  const minStr = String(minutes).padStart(2, '0');
  const secStr = seconds.toFixed(2).padStart(5, '0');
  return `${degrees}°${minStr}'${secStr}"${hemisphere}`;
}

export function formatLatLonDMS(lat: number, lon: number): string {
  return `${decimalToDMS(lat, 'lat')} ${decimalToDMS(lon, 'lon')}`;
}

/**
 * Returns Leaflet bounds [[southLat, westLon], [northLat, eastLon]] for an XYZ tile.
 */
export function getTileBounds(
  x: number,
  y: number,
  z: number,
): [[number, number], [number, number]] {
  const nw = tileXYToLatLon(x, y, z);
  const se = tileXYToLatLon(x + 1, y + 1, z);
  return [
    [se.lat, nw.lon],
    [nw.lat, se.lon],
  ];
}

/**
 * Confidence-based uncertainty circle style:
 * > 0.7 -> green, 0.4..0.7 -> amber, < 0.4 -> red.
 */
export function getConfidenceUncertaintyStyle(
  confidence: number,
  isPredicted = false,
): UncertaintyVisualStyle {
  const dashArray = isPredicted ? '6 6' : undefined;
  if (confidence > 0.7) {
    return {
      color: '#16A34A',
      fillColor: '#16A34A',
      fillOpacity: 0.18,
      weight: 2,
      dashArray,
      label: isPredicted ? 'Predicted (High Confidence)' : 'High Confidence (> 0.70)',
    };
  }
  if (confidence >= 0.4) {
    return {
      color: '#D97706',
      fillColor: '#D97706',
      fillOpacity: 0.18,
      weight: 2,
      dashArray,
      label: isPredicted ? 'Predicted (Medium Confidence)' : 'Medium Confidence (0.40–0.70)',
    };
  }
  return {
    color: '#DC2626',
    fillColor: '#DC2626',
    fillOpacity: 0.18,
    weight: 2,
    dashArray,
    label: isPredicted ? 'Predicted (Low Confidence)' : 'Low Confidence (< 0.40)',
  };
}

/**
 * Local tangent plane (East-North) approximation in metres around an origin.
 */
export function latLonToLocalMeters(origin: LatLon, target: LatLon): { x: number; y: number } {
  const meanLatRad = ((origin.lat + target.lat) * 0.5) * DEG_TO_RAD;
  const x = (target.lon - origin.lon) * DEG_TO_RAD * EARTH_RADIUS_M * Math.cos(meanLatRad);
  const y = (target.lat - origin.lat) * DEG_TO_RAD * EARTH_RADIUS_M;
  return { x, y };
}

export function localMetersToLatLon(origin: LatLon, x: number, y: number): LatLon {
  const lat = origin.lat + (y / EARTH_RADIUS_M) * RAD_TO_DEG;
  const meanLatRad = ((origin.lat + lat) * 0.5) * DEG_TO_RAD;
  const cosLat = Math.max(1e-6, Math.cos(meanLatRad));
  const lon = origin.lon + (x / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG;
  return { lat, lon };
}

export type ParsedEarthMapUrl =
  | {
      kind: 'tile_template';
      urlTemplate: string;
    }
  | {
      kind: 'earth_location';
      lat: number;
      lon: number;
      zoom?: number;
    }
  | {
      kind: 'invalid';
      reason: string;
    };

function isValidLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -85.05112878 &&
    lat <= 85.05112878 &&
    lon >= -180 &&
    lon <= 180
  );
}

/**
 * Parses either an XYZ Earth/satellite tile URL template ({z}/{x}/{y}) or
 * a Google Earth / Google Maps location URL (@lat,lon or ?q=lat,lon) so users
 * can load a custom free tile provider or jump directly to an Earth viewpoint.
 */
export function parseEarthMapUrl(rawInput: string): ParsedEarthMapUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { kind: 'invalid', reason: 'Enter a Google Earth link or an XYZ tile URL template.' };
  }

  // 1. Check for XYZ tile template placeholders ({z}, {x}, {y})
  const hasZ = /\{z\}/i.test(trimmed);
  const hasX = /\{x\}/i.test(trimmed);
  const hasY = /\{y\}/i.test(trimmed);
  if (hasZ && hasX && hasY) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return {
        kind: 'invalid',
        reason: 'Tile URL template must start with https:// or http://.',
      };
    }
    // Normalize placeholder case for Leaflet and matcher.ts
    const normalized = trimmed
      .replace(/\{z\}/gi, '{z}')
      .replace(/\{x\}/gi, '{x}')
      .replace(/\{y\}/gi, '{y}')
      .replace(/\{s\}/gi, '{s}');
    return { kind: 'tile_template', urlTemplate: normalized };
  }

  // 2. Parse Google Earth / Google Maps @lat,lon,... URLs
  // Examples:
  //   https://earth.google.com/web/@28.43221131,77.50436162,250a,500d,35y,0h,0t,0r
  //   https://www.google.com/maps/@28.43221131,77.50436162,18z
  const atMatch = trimmed.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,([^/?#]+))?/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lon = Number(atMatch[2]);
    if (!isValidLatLon(lat, lon)) {
      return { kind: 'invalid', reason: 'Coordinates in URL are out of valid latitude/longitude bounds.' };
    }
    let zoom: number | undefined;
    const thirdSegment = atMatch[3] ?? '';
    const zMatch = thirdSegment.match(/(\d+(?:\.\d+)?)z/i);
    const distMatch = trimmed.match(/@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,[^/]*?(\d+(?:\.\d+)?)d/);
    if (zMatch) {
      zoom = Math.max(3, Math.min(19, Math.round(Number(zMatch[1]))));
    } else if (distMatch) {
      // Convert Google Earth camera distance in meters to an approximate web mercator zoom
      const distM = Math.max(50, Number(distMatch[1]));
      const approxZoom = Math.round(18.5 - Math.log2(distM / 250));
      zoom = Math.max(4, Math.min(19, approxZoom));
    }
    return { kind: 'earth_location', lat, lon, zoom };
  }

  // 3. Parse query parameter coordinates (?q=lat,lon or ?ll=lat,lon)
  const queryCoordMatch = trimmed.match(/[?&](?:q|ll|center)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
  if (queryCoordMatch) {
    const lat = Number(queryCoordMatch[1]);
    const lon = Number(queryCoordMatch[2]);
    if (!isValidLatLon(lat, lon)) {
      return { kind: 'invalid', reason: 'Query coordinates in URL are out of valid bounds.' };
    }
    return { kind: 'earth_location', lat, lon };
  }

  // 4. Plain "lat, lon" fallback
  const plainPairMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (plainPairMatch) {
    const lat = Number(plainPairMatch[1]);
    const lon = Number(plainPairMatch[2]);
    if (!isValidLatLon(lat, lon)) {
      return { kind: 'invalid', reason: 'Coordinates are out of valid latitude/longitude bounds.' };
    }
    return { kind: 'earth_location', lat, lon };
  }

  return {
    kind: 'invalid',
    reason:
      'Unrecognized URL. Paste a Google Earth link (containing @lat,lon) or an XYZ tile URL containing {z}, {x}, and {y}.',
  };
}


