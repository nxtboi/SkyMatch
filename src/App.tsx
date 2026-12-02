import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ExternalLink,
  Loader2,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { MapView } from './components/MapView';
import { SidebarPanels } from './components/SidebarPanels';
import { useCnnVisualLocalizer } from './hooks/useCnnVisualLocalizer';
import { useDualCameraInput } from './hooks/useDualCameraInput';
import { useGeminiVisualMatch } from './hooks/useGeminiVisualMatch';
import { useMapState } from './hooks/useMapState';

export default function App() {
  const mapState = useMapState();
  const cameras = useDualCameraInput();
  const [activeTabletTab, setActiveTabletTab] = useState<
    'estimate' | 'cameras' | 'settings'
  >('estimate');
  const quickCnnUploadRef = useRef<HTMLInputElement | null>(null);

  const cnn = useCnnVisualLocalizer({
    feedMode: 'cnn',
    startPoint: mapState.startPoint,
    currentEstimate: mapState.currentEstimate,
    tileSettings: mapState.tileSettings,
    cameras,
    getVideoElement: cameras.getVideoElement,
    ingestEstimate: mapState.ingestEstimate,
  });

  const geminiMatch = useGeminiVisualMatch({
    startPoint: mapState.startPoint,
    tileSettings: mapState.tileSettings,
    captureQueryImages: cnn.captureQueryImagesForGemini,
    setCnnRunning: cnn.setCnnRunning,
    ingestEstimate: mapState.ingestEstimate,
    jumpToEarthLocation: mapState.jumpToEarthLocation,
  });

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 lg:h-screen lg:overflow-hidden">
      {/* Top Bar: Brand, Active Page, Primary Camera/Re-index Action */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-8 border-b border-slate-200 bg-white px-4 lg:px-5">
        <a
          href="#top"
          onClick={(e) => e.preventDefault()}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          SkyMatch
        </a>

        <div className="flex items-center shrink-0">
          {cameras.bothLive ? (
            <button
              type="button"
              onClick={cnn.reindexImagery}
              className="flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Re-index Imagery
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void cameras.enableBothCameras()}
              className="flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              Enable Cameras
            </button>
          )}
        </div>
      </header>

      {/* Required Experimental Research Disclaimer Banner */}
      <div
        role="note"
        data-testid="experimental-disclaimer-banner"
        className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-[11px] text-amber-950"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
        <span>
          Experimental research tool. Not a certified navigation system. Accuracy depends on imagery
          age, altitude, lighting, and coverage.
        </span>
      </div>

      {/* Main Dashboard Split: Map Workspace + Sidebar */}
      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left/Center Main Map Column */}
        <div className="flex min-h-[460px] flex-1 flex-col lg:min-h-0">
          {/* Live CNN Visual Matching Control Strip */}
          <div
            aria-label="CNN matcher controls"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={cnn.toggleCnnRunning}
                aria-label={cnn.cnnRunning ? 'Pause CNN matching' : 'Start CNN matching'}
                className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                {cnn.cnnRunning ? (
                  <>
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Pause CNN
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    Run CNN
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => quickCnnUploadRef.current?.click()}
                className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Upload photo
              </button>
              <input
                ref={quickCnnUploadRef}
                type="file"
                accept="image/*"
                aria-label="Upload aerial photo for Gemini & CNN Match"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    await cnn.uploadPhotoForSlot('downward', file);
                    void geminiMatch.runGeminiMatch();
                  }
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                disabled={geminiMatch.isMatching}
                onClick={() => void geminiMatch.runGeminiMatch()}
                data-testid="gemini-match-toolbar-btn"
                className="flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 font-semibold text-white whitespace-nowrap transition-colors hover:bg-rose-700 disabled:cursor-wait disabled:opacity-65 shadow-xs focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                {geminiMatch.isMatching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {geminiMatch.isMatching ? 'Matching map...' : 'Gemini Match Photo'}
              </button>

              <button
                type="button"
                onClick={cnn.runSingleMatchNow}
                className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                CNN Match
              </button>

              <label className="flex items-center gap-1.5 text-[11px] text-slate-700 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={cnn.useSampleWhenNoCamera}
                  onChange={(e) => cnn.setUseSampleWhenNoCamera(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-600"
                />
                Sample feed fallback
              </label>
            </div>

            <div className="flex items-center gap-2.5 text-[11px] text-slate-600">
              <span className="font-mono tabular-nums">
                {cnn.telemetry.indexedSatelliteCount}/{cnn.telemetry.targetSatelliteCount} Earth View tiles
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {cnn.telemetry.indexedStreetViewCount} Street View scenes
              </span>
              {cnn.telemetry.lastInferenceMs !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {cnn.telemetry.lastInferenceMs} ms
                  </span>
                </>
              )}
            </div>
          </div>

          {geminiMatch.error && (
            <div
              role="alert"
              data-testid="gemini-match-error"
              className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-900"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
                <span className="truncate">{geminiMatch.error}</span>
              </div>
              <button
                type="button"
                onClick={geminiMatch.clearError}
                aria-label="Dismiss Gemini match error"
                className="rounded p-0.5 text-red-700 hover:bg-red-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {geminiMatch.pinnedLocation && (
            <div
              data-testid="gemini-match-result-bar"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50/70 px-4 py-1.5 text-xs text-slate-800"
            >
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-rose-600" aria-hidden="true" />
                <span className="font-semibold text-slate-900 truncate max-w-xs">
                  {geminiMatch.pinnedLocation.placeName}
                </span>
                <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                  {geminiMatch.pinnedLocation.lat.toFixed(6)}, {geminiMatch.pinnedLocation.lon.toFixed(6)}
                </span>
                {geminiMatch.latestMatch && geminiMatch.latestMatch.groundingSources.length > 0 && (
                  <a
                    href={geminiMatch.latestMatch.groundingSources[0].uri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 hover:underline"
                  >
                    Source
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={geminiMatch.focusPin}
                  className="rounded border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                >
                  Focus Pin
                </button>
                <button
                  type="button"
                  onClick={geminiMatch.clearPin}
                  aria-label="Clear Gemini match pin"
                  className="rounded p-0.5 text-slate-500 hover:bg-rose-100 hover:text-slate-900"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {/* Clean Interactive Earth MapView */}
          <MapView
            baseLayer={mapState.baseLayer}
            onSelectBaseLayer={mapState.setBaseLayer}
            mapJumpTarget={mapState.mapJumpTarget}
            onJumpToEarthLocation={mapState.jumpToEarthLocation}
            startPoint={mapState.startPoint}
            onSetStartPoint={mapState.setStartPoint}
            isSettingStartPoint={mapState.isSettingStartPoint}
            onToggleSetStartPoint={mapState.setIsSettingStartPoint}
            layersPanelOpen={mapState.layersPanelOpen}
            onToggleLayersPanel={mapState.setLayersPanelOpen}
            cursorCoords={mapState.cursorCoords}
            onCursorMove={mapState.setCursorCoords}
            tileError={mapState.tileError}
            onTileError={mapState.reportTileError}
            onDismissTileError={mapState.dismissTileError}
            tileRetryNonce={mapState.tileRetryNonce}
            onRetryTileLayer={mapState.retryTileLayer}
            tileSettings={mapState.tileSettings}
            onUpdateTileSettings={mapState.updateTileSettings}
            pinnedLocation={geminiMatch.pinnedLocation}
            currentEstimate={mapState.currentEstimate}
          />
        </div>

        {/* Right Sidebar (Desktop) / Stacked Tabbed Panel (Tablet & Mobile) */}
        <SidebarPanels
          currentEstimate={mapState.currentEstimate}
          historyCount={mapState.flightHistory.length}
          averageErrorMeters={mapState.averageErrorMeters}
          latestErrorMeters={mapState.latestErrorMeters}
          isStale={mapState.isStale}
          staleAgeSec={mapState.staleAgeSec}
          cameras={cameras}
          cnn={cnn}
          tileSettings={mapState.tileSettings}
          onUpdateTileSettings={mapState.updateTileSettings}
          activeTabletTab={activeTabletTab}
          onChangeTabletTab={setActiveTabletTab}
        />
      </main>
    </div>
  );
}
