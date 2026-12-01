import { useCallback, useEffect, useRef, useState } from 'react';
import {
  analyzeGrayscaleFrame,
  formatCameraError,
  rgbaToGrayscale,
  selectDefaultCameraPair,
  type CameraSlot,
  type VideoInputDeviceOption,
  type VisualFrameMetrics,
} from '../utils/cameraInput';

export type CameraFeedStatus = 'simulated' | 'requesting' | 'live' | 'error';

export interface CameraSlotState {
  status: CameraFeedStatus;
  stream: MediaStream | null;
  deviceId: string | null;
  deviceLabel: string | null;
  error: string | null;
  metrics: VisualFrameMetrics | null;
}

export interface UseDualCameraInputResult {
  devices: VideoInputDeviceOption[];
  downward: CameraSlotState;
  forward: CameraSlotState;
  sharedSingleCameraNotice: boolean;
  anyLive: boolean;
  bothLive: boolean;
  enableCamera: (slot: CameraSlot, preferredDeviceId?: string) => Promise<void>;
  disableCamera: (slot: CameraSlot) => void;
  enableBothCameras: () => Promise<void>;
  disableAllCameras: () => void;
  selectCameraDevice: (slot: CameraSlot, deviceId: string) => Promise<void>;
  refreshDevices: () => Promise<VideoInputDeviceOption[]>;
  registerVideoElement: (slot: CameraSlot, el: HTMLVideoElement | null) => void;
  getVideoElement: (slot: CameraSlot) => HTMLVideoElement | null;
}

const INITIAL_SLOT: CameraSlotState = {
  status: 'simulated',
  stream: null,
  deviceId: null,
  deviceLabel: null,
  error: null,
  metrics: null,
};

function stopStream(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export function useDualCameraInput(): UseDualCameraInputResult {
  const [devices, setDevices] = useState<VideoInputDeviceOption[]>([]);
  const [downward, setDownward] = useState<CameraSlotState>(INITIAL_SLOT);
  const [forward, setForward] = useState<CameraSlotState>(INITIAL_SLOT);
  const [sharedSingleCameraNotice, setSharedSingleCameraNotice] = useState<boolean>(false);

  const streamsRef = useRef<Record<CameraSlot, MediaStream | null>>({
    downward: null,
    forward: null,
  });
  const videoElementsRef = useRef<Record<CameraSlot, HTMLVideoElement | null>>({
    downward: null,
    forward: null,
  });
  const prevGrayRef = useRef<Record<CameraSlot, Uint8Array | null>>({
    downward: null,
    forward: null,
  });
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const setSlotState = useCallback(
    (slot: CameraSlot, updater: (prev: CameraSlotState) => CameraSlotState) => {
      if (slot === 'downward') {
        setDownward(updater);
      } else {
        setForward(updater);
      }
    },
    [],
  );

  const refreshDevices = useCallback(async (): Promise<VideoInputDeviceOption[]> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      setDevices([]);
      return [];
    }
    try {
      const raw = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = raw
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label.trim() || `Camera ${idx + 1}`,
        }));
      setDevices(videoInputs);
      return videoInputs;
    } catch {
      return [];
    }
  }, []);

  // Listen for hot-plugged USB capture cards / cameras
  useEffect(() => {
    void refreshDevices();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) {
      return;
    }
    const handleDeviceChange = () => {
      void refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [refreshDevices]);

  // Clean up all active camera tracks on unmount
  useEffect(() => {
    return () => {
      stopStream(streamsRef.current.downward);
      stopStream(streamsRef.current.forward);
      streamsRef.current.downward = null;
      streamsRef.current.forward = null;
    };
  }, []);

  const openStreamForConstraints = useCallback(
    async (
      slot: CameraSlot,
      preferredDeviceId?: string,
    ): Promise<MediaStream> => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('MediaDevices API unavailable');
      }

      const idealFacing = slot === 'downward' ? 'environment' : 'user';
      const videoConstraints: MediaTrackConstraints = preferredDeviceId
        ? {
            deviceId: { exact: preferredDeviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          }
        : {
            facingMode: { ideal: idealFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          };

      try {
        return await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
      } catch (err) {
        // Fallback to unconstrained video if exact device/facingMode fails
        if (preferredDeviceId) {
          throw err;
        }
        return await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }
    },
    [],
  );

  const attachStreamToSlot = useCallback(
    (slot: CameraSlot, stream: MediaStream) => {
      stopStream(streamsRef.current[slot]);
      streamsRef.current[slot] = stream;
      prevGrayRef.current[slot] = null;

      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      const actualDeviceId = settings?.deviceId ?? null;
      const actualLabel = track?.label || (slot === 'downward' ? 'Downward Camera' : 'Forward Camera');

      setSlotState(slot, () => ({
        status: 'live',
        stream,
        deviceId: actualDeviceId,
        deviceLabel: actualLabel,
        error: null,
        metrics: null,
      }));
    },
    [setSlotState],
  );

  const enableCamera = useCallback(
    async (slot: CameraSlot, preferredDeviceId?: string) => {
      setSlotState(slot, (prev) => ({
        ...prev,
        status: 'requesting',
        error: null,
      }));

      try {
        const otherSlot: CameraSlot = slot === 'downward' ? 'forward' : 'downward';
        const otherStream = streamsRef.current[otherSlot];
        const otherDeviceId = otherStream?.getVideoTracks()[0]?.getSettings?.()?.deviceId;

        // If requesting the exact same physical camera that is already open on the other slot,
        // clone its MediaStream instead of failing with NotReadableError on single-camera hardware.
        if (preferredDeviceId && otherStream && otherDeviceId === preferredDeviceId) {
          const cloned = otherStream.clone();
          attachStreamToSlot(slot, cloned);
          setSharedSingleCameraNotice(true);
          return;
        }

        const stream = await openStreamForConstraints(slot, preferredDeviceId);
        attachStreamToSlot(slot, stream);

        const updatedDevices = await refreshDevices();
        const downId = streamsRef.current.downward?.getVideoTracks()[0]?.getSettings?.()?.deviceId;
        const fwdId = streamsRef.current.forward?.getVideoTracks()[0]?.getSettings?.()?.deviceId;
        setSharedSingleCameraNotice(
          Boolean(downId && fwdId && downId === fwdId && updatedDevices.length <= 1),
        );
      } catch (err) {
        setSlotState(slot, (prev) => ({
          ...prev,
          status: 'error',
          stream: null,
          error: formatCameraError(err),
        }));
      }
    },
    [attachStreamToSlot, openStreamForConstraints, refreshDevices, setSlotState],
  );

  const disableCamera = useCallback(
    (slot: CameraSlot) => {
      stopStream(streamsRef.current[slot]);
      streamsRef.current[slot] = null;
      prevGrayRef.current[slot] = null;
      setSharedSingleCameraNotice(false);
      setSlotState(slot, () => INITIAL_SLOT);
    },
    [setSlotState],
  );

  const disableAllCameras = useCallback(() => {
    stopStream(streamsRef.current.downward);
    stopStream(streamsRef.current.forward);
    streamsRef.current.downward = null;
    streamsRef.current.forward = null;
    prevGrayRef.current.downward = null;
    prevGrayRef.current.forward = null;
    setSharedSingleCameraNotice(false);
    setDownward(INITIAL_SLOT);
    setForward(INITIAL_SLOT);
  }, []);

  const enableBothCameras = useCallback(async () => {
    setDownward((prev) => ({ ...prev, status: 'requesting', error: null }));
    setForward((prev) => ({ ...prev, status: 'requesting', error: null }));

    try {
      // First open primary (downward) camera to trigger permission prompt & unlock device labels
      const initialDevices = await refreshDevices();
      const initialPair = selectDefaultCameraPair(initialDevices);

      const downwardStream = await openStreamForConstraints(
        'downward',
        initialPair.downwardDeviceId || undefined,
      );
      attachStreamToSlot('downward', downwardStream);

      // Re-enumerate now that permission is granted so labels & second deviceId are populated
      const grantedDevices = await refreshDevices();
      const downwardDeviceId =
        downwardStream.getVideoTracks()[0]?.getSettings?.()?.deviceId ?? null;

      const secondDevice = grantedDevices.find(
        (d) => d.deviceId && d.deviceId !== downwardDeviceId,
      );

      if (secondDevice) {
        try {
          const forwardStream = await openStreamForConstraints(
            'forward',
            secondDevice.deviceId,
          );
          attachStreamToSlot('forward', forwardStream);
          setSharedSingleCameraNotice(false);
          return;
        } catch {
          // If hardware only allows one simultaneous camera pipeline (e.g., some mobile devices),
          // share the live camera feed across both visual inputs cleanly.
          const cloned = downwardStream.clone();
          attachStreamToSlot('forward', cloned);
          setSharedSingleCameraNotice(true);
          return;
        }
      }

      // Only 1 physical camera detected: share it cleanly across both feeds so both receive live visual input
      const cloned = downwardStream.clone();
      attachStreamToSlot('forward', cloned);
      setSharedSingleCameraNotice(true);
    } catch (err) {
      const msg = formatCameraError(err);
      setDownward((prev) =>
        prev.status === 'live'
          ? prev
          : { ...prev, status: 'error', stream: null, error: msg },
      );
      setForward((prev) =>
        prev.status === 'live'
          ? prev
          : { ...prev, status: 'error', stream: null, error: msg },
      );
    }
  }, [attachStreamToSlot, openStreamForConstraints, refreshDevices]);

  const selectCameraDevice = useCallback(
    async (slot: CameraSlot, deviceId: string) => {
      if (!deviceId) return;
      await enableCamera(slot, deviceId);
    },
    [enableCamera],
  );

  const registerVideoElement = useCallback(
    (slot: CameraSlot, el: HTMLVideoElement | null) => {
      videoElementsRef.current[slot] = el;
    },
    [],
  );

  const getVideoElement = useCallback((slot: CameraSlot) => {
    return videoElementsRef.current[slot];
  }, []);

  // Sample live video frames at 2 Hz for real visual feature / exposure / optical motion metrics
  const downwardLive = downward.status === 'live';
  const forwardLive = forward.status === 'live';

  useEffect(() => {
    if (!downwardLive && !forwardLive) return;

    const sampleWidth = 64;
    const sampleHeight = 48;

    const sampleSlot = (slot: CameraSlot) => {
      const video = videoElementsRef.current[slot];
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }

      if (!sampleCanvasRef.current) {
        const canvas = document.createElement('canvas');
        canvas.width = sampleWidth;
        canvas.height = sampleHeight;
        sampleCanvasRef.current = canvas;
      }

      const ctx = sampleCanvasRef.current.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, sampleWidth, sampleHeight);
      const imageData = ctx.getImageData(0, 0, sampleWidth, sampleHeight);
      const gray = rgbaToGrayscale(imageData.data);
      const analyzed = analyzeGrayscaleFrame(
        gray,
        prevGrayRef.current[slot],
        sampleWidth,
        sampleHeight,
        Date.now(),
      );
      const metrics: VisualFrameMetrics = {
        ...analyzed,
        width: video.videoWidth,
        height: video.videoHeight,
      };
      prevGrayRef.current[slot] = gray;

      setSlotState(slot, (prev) =>
        prev.status === 'live' ? { ...prev, metrics } : prev,
      );
    };

    const intervalId = setInterval(() => {
      if (downwardLive) sampleSlot('downward');
      if (forwardLive) sampleSlot('forward');
    }, 500);

    return () => clearInterval(intervalId);
  }, [downwardLive, forwardLive, setSlotState]);

  return {
    devices,
    downward,
    forward,
    sharedSingleCameraNotice,
    anyLive: downwardLive || forwardLive,
    bothLive: downwardLive && forwardLive,
    enableCamera,
    disableCamera,
    enableBothCameras,
    disableAllCameras,
    selectCameraDevice,
    refreshDevices,
    registerVideoElement,
    getVideoElement,
  };
}
