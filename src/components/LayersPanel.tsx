import { Eye, EyeOff, Layers, Map as MapIcon, X } from 'lucide-react';
import type { BaseLayerId, MapLayerVisibility } from '../types/skymatch';

interface LayersPanelProps {
  open: boolean;
  onClose: () => void;
  baseLayer: BaseLayerId;
  onSelectBaseLayer: (layer: BaseLayerId) => void;
  layers: MapLayerVisibility;
  onToggleLayer: (key: keyof MapLayerVisibility) => void;
  onSetAllLayers: (enabled: boolean) => void;
  hasGpsFix: boolean;
  satelliteCandidateCount: number;
  streetViewCandidateCount: number;
  usingCustomSatellite: boolean;
}

interface LayerRowSpec {
  key: keyof MapLayerVisibility;
  label: string;
  description: string;
  swatch: 'drone' | 'circle' | 'solid-line' | 'dashed-line' | 'error-line' | 'sat-dot' | 'sv-cam' | 'search-box' | 'arrow';
}

const LAYER_ROWS: LayerRowSpec[] = [
  {
    key: 'fusedMarker',
    label: 'Fused estimate marker',
    description: 'Rotated drone marker & coordinates',
    swatch: 'drone',
  },
  {
    key: 'uncertaintyCircle',
    label: 'Uncertainty circle',
    description: 'Source-colored radius in meters',
    swatch: 'circle',
  },
  {
    key: 'flightPath',
    label: 'Flight path',
    description: 'Faded vision trajectory (500 pts)',
    swatch: 'solid-line',
  },
  {
    key: 'gpsTrack',
    label: 'GPS track',
    description: 'Raw ESP32 GPS dashed polyline',
    swatch: 'dashed-line',
  },
  {
    key: 'errorLines',
    label: 'Error lines',
    description: 'Vision-to-GPS offset in meters',
    swatch: 'error-line',
  },
  {
    key: 'satelliteCandidates',
    label: 'Satellite candidates',
    description: 'Top-K downward tile match centers',
    swatch: 'sat-dot',
  },
  {
    key: 'streetViewCandidates',
    label: 'Street View candidates',
    description: 'Sampled camera points & FOV wedges',
    swatch: 'sv-cam',
  },
  {
    key: 'searchArea',
    label: 'Search area',
    description: 'Active 7x7 tile grid or search radius',
    swatch: 'search-box',
  },
  {
    key: 'headingArrow',
    label: 'Heading arrow',
    description: 'Directional vector ahead of drone',
    swatch: 'arrow',
  },
];

function SwatchGlyph({ kind }: { kind: LayerRowSpec['swatch'] }) {
  switch (kind) {
    case 'drone':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-900 text-white">
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true">
            <path d="M8 1.5L13 13.5L8 10.8L3 13.5L8 1.5Z" />
          </svg>
        </span>
      );
    case 'circle':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="h-3.5 w-3.5 rounded-full border-2 border-emerald-600 bg-emerald-500/20" />
        </span>
      );
    case 'solid-line':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="h-0.5 w-4 rounded bg-sky-600" />
        </span>
      );
    case 'dashed-line':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="w-4 border-t-2 border-dashed border-amber-600" />
        </span>
      );
    case 'error-line':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="w-4 border-t-2 border-dotted border-red-600" />
        </span>
      );
    case 'sat-dot':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center gap-0.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" />
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
        </span>
      );
    case 'sv-cam':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="h-3 w-3 rounded-sm border border-violet-600 bg-violet-500/20" />
        </span>
      );
    case 'search-box':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="h-3.5 w-3.5 rounded-xs border border-dashed border-sky-600 bg-sky-500/15" />
        </span>
      );
    case 'arrow':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-slate-800">
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M8 13V3M8 3L4.5 6.5M8 3L11.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      );
  }
}

export function LayersPanel({
  open,
  onClose,
  baseLayer,
  onSelectBaseLayer,
  layers,
  onToggleLayer,
  onSetAllLayers,
  hasGpsFix,
  satelliteCandidateCount,
  streetViewCandidateCount,
  usingCustomSatellite,
}: LayersPanelProps) {
  if (!open) return null;

  const activeCount = Object.values(layers).filter(Boolean).length;
  const allEnabled = activeCount === LAYER_ROWS.length;

  return (
    <section
      aria-label="Map layers panel"
      className="absolute top-14 right-3 z-[1000] flex max-h-[calc(100%-5.5rem)] w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white/98 text-slate-900 shadow-lg backdrop-blur-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-slate-600" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">Map Layers</h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {activeCount}/{LAYER_ROWS.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close layers panel"
          className="rounded p-1 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-sky-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="overflow-y-auto p-3.5">
        {/* Base Layer Switcher (Unified Free Earth Satellite View) */}
        <div className="mb-4">
          <div className="mb-2 flex items-center justify-between gap-1.5 text-xs font-medium text-slate-600">
            <span className="flex items-center gap-1.5">
              <MapIcon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              <span>Earth imagery style</span>
            </span>
            <span className="font-mono text-[10px] text-slate-500">
              {usingCustomSatellite ? 'Custom URL' : 'Free Access'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-md bg-slate-100 p-1" role="radiogroup" aria-label="Earth map style">
            {(
              [
                { id: 'earth_hybrid', label: 'Earth Hybrid' },
                { id: 'earth_satellite', label: usingCustomSatellite ? 'Custom Sat' : 'Earth Clean' },
                { id: 'earth_night', label: 'Earth Night' },
              ] as const
            ).map((option) => {
              const selected = baseLayer === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSelectBaseLayer(option.id)}
                  className={`rounded px-1.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
                    selected
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Overlay Layer Toggles */}
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600">Telemetry overlays</span>
          <button
            type="button"
            onClick={() => onSetAllLayers(!allEnabled)}
            className="text-xs font-medium text-sky-700 transition-colors hover:text-sky-900 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            {allEnabled ? 'Hide all' : 'Show all'}
          </button>
        </div>

        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {LAYER_ROWS.map((row) => {
            const enabled = layers[row.key];
            let suffix = '';
            if (row.key === 'satelliteCandidates') {
              suffix = ` · ${satelliteCandidateCount}`;
            } else if (row.key === 'streetViewCandidates') {
              suffix = ` · ${streetViewCandidateCount}`;
            } else if ((row.key === 'gpsTrack' || row.key === 'errorLines') && !hasGpsFix) {
              suffix = ' · No GPS fix';
            }

            return (
              <li key={row.key}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`Toggle ${row.label}`}
                  onClick={() => onToggleLayer(row.key)}
                  className="flex w-full items-center gap-2.5 py-2 text-left transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-sky-600"
                >
                  <SwatchGlyph kind={row.swatch} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-900">
                      {row.label}
                    </div>
                    <div className="truncate text-[11px] text-slate-500">
                      {row.description}
                      {suffix}
                    </div>
                  </div>
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded ${
                      enabled ? 'text-sky-700' : 'text-slate-400'
                    }`}
                  >
                    {enabled ? (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
