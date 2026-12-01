export type EstimateSource =
  | 'fused'
  | 'downward'
  | 'forward'
  | 'telemetry_only'
  | 'predicted';

export type BaseLayerId = 'earth_hybrid' | 'earth_satellite' | 'earth_night';

export type SearchAreaMode = 'grid7x7' | 'radius';

export type FeedMode = 'cnn';

export type BridgeConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

export type DemoSpeed = 1 | 5 | 10;

export interface LatLon {
  lat: number;
  lon: number;
}

export interface ReferencePin {
  id: string;
  label: string;
  lat: number;
  lon: number;
  kind: 'downward' | 'forward';
  description?: string;
}

export interface GpsFix {
  lat: number;
  lon: number;
  valid: boolean;
  satellites?: number;
  hdop?: number;
  timestampMs: number;
}

export interface SatelliteCandidate {
  id: string;
  tileX: number;
  tileY: number;
  tileZ: number;
  lat: number;
  lon: number;
  score: number; // 0..1
  weight?: number; // softmax weight 0..1
  bounds?: [[number, number], [number, number]];
  tileUrl?: string;
}

export interface StreetViewCandidate {
  id: string;
  lat: number;
  lon: number;
  headingDeg: number;
  fovDeg?: number;
  score: number; // 0..1
  thumbnailUrl: string;
  captureLabel: string;
}

export interface LocalizerEstimate {
  id: string;
  timestampMs: number;
  lat: number;
  lon: number;
  altitudeM: number;
  headingDeg: number;
  speedMs: number;
  uncertaintyM: number;
  source: EstimateSource;
  confidence: number; // 0..1
  searchCenter: LatLon;
  searchTileZoom: number;
  searchRadiusM: number;
  gpsFix: GpsFix | null;
  satelliteCandidates: SatelliteCandidate[];
  streetViewCandidates: StreetViewCandidate[];
  cycleLatencyMs: number;
}

export interface FlightHistoryPoint {
  id: string;
  timestampMs: number;
  lat: number;
  lon: number;
  headingDeg: number;
  uncertaintyM: number;
  source: EstimateSource;
  gpsLat: number | null;
  gpsLon: number | null;
  errorMeters: number | null;
}

export interface MapLayerVisibility {
  fusedMarker: boolean;
  uncertaintyCircle: boolean;
  flightPath: boolean;
  gpsTrack: boolean;
  errorLines: boolean;
  satelliteCandidates: boolean;
  streetViewCandidates: boolean;
  searchArea: boolean;
  headingArrow: boolean;
}

export interface TileProviderSettings {
  customSatelliteUrl: string;
  customSatelliteAttribution: string;
  useCustomSatellite: boolean;
  customStreetViewUrl: string;
  useCustomStreetView: boolean;
  searchAreaMode: SearchAreaMode;
  searchRadiusM: number;
  searchTileZoom: number;
  bridgeUrl: string;
}

export interface UncertaintyVisualStyle {
  color: string;
  fillColor: string;
  fillOpacity: number;
  weight: number;
  dashArray?: string;
  label: string;
}
