export type CameraSlot = 'downward' | 'forward';

export interface VideoInputDeviceOption {
  deviceId: string;
  label: string;
}

export interface VisualFrameMetrics {
  brightnessPct: number; // 0..100
  featureScorePct: number; // 0..100 edge/texture richness
  motionDeltaPct: number; // 0..100 frame-to-frame visual change
  width: number;
  height: number;
  updatedAtMs: number;
}

export interface CameraPairSelection {
  downwardDeviceId: string | null;
  forwardDeviceId: string | null;
  sharedSingleCamera: boolean;
}

/**
 * Picks sensible default downward & forward cameras from enumerated video inputs.
 * Prefers rear/environment/back cameras for downward nadir view and front/user
 * cameras for forward view when labels indicate facing direction.
 */
export function selectDefaultCameraPair(
  devices: VideoInputDeviceOption[],
): CameraPairSelection {
  if (devices.length === 0) {
    return {
      downwardDeviceId: null,
      forwardDeviceId: null,
      sharedSingleCamera: false,
    };
  }

  if (devices.length === 1) {
    return {
      downwardDeviceId: devices[0].deviceId,
      forwardDeviceId: devices[0].deviceId,
      sharedSingleCamera: true,
    };
  }

  const rearRegex = /(back|rear|environment|world|wide)/i;
  const frontRegex = /(front|user|facetime|selfie|integrated|webcam)/i;

  const rearCandidate = devices.find((d) => rearRegex.test(d.label));
  const frontCandidate = devices.find(
    (d) => frontRegex.test(d.label) && d.deviceId !== rearCandidate?.deviceId,
  );

  const downward = rearCandidate ?? devices[0];
  const forward =
    frontCandidate ?? devices.find((d) => d.deviceId !== downward.deviceId) ?? devices[1];

  return {
    downwardDeviceId: downward.deviceId,
    forwardDeviceId: forward.deviceId,
    sharedSingleCamera: false,
  };
}

/**
 * Converts RGBA ImageData buffer into a compact grayscale luma array (0..255).
 */
export function rgbaToGrayscale(rgba: Uint8ClampedArray): Uint8Array {
  const pixelCount = Math.floor(rgba.length / 4);
  const gray = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    // Rec. 601 luminance approximation
    gray[i] = Math.round(
      rgba[offset] * 0.299 + rgba[offset + 1] * 0.587 + rgba[offset + 2] * 0.114,
    );
  }
  return gray;
}

/**
 * Computes real-time visual input metrics (brightness, visual feature/edge sharpness,
 * and frame-to-frame optical motion delta) from grayscale pixel buffers.
 */
export function analyzeGrayscaleFrame(
  gray: Uint8Array,
  prevGray: Uint8Array | null,
  width: number,
  height: number,
  timestampMs: number,
): VisualFrameMetrics {
  const count = Math.min(gray.length, width * height);
  if (count === 0 || width < 2 || height < 2) {
    return {
      brightnessPct: 0,
      featureScorePct: 0,
      motionDeltaPct: 0,
      width,
      height,
      updatedAtMs: timestampMs,
    };
  }

  let lumaSum = 0;
  for (let i = 0; i < count; i++) {
    lumaSum += gray[i];
  }
  const brightnessPct = Math.round((lumaSum / (count * 255)) * 100);

  // Horizontal + vertical gradient magnitude as visual feature richness indicator
  let gradSum = 0;
  let gradSamples = 0;
  for (let y = 0; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width - 1; x++) {
      const idx = rowOffset + x;
      const dx = Math.abs(gray[idx + 1] - gray[idx]);
      const dy = Math.abs(gray[idx + width] - gray[idx]);
      gradSum += dx + dy;
      gradSamples += 1;
    }
  }
  // Normalize: average combined gradient of ~50/510 represents strong outdoor texture
  const avgGrad = gradSamples > 0 ? gradSum / gradSamples : 0;
  const featureScorePct = Math.min(100, Math.round((avgGrad / 52) * 100));

  let motionDeltaPct = 0;
  if (prevGray && prevGray.length === gray.length) {
    let diffSum = 0;
    for (let i = 0; i < count; i++) {
      diffSum += Math.abs(gray[i] - prevGray[i]);
    }
    const avgDiff = diffSum / count;
    // Average pixel change of ~35/255 corresponds to 100% rapid camera motion
    motionDeltaPct = Math.min(100, Math.round((avgDiff / 35) * 100));
  }

  return {
    brightnessPct,
    featureScorePct,
    motionDeltaPct,
    width,
    height,
    updatedAtMs: timestampMs,
  };
}

/**
 * Formats getUserMedia errors into clear, actionable messages for users.
 */
export function formatCameraError(error: unknown): string {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'Camera access requires a secure browser context (HTTPS or localhost) with MediaDevices support.';
  }

  const errObj = error as { name?: string; message?: string } | null;
  const name = errObj?.name ?? '';

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was denied. Allow camera access in your browser settings and try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera device was detected on this machine.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Camera is currently in use by another application or could not be opened.';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'Selected camera does not support the requested constraints. Try choosing another device.';
    case 'SecurityError':
      return 'Camera access is blocked by browser security policy.';
    default:
      return errObj?.message
        ? `Unable to open camera: ${errObj.message}`
        : 'Unable to open camera stream.';
  }
}
