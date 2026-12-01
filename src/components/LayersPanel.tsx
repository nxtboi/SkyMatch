import { Layers, Map as MapIcon, X } from 'lucide-react';
import type { BaseLayerId } from '../types/skymatch';

interface LayersPanelProps {
  open: boolean;
  onClose: () => void;
  baseLayer: BaseLayerId;
  onSelectBaseLayer: (layer: BaseLayerId) => void;
  usingCustomSatellite: boolean;
}

export function LayersPanel({
  open,
  onClose,
  baseLayer,
  onSelectBaseLayer,
  usingCustomSatellite,
}: LayersPanelProps) {
  if (!open) return null;

  return (
    <section
      aria-label="Map layers panel"
      className="absolute top-14 right-3 z-[1000] flex w-76 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white/98 text-slate-900 shadow-lg backdrop-blur-xs"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-slate-600" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">Map Style</h2>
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

      <div className="p-3.5">
        <div className="mb-2 flex items-center justify-between gap-1.5 text-xs font-medium text-slate-600">
          <span className="flex items-center gap-1.5">
            <MapIcon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            <span>Earth imagery style</span>
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            {usingCustomSatellite ? 'Custom URL' : 'Free Access'}
          </span>
        </div>
        <div
          className="grid grid-cols-3 gap-1 rounded-md bg-slate-100 p-1"
          role="radiogroup"
          aria-label="Earth map style"
        >
          {(
            [
              { id: 'earth_hybrid', label: 'Earth Hybrid' },
              {
                id: 'earth_satellite',
                label: usingCustomSatellite ? 'Custom Sat' : 'Earth Clean',
              },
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
    </section>
  );
}
