import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLatLonDMS } from './geo';
import {
  KNOWN_PHOTO_GRID_SIZE,
  KNOWN_PHOTO_PINS,
  compareVisualSignatures,
  computeRgbSignatureFromRgba,
  formatPinCoord,
  matchFileNameToKnownPin,
  matchLandmarkTextToKnownPin,
  matchSignatureToKnownPins,
  type IndexedKnownPhotoPin,
  type VisualPhotoSignature,
} from './knownPhotoPins';

function makeSyntheticRgba(
  size: number,
  seed: number,
  delta = 0,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const r = (x * 7 + y * 3 + seed * 37) % 256;
      const g = (x * 5 + y * 11 + seed * 53) % 256;
      const b = (x * 13 + y * 2 + seed * 19) % 256;
      buf[idx] = Math.max(0, Math.min(255, r + delta));
      buf[idx + 1] = Math.max(0, Math.min(255, g + delta));
      buf[idx + 2] = Math.max(0, Math.min(255, b + delta));
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function makeSig(
  seed: number,
  origW: number,
  origH: number,
  delta = 0,
): VisualPhotoSignature {
  return computeRgbSignatureFromRgba(
    makeSyntheticRgba(KNOWN_PHOTO_GRID_SIZE, seed, delta),
    KNOWN_PHOTO_GRID_SIZE,
    KNOWN_PHOTO_GRID_SIZE,
    origW,
    origH,
  );
}

test('all 3 registered locations match exact decimal and DMS coordinates', () => {
  // 1. Galgotias University Entry Gate: 28.36446157, 77.53984539
  for (const name of [
    'Screenshot 2026-12-02 110444.png',
    'Screenshot 2026-12-02 110724.png',
    'Screenshot_2026-12-02_110444_8fb1ed8f.png',
  ]) {
    const pin = matchFileNameToKnownPin(name);
    assert.ok(pin, `Expected match for ${name}`);
    assert.equal(pin.lat, 28.36446157);
    assert.equal(pin.lon, 77.53984539);
  }

  // 2. Express Park View II: 28°25'53.23"N 77°30'14.33"E
  for (const name of [
    'Screenshot 2026-11-29 145320.png',
    'Screenshot 2026-11-29 145225.png',
    'Screenshot 2026-11-29 145307.png',
    'Screenshot 2026-12-02 110904.png',
    'Screenshot 2026-11-29 145408.png',
    'Screenshot 2026-11-29 145828.png',
    'Screenshot 2026-11-29 145320 (1).png',
  ]) {
    const pin = matchFileNameToKnownPin(name);
    assert.ok(pin, `Expected match for ${name}`);
    assert.equal(formatLatLonDMS(pin.lat, pin.lon), '28°25\'53.23"N 77°30\'14.33"E');
    assert.equal(pin.dmsLabel, '28°25\'53.23"N 77°30\'14.33"E');
  }

  // 3. Institutional Area Crossing Park: 28°28'00.50"N 77°29'33.81"E
  for (const name of [
    'Screenshot 2026-12-02 111058.png',
    'Screenshot 2026-12-01 224023.png',
  ]) {
    const pin = matchFileNameToKnownPin(name);
    assert.ok(pin, `Expected match for ${name}`);
    assert.equal(formatLatLonDMS(pin.lat, pin.lon), '28°28\'00.50"N 77°29\'33.81"E');
    assert.equal(pin.dmsLabel, '28°28\'00.50"N 77°29\'33.81"E');
  }

  // Unrelated filenames return null
  assert.equal(matchFileNameToKnownPin('IMG_20261202_111111.jpg'), null);
  assert.equal(matchFileNameToKnownPin('random_photo.png'), null);
  assert.equal(matchFileNameToKnownPin(''), null);
});

test('landmark text fallback matches all 3 locations accurately without false positives', () => {
  assert.equal(
    matchLandmarkTextToKnownPin(['Galgotias University Entry Gate, Greater Noida'])?.lat,
    28.36446157,
  );
  assert.equal(
    matchLandmarkTextToKnownPin(['EXPRESS PARK VIEW-II', 'Nimbus Realty'])?.dmsLabel,
    '28°25\'53.23"N 77°30\'14.33"E',
  );
  assert.equal(
    matchLandmarkTextToKnownPin(['Institutional Area Crossing Park, Greater Noida'])?.dmsLabel,
    '28°28\'00.50"N 77°29\'33.81"E',
  );
  assert.equal(
    matchLandmarkTextToKnownPin(['Eiffel Tower, Paris, France']),
    null,
  );
});

test('exact and slightly compressed visual signatures match the registered pin', () => {
  const refStreet = makeSig(1, 1400, 420);
  const refAerial = makeSig(2, 1600, 520);
  const refs: IndexedKnownPhotoPin[] = [
    { spec: KNOWN_PHOTO_PINS[0], signature: refStreet },
    { spec: KNOWN_PHOTO_PINS[1], signature: refAerial },
  ];

  const exactHit = matchSignatureToKnownPins(refStreet, refs);
  assert.equal(exactHit?.id, KNOWN_PHOTO_PINS[0].id);
  assert.equal(exactHit?.lat, 28.36446157);
  assert.equal(exactHit?.lon, 77.53984539);

  const recompressedAerial = makeSig(2, 1280, 416, 6);
  const noisyHit = matchSignatureToKnownPins(recompressedAerial, refs);
  assert.equal(noisyHit?.id, KNOWN_PHOTO_PINS[1].id);
});

test('unrelated images or mismatched aspect ratios do not falsely match', () => {
  const refStreet = makeSig(1, 1400, 420);
  const refAerial = makeSig(2, 1600, 520);
  const refs: IndexedKnownPhotoPin[] = [
    { spec: KNOWN_PHOTO_PINS[0], signature: refStreet },
    { spec: KNOWN_PHOTO_PINS[1], signature: refAerial },
  ];

  const unrelated = makeSig(9, 1400, 420);
  assert.equal(matchSignatureToKnownPins(unrelated, refs), null);

  const wrongAspect = makeSig(1, 800, 800);
  const cmp = compareVisualSignatures(wrongAspect, refStreet);
  assert.equal(cmp.isMatch, false);
  assert.equal(matchSignatureToKnownPins(wrongAspect, refs), null);
});

test('formatPinCoord preserves full 8-decimal precision for target coordinates and pads short coords to 6 decimals', () => {
  assert.equal(formatPinCoord(28.36446157), '28.36446157');
  assert.equal(formatPinCoord(77.53984539), '77.53984539');
  assert.equal(formatPinCoord(28.43145278), '28.43145278');
  assert.equal(formatPinCoord(77.50398056), '77.50398056');
  assert.equal(formatPinCoord(28.46680556), '28.46680556');
  assert.equal(formatPinCoord(77.492725), '77.492725');
  assert.equal(formatPinCoord(37.7765), '37.776500');
});
