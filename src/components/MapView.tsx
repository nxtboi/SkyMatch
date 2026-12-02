import { useEffect, useState } from 'react';
import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import {
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
  ZoomControl,
} from 'react-leaflet';
import {
  AlertTriangle,
  Globe,
  Layers,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import type {
  BaseLayerId,
  LatLon,
  LocalizerEstimate,
  TileProviderSettings,
} from '../types/skymatch';
import type { GeminiMapPin } from '../hooks/useGeminiVisualMatch';
import type { TileLoadErrorState } from '../hooks/useMapState';
import {
  formatCoord,
  parseEarthMapUrl,
} from '../utils/geo';
import { DEMO_START_POINT } from '../utils/demoFlight';
import { LayersPanel } from './LayersPanel';

// Fix Leaflet's default marker icon paths so markers render properly under Vite
delete (L.Icon.Default.prototype as { _getIconUrl?: unknown })._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const FREE_EARTH_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const FREE_EARTH_ROADS_OVERLAY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
const FREE_EARTH_LABELS_OVERLAY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

interface BasemapConfig {
  url: string;
  attribution: string;
  maxNativeZoom: number;
  maxZoom: number;
  showHybridLabels: boolean;
}

function getBasemapConfig(
  baseLayer: BaseLayerId,
  settings: TileProviderSettings,
): BasemapConfig {
  const showHybridLabels = baseLayer === 'earth_hybrid';

  if (settings.useCustomSatellite && settings.customSatelliteUrl.trim()) {
    return {
      url: settings.customSatelliteUrl.trim(),
      attribution:
        settings.customSatelliteAttribution.trim() || 'Custom Earth Tile Provider',
      maxNativeZoom: 19,
      maxZoom: 20,
      showHybridLabels,
    };
  }

  return {
    url: FREE_EARTH_IMAGERY_URL,
    attribution:
      baseLayer === 'earth_night'
        ? 'Earth Imagery &copy; Esri, Maxar, Earthstar Geographics &middot; Night Earth'
        : baseLayer === 'earth_hybrid'
          ? 'Earth Imagery &amp; Labels &copy; Esri, Maxar, Earthstar Geographics'
          : 'Earth Imagery &copy; Esri, Maxar, Earthstar Geographics',
    maxNativeZoom: 19,
    maxZoom: 20,
    showHybridLabels,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createGeminiPinIcon(pin: { lat: number; lon: number; placeName: string }): L.DivIcon {
  const safePlace = escapeHtml(pin.placeName);
  const coordsText = `${pin.lat.toFixed(6)}, ${pin.lon.toFixed(6)}`;
  return L.divIcon({
    className: 'skymatch-gemini-pin-root',
    iconSize: [36, 44],
    iconAnchor: [18, 42],
    popupAnchor: [0, -40],
    html: `
      <div style="position:relative;width:36px;height:44px;">
        <svg width="36" height="44" viewBox="0 0 36 44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="filter:drop-shadow(0 4px 8px rgba(15,23,42,0.42));">
          <path d="M18 1.5C9.44 1.5 2.5 8.44 2.5 17C2.5 28.2 18 42.5 18 42.5C18 42.5 33.5 28.2 33.5 17C33.5 8.44 26.56 1.5 18 1.5Z" fill="#E11D48" stroke="#FFFFFF" stroke-width="2.4"/>
          <circle cx="18" cy="16.5" r="5.5" fill="#FFFFFF"/>
        </svg>
        <div style="position:absolute;left:50%;top:46px;transform:translateX(-50%);pointer-events:none;text-align:center;line-height:1.3;max-width:240px;overflow:hidden;text-overflow:ellipsis;">
          <div style="font-weight:700;font-size:11px;color:#0f172a;background:rgba(255,255,255,0.92);padding:1px 6px;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,0.2);">${safePlace}</div>
          <div style="font-size:10px;color:#475569;background:rgba(255,255,255,0.92);padding:1px 4px;border-radius:3px;margin-top:2px;">${coordsText}</div>
        </div>
      </div>
    `,
  });
}

function MapController({
  mapJumpTarget,
  isSettingStartPoint,
  onCursorMove,
  onPickStartPoint,
}: {
  mapJumpTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  isSettingStartPoint: boolean;
  onCursorMove: (coords: LatLon | null) => void;
  onPickStartPoint: (coords: LatLon) => void;
}) {
  const map = useMap();

  useEffect(() => {
    const scale = L.control.scale({
      position: 'bottomleft',
      metric: true,
      imperial: false,
      maxWidth: 140,
    });
    scale.addTo(map);
    return () => {
      scale.remove();
    };
  }, [map]);

  useEffect(() => {
    const container = map.getContainer();
    if (isSettingStartPoint) {
      container.classList.add('skymatch-crosshair');
    } else {
      container.classList.remove('skymatch-crosshair');
    }
    return () => {
      container.classList.remove('skymatch-crosshair');
    };
  }, [isSettingStartPoint, map]);

  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  // Smoothly fly the map directly to the exact target coordinates
  useEffect(() => {
    if (!mapJumpTarget) return;
    const targetZoom = mapJumpTarget.zoom ?? 19;
    const { lat, lon } = mapJumpTarget;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const timer = setTimeout(() => {
        map.flyTo([lat, lon], targetZoom, {
          animate: true,
          duration: 0.8,
        });
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [mapJumpTarget?.nonce, map]);

  useMapEvents({
    mousemove(e) {
      onCursorMove({ lat: e.latlng.lat, lon: e.latlng.lng });
    },
    mouseout() {
      onCursorMove(null);
    },
    click(e) {
      if (isSettingStartPoint) {
        onPickStartPoint({ lat: e.latlng.lat, lon: e.latlng.lng });
      }
    },
  });

  return null;
}

export interface MapViewProps {
  baseLayer: BaseLayerId;
  onSelectBaseLayer: (layer: BaseLayerId) => void;
  mapJumpTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  onJumpToEarthLocation: (lat: number, lon: number, zoom?: number) => void;
  startPoint: LatLon | null;
  onSetStartPoint: (point: LatLon) => void;
  isSettingStartPoint: boolean;
  onToggleSetStartPoint: (active: boolean) => void;
  layersPanelOpen: boolean;
  onToggleLayersPanel: (open: boolean) => void;
  cursorCoords: LatLon | null;
  onCursorMove: (coords: LatLon | null) => void;
  tileError: TileLoadErrorState | null;
  onTileError: (layer: BaseLayerId) => void;
  onDismissTileError: () => void;
  tileRetryNonce: number;
  onRetryTileLayer: () => void;
  tileSettings: TileProviderSettings;
  onUpdateTileSettings: (patch: Partial<TileProviderSettings>) => void;
  pinnedLocation?: GeminiMapPin | null;
  currentEstimate?: LocalizerEstimate | null;
}

export function MapView({
  baseLayer,
  onSelectBaseLayer,
  mapJumpTarget,
  onJumpToEarthLocation,
  startPoint,
  onSetStartPoint,
  isSettingStartPoint,
  onToggleSetStartPoint,
  layersPanelOpen,
  onToggleLayersPanel,
  cursorCoords,
  onCursorMove,
  tileError,
  onTileError,
  onDismissTileError,
  tileRetryNonce,
  onRetryTileLayer,
  tileSettings,
  onUpdateTileSettings,
  pinnedLocation,
  currentEstimate,
}: MapViewProps) {
  const [earthUrlOpen, setEarthUrlOpen] = useState(false);
  const [earthUrlDraft, setEarthUrlDraft] = useState(
    tileSettings.useCustomSatellite ? tileSettings.customSatelliteUrl : '',
  );
  const [earthUrlMessage, setEarthUrlMessage] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);

  const handleSearchLocation = async () => {
    const q = searchQuery.trim();
    if (!q) return;
    setSearchLoading(true);
    setSearchMessage(null);
    try {
      const res = await fetch(`/api/search/location?q=${encodeURIComponent(q)}`);
      const data = (await res.json()) as { lat?: number; lon?: number; name?: string; error?: string };
      if (!res.ok || data.error || typeof data.lat !== 'number' || typeof data.lon !== 'number') {
        setSearchMessage(data.error || 'Location not found.');
        return;
      }
      onJumpToEarthLocation(data.lat, data.lon, 17);
      setSearchMessage(`Found: ${data.name || q}`);
      setSearchQuery('');
    } catch {
      setSearchMessage('Search network error.');
    } finally {
      setSearchLoading(false);
    }
  };

  const handleApplyEarthUrl = () => {
    const parsed = parseEarthMapUrl(earthUrlDraft);
    if (parsed.kind === 'invalid') {
      setEarthUrlMessage({ kind: 'error', text: parsed.reason });
      return;
    }
    if (parsed.kind === 'tile_template') {
      onUpdateTileSettings({
        useCustomSatellite: true,
        customSatelliteUrl: parsed.urlTemplate,
        customSatelliteAttribution: 'Custom Earth Tile Provider',
      });
      setEarthUrlMessage({
        kind: 'ok',
        text: 'Custom Earth XYZ tile URL applied.',
      });
      return;
    }
    onJumpToEarthLocation(parsed.lat, parsed.lon, parsed.zoom);
    setEarthUrlMessage({
      kind: 'ok',
      text: `Centered Earth map at ${formatCoord(parsed.lat, 5)}, ${formatCoord(parsed.lon, 5)}.`,
    });
  };

  const handleResetFreeEarth = () => {
    setEarthUrlDraft('');
    setEarthUrlMessage({
      kind: 'ok',
      text: 'Using free-access Esri World Imagery + Hybrid Labels.',
    });
    onUpdateTileSettings({
      useCustomSatellite: false,
      customSatelliteUrl: FREE_EARTH_IMAGERY_URL,
      customSatelliteAttribution: 'Earth Imagery © Esri, Maxar, Earthstar Geographics',
    });
  };

  const basemap = getBasemapConfig(baseLayer, tileSettings);
  const initialCenter: [number, number] = [
    startPoint?.lat ?? DEMO_START_POINT.lat,
    startPoint?.lon ?? DEMO_START_POINT.lon,
  ];
  const isEarthNight = baseLayer === 'earth_night';

  return (
    <div
      data-testid="skymatch-map-wrapper"
      data-base-layer={baseLayer}
      className={`relative flex min-h-[420px] w-full flex-1 flex-col overflow-hidden bg-slate-900 ${
        isEarthNight ? 'skymatch-earth-night' : ''
      }`}
    >
      {/* Tile layer load failure non-blocking alert */}
      {tileError && (
        <div
          role="alert"
          className="absolute bottom-14 left-1/2 z-[1040] flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border border-red-200 bg-white/96 px-3.5 py-2 text-xs text-slate-800 shadow-md"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{tileError.message}</span>
          <button
            type="button"
            onClick={onRetryTileLayer}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-800 whitespace-nowrap hover:bg-slate-50"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={onDismissTileError}
            aria-label="Dismiss tile warning"
            className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Top Map Toolbar */}
      <div className="pointer-events-none absolute top-3 right-3 left-3 z-[1000] flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white/95 p-1 shadow-sm backdrop-blur-xs">
          {/* Set Search Location */}
          <button
            type="button"
            aria-pressed={isSettingStartPoint}
            onClick={() => onToggleSetStartPoint(!isSettingStartPoint)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
              isSettingStartPoint
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            {isSettingStartPoint ? 'Click map...' : 'Set search center'}
          </button>

          {/* Earth URL Popover Toggle */}
          <button
            type="button"
            aria-expanded={earthUrlOpen}
            onClick={() => setEarthUrlOpen((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
              earthUrlOpen || tileSettings.useCustomSatellite
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            Earth URL
          </button>

          {/* Location Search Bar */}
          <div className="flex items-center gap-1 border-l border-slate-200 pl-1.5">
            <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchMessage(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSearchLocation();
              }}
              placeholder="Search location..."
              aria-label="Search location by name"
              className="w-36 sm:w-48 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={searchLoading}
              onClick={() => void handleSearchLocation()}
              className="rounded bg-slate-900 px-2 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {searchLoading ? '...' : 'Go'}
            </button>
          </div>
          {searchMessage && (
            <div className="absolute top-14 left-3 z-[1010] rounded-md border border-slate-200 bg-white/95 px-3 py-1.5 text-xs text-slate-800 shadow-md">
              {searchMessage}
            </div>
          )}
        </div>

        {/* Right Side: Map Style Layers Button */}
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            aria-expanded={layersPanelOpen}
            onClick={() => onToggleLayersPanel(!layersPanelOpen)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium whitespace-nowrap shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
              layersPanelOpen
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200/90 bg-white/95 text-slate-800 hover:bg-white'
            }`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Layers
          </button>
        </div>
      </div>

      {/* Layers Drawer Overlay */}
      <LayersPanel
        open={layersPanelOpen}
        onClose={() => onToggleLayersPanel(false)}
        baseLayer={baseLayer}
        onSelectBaseLayer={onSelectBaseLayer}
        usingCustomSatellite={tileSettings.useCustomSatellite}
      />

      {/* Earth URL Popover */}
      {earthUrlOpen && (
        <section
          aria-label="Earth map URL loader"
          className="absolute top-14 left-3 z-[1010] w-96 max-w-[calc(100%-1.5rem)] rounded-lg border border-slate-200 bg-white/98 p-3.5 text-xs text-slate-800 shadow-lg backdrop-blur-xs"
        >
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              <Globe className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
              <span>Free Earth Map URL</span>
            </div>
            <button
              type="button"
              onClick={() => setEarthUrlOpen(false)}
              aria-label="Close Earth URL dialog"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <p className="mb-2 text-[11px] leading-snug text-slate-600">
            Paste a Google Earth link (<span className="font-mono">@lat,lon</span>) to jump there, or
            an open XYZ satellite tile URL (<span className="font-mono">{'{z}/{x}/{y}'}</span>) to
            replace all Earth tiles.
          </p>
          <div className="flex gap-1.5">
            <input
              type="url"
              value={earthUrlDraft}
              onChange={(e) => {
                setEarthUrlDraft(e.target.value);
                setEarthUrlMessage(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleApplyEarthUrl();
              }}
              placeholder="https://earth.google.com/web/@28.4322,77.5044,500d"
              aria-label="Google Earth or XYZ tile URL"
              className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 focus:border-sky-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleApplyEarthUrl}
              className="shrink-0 rounded-md bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              Apply
            </button>
          </div>
          {earthUrlMessage && (
            <p
              role={earthUrlMessage.kind === 'error' ? 'alert' : 'status'}
              className={`mt-2 text-[11px] ${
                earthUrlMessage.kind === 'error' ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {earthUrlMessage.text}
            </p>
          )}
          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px]">
            <span className="text-slate-500">
              Active: {tileSettings.useCustomSatellite ? 'Custom XYZ Earth' : 'Free Esri World Imagery'}
            </span>
            {tileSettings.useCustomSatellite && (
              <button
                type="button"
                onClick={handleResetFreeEarth}
                className="font-medium text-sky-700 hover:text-sky-900"
              >
                Reset free default
              </button>
            )}
          </div>
        </section>
      )}

      {/* Cursor Coordinate Readout */}
      <div
        aria-live="off"
        data-testid="cursor-coord-readout"
        className="pointer-events-none absolute bottom-3 left-1/2 z-[1000] hidden -translate-x-1/2 rounded-md border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 font-mono text-[11px] text-slate-100 shadow-sm tabular-nums sm:block"
      >
        {cursorCoords
          ? `${formatCoord(cursorCoords.lat, 5)}, ${formatCoord(cursorCoords.lon, 5)}`
          : 'Move cursor for coordinates'}
      </div>

      {/* Interactive Leaflet Earth Map */}
      <MapContainer
        center={initialCenter}
        zoom={17}
        minZoom={2}
        maxZoom={20}
        zoomControl={false}
        attributionControl={true}
        className="h-full min-h-[420px] w-full flex-1"
      >
        <ZoomControl position="bottomright" />

        <TileLayer
          key={`${baseLayer}-${basemap.url}-${tileRetryNonce}`}
          url={basemap.url}
          attribution={basemap.attribution}
          maxNativeZoom={basemap.maxNativeZoom}
          maxZoom={basemap.maxZoom}
          eventHandlers={{
            tileerror: () => onTileError(baseLayer),
          }}
        />

        {basemap.showHybridLabels && (
          <>
            <TileLayer
              key={`earth-roads-${tileRetryNonce}`}
              url={FREE_EARTH_ROADS_OVERLAY_URL}
              maxNativeZoom={19}
              maxZoom={20}
              opacity={0.72}
              zIndex={250}
            />
            <TileLayer
              key={`earth-labels-${tileRetryNonce}`}
              url={FREE_EARTH_LABELS_OVERLAY_URL}
              maxNativeZoom={19}
              maxZoom={20}
              opacity={0.95}
              zIndex={260}
            />
          </>
        )}

        {pinnedLocation && (
          <Marker
            position={[pinnedLocation.lat, pinnedLocation.lon]}
            icon={createGeminiPinIcon({
              lat: pinnedLocation.lat,
              lon: pinnedLocation.lon,
              placeName: pinnedLocation.placeName,
            })}
          >
            <Popup>
              <div className="p-1 text-xs">
                <div className="font-bold text-slate-900">{pinnedLocation.placeName}</div>
                <div className="mt-1 font-mono text-[11px] text-slate-600">
                  {pinnedLocation.lat.toFixed(6)}, {pinnedLocation.lon.toFixed(6)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Confidence: {(pinnedLocation.confidence * 100).toFixed(0)}% · Uncertainty: {pinnedLocation.uncertaintyM.toFixed(0)}m
                </div>
                <p className="mt-1.5 text-[11px] text-slate-700 leading-snug">
                  {pinnedLocation.reasoning}
                </p>
              </div>
            </Popup>
          </Marker>
        )}

        <MapController
          mapJumpTarget={mapJumpTarget}
          isSettingStartPoint={isSettingStartPoint}
          onCursorMove={onCursorMove}
          onPickStartPoint={onSetStartPoint}
        />
      </MapContainer>
    </div>
  );
}
