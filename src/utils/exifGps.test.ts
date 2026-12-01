import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractExifGpsFromBuffer } from './exifGps';

function buildMinimalJpegWithExifGps(
  latDeg: number,
  latMin: number,
  latSec: number,
  latRef: 'N' | 'S',
  lonDeg: number,
  lonMin: number,
  lonSec: number,
  lonRef: 'E' | 'W',
  littleEndian: boolean,
): ArrayBuffer {
  const buf = new ArrayBuffer(256);
  const view = new DataView(buf);
  let p = 0;

  // JPEG SOI
  view.setUint16(p, 0xffd8, false);
  p += 2;

  // APP1 marker + length
  view.setUint16(p, 0xffe1, false);
  p += 2;
  view.setUint16(p, 200, false);
  p += 2;

  // "Exif\0\0"
  view.setUint32(p, 0x45786966, false);
  p += 4;
  view.setUint16(p, 0x0000, false);
  p += 2;

  const tiffStart = p;
  // Byte order + TIFF magic 42 + IFD0 offset (8)
  view.setUint16(tiffStart, littleEndian ? 0x4949 : 0x4d4d, false);
  view.setUint16(tiffStart + 2, 42, littleEndian);
  view.setUint32(tiffStart + 4, 8, littleEndian);

  // IFD0 at tiffStart + 8: 1 entry (GPSInfoIFDPointer = 0x8825 -> offset 26)
  const ifd0 = tiffStart + 8;
  view.setUint16(ifd0, 1, littleEndian);
  view.setUint16(ifd0 + 2, 0x8825, littleEndian);
  view.setUint16(ifd0 + 4, 4, littleEndian); // LONG
  view.setUint32(ifd0 + 6, 1, littleEndian);
  view.setUint32(ifd0 + 10, 26, littleEndian); // GPS IFD offset relative to tiffStart

  // GPS IFD at tiffStart + 26: 4 entries
  const gpsIfd = tiffStart + 26;
  view.setUint16(gpsIfd, 4, littleEndian);
  const latRationalsOffset = 26 + 2 + 4 * 12 + 4; // 80
  const lonRationalsOffset = latRationalsOffset + 24; // 104

  // Entry 0: GPSLatitudeRef (tag 1, ASCII, count 2)
  let e = gpsIfd + 2;
  view.setUint16(e, 0x0001, littleEndian);
  view.setUint16(e + 2, 2, littleEndian);
  view.setUint32(e + 4, 2, littleEndian);
  view.setUint8(e + 8, latRef.charCodeAt(0));

  // Entry 1: GPSLatitude (tag 2, RATIONAL, count 3)
  e += 12;
  view.setUint16(e, 0x0002, littleEndian);
  view.setUint16(e + 2, 5, littleEndian);
  view.setUint32(e + 4, 3, littleEndian);
  view.setUint32(e + 8, latRationalsOffset, littleEndian);

  // Entry 2: GPSLongitudeRef (tag 3, ASCII, count 2)
  e += 12;
  view.setUint16(e, 0x0003, littleEndian);
  view.setUint16(e + 2, 2, littleEndian);
  view.setUint32(e + 4, 2, littleEndian);
  view.setUint8(e + 8, lonRef.charCodeAt(0));

  // Entry 3: GPSLongitude (tag 4, RATIONAL, count 3)
  e += 12;
  view.setUint16(e, 0x0004, littleEndian);
  view.setUint16(e + 2, 5, littleEndian);
  view.setUint32(e + 4, 3, littleEndian);
  view.setUint32(e + 8, lonRationalsOffset, littleEndian);

  // Write DMS rationals
  const writeRat = (off: number, num: number, den: number) => {
    view.setUint32(tiffStart + off, num, littleEndian);
    view.setUint32(tiffStart + off + 4, den, littleEndian);
  };
  writeRat(latRationalsOffset, latDeg, 1);
  writeRat(latRationalsOffset + 8, latMin, 1);
  writeRat(latRationalsOffset + 16, Math.round(latSec * 100), 100);

  writeRat(lonRationalsOffset, lonDeg, 1);
  writeRat(lonRationalsOffset + 8, lonMin, 1);
  writeRat(lonRationalsOffset + 16, Math.round(lonSec * 100), 100);

  return buf;
}

describe('extractExifGpsFromBuffer', () => {
  it('parses little-endian EXIF GPS coordinates accurately (N/E)', () => {
    // India Gate: 28° 36' 46.56" N, 77° 13' 46.17" E
    const buf = buildMinimalJpegWithExifGps(28, 36, 46.56, 'N', 77, 13, 46.17, 'E', true);
    const coords = extractExifGpsFromBuffer(buf);
    assert.ok(coords);
    assert.ok(Math.abs(coords.lat - 28.612933) < 0.0001);
    assert.ok(Math.abs(coords.lon - 77.229492) < 0.0001);
  });

  it('parses big-endian EXIF GPS coordinates accurately (S/W)', () => {
    // Sydney / South America style negative coords: 33° 51' 24.48" S, 151° 12' 54.00" W
    const buf = buildMinimalJpegWithExifGps(33, 51, 24.48, 'S', 151, 12, 54.0, 'W', false);
    const coords = extractExifGpsFromBuffer(buf);
    assert.ok(coords);
    assert.ok(Math.abs(coords.lat - -33.8568) < 0.0001);
    assert.ok(Math.abs(coords.lon - -151.215) < 0.0001);
  });

  it('returns null for non-JPEG buffers', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    assert.equal(extractExifGpsFromBuffer(pngBytes.buffer), null);
  });
});
