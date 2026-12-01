import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CameraOff,
  Compass,
  ExternalLink,
  Loader2,
  Navigation,
  Radio,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type {
  LocalizerEstimate,
  TileProviderSettings,
} from '../types/skymatch';
import type {
  CameraSlotState,
  UseDualCameraInputResult,
} from '../hooks/useDualCameraInput';
import type {
  UploadedCnnPhoto,
  UseCnnVisualLocalizerResult,
} from '../hooks/useCnnVisualLocalizer';
import type { UseGeminiVisualMatchResult } from '../hooks/useGeminiVisualMatch';
import type { CameraSlot, VideoInputDeviceOption } from '../utils/cameraInput';
import {
  DOWNWARD_CAMERA_IMAGE,
  FORWARD_CAMERA_IMAGE,
} from '../utils/demoFlight';
import {
  formatCoord,
  formatLatLonDMS,
  getUncertaintyStyle,
} from '../utils/geo';

interface SidebarPanelsProps {
  currentEstimate: LocalizerEstimate | null;
  historyCount: number;
  averageErrorMeters: number | null;
  latestErrorMeters: number | null;
  isStale: boolean;
  staleAgeSec: number;
  cameras: UseDualCameraInputResult;
  cnn: UseCnnVisualLocalizerResult;
  geminiMatch: UseGeminiVisualMatchResult;
  tileSettings: TileProviderSettings;
  onUpdateTileSettings: (patch: Partial<TileProviderSettings>) => void;
  activeTabletTab: 'estimate' | 'cameras' | 'settings';
  onChangeTabletTab: (tab: 'estimate' | 'cameras' | 'settings') => void;
}

function CameraFeedCard({
  slot,
  title,
  subtitle,
  fallbackImageUrl,
  alt,
  simCaptionLeft,
  simCaptionRight,
  slotState,
  devices,
  onEnable,
  onDisable,
  onSelectDevice,
  registerVideoElement,
  uploadedPhoto,
  onUploadPhoto,
  onClearUploadedPhoto,
}: {
  slot: CameraSlot;
  title: string;
  subtitle: string;
  fallbackImageUrl: string;
  alt: string;
  simCaptionLeft: string;
  simCaptionRight: string;
  slotState: CameraSlotState;
  devices: VideoInputDeviceOption[];
  onEnable: () => void;
  onDisable: () => void;
  onSelectDevice: (deviceId: string) => void;
  registerVideoElement: (slot: CameraSlot, el: HTMLVideoElement | null) => void;
  uploadedPhoto?: UploadedCnnPhoto | null;
  onUploadPhoto?: (file: File) => void;
  onClearUploadedPhoto?: () => void;
}) {
  const [imgError, setImgError] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    registerVideoElement(slot, slotState.status === 'live' ? videoEl : null);
    if (!videoEl) return;
    if (slotState.status === 'live' && slotState.stream) {
      if (videoEl.srcObject !== slotState.stream) {
        videoEl.srcObject = slotState.stream;
      }
      void videoEl.play().catch(() => {
        // Autoplay muted videos rarely reject; ignore transient race
      });
    } else if (videoEl.srcObject) {
      videoEl.srcObject = null;
    }
    return () => {
      registerVideoElement(slot, null);
    };
  }, [registerVideoElement, slot, slotState.status, slotState.stream]);

  const hasUploadedPhoto = Boolean(uploadedPhoto);
  const isLive = !hasUploadedPhoto && slotState.status === 'live';
  const isRequesting = !hasUploadedPhoto && slotState.status === 'requesting';
  const isError = !hasUploadedPhoto && slotState.status === 'error';

  const liveCaptionLeft = slotState.metrics
    ? `LIVE · ${slotState.metrics.width}×${slotState.metrics.height} · Features ${slotState.metrics.featureScorePct}%`
    : 'LIVE · Acquiring frames';
  const liveCaptionRight = slotState.metrics
    ? `Motion ${slotState.metrics.motionDeltaPct}%`
    : 'ACTIVE';
  const photoCaptionLeft = uploadedPhoto
    ? `PHOTO · ${uploadedPhoto.fileName}`
    : '';
  const photoCaptionRight = uploadedPhoto
    ? `${uploadedPhoto.width}×${uploadedPhoto.height}`
    : '';

  return (
    <div className="space-y-1.5" data-testid={`camera-card-${slot}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-slate-900">{title}</div>
          <div className="truncate text-[11px] text-slate-500">
            {hasUploadedPhoto
              ? `Uploaded photo · ${uploadedPhoto?.fileName}`
              : isLive
                ? slotState.deviceLabel || 'Live camera input'
                : subtitle}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onUploadPhoto && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                aria-label={`Upload photo for ${title}`}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setImgError(false);
                    onUploadPhoto(file);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={`Upload photo for ${title}`}
                className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                <Upload className="h-3 w-3" aria-hidden="true" />
                {hasUploadedPhoto ? 'Replace' : 'Upload'}
              </button>
            </>
          )}
          {hasUploadedPhoto && onClearUploadedPhoto ? (
            <button
              type="button"
              onClick={onClearUploadedPhoto}
              aria-label={`Clear uploaded photo for ${title}`}
              className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-600 whitespace-nowrap transition-colors hover:bg-red-50 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Clear
            </button>
          ) : isLive ? (
            <button
              type="button"
              onClick={onDisable}
              aria-label={`Stop ${title}`}
              className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <CameraOff className="h-3 w-3" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={isRequesting}
              onClick={() => {
                onClearUploadedPhoto?.();
                onEnable();
              }}
              aria-label={`Use camera for ${title}`}
              className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 whitespace-nowrap transition-colors hover:bg-slate-100 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Video className="h-3 w-3" aria-hidden="true" />
              {isRequesting ? 'Opening...' : 'Camera'}
            </button>
          )}
        </div>
      </div>

      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-slate-200 bg-slate-900">
        {hasUploadedPhoto && uploadedPhoto ? (
          <img
            src={uploadedPhoto.url}
            alt={`Uploaded photo for ${title}: ${uploadedPhoto.fileName}`}
            className="h-full w-full object-cover"
          />
        ) : isLive ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            aria-label={`Live video stream for ${title}`}
            className="h-full w-full object-cover"
          />
        ) : isError ? (
          <div
            role="alert"
            className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-900 px-3 text-center text-xs text-slate-200"
          >
            <AlertCircle className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <p className="max-w-[260px] text-[11px] leading-snug text-slate-200">
              {slotState.error}
            </p>
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={onEnable}
                className="rounded bg-white px-2.5 py-1 text-[11px] font-medium text-slate-900 hover:bg-slate-100"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={onDisable}
                className="rounded border border-slate-600 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
              >
                Use simulated
              </button>
            </div>
          </div>
        ) : imgError ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-xs text-slate-400">
            <Camera className="h-5 w-5" aria-hidden="true" />
            <span>Optical feed signal unavailable</span>
          </div>
        ) : (
          <img
            src={fallbackImageUrl}
            alt={alt}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover"
          />
        )}

        {/* Requesting permission veil */}
        {isRequesting && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 px-3 text-center text-xs font-medium text-white">
            Requesting camera access...
          </div>
        )}

        {/* Minimal precision optical crosshair (hidden on error overlay) */}
        {!isError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-7 w-7 rounded-full border border-white/50" />
            <div className="absolute h-px w-3 bg-white/60" />
            <div className="absolute h-3 w-px bg-white/60" />
          </div>
        )}

        {!isError && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-2.5 py-1.5 font-mono text-[10px] text-slate-100 tabular-nums">
            <span className="truncate">
              {hasUploadedPhoto ? photoCaptionLeft : isLive ? liveCaptionLeft : simCaptionLeft}
            </span>
            <span className="shrink-0">
              {hasUploadedPhoto ? photoCaptionRight : isLive ? liveCaptionRight : simCaptionRight}
            </span>
          </div>
        )}
      </div>

      {/* Camera Device Selector when live or multiple video inputs are detected */}
      {(isLive || devices.length > 1) && devices.length > 0 && (
        <div className="flex items-center gap-2">
          <label
            htmlFor={`camera-device-${slot}`}
            className="shrink-0 text-[11px] text-slate-500"
          >
            Input
          </label>
          <select
            id={`camera-device-${slot}`}
            aria-label={`${title} input device`}
            value={slotState.deviceId ?? ''}
            onChange={(e) => {
              if (e.target.value) {
                onSelectDevice(e.target.value);
              }
            }}
            className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 focus:border-sky-600 focus:outline-none"
          >
            <option value="">Default camera</option>
            {devices.map((dev) => (
              <option key={dev.deviceId} value={dev.deviceId}>
                {dev.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

export function SidebarPanels({
  currentEstimate,
  historyCount,
  averageErrorMeters,
  latestErrorMeters,
  isStale,
  staleAgeSec,
  cameras,
  cnn,
  geminiMatch,
  tileSettings,
  onUpdateTileSettings,
  activeTabletTab,
  onChangeTabletTab,
}: SidebarPanelsProps) {
  const [desktopShowSettings, setDesktopShowSettings] = useState(false);

  const sourceStyle = currentEstimate ? getUncertaintyStyle(currentEstimate.source) : null;
  const liveCameraCount =
    (cameras.downward.status === 'live' ? 1 : 0) +
    (cameras.forward.status === 'live' ? 1 : 0);

  const estimateSection = (
    <section aria-label="Position estimate summary" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-slate-900">Localization Estimate</h2>
        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
          {historyCount} / 500 pts
        </span>
      </div>

      {currentEstimate && sourceStyle ? (
        <div className="space-y-3">
          {/* Source & Uncertainty Headline */}
          <div className="flex items-baseline justify-between border-b border-slate-100 pb-2.5">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: sourceStyle.color }}
                  aria-hidden="true"
                />
                <span>{sourceStyle.label}</span>
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                ±{currentEstimate.uncertaintyM.toFixed(1)}
                <span className="ml-1 text-xs font-normal text-slate-500">m radius</span>
              </div>
              {geminiMatch.latestMatch && (
                <div className="mt-0.5 truncate text-[11px] font-medium text-sky-700">
                  Gemini: {geminiMatch.latestMatch.placeName}
                </div>
              )}
            </div>
            <div className="text-right">
              <div className="text-[11px] text-slate-500">Confidence</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {(currentEstimate.confidence * 100).toFixed(0)}%
              </div>
            </div>
          </div>

          {/* Primary Coordinates & Kinematics Grid */}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
            <div>
              <dt className="text-[11px] text-slate-500">Latitude</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {formatCoord(currentEstimate.lat, 6)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Longitude</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {formatCoord(currentEstimate.lon, 6)}
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[11px] text-slate-500">DMS Coordinates</dt>
              <dd className="font-mono text-[11px] font-medium text-slate-800 tabular-nums">
                {formatLatLonDMS(currentEstimate.lat, currentEstimate.lon)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Heading</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {currentEstimate.headingDeg.toFixed(1)}°
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Altitude / Speed</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {currentEstimate.altitudeM.toFixed(1)} m · {currentEstimate.speedMs.toFixed(1)} m/s
              </dd>
            </div>
          </dl>

          {/* Vision vs GPS Comparison Row */}
          <div className="border-t border-slate-100 pt-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Vision vs ESP32 GPS</span>
              {currentEstimate.gpsFix?.valid ? (
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {latestErrorMeters !== null ? `${latestErrorMeters.toFixed(1)} m` : '—'}
                  {averageErrorMeters !== null && (
                    <span className="ml-1.5 font-normal text-slate-500">
                      (avg {averageErrorMeters.toFixed(1)} m)
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-slate-500">No GPS fix</span>
              )}
            </div>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
              <span>
                Matches: {currentEstimate.satelliteCandidates.length} sat ·{' '}
                {currentEstimate.streetViewCandidates.length} street
              </span>
              <span className="font-mono tabular-nums">
                {isStale ? `Stale (${staleAgeSec}s)` : `${currentEstimate.cycleLatencyMs} ms`}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
          <p className="font-medium text-slate-800">No active position fix</p>
          <p className="mt-1 text-slate-500">
            Waiting for first estimate from the localizer. Upload a photo, enable a camera, or set a
            start point on the map.
          </p>
        </div>
      )}
    </section>
  );

  const camerasSection = (
    <section aria-label="Drone optical feeds" className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold text-slate-900">Camera Feeds</h2>
          <p className="text-[11px] text-slate-500">
            {cnn.uploadedPhotos.downward || cnn.uploadedPhotos.forward
              ? cnn.uploadedPhotos.downward && cnn.uploadedPhotos.forward
                ? '2 uploaded photos · CNN match'
                : '1 uploaded photo · CNN match'
              : liveCameraCount === 2
                ? 'Dual live camera input'
                : liveCameraCount === 1
                  ? '1 live camera · 1 simulated'
                  : 'Camera or uploaded photo input'}
          </p>
        </div>

        {cameras.bothLive ? (
          <button
            type="button"
            onClick={cameras.disableAllCameras}
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <CameraOff className="h-3.5 w-3.5" aria-hidden="true" />
            Stop cameras
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void cameras.enableBothCameras()}
            disabled={
              cameras.downward.status === 'requesting' ||
              cameras.forward.status === 'requesting'
            }
            className="flex shrink-0 items-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            Enable both cameras
          </button>
        )}
      </div>

      {cameras.sharedSingleCameraNotice && (
        <p className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
          One physical camera detected — mirrored across both visual inputs. Connect a second camera
          to assign separate streams.
        </p>
      )}

      <CameraFeedCard
        slot="downward"
        title="Downward Nadir Camera"
        subtitle="Satellite tile matcher"
        fallbackImageUrl={DOWNWARD_CAMERA_IMAGE}
        alt="Downward nadir aerial camera feed from drone"
        simCaptionLeft={
          currentEstimate
            ? `ALT ${currentEstimate.altitudeM.toFixed(1)}m · ${currentEstimate.satelliteCandidates.length} tiles`
            : 'STANDBY'
        }
        simCaptionRight={
          currentEstimate ? `HDG ${currentEstimate.headingDeg.toFixed(0)}°` : 'NO LOCK'
        }
        slotState={cameras.downward}
        devices={cameras.devices}
        onEnable={() => void cameras.enableCamera('downward')}
        onDisable={() => cameras.disableCamera('downward')}
        onSelectDevice={(id) => void cameras.selectCameraDevice('downward', id)}
        registerVideoElement={cameras.registerVideoElement}
        uploadedPhoto={cnn.uploadedPhotos.downward}
        onUploadPhoto={(file) => void cnn.uploadPhotoForSlot('downward', file)}
        onClearUploadedPhoto={() => cnn.clearUploadedPhoto('downward')}
      />

      <CameraFeedCard
        slot="forward"
        title="Forward Gimbal Camera"
        subtitle="Street View matcher"
        fallbackImageUrl={FORWARD_CAMERA_IMAGE}
        alt="Forward oblique camera feed from drone"
        simCaptionLeft={
          currentEstimate
            ? `${currentEstimate.streetViewCandidates.length} Street View matches`
            : 'STANDBY'
        }
        simCaptionRight={
          currentEstimate ? `SRC ${currentEstimate.source}` : 'WAITING'
        }
        slotState={cameras.forward}
        devices={cameras.devices}
        onEnable={() => void cameras.enableCamera('forward')}
        onDisable={() => cameras.disableCamera('forward')}
        onSelectDevice={(id) => void cameras.selectCameraDevice('forward', id)}
        registerVideoElement={cameras.registerVideoElement}
        uploadedPhoto={cnn.uploadedPhotos.forward}
        onUploadPhoto={(file) => void cnn.uploadPhotoForSlot('forward', file)}
        onClearUploadedPhoto={() => cnn.clearUploadedPhoto('forward')}
      />

      {/* Live CNN & Gemini Visual Matching Readout (Earth View Satellite + Street View) */}
      <div
        aria-label="CNN visual matching readout"
        className="space-y-3.5 border-t border-slate-200 pt-3.5"
      >
          {/* Gemini Image Search & Earth Map Matching */}
          <div
            data-testid="gemini-map-match-panel"
            aria-label="Gemini visual image search and map matching"
            className="space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <Sparkles className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                  <span>Gemini Image Search &amp; Map Match</span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  Searches photo via Google Search &amp; aligns with Earth tiles
                </p>
              </div>
              <button
                type="button"
                disabled={geminiMatch.isMatching}
                onClick={() => void geminiMatch.runGeminiMatch()}
                data-testid="gemini-match-sidebar-btn"
                className="flex shrink-0 items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800 disabled:cursor-wait disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-sky-600"
              >
                {geminiMatch.isMatching ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    Matching...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    Search &amp; Match
                  </>
                )}
              </button>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-slate-700">
              <input
                type="checkbox"
                checked={geminiMatch.useGlobalSearch}
                onChange={(e) => geminiMatch.setUseGlobalSearch(e.target.checked)}
                className="h-3.5 w-3.5 accent-sky-600"
              />
              <span>Global Google Search discovery (find anywhere on Earth)</span>
            </label>

            {geminiMatch.error && (
              <div
                role="alert"
                data-testid="gemini-match-error"
                className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-800"
              >
                <span className="leading-snug">{geminiMatch.error}</span>
                <button
                  type="button"
                  onClick={geminiMatch.clearError}
                  aria-label="Dismiss Gemini error"
                  className="shrink-0 rounded p-0.5 text-red-700 hover:bg-red-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {geminiMatch.latestMatch && (
              <div
                data-testid="gemini-match-result"
                className="space-y-2.5 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-slate-900">
                      {geminiMatch.latestMatch.placeName}
                    </div>
                    <div className="font-mono text-[10px] text-slate-600 tabular-nums">
                      {formatCoord(geminiMatch.latestMatch.lat, 6)},{' '}
                      {formatCoord(geminiMatch.latestMatch.lon, 6)} · ±
                      {geminiMatch.latestMatch.uncertaintyM.toFixed(0)} m
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono tabular-nums">
                    <div className="font-semibold text-slate-900">
                      {(geminiMatch.latestMatch.confidence * 100).toFixed(0)}%
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {(geminiMatch.latestMatch.latencyMs / 1000).toFixed(1)}s
                    </div>
                  </div>
                </div>

                {geminiMatch.pinnedLocation && (
                  <button
                    type="button"
                    onClick={geminiMatch.focusPin}
                    className="flex w-full items-center justify-center gap-1.5 rounded border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-800 transition-colors hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-rose-600"
                  >
                    <Navigation className="h-3 w-3" aria-hidden="true" />
                    Show pinned location on map
                  </button>
                )}

                <p className="leading-relaxed text-slate-700">
                  {geminiMatch.latestMatch.reasoning}
                </p>

                {geminiMatch.latestMatch.detectedText.length > 0 && (
                  <div className="text-[10px] text-slate-600">
                    <span className="font-medium text-slate-800">Visible text: </span>
                    {geminiMatch.latestMatch.detectedText.join(', ')}
                  </div>
                )}

                {geminiMatch.latestMatch.visualClues.length > 0 && (
                  <div className="text-[10px] text-slate-600">
                    <span className="font-medium text-slate-800">Matched features: </span>
                    {geminiMatch.latestMatch.visualClues.join(' · ')}
                  </div>
                )}

                {geminiMatch.latestMatch.satelliteCandidates[0]?.tileUrl && (
                  <div className="flex items-center gap-2.5 border-t border-slate-200 pt-2">
                    <img
                      src={geminiMatch.latestMatch.satelliteCandidates[0].tileUrl}
                      alt="Top Gemini matched Earth satellite tile"
                      referrerPolicy="no-referrer"
                      className="h-12 w-12 shrink-0 rounded border border-slate-200 object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-800">
                        Best Earth Tile Match ·{' '}
                        <span className="font-mono tabular-nums">
                          {(geminiMatch.latestMatch.satelliteCandidates[0].score * 100).toFixed(0)}%
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10px] text-slate-500 tabular-nums">
                        z{geminiMatch.latestMatch.satelliteCandidates[0].tileZ}/
                        {geminiMatch.latestMatch.satelliteCandidates[0].tileX}/
                        {geminiMatch.latestMatch.satelliteCandidates[0].tileY} ·{' '}
                        {geminiMatch.latestMatch.usedGlobalDiscovery
                          ? 'Global search'
                          : 'Local grid'}
                      </div>
                    </div>
                  </div>
                )}

                {geminiMatch.latestMatch.groundingSources.length > 0 && (
                  <div className="space-y-1 border-t border-slate-200 pt-2">
                    <div className="text-[10px] font-medium text-slate-700">
                      Google Search sources
                    </div>
                    <ul className="space-y-1">
                      {geminiMatch.latestMatch.groundingSources.map((src) => (
                        <li key={src.uri} className="truncate">
                          <a
                            href={src.uri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full items-center gap-1 text-[10px] text-sky-700 hover:underline"
                          >
                            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{src.title}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-slate-200 pt-3.5">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900">CNN Imagery Match</h3>
                <p className="text-[11px] text-slate-500">
                  2-layer Conv2D · {cnn.telemetry.embeddingDim}-D cosine
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                {cnn.telemetry.isIndexing
                  ? `Indexing ${cnn.telemetry.indexedSatelliteCount}/${cnn.telemetry.targetSatelliteCount}`
                  : cnn.telemetry.lastInferenceMs !== null
                    ? `${cnn.telemetry.lastInferenceMs} ms`
                    : 'Ready'}
              </span>
            </div>

            {cnn.uploadError && (
              <p
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-800"
              >
                {cnn.uploadError}
              </p>
            )}

            {cnn.telemetry.indexError && (
              <p
                role="alert"
                className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
              >
                {cnn.telemetry.indexError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              {/* Top Earth View Satellite Match */}
              <div className="space-y-1">
                <div className="flex items-baseline justify-between text-[11px]">
                  <span className="font-medium text-slate-700">Earth View</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {cnn.telemetry.topSatelliteMatch
                      ? `${(cnn.telemetry.topSatelliteMatch.score * 100).toFixed(1)}%`
                      : '—'}
                  </span>
                </div>
                <div className="relative aspect-[4/3] overflow-hidden rounded border border-slate-200 bg-slate-100">
                  {cnn.telemetry.topSatelliteMatch?.tileUrl ? (
                    <img
                      src={cnn.telemetry.topSatelliteMatch.tileUrl}
                      alt="Best matched Earth View satellite tile"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-2 text-center text-[10px] text-slate-500">
                      {cnn.telemetry.isIndexing ? 'Fetching Earth tiles...' : 'Awaiting downward frame'}
                    </div>
                  )}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-500 tabular-nums">
                  {cnn.telemetry.topSatelliteMatch
                    ? `z${cnn.telemetry.topSatelliteMatch.tileZ}/${cnn.telemetry.topSatelliteMatch.tileX}/${cnn.telemetry.topSatelliteMatch.tileY}`
                    : `${cnn.telemetry.indexedSatelliteCount} tiles indexed`}
                </div>
              </div>

              {/* Top Street View Match */}
              <div className="space-y-1">
                <div className="flex items-baseline justify-between text-[11px]">
                  <span className="font-medium text-slate-700">Street View</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {cnn.telemetry.topStreetViewMatch
                      ? `${(cnn.telemetry.topStreetViewMatch.score * 100).toFixed(1)}%`
                      : '—'}
                  </span>
                </div>
                <div className="relative aspect-[4/3] overflow-hidden rounded border border-slate-200 bg-slate-100">
                  {cnn.telemetry.topStreetViewMatch?.thumbnailUrl ? (
                    <img
                      src={cnn.telemetry.topStreetViewMatch.thumbnailUrl}
                      alt={cnn.telemetry.topStreetViewMatch.captureLabel}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-2 text-center text-[10px] text-slate-500">
                      {cnn.telemetry.isIndexing ? 'Encoding Street View...' : 'Awaiting forward frame'}
                    </div>
                  )}
                </div>
                <div className="truncate text-[10px] text-slate-500">
                  {cnn.telemetry.topStreetViewMatch
                    ? `${cnn.telemetry.topStreetViewMatch.captureLabel}`
                    : `${cnn.telemetry.indexedStreetViewCount} views indexed`}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span data-testid="cnn-input-sources">
                Inputs:{' '}
                {cnn.telemetry.downwardInputSource === 'uploaded_photo'
                  ? 'Down photo'
                  : cnn.telemetry.downwardInputSource === 'live_camera'
                    ? 'Down live'
                    : cnn.telemetry.downwardInputSource === 'sample_feed'
                      ? 'Down sample'
                      : 'Down off'}
                {' · '}
                {cnn.telemetry.forwardInputSource === 'uploaded_photo'
                  ? 'Fwd photo'
                  : cnn.telemetry.forwardInputSource === 'live_camera'
                    ? 'Fwd live'
                    : cnn.telemetry.forwardInputSource === 'sample_feed'
                      ? 'Fwd sample'
                      : 'Fwd off'}
              </span>
            </div>
          </div>
      </div>
    </section>
  );

  const settingsSection = (
    <section aria-label="Map and localizer settings" className="space-y-4 text-xs">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-slate-900">Map & Feed Settings</h2>
        <span className="text-[11px] text-slate-500">Session memory only</span>
      </div>

      {/* Search Window Configuration */}
      <div className="space-y-2 border-b border-slate-100 pb-3.5">
        <label className="block font-medium text-slate-700">Search area geometry</label>
        <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => onUpdateTileSettings({ searchAreaMode: 'grid7x7' })}
            className={`rounded px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              tileSettings.searchAreaMode === 'grid7x7'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            7×7 Tile Grid
          </button>
          <button
            type="button"
            onClick={() => onUpdateTileSettings({ searchAreaMode: 'radius' })}
            className={`rounded px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              tileSettings.searchAreaMode === 'radius'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Radius Circle
          </button>
        </div>

        {tileSettings.searchAreaMode === 'radius' && (
          <div className="pt-1">
            <div className="mb-1 flex justify-between text-[11px] text-slate-600">
              <span>Search radius</span>
              <span className="font-mono tabular-nums">{tileSettings.searchRadiusM} m</span>
            </div>
            <input
              type="range"
              min={60}
              max={450}
              step={10}
              aria-label="Search radius in meters"
              value={tileSettings.searchRadiusM}
              onChange={(e) =>
                onUpdateTileSettings({ searchRadiusM: Number(e.target.value) })
              }
              className="w-full accent-sky-600"
            />
          </div>
        )}
      </div>

      {/* Custom Earth Satellite Tile Provider */}
      <div className="space-y-2 border-b border-slate-100 pb-3.5">
        <label className="flex items-center justify-between font-medium text-slate-700">
          <span>Custom Earth tile URL (XYZ)</span>
          <input
            type="checkbox"
            checked={tileSettings.useCustomSatellite}
            onChange={(e) =>
              onUpdateTileSettings({ useCustomSatellite: e.target.checked })
            }
            className="h-3.5 w-3.5 accent-sky-600"
          />
        </label>
        <input
          type="url"
          value={tileSettings.customSatelliteUrl}
          onChange={(e) =>
            onUpdateTileSettings({ customSatelliteUrl: e.target.value })
          }
          placeholder="https://server.arcgisonline.com/.../tile/{z}/{y}/{x}"
          aria-label="Custom Earth satellite tile provider URL"
          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-800 focus:border-sky-600 focus:outline-none"
        />
        <input
          type="text"
          value={tileSettings.customSatelliteAttribution}
          onChange={(e) =>
            onUpdateTileSettings({ customSatelliteAttribution: e.target.value })
          }
          placeholder="Attribution text"
          aria-label="Custom Earth tile attribution"
          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-800 focus:border-sky-600 focus:outline-none"
        />
        <p className="text-[10px] leading-snug text-slate-500">
          Uses free-access Esri World Imagery + Hybrid Labels by default, or any custom XYZ URL
          template containing {'{z}'}, {'{x}'}, {'{y}'}.
        </p>
      </div>

      {/* Custom Street View Image Endpoint (e.g. Google Street View Static API proxy) */}
      <div className="space-y-2">
        <label className="flex items-center justify-between font-medium text-slate-700">
          <span>Custom Street View URL</span>
          <input
            type="checkbox"
            checked={tileSettings.useCustomStreetView}
            onChange={(e) =>
              onUpdateTileSettings({ useCustomStreetView: e.target.checked })
            }
            className="h-3.5 w-3.5 accent-sky-600"
          />
        </label>
        <input
          type="url"
          value={tileSettings.customStreetViewUrl}
          onChange={(e) =>
            onUpdateTileSettings({ customStreetViewUrl: e.target.value })
          }
          placeholder="https://.../streetview?location={lat},{lon}&heading={heading}"
          aria-label="Custom Street View imagery URL template"
          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-800 focus:border-sky-600 focus:outline-none"
        />
      </div>
    </section>
  );

  return (
    <aside
      aria-label="Telemetry and camera sidebar"
      className="flex w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:w-[376px] lg:border-t-0 lg:border-l"
    >
      {/* Tablet & Mobile Collapsible Tab Bar */}
      <div
        role="tablist"
        aria-label="Sidebar panels"
        className="flex border-b border-slate-200 bg-slate-50/70 px-3 pt-2 lg:hidden"
      >
        {(
          [
            { id: 'estimate', label: 'Estimate', icon: Navigation },
            { id: 'cameras', label: 'Cameras', icon: Camera },
            { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTabletTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChangeTabletTab(tab.id)}
              className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'border-sky-600 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Desktop Sub-header Switch between Telemetry+Cameras and Settings */}
      <div className="hidden items-center justify-between border-b border-slate-200 px-4 py-2.5 lg:flex">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
          {desktopShowSettings ? (
            <>
              <Settings2 className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              <span>Configuration</span>
            </>
          ) : (
            <>
              <Compass className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              <span>Telemetry & Optics</span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={() => setDesktopShowSettings((prev) => !prev)}
          className="flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-sky-600"
        >
          {desktopShowSettings ? (
            <>
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              Back to telemetry
            </>
          ) : (
            <>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Settings
            </>
          )}
        </button>
      </div>

      {/* Unified Single-Instance Content (responsive desktop split + tablet tabs) */}
      <div className="flex-1 overflow-y-auto p-4">
        <div
          className={
            desktopShowSettings
              ? activeTabletTab === 'estimate'
                ? 'block lg:hidden'
                : 'hidden'
              : activeTabletTab === 'estimate'
                ? 'block'
                : 'hidden lg:block'
          }
        >
          {estimateSection}
        </div>

        <hr
          className={`my-5 border-slate-200 ${
            desktopShowSettings ? 'hidden' : 'hidden lg:block'
          }`}
        />

        <div
          className={
            desktopShowSettings
              ? activeTabletTab === 'cameras'
                ? 'block lg:hidden'
                : 'hidden'
              : activeTabletTab === 'cameras'
                ? 'block'
                : 'hidden lg:block'
          }
        >
          {camerasSection}
        </div>

        <div
          className={
            desktopShowSettings
              ? activeTabletTab === 'settings'
                ? 'block'
                : 'hidden lg:block'
              : activeTabletTab === 'settings'
                ? 'block lg:hidden'
                : 'hidden'
          }
        >
          {settingsSection}
        </div>
      </div>
    </aside>
  );
}
