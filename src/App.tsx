import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Upload,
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

  const isStale =
    !cnn.cnnRunning && Boolean(geminiMatch.latestMatch) ? false : mapState.isStale;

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
                aria-label="Upload aerial photo for Live CNN Match"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void cnn.uploadPhotoForSlot('downward', file);
                  }
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={cnn.runSingleMatchNow}
                className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                CNN Match
              </button>

              <button
                type="button"
                disabled={geminiMatch.isMatching}
                onClick={() => void geminiMatch.runGeminiMatch()}
                data-testid="gemini-match-toolbar-btn"
                className="flex items-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800 disabled:cursor-wait disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                {geminiMatch.isMatching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {geminiMatch.isMatching ? 'Searching map...' : 'Gemini Match'}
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

          {/* Full Interactive MapView */}
          <MapView
            currentEstimate={mapState.currentEstimate}
            flightHistory={mapState.flightHistory}
            baseLayer={mapState.baseLayer}
            onSelectBaseLayer={mapState.setBaseLayer}
            layers={mapState.layers}
            onToggleLayer={mapState.toggleLayer}
            onSetAllLayers={mapState.setAllLayers}
            followMode={mapState.followMode}
            onDisableFollow={() => mapState.setFollowMode(false)}
            onRecenter={mapState.recenterOnDrone}
            recenterNonce={mapState.recenterNonce}
            fitToFlightNonce={mapState.fitToFlightNonce}
            onFitToFlight={mapState.requestFitToFlight}
            mapJumpTarget={mapState.mapJumpTarget}
            onJumpToEarthLocation={mapState.jumpToEarthLocation}
            startPoint={mapState.startPoint}
            onSetStartPoint={mapState.setStartPoint}
            isSettingStartPoint={mapState.isSettingStartPoint}
            onToggleSetStartPoint={mapState.setIsSettingStartPoint}
            clearConfirmOpen={mapState.clearConfirmOpen}
            onOpenClearConfirm={mapState.openClearConfirm}
            onCancelClearConfirm={mapState.cancelClearConfirm}
            onConfirmClearPath={mapState.confirmClearPath}
            legendOpen={mapState.legendOpen}
            onToggleLegend={mapState.setLegendOpen}
            layersPanelOpen={mapState.layersPanelOpen}
            onToggleLayersPanel={mapState.setLayersPanelOpen}
            cursorCoords={mapState.cursorCoords}
            onCursorMove={mapState.setCursorCoords}
            isStale={isStale}
            staleAgeSec={mapState.staleAgeSec}
            bridgeStatus="connected"
            onReconnectBridge={() => {}}
            tileError={mapState.tileError}
            onTileError={mapState.reportTileError}
            onDismissTileError={mapState.dismissTileError}
            tileRetryNonce={mapState.tileRetryNonce}
            onRetryTileLayer={mapState.retryTileLayer}
            tileSettings={mapState.tileSettings}
            onUpdateTileSettings={mapState.updateTileSettings}
            droppedPinMode={false}
            useConfidenceColors={false}
            referencePins={[]}
          />
        </div>

        {/* Right Sidebar (Desktop) / Stacked Tabbed Panel (Tablet & Mobile) */}
        <SidebarPanels
          currentEstimate={mapState.currentEstimate}
          historyCount={mapState.flightHistory.length}
          averageErrorMeters={mapState.averageErrorMeters}
          latestErrorMeters={mapState.latestErrorMeters}
          isStale={isStale}
          staleAgeSec={mapState.staleAgeSec}
          cameras={cameras}
          cnn={cnn}
          geminiMatch={geminiMatch}
          tileSettings={mapState.tileSettings}
          onUpdateTileSettings={mapState.updateTileSettings}
          activeTabletTab={activeTabletTab}
          onChangeTabletTab={setActiveTabletTab}
        />
      </main>
    </div>
  );
}
