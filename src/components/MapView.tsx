import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import {
  Circle,
  CircleMarker,
  MapContainer,
  Marker,
  Polygon,
  Polyline,
  Popup,
  Rectangle,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
  ZoomControl,
} from 'react-leaflet';
import {
  AlertTriangle,
  BookOpen,
  Compass,
  Crosshair,
  Globe,
  Layers,
  MapPin,
  Maximize2,
  RefreshCw,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  BaseLayerId,
  BridgeConnectionStatus,
  FlightHistoryPoint,
  LatLon,
  LocalizerEstimate,
  MapLayerVisibility,
  ReferencePin,
  TileProviderSettings,
} from '../types/skymatch';
import type { TileLoadErrorState } from '../hooks/useMapState';
import {
  buildFadedPathSegments,
  buildFovWedgePolygon,
  buildHeadingArrowCoords,
  computeFlightBounds,
  computeSearchGridBounds,
  easeOutCubic,
  formatCoord,
  formatLatLonDMS,
  getConfidenceUncertaintyStyle,
  getUncertaintyStyle,
  haversineMeters,
  interpolateAngleDeg,
  interpolateLatLon,
  parseEarthMapUrl,
  scoreToColor,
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

const DRONE_ANIMATION_MS = 800;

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

function createDroneDivIcon(
  headingDeg: number,
  lat: number,
  lon: number,
  isStale: boolean,
  highContrast: boolean,
): L.DivIcon {
  const opacity = isStale ? 0.45 : 1;
  const frameStroke = highContrast ? '#F8FAFC' : '#0F172A';
  const rotorFill = highContrast ? '#F8FAFC' : '#0F172A';
  const noseFill = highContrast ? '#38BDF8' : '#0284C7';
  return L.divIcon({
    className: 'skymatch-drone-marker-root',
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    html: `
      <div style="position:relative;width:44px;height:44px;opacity:${opacity};transition:opacity 200ms ease;">
        <div data-drone-rotator="true" style="width:44px;height:44px;display:flex;align-items:center;justify-content:center;transform:rotate(${headingDeg.toFixed(1)}deg);will-change:transform;">
          <svg width="38" height="38" viewBox="0 0 38 38" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <circle cx="8" cy="8" r="4.5" fill="${rotorFill}" fill-opacity="0.22" stroke="${frameStroke}" stroke-width="1.5"/>
            <circle cx="30" cy="8" r="4.5" fill="${rotorFill}" fill-opacity="0.22" stroke="${frameStroke}" stroke-width="1.5"/>
            <circle cx="8" cy="30" r="4.5" fill="${rotorFill}" fill-opacity="0.22" stroke="${frameStroke}" stroke-width="1.5"/>
            <circle cx="30" cy="30" r="4.5" fill="${rotorFill}" fill-opacity="0.22" stroke="${frameStroke}" stroke-width="1.5"/>
            <path d="M10.5 10.5L27.5 27.5M27.5 10.5L10.5 27.5" stroke="${frameStroke}" stroke-width="2" stroke-linecap="round"/>
            <path d="M19 4L24.5 24.5L19 20.5L13.5 24.5L19 4Z" fill="${noseFill}" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>
            <circle cx="19" cy="18" r="2.3" fill="#FFFFFF"/>
          </svg>
        </div>
        <div data-drone-label="true" class="skymatch-drone-label" style="position:absolute;left:50%;top:44px;transform:translateX(-50%);pointer-events:none;">
          ${lat.toFixed(5)}, ${lon.toFixed(5)}
        </div>
      </div>
    `,
  });
}

function createStartPointIcon(): L.DivIcon {
  return L.divIcon({
    className: 'skymatch-start-marker',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    html: `
      <div style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
        <svg width="26" height="26" viewBox="0 0 26 26" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="13" cy="13" r="10.5" fill="#0F172A" fill-opacity="0.12" stroke="#0F172A" stroke-width="1.6" stroke-dasharray="3 2"/>
          <circle cx="13" cy="13" r="4.5" fill="#0EA5E9" stroke="#FFFFFF" stroke-width="1.6"/>
        </svg>
      </div>
    `,
  });
}

function createCameraDivIcon(score: number): L.DivIcon {
  const color = scoreToColor(score);
  return L.divIcon({
    className: 'skymatch-sv-camera-marker',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    html: `
      <div style="width:24px;height:24px;border-radius:6px;background:#FFFFFF;border:2px solid ${color};display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(15,23,42,0.2);">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/>
          <circle cx="12" cy="13" r="3"/>
        </svg>
      </div>
    `,
  });
}

function createDroppedPinIcon(
  lat: number,
  lon: number,
  confidence: number,
  isStale: boolean,
): L.DivIcon {
  const opacity = isStale ? 0.45 : 1;
  const pinColor =
    confidence > 0.7 ? '#16A34A' : confidence >= 0.4 ? '#D97706' : '#DC2626';
  const dms = formatLatLonDMS(lat, lon);
  return L.divIcon({
    className: 'skymatch-dropped-pin-root',
    iconSize: [34, 42],
    iconAnchor: [17, 40],
    html: `
      <div style="position:relative;width:34px;height:42px;opacity:${opacity};transition:opacity 200ms ease;">
        <svg width="34" height="42" viewBox="0 0 34 42" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="filter:drop-shadow(0 3px 6px rgba(15,23,42,0.35));">
          <path d="M17 1.5C8.99 1.5 2.5 7.99 2.5 16C2.5 26.5 17 40 17 40C17 40 31.5 26.5 31.5 16C31.5 7.99 25.01 1.5 17 1.5Z" fill="${pinColor}" stroke="#FFFFFF" stroke-width="2.2"/>
          <circle cx="17" cy="15.5" r="5.5" fill="#FFFFFF"/>
        </svg>
        <div data-drone-label="true" class="skymatch-drone-label" style="position:absolute;left:50%;top:44px;transform:translateX(-50%);pointer-events:none;text-align:center;line-height:1.35;">
          <div>${lat.toFixed(6)}, ${lon.toFixed(6)}</div>
          <div style="font-size:10px;opacity:0.9;">${dms}</div>
        </div>
      </div>
    `,
  });
}

function createReferencePinIcon(kind: 'downward' | 'forward'): L.DivIcon {
  const fill = kind === 'downward' ? '#E11D48' : '#4F46E5';
  const tag = kind === 'downward' ? 'REF AERIAL' : 'REF FWD';
  return L.divIcon({
    className: 'skymatch-ref-pin-root',
    iconSize: [28, 36],
    iconAnchor: [14, 34],
    html: `
      <div style="position:relative;width:28px;height:36px;">
        <svg width="28" height="36" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="filter:drop-shadow(0 2px 5px rgba(15,23,42,0.32));">
          <path d="M14 1.5C7.65 1.5 2.5 6.65 2.5 13C2.5 21.5 14 34 14 34C14 34 25.5 21.5 25.5 13C25.5 6.65 20.35 1.5 14 1.5Z" fill="${fill}" stroke="#FFFFFF" stroke-width="2"/>
          <circle cx="14" cy="13" r="4" fill="#FFFFFF"/>
        </svg>
        <div style="position:absolute;left:50%;top:-18px;transform:translateX(-50%);background:${fill};color:#FFFFFF;font-family:var(--font-mono);font-size:9px;font-weight:600;padding:1px 5px;border-radius:3px;white-space:nowrap;box-shadow:0 1px 4px rgba(15,23,42,0.28);pointer-events:none;">
          ${tag}
        </div>
      </div>
    `,
  });
}

function createTileScoreLabelIcon(score: number, rank: number): L.DivIcon {
  const color = scoreToColor(score);
  return L.divIcon({
    className: 'skymatch-tile-score-anchor',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `<div style="display:inline-block;width:max-content;transform:translate(-50%,-50%);background:rgba(15,23,42,0.92);color:#F8FAFC;border:1.5px solid ${color};border-radius:4px;padding:2px 6px;font-family:var(--font-mono);font-size:10px;font-weight:600;white-space:nowrap;pointer-events:none;box-shadow:0 2px 6px rgba(15,23,42,0.3);">#${rank} · ${(score * 100).toFixed(1)}%</div>`,
  });
}

function createRefErrorBadgeIcon(meters: number, passed: boolean): L.DivIcon {
  const border = passed ? '#16A34A' : '#DC2626';
  const text = passed ? '#15803D' : '#B91C1C';
  return L.divIcon({
    className: 'skymatch-ref-error-anchor',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `<div style="display:inline-block;width:max-content;transform:translate(-50%,-50%);background:rgba(255,255,255,0.96);color:${text};border:1.5px solid ${border};border-radius:4px;padding:2px 7px;font-family:var(--font-mono);font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,0.22);pointer-events:none;">${meters.toFixed(1)} m · ${passed ? 'PASS' : 'FAIL'}</div>`,
  });
}

function createErrorBadgeIcon(meters: number): L.DivIcon {
  return L.divIcon({
    className: 'skymatch-error-badge-anchor',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `<div class="skymatch-error-label" style="display:inline-block;width:max-content;transform:translate(-50%,-50%);">${meters.toFixed(1)} m</div>`,
  });
}

/**
 * Adds a metric Leaflet scale bar and binds map interaction listeners:
 * dragstart -> disables follow mode
 * mousemove / mouseout -> updates cursor coordinate readout
 * click -> places start point when isSettingStartPoint is active
 */
function MapController({
  currentEstimate,
  flightHistory,
  followMode,
  recenterNonce,
  fitToFlightNonce,
  mapJumpTarget,
  startPoint,
  isSettingStartPoint,
  onUserDragStart,
  onCursorMove,
  onPickStartPoint,
}: {
  currentEstimate: LocalizerEstimate | null;
  flightHistory: FlightHistoryPoint[];
  followMode: boolean;
  recenterNonce: number;
  fitToFlightNonce: number;
  mapJumpTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  startPoint: LatLon | null;
  isSettingStartPoint: boolean;
  onUserDragStart: () => void;
  onCursorMove: (coords: LatLon | null) => void;
  onPickStartPoint: (coords: LatLon) => void;
}) {
  const map = useMap();

  // Add native metric scale bar once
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

  // Toggle crosshair class on Leaflet container when setting start point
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

  // Ensure Leaflet recalculates dimensions on container resize
  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  // Pan smoothly to drone on each new estimate when followMode is enabled
  useEffect(() => {
    if (!followMode || !currentEstimate) return;
    map.panTo([currentEstimate.lat, currentEstimate.lon], {
      animate: true,
      duration: 0.72,
      noMoveStart: true,
    });
  }, [currentEstimate?.id, followMode, recenterNonce, map]);

  // Fit map bounds to entire flight path + uncertainty circle on demand
  useEffect(() => {
    if (fitToFlightNonce === 0) return;
    const bounds = computeFlightBounds(
      flightHistory,
      currentEstimate ? { lat: currentEstimate.lat, lon: currentEstimate.lon } : null,
      currentEstimate?.uncertaintyM ?? 0,
      startPoint,
    );
    if (bounds) {
      map.fitBounds(bounds, {
        padding: [48, 48],
        maxZoom: 18,
        animate: true,
      });
    }
  }, [fitToFlightNonce]);

  // Jump directly to a pasted Google Earth location URL
  useEffect(() => {
    if (!mapJumpTarget) return;
    map.setView(
      [mapJumpTarget.lat, mapJumpTarget.lon],
      mapJumpTarget.zoom ?? Math.max(map.getZoom(), 17),
      { animate: true },
    );
  }, [mapJumpTarget?.nonce, map]);

  useMapEvents({
    dragstart() {
      onUserDragStart();
    },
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

/**
 * Smoothly interpolates the drone marker, uncertainty circle, and heading arrow
 * over ~800 ms via requestAnimationFrame directly on Leaflet layers (no 60 Hz React re-renders).
 */
function AnimatedDroneOverlay({
  estimate,
  showFusedMarker,
  showUncertaintyCircle,
  showHeadingArrow,
  isStale,
  highContrast,
  droppedPinMode,
  useConfidenceColors,
}: {
  estimate: LocalizerEstimate;
  showFusedMarker: boolean;
  showUncertaintyCircle: boolean;
  showHeadingArrow: boolean;
  isStale: boolean;
  highContrast: boolean;
  droppedPinMode: boolean;
  useConfidenceColors: boolean;
}) {
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const shaftRef = useRef<L.Polyline | null>(null);
  const headRef = useRef<L.Polyline | null>(null);

  const animatedStateRef = useRef({
    lat: estimate.lat,
    lon: estimate.lon,
    headingDeg: estimate.headingDeg,
    uncertaintyM: estimate.uncertaintyM,
  });

  // Initial stable icon so React doesn't recreate DOM nodes on every estimate tick
  const initialIcon = useMemo(
    () =>
      droppedPinMode
        ? createDroppedPinIcon(
            animatedStateRef.current.lat,
            animatedStateRef.current.lon,
            estimate.confidence,
            isStale,
          )
        : createDroneDivIcon(
            animatedStateRef.current.headingDeg,
            animatedStateRef.current.lat,
            animatedStateRef.current.lon,
            isStale,
            highContrast,
          ),
    // Recreate icon cleanly when pin mode, confidence band, stale opacity, or basemap contrast changes
    [
      droppedPinMode,
      isStale,
      highContrast,
      droppedPinMode ? (estimate.confidence > 0.7 ? 'hi' : estimate.confidence >= 0.4 ? 'md' : 'lo') : 'drone',
    ],
  );

  // Sync icon opacity & rotation immediately if stale toggles
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    const el = marker.getElement();
    if (!el) return;
    const rotator = el.querySelector('[data-drone-rotator="true"]') as HTMLElement | null;
    if (rotator) {
      rotator.style.transform = `rotate(${animatedStateRef.current.headingDeg.toFixed(1)}deg)`;
    }
    const label = el.querySelector('[data-drone-label="true"]') as HTMLElement | null;
    if (label) {
      if (droppedPinMode) {
        const dms = formatLatLonDMS(animatedStateRef.current.lat, animatedStateRef.current.lon);
        label.innerHTML = `<div>${animatedStateRef.current.lat.toFixed(6)}, ${animatedStateRef.current.lon.toFixed(6)}</div><div style="font-size:10px;opacity:0.9;">${dms}</div>`;
      } else {
        label.textContent = `${animatedStateRef.current.lat.toFixed(5)}, ${animatedStateRef.current.lon.toFixed(5)}`;
      }
    }
  }, [isStale, showFusedMarker, droppedPinMode]);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const from = { ...animatedStateRef.current };
    const to = {
      lat: estimate.lat,
      lon: estimate.lon,
      headingDeg: estimate.headingDeg,
      uncertaintyM: estimate.uncertaintyM,
    };

    const applyFrame = (lat: number, lon: number, headingDeg: number, uncertaintyM: number) => {
      animatedStateRef.current = { lat, lon, headingDeg, uncertaintyM };

      if (markerRef.current) {
        markerRef.current.setLatLng([lat, lon]);
        const el = markerRef.current.getElement();
        if (el) {
          const rotator = el.querySelector('[data-drone-rotator="true"]') as HTMLElement | null;
          if (rotator) {
            rotator.style.transform = `rotate(${headingDeg.toFixed(1)}deg)`;
          }
          const label = el.querySelector('[data-drone-label="true"]') as HTMLElement | null;
          if (label) {
            if (droppedPinMode) {
              const dms = formatLatLonDMS(lat, lon);
              label.innerHTML = `<div>${lat.toFixed(6)}, ${lon.toFixed(6)}</div><div style="font-size:10px;opacity:0.9;">${dms}</div>`;
            } else {
              label.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
            }
          }
        }
      }

      if (circleRef.current) {
        circleRef.current.setLatLng([lat, lon]);
        circleRef.current.setRadius(uncertaintyM);
      }

      if (shaftRef.current && headRef.current) {
        const arrow = buildHeadingArrowCoords(lat, lon, headingDeg, Math.max(26, Math.min(48, uncertaintyM * 1.4 + 20)));
        shaftRef.current.setLatLngs(arrow.shaft);
        headRef.current.setLatLngs(arrow.head);
      }
    };

    if (prefersReducedMotion) {
      applyFrame(to.lat, to.lon, to.headingDeg, to.uncertaintyM);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const step = (now: number) => {
      const rawT = (now - startTime) / DRONE_ANIMATION_MS;
      const eased = easeOutCubic(rawT);
      const pos = interpolateLatLon({ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }, eased);
      const heading = interpolateAngleDeg(from.headingDeg, to.headingDeg, eased);
      const radius = from.uncertaintyM + (to.uncertaintyM - from.uncertaintyM) * eased;

      applyFrame(pos.lat, pos.lon, heading, radius);

      if (rawT < 1) {
        rafId = requestAnimationFrame(step);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [estimate.id, estimate.lat, estimate.lon, estimate.headingDeg, estimate.uncertaintyM, droppedPinMode]);

  const uncertaintyStyle = useConfidenceColors
    ? getConfidenceUncertaintyStyle(estimate.confidence, estimate.source === 'predicted')
    : getUncertaintyStyle(estimate.source);
  const initialArrow = buildHeadingArrowCoords(
    animatedStateRef.current.lat,
    animatedStateRef.current.lon,
    animatedStateRef.current.headingDeg,
    Math.max(26, Math.min(48, animatedStateRef.current.uncertaintyM * 1.4 + 20)),
  );

  return (
    <>
      {showUncertaintyCircle && (
        <Circle
          ref={circleRef}
          center={[animatedStateRef.current.lat, animatedStateRef.current.lon]}
          radius={animatedStateRef.current.uncertaintyM}
          pathOptions={{
            color: uncertaintyStyle.color,
            fillColor: uncertaintyStyle.fillColor,
            fillOpacity: uncertaintyStyle.fillOpacity,
            weight: uncertaintyStyle.weight,
            dashArray: uncertaintyStyle.dashArray,
          }}
        >
          <Tooltip sticky>
            <div className="font-mono text-xs tabular-nums">
              {uncertaintyStyle.label} · ±{estimate.uncertaintyM.toFixed(1)} m
            </div>
          </Tooltip>
        </Circle>
      )}

      {showHeadingArrow && (
        <>
          <Polyline
            ref={shaftRef}
            positions={initialArrow.shaft}
            pathOptions={{
              color: highContrast ? '#38BDF8' : '#0F172A',
              weight: 2.5,
              opacity: isStale ? 0.45 : 0.95,
            }}
          />
          <Polyline
            ref={headRef}
            positions={initialArrow.head}
            pathOptions={{
              color: highContrast ? '#38BDF8' : '#0F172A',
              weight: 2.5,
              opacity: isStale ? 0.45 : 0.95,
            }}
          />
        </>
      )}

      {showFusedMarker && (
        <Marker
          ref={markerRef}
          position={[animatedStateRef.current.lat, animatedStateRef.current.lon]}
          icon={initialIcon}
          zIndexOffset={600}
        >
          <Popup>
            <div className="w-60 p-3 text-xs text-slate-800">
              <div className="mb-1.5 pr-5 font-semibold text-slate-900">
                {droppedPinMode ? 'Estimated Drone Pin' : 'Fused Drone Estimate'}
              </div>
              <div className="mb-2 rounded border border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-900 tabular-nums">
                <div>
                  {formatCoord(estimate.lat, 6)}, {formatCoord(estimate.lon, 6)}
                </div>
                <div className="text-[10px] text-slate-600">
                  {formatLatLonDMS(estimate.lat, estimate.lon)}
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                <dt className="text-slate-500">Confidence</dt>
                <dd className="text-right font-semibold text-slate-900">
                  {(estimate.confidence * 100).toFixed(0)}%
                </dd>
                <dt className="text-slate-500">Uncertainty</dt>
                <dd className="text-right text-slate-900">±{estimate.uncertaintyM.toFixed(1)} m</dd>
                <dt className="text-slate-500">Heading</dt>
                <dd className="text-right text-slate-900">{estimate.headingDeg.toFixed(1)}°</dd>
                <dt className="text-slate-500">Source</dt>
                <dd className="text-right font-sans font-medium text-slate-900">{estimate.source}</dd>
              </dl>
            </div>
          </Popup>
        </Marker>
      )}
    </>
  );
}

function StreetViewPopupThumb({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="flex h-28 w-full flex-col items-center justify-center rounded border border-slate-200 bg-slate-100 text-xs text-slate-500">
        <span>Street View capture unavailable</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-28 w-full rounded border border-slate-200 object-cover"
    />
  );
}

export interface MapViewProps {
  currentEstimate: LocalizerEstimate | null;
  flightHistory: FlightHistoryPoint[];
  baseLayer: BaseLayerId;
  onSelectBaseLayer: (layer: BaseLayerId) => void;
  layers: MapLayerVisibility;
  onToggleLayer: (key: keyof MapLayerVisibility) => void;
  onSetAllLayers: (enabled: boolean) => void;
  followMode: boolean;
  onDisableFollow: () => void;
  onRecenter: () => void;
  recenterNonce: number;
  fitToFlightNonce: number;
  onFitToFlight: () => void;
  mapJumpTarget: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  onJumpToEarthLocation: (lat: number, lon: number, zoom?: number) => void;
  startPoint: LatLon | null;
  onSetStartPoint: (point: LatLon) => void;
  isSettingStartPoint: boolean;
  onToggleSetStartPoint: (active: boolean) => void;
  clearConfirmOpen: boolean;
  onOpenClearConfirm: () => void;
  onCancelClearConfirm: () => void;
  onConfirmClearPath: () => void;
  legendOpen: boolean;
  onToggleLegend: (open: boolean) => void;
  layersPanelOpen: boolean;
  onToggleLayersPanel: (open: boolean) => void;
  cursorCoords: LatLon | null;
  onCursorMove: (coords: LatLon | null) => void;
  isStale: boolean;
  staleAgeSec: number;
  bridgeStatus: BridgeConnectionStatus;
  onReconnectBridge: () => void;
  tileError: TileLoadErrorState | null;
  onTileError: (layer: BaseLayerId) => void;
  onDismissTileError: () => void;
  tileRetryNonce: number;
  onRetryTileLayer: () => void;
  tileSettings: TileProviderSettings;
  onUpdateTileSettings: (patch: Partial<TileProviderSettings>) => void;
  droppedPinMode?: boolean;
  useConfidenceColors?: boolean;
  referencePins?: ReferencePin[];
  activeReferenceTarget?: 'downward' | 'forward';
}

export function MapView({
  currentEstimate,
  flightHistory,
  baseLayer,
  onSelectBaseLayer,
  layers,
  onToggleLayer,
  onSetAllLayers,
  followMode,
  onDisableFollow,
  onRecenter,
  recenterNonce,
  fitToFlightNonce,
  onFitToFlight,
  mapJumpTarget,
  onJumpToEarthLocation,
  startPoint,
  onSetStartPoint,
  isSettingStartPoint,
  onToggleSetStartPoint,
  clearConfirmOpen,
  onOpenClearConfirm,
  onCancelClearConfirm,
  onConfirmClearPath,
  legendOpen,
  onToggleLegend,
  layersPanelOpen,
  onToggleLayersPanel,
  cursorCoords,
  onCursorMove,
  isStale,
  staleAgeSec,
  bridgeStatus,
  onReconnectBridge,
  tileError,
  onTileError,
  onDismissTileError,
  tileRetryNonce,
  onRetryTileLayer,
  tileSettings,
  onUpdateTileSettings,
  droppedPinMode = false,
  useConfidenceColors = false,
  referencePins = [],
  activeReferenceTarget = 'downward',
}: MapViewProps) {
  const [earthUrlOpen, setEarthUrlOpen] = useState(false);
  const [earthUrlDraft, setEarthUrlDraft] = useState(
    tileSettings.useCustomSatellite ? tileSettings.customSatelliteUrl : '',
  );
  const [earthUrlMessage, setEarthUrlMessage] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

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
        text: 'Custom Earth XYZ tile URL applied to map and 7×7 matcher.',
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
  const startPointIcon = useMemo(() => createStartPointIcon(), []);
  const downwardRefIcon = useMemo(() => createReferencePinIcon('downward'), []);
  const forwardRefIcon = useMemo(() => createReferencePinIcon('forward'), []);

  // Faded flight path segments (capped at 500 points in useMapState)
  const fadedSegments = useMemo(
    () => buildFadedPathSegments(flightHistory, 10),
    [flightHistory],
  );

  // GPS track coordinates and simultaneous error lines (hidden cleanly if no valid GPS fix)
  const hasActiveGpsFix = Boolean(currentEstimate?.gpsFix?.valid);

  const gpsTrackCoords = useMemo<[number, number][]>(() => {
    if (!hasActiveGpsFix) return [];
    const pts: [number, number][] = [];
    for (const pt of flightHistory) {
      if (pt.gpsLat !== null && pt.gpsLon !== null) {
        pts.push([pt.gpsLat, pt.gpsLon]);
      }
    }
    return pts;
  }, [flightHistory, hasActiveGpsFix]);

  const errorPairs = useMemo(() => {
    if (!hasActiveGpsFix) return [];
    const validPts = flightHistory.filter(
      (pt) => pt.gpsLat !== null && pt.gpsLon !== null && pt.errorMeters !== null,
    );
    if (validPts.length === 0) return [];
    // Include every 6th historical pair plus the latest point so error lines stay readable
    return validPts.filter(
      (_pt, idx) => idx === validPts.length - 1 || idx % 6 === 0,
    );
  }, [flightHistory, hasActiveGpsFix]);

  // Search area center (uses estimate searchCenter if active, otherwise startPoint)
  const searchCenter = currentEstimate?.searchCenter ?? startPoint;
  const searchGridBounds = useMemo(() => {
    if (!searchCenter) return null;
    return computeSearchGridBounds(
      searchCenter.lat,
      searchCenter.lon,
      tileSettings.searchTileZoom,
      7,
    );
  }, [searchCenter?.lat, searchCenter?.lon, tileSettings.searchTileZoom]);

  const initialCenter: [number, number] = [
    currentEstimate?.lat ?? startPoint?.lat ?? DEMO_START_POINT.lat,
    currentEstimate?.lon ?? startPoint?.lon ?? DEMO_START_POINT.lon,
  ];

  const isEarthNight = baseLayer === 'earth_night';
  const highContrastOverlays = true;

  return (
    <div
      data-testid="skymatch-map-wrapper"
      data-follow-mode={String(followMode)}
      data-base-layer={baseLayer}
      data-is-stale={String(isStale)}
      className={`relative flex min-h-[420px] w-full flex-1 flex-col overflow-hidden bg-slate-900 ${
        isEarthNight ? 'skymatch-earth-night' : ''
      }`}
    >
      {/* Bridge connection dropped non-blocking top banner */}
      {bridgeStatus === 'disconnected' && (
        <div
          role="status"
          aria-live="polite"
          className="absolute top-14 left-1/2 z-[1050] flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-amber-300 bg-amber-50/98 px-3.5 py-2 text-xs text-amber-950 shadow-md"
        >
          <WifiOff className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
          <span className="font-medium">
            Bridge connection dropped. Showing last known flight path.
          </span>
          <button
            type="button"
            onClick={onReconnectBridge}
            className="flex shrink-0 items-center gap-1 rounded bg-amber-900 px-2.5 py-1 text-[11px] font-medium text-white whitespace-nowrap transition-colors hover:bg-amber-800 focus-visible:outline-2 focus-visible:outline-amber-900"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            Reconnect
          </button>
        </div>
      )}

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
          {/* Follow / Re-center Control */}
          {followMode ? (
            <button
              type="button"
              onClick={onDisableFollow}
              title="Follow mode is active — click or drag map to pan freely"
              className="flex items-center gap-1.5 rounded-md bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-800 whitespace-nowrap transition-colors hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Compass className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
              Following
            </button>
          ) : (
            <button
              type="button"
              onClick={onRecenter}
              className="flex items-center gap-1.5 rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-sky-700 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
              Re-center
            </button>
          )}

          {/* Set Start Point */}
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
            {isSettingStartPoint ? 'Click map...' : 'Set start point'}
          </button>

          {/* Fit to Flight */}
          <button
            type="button"
            onClick={onFitToFlight}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            Fit to flight
          </button>

          {/* Clear Path */}
          <button
            type="button"
            onClick={onOpenClearConfirm}
            disabled={flightHistory.length === 0 && currentEstimate === null}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear path
          </button>

          <span className="mx-0.5 h-4 w-px bg-slate-200" aria-hidden="true" />

          {/* Legend Toggle */}
          <button
            type="button"
            aria-expanded={legendOpen}
            onClick={() => onToggleLegend(!legendOpen)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
              legendOpen
                ? 'bg-slate-900 text-white'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Legend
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
        </div>

        {/* Right Side: Stale Badge + Layers Panel Button */}
        <div className="pointer-events-auto flex items-center gap-2">
          {isStale && (
            <div
              role="status"
              data-testid="stale-estimate-badge"
              className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50/96 px-2.5 py-1.5 text-xs font-medium text-amber-900 shadow-sm"
            >
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
              <span className="whitespace-nowrap">
                Stale · <span className="font-mono tabular-nums">{staleAgeSec}s</span>
              </span>
            </div>
          )}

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
        layers={layers}
        onToggleLayer={onToggleLayer}
        onSetAllLayers={onSetAllLayers}
        hasGpsFix={hasActiveGpsFix}
        satelliteCandidateCount={currentEstimate?.satelliteCandidates.length ?? 0}
        streetViewCandidateCount={currentEstimate?.streetViewCandidates.length ?? 0}
        usingCustomSatellite={tileSettings.useCustomSatellite}
      />

      {/* Earth URL Popover (Paste Google Earth link or custom free XYZ tile URL) */}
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

      {/* Active Set Start Point Banner Hint */}
      {isSettingStartPoint && (
        <div className="pointer-events-none absolute top-16 left-3 z-[990] rounded-md border border-slate-800 bg-slate-900/92 px-3 py-1.5 text-xs font-medium text-white shadow-sm">
          Click anywhere on the map to set the initial search center
        </div>
      )}

      {/* Missing Estimate Waiting Hint */}
      {currentEstimate === null && (
        <div
          role="status"
          data-testid="waiting-estimate-hint"
          className="pointer-events-auto absolute top-1/2 left-1/2 z-[980] w-80 max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-slate-200 bg-white/96 p-4 text-center shadow-lg backdrop-blur-xs"
        >
          <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700">
            <MapPin className="h-4 w-4" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-slate-900">
            Waiting for first estimate. Set a start point or check camera feeds.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {startPoint
              ? `Search center locked at ${formatCoord(startPoint.lat, 5)}, ${formatCoord(startPoint.lon, 5)}`
              : 'Click "Set start point" above to initialize the search window.'}
          </p>
        </div>
      )}

      {/* Collapsible Map Legend */}
      {legendOpen && (
        <aside
          aria-label="Map legend"
          className="absolute bottom-14 left-3 z-[995] w-72 max-w-[calc(100%-1.5rem)] rounded-lg border border-slate-200 bg-white/96 p-3.5 text-xs text-slate-800 shadow-lg backdrop-blur-xs"
        >
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-100 pb-2">
            <span className="font-semibold text-slate-900">Map Legend</span>
            <button
              type="button"
              onClick={() => onToggleLegend(false)}
              aria-label="Close legend"
              className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                Pins & candidate tiles
              </div>
              <ul className="space-y-1">
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-white bg-[#16A34A] ring-1 ring-slate-300" />
                  <span>Estimated position pin (DD + DMS)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-white bg-[#E11D48] ring-1 ring-slate-300" />
                  <span>Downward aerial reference pin</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-white bg-[#4F46E5] ring-1 ring-slate-300" />
                  <span>Forward camera reference pin</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-4 rounded-xs border-2 border-[#10B981] bg-[#10B981]/15" />
                  <span>Top-5 matched satellite tile outlines</span>
                </li>
              </ul>
            </div>

            <div className="border-t border-slate-100 pt-2">
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                Uncertainty region by confidence
              </div>
              <ul className="space-y-1">
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-[#16A34A] bg-[#16A34A]/20" />
                  <span>High confidence (&gt; 0.70)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-[#D97706] bg-[#D97706]/20" />
                  <span>Medium confidence (0.40–0.70)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-[#DC2626] bg-[#DC2626]/20" />
                  <span>Low confidence (&lt; 0.40)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full border-2 border-dashed border-[#64748B] bg-[#64748B]/15" />
                  <span>Predicted (dead reckoning / jump gate)</span>
                </li>
              </ul>
            </div>

            <div className="border-t border-slate-100 pt-2">
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                Tracks & error comparison
              </div>
              <ul className="space-y-1">
                <li className="flex items-center gap-2">
                  <span className="h-0.5 w-5 rounded bg-[#0284C7]" />
                  <span>Vision flight path (fades by age)</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="w-5 border-t-2 border-dashed border-[#D97706]" />
                  <span>Raw ESP32 GPS track</span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="w-5 border-t-2 border-dotted border-[#DC2626]" />
                  <span>Estimate-to-reference / GPS error (m)</span>
                </li>
              </ul>
            </div>

            <div className="border-t border-slate-100 pt-2">
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                Candidate similarity gradient
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] text-slate-500">Low</span>
                <div className="h-2 flex-1 rounded bg-gradient-to-r from-[#EF4444] via-[#F59E0B] to-[#10B981]" />
                <span className="font-mono text-[10px] text-slate-500">High</span>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* Clear Path Confirmation Dialog */}
      {clearConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-path-title"
          className="absolute inset-0 z-[1100] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-[1px]"
        >
          <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
            <h3 id="clear-path-title" className="text-sm font-semibold text-slate-900">
              Clear flight path and history?
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              This removes the recorded vision polyline, GPS comparison track, and current estimate
              from the map. Your start point stays intact.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCancelClearConfirm}
                className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmClearPath}
                className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-red-600"
              >
                Clear path
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cursor Lat/Lon Readout Bar at Bottom Center */}
      <div
        aria-live="off"
        data-testid="cursor-coords-readout"
        className="pointer-events-none absolute bottom-2 left-1/2 z-[950] -translate-x-1/2 rounded border border-slate-700/80 bg-slate-900/90 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-100 tabular-nums shadow-xs"
      >
        {cursorCoords
          ? `${formatCoord(cursorCoords.lat, 6)}, ${formatCoord(cursorCoords.lon, 6)}`
          : 'Move cursor for coordinates'}
      </div>

      {/* Main Free Earth Map Instance */}
      <MapContainer
        center={initialCenter}
        zoom={17}
        minZoom={3}
        maxZoom={20}
        zoomControl={false}
        attributionControl={true}
        className="h-full min-h-[420px] w-full flex-1"
      >
        <ZoomControl position="bottomright" />

        <TileLayer
          key={`earth-base-${baseLayer}-${tileRetryNonce}-${tileSettings.useCustomSatellite ? tileSettings.customSatelliteUrl : 'esri'}`}
          url={basemap.url}
          attribution={basemap.attribution}
          maxNativeZoom={basemap.maxNativeZoom}
          maxZoom={basemap.maxZoom}
          eventHandlers={{
            tileerror: () => {
              onTileError(baseLayer);
            },
          }}
        />

        {basemap.showHybridLabels && (
          <>
            <TileLayer
              key={`earth-roads-${tileRetryNonce}`}
              url={FREE_EARTH_ROADS_OVERLAY_URL}
              attribution=""
              maxNativeZoom={18}
              maxZoom={20}
              opacity={0.78}
            />
            <TileLayer
              key={`earth-labels-${tileRetryNonce}`}
              url={FREE_EARTH_LABELS_OVERLAY_URL}
              attribution=""
              maxNativeZoom={18}
              maxZoom={20}
              opacity={0.92}
            />
          </>
        )}

        <MapController
          currentEstimate={currentEstimate}
          flightHistory={flightHistory}
          followMode={followMode}
          recenterNonce={recenterNonce}
          fitToFlightNonce={fitToFlightNonce}
          mapJumpTarget={mapJumpTarget}
          startPoint={startPoint}
          isSettingStartPoint={isSettingStartPoint}
          onUserDragStart={onDisableFollow}
          onCursorMove={onCursorMove}
          onPickStartPoint={onSetStartPoint}
        />

        {/* Layer 8: Search area (7x7 tile grid or configured radius) */}
        {layers.searchArea && searchCenter && (
          tileSettings.searchAreaMode === 'grid7x7' && searchGridBounds ? (
            <Rectangle
              bounds={searchGridBounds}
              interactive={false}
              pathOptions={{
                color: highContrastOverlays ? '#38BDF8' : '#0284C7',
                weight: 1.5,
                dashArray: '5 5',
                fillColor: '#0EA5E9',
                fillOpacity: 0.06,
              }}
            />
          ) : (
            <Circle
              center={[searchCenter.lat, searchCenter.lon]}
              radius={tileSettings.searchRadiusM}
              interactive={false}
              pathOptions={{
                color: highContrastOverlays ? '#38BDF8' : '#0284C7',
                weight: 1.5,
                dashArray: '5 5',
                fillColor: '#0EA5E9',
                fillOpacity: 0.06,
              }}
            />
          )
        )}

        {/* Distinct Start Point Marker */}
        {startPoint && (
          <Marker position={[startPoint.lat, startPoint.lon]} icon={startPointIcon}>
            <Popup>
              <div className="p-3 text-xs text-slate-800">
                <div className="font-semibold text-slate-900">Initial Start Point</div>
                <div className="mt-1 font-mono text-[11px] text-slate-600 tabular-nums">
                  {formatCoord(startPoint.lat, 6)}, {formatCoord(startPoint.lon, 6)}
                </div>
              </div>
            </Popup>
          </Marker>
        )}

        {/* Layer 3: Flight path (up to 500 points, opacity faded by age) */}
        {layers.flightPath &&
          fadedSegments.map((seg) => (
            <Polyline
              key={seg.id}
              positions={seg.positions}
              pathOptions={{
                color: '#38BDF8',
                weight: 3.2,
                opacity: seg.opacity,
                lineCap: 'round',
                lineJoin: 'round',
              }}
            />
          ))}

        {/* Layer 4: Raw ESP32 GPS track (dashed contrasting polyline) */}
        {layers.gpsTrack && gpsTrackCoords.length >= 2 && (
          <Polyline
            positions={gpsTrackCoords}
            pathOptions={{
              color: '#D97706',
              weight: 2.5,
              dashArray: '6 6',
              opacity: 0.9,
            }}
          />
        )}

        {/* Layer 5: Simultaneous vision-to-GPS error lines with meter labels */}
        {layers.errorLines &&
          errorPairs.map((pt, index) => {
            if (pt.gpsLat === null || pt.gpsLon === null || pt.errorMeters === null) {
              return null;
            }
            const midLat = (pt.lat + pt.gpsLat) / 2;
            const midLon = (pt.lon + pt.gpsLon) / 2;
            const isLatest = index === errorPairs.length - 1;
            return (
              <Fragment key={`err-${pt.id}`}>
                <Polyline
                  positions={[
                    [pt.lat, pt.lon],
                    [pt.gpsLat, pt.gpsLon],
                  ]}
                  pathOptions={{
                    color: '#DC2626',
                    weight: isLatest ? 2.2 : 1.5,
                    dashArray: '3 3',
                    opacity: isLatest ? 0.95 : 0.65,
                  }}
                />
                {isLatest && (
                  <Marker
                    position={[midLat, midLon]}
                    icon={createErrorBadgeIcon(pt.errorMeters)}
                    interactive={false}
                    zIndexOffset={550}
                  />
                )}
              </Fragment>
            );
          })}

        {/* Layer 6: Satellite downward tile candidates (outlined top-5 tiles when bounds available + center markers) */}
        {layers.satelliteCandidates &&
          currentEstimate?.satelliteCandidates.map((cand, idx) => {
            const fillColor = scoreToColor(cand.score);
            const tilePopup = (
              <Popup>
                <div className="w-52 p-3 text-xs text-slate-800">
                  <div className="mb-1.5 pr-5 font-semibold text-slate-900">
                    Satellite Tile Candidate #{idx + 1}
                  </div>
                  {cand.tileUrl && (
                    <div className="mb-2">
                      <StreetViewPopupThumb
                        src={cand.tileUrl}
                        alt={`Earth View tile ${cand.tileZ}/${cand.tileX}/${cand.tileY}`}
                      />
                    </div>
                  )}
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                    <dt className="text-slate-500">Tile (z/x/y)</dt>
                    <dd className="text-right text-slate-900">
                      {cand.tileZ}/{cand.tileX}/{cand.tileY}
                    </dd>
                    <dt className="text-slate-500">Similarity</dt>
                    <dd className="text-right font-semibold text-slate-900">
                      {(cand.score * 100).toFixed(1)}%
                    </dd>
                    {typeof cand.weight === 'number' && (
                      <>
                        <dt className="text-slate-500">Softmax wt</dt>
                        <dd className="text-right text-slate-900">
                          {(cand.weight * 100).toFixed(1)}%
                        </dd>
                      </>
                    )}
                    <dt className="text-slate-500">Lat</dt>
                    <dd className="text-right text-slate-900">{formatCoord(cand.lat, 6)}</dd>
                    <dt className="text-slate-500">Lon</dt>
                    <dd className="text-right text-slate-900">{formatCoord(cand.lon, 6)}</dd>
                  </dl>
                </div>
              </Popup>
            );

            if (cand.bounds && idx < 5) {
              return (
                <Fragment key={cand.id}>
                  <Rectangle
                    bounds={cand.bounds}
                    pathOptions={{
                      color: fillColor,
                      weight: idx === 0 ? 2.5 : 1.8,
                      fillColor,
                      fillOpacity: idx === 0 ? 0.16 : 0.09,
                    }}
                  >
                    {tilePopup}
                  </Rectangle>
                  <Marker
                    position={[cand.lat, cand.lon]}
                    icon={createTileScoreLabelIcon(cand.score, idx + 1)}
                    interactive={false}
                    zIndexOffset={320}
                  />
                </Fragment>
              );
            }

            return (
              <CircleMarker
                key={cand.id}
                center={[cand.lat, cand.lon]}
                radius={6}
                pathOptions={{
                  color: '#FFFFFF',
                  weight: 1.5,
                  fillColor,
                  fillOpacity: 0.92,
                }}
              >
                {tilePopup}
              </CircleMarker>
            );
          })}

        {/* Layer 7: Street View candidates (camera icon + heading FOV wedge + thumbnail popup) */}
        {layers.streetViewCandidates &&
          currentEstimate?.streetViewCandidates.map((sv) => {
            const wedgeColor = scoreToColor(sv.score);
            const wedgeCoords = buildFovWedgePolygon(
              sv.lat,
              sv.lon,
              sv.headingDeg,
              sv.fovDeg ?? 54,
              24,
            );
            return (
              <Fragment key={sv.id}>
                <Polygon
                  positions={wedgeCoords}
                  pathOptions={{
                    color: wedgeColor,
                    weight: 1,
                    fillColor: wedgeColor,
                    fillOpacity: 0.22,
                  }}
                />
                <Marker
                  position={[sv.lat, sv.lon]}
                  icon={createCameraDivIcon(sv.score)}
                  zIndexOffset={400}
                >
                  <Popup>
                    <div className="w-56 p-3 text-xs text-slate-800">
                      <div className="mb-1.5 flex items-center justify-between gap-2 pr-5">
                        <span className="font-semibold text-slate-900">Street View Match</span>
                        <span className="font-mono text-[11px] font-semibold text-emerald-700 tabular-nums">
                          {(sv.score * 100).toFixed(1)}%
                        </span>
                      </div>
                      <StreetViewPopupThumb src={sv.thumbnailUrl} alt={sv.captureLabel} />
                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600">
                        <span className="truncate">{sv.captureLabel}</span>
                        <span className="font-mono tabular-nums">{sv.headingDeg.toFixed(0)}°</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums">
                        {formatCoord(sv.lat, 5)}, {formatCoord(sv.lon, 5)}
                      </div>
                    </div>
                  </Popup>
                </Marker>
              </Fragment>
            );
          })}

        {/* Test Mode Reference Pins + Estimate-to-Reference Distance Line */}
        {referencePins.map((refPin) => (
          <Marker
            key={refPin.id}
            position={[refPin.lat, refPin.lon]}
            icon={refPin.kind === 'downward' ? downwardRefIcon : forwardRefIcon}
            zIndexOffset={520}
          >
            <Popup>
              <div className="w-60 p-3 text-xs text-slate-800">
                <div className="mb-1 pr-5 font-semibold text-slate-900">{refPin.label}</div>
                <div className="mb-1.5 rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-900 tabular-nums">
                  <div>
                    {formatCoord(refPin.lat, 8)}, {formatCoord(refPin.lon, 8)}
                  </div>
                  <div className="text-[10px] text-slate-600">
                    {formatLatLonDMS(refPin.lat, refPin.lon)}
                  </div>
                </div>
                {refPin.description && (
                  <p className="text-[11px] leading-snug text-slate-600">{refPin.description}</p>
                )}
              </div>
            </Popup>
          </Marker>
        ))}

        {currentEstimate &&
          referencePins.length > 0 &&
          (() => {
            const targetRef =
              referencePins.find((p) => p.kind === activeReferenceTarget) ?? referencePins[0];
            const distM = haversineMeters(
              currentEstimate.lat,
              currentEstimate.lon,
              targetRef.lat,
              targetRef.lon,
            );
            const passed = distM <= 50;
            const midLat = (currentEstimate.lat + targetRef.lat) / 2;
            const midLon = (currentEstimate.lon + targetRef.lon) / 2;
            return (
              <Fragment>
                <Polyline
                  positions={[
                    [currentEstimate.lat, currentEstimate.lon],
                    [targetRef.lat, targetRef.lon],
                  ]}
                  pathOptions={{
                    color: passed ? '#16A34A' : '#DC2626',
                    weight: 2.5,
                    dashArray: '5 5',
                    opacity: 0.95,
                  }}
                />
                <Marker
                  position={[midLat, midLon]}
                  icon={createRefErrorBadgeIcon(distM, passed)}
                  interactive={false}
                  zIndexOffset={580}
                />
              </Fragment>
            );
          })()}

        {/* Layers 1, 2, 9: Animated Fused Estimate Pin/Marker, Uncertainty Circle & Heading Arrow */}
        {currentEstimate && (
          <AnimatedDroneOverlay
            estimate={currentEstimate}
            showFusedMarker={layers.fusedMarker}
            showUncertaintyCircle={layers.uncertaintyCircle}
            showHeadingArrow={!droppedPinMode && layers.headingArrow}
            isStale={isStale}
            highContrast={highContrastOverlays}
            droppedPinMode={droppedPinMode}
            useConfidenceColors={useConfidenceColors}
          />
        )}
      </MapContainer>
    </div>
  );
}
