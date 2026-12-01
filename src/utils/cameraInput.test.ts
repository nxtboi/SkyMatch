import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeGrayscaleFrame,
  formatCameraError,
  rgbaToGrayscale,
  selectDefaultCameraPair,
} from './cameraInput';

test('selectDefaultCameraPair handles 0, 1, and 2+ cameras cleanly', () => {
  assert.deepEqual(selectDefaultCameraPair([]), {
    downwardDeviceId: null,
    forwardDeviceId: null,
    sharedSingleCamera: false,
  });

  assert.deepEqual(
    selectDefaultCameraPair([{ deviceId: 'cam-1', label: 'Built-in Camera' }]),
    {
      downwardDeviceId: 'cam-1',
      forwardDeviceId: 'cam-1',
      sharedSingleCamera: true,
    },
  );

  assert.deepEqual(
    selectDefaultCameraPair([
      { deviceId: 'front-1', label: 'Front User Camera' },
      { deviceId: 'rear-1', label: 'Back Environment Wide Camera' },
    ]),
    {
      downwardDeviceId: 'rear-1',
      forwardDeviceId: 'front-1',
      sharedSingleCamera: false,
    },
  );

  assert.deepEqual(
    selectDefaultCameraPair([
      { deviceId: 'usb-a', label: 'USB Capture 1' },
      { deviceId: 'usb-b', label: 'USB Capture 2' },
    ]),
    {
      downwardDeviceId: 'usb-a',
      forwardDeviceId: 'usb-b',
      sharedSingleCamera: false,
    },
  );
});

test('rgbaToGrayscale converts RGBA pixels using luminance weights', () => {
  const rgba = new Uint8ClampedArray([
    255, 255, 255, 255, // white -> 255
    0, 0, 0, 255, // black -> 0
  ]);
  const gray = rgbaToGrayscale(rgba);
  assert.equal(gray.length, 2);
  assert.equal(gray[0], 255);
  assert.equal(gray[1], 0);
});

test('analyzeGrayscaleFrame differentiates flat vs textured frames and detects motion', () => {
  const w = 8;
  const h = 8;
  const flatFrame = new Uint8Array(w * h).fill(128);
  const flatMetrics = analyzeGrayscaleFrame(flatFrame, flatFrame, w, h, 1000);
  assert.equal(flatMetrics.brightnessPct, 50);
  assert.equal(flatMetrics.featureScorePct, 0);
  assert.equal(flatMetrics.motionDeltaPct, 0);

  // High-contrast checkerboard pattern
  const checker = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      checker[y * w + x] = (x + y) % 2 === 0 ? 240 : 20;
    }
  }
  const texturedMetrics = analyzeGrayscaleFrame(checker, flatFrame, w, h, 2000);
  assert.ok(texturedMetrics.featureScorePct >= 80, `Expected high feature score, got ${texturedMetrics.featureScorePct}`);
  assert.ok(texturedMetrics.motionDeltaPct >= 80, `Expected high motion delta, got ${texturedMetrics.motionDeltaPct}`);
});

test('formatCameraError produces human-readable messages for standard DOMException names', () => {
  const origNavigator = globalThis.navigator;
  // Ensure mediaDevices exists for error name matching in Node test env
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia: async () => null } },
    configurable: true,
  });

  try {
    assert.match(formatCameraError({ name: 'NotAllowedError' }), /permission was denied/i);
    assert.match(formatCameraError({ name: 'NotFoundError' }), /No camera device/i);
    assert.match(formatCameraError({ name: 'NotReadableError' }), /in use/i);
    assert.match(formatCameraError({ name: 'OverconstrainedError' }), /constraints/i);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: origNavigator,
      configurable: true,
    });
  }
});
