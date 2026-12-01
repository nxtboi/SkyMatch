import type { LatLon } from '../types/skymatch';

function readUint16(view: DataView, offset: number, littleEndian: boolean): number {
  if (offset + 2 > view.byteLength) return 0;
  return view.getUint16(offset, littleEndian);
}

function readUint32(view: DataView, offset: number, littleEndian: boolean): number {
  if (offset + 4 > view.byteLength) return 0;
  return view.getUint32(offset, littleEndian);
}

function readRational(view: DataView, offset: number, littleEndian: boolean): number | null {
  if (offset + 8 > view.byteLength) return null;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  if (den === 0) return null;
  return num / den;
}

function readAsciiChar(view: DataView, offset: number): string {
  if (offset >= view.byteLength) return '';
  return String.fromCharCode(view.getUint8(offset)).toUpperCase();
}

function parseDmsRationals(
  view: DataView,
  tiffStart: number,
  valueOffset: number,
  littleEndian: boolean,
): number | null {
  const base = tiffStart + valueOffset;
  const deg = readRational(view, base, littleEndian);
  const min = readRational(view, base + 8, littleEndian);
  const sec = readRational(view, base + 16, littleEndian);
  if (deg === null || min === null || sec === null) return null;
  const dec = deg + min / 60 + sec / 3600;
  return Number.isFinite(dec) ? dec : null;
}

/**
 * Extracts WGS-84 GPS coordinates from a JPEG ArrayBuffer's EXIF APP1 header.
 * Returns null if the buffer is not a JPEG or contains no valid GPS metadata.
 */
export function extractExifGpsFromBuffer(buffer: ArrayBuffer): LatLon | null {
  if (buffer.byteLength < 12) return null;
  const view = new DataView(buffer);

  // Verify JPEG SOI marker (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) return null;

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);

    // Stop scanning at Start of Scan (0xDA) or End of Image (0xD9)
    if (marker === 0xda || marker === 0xd9) break;

    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) break;

    // APP1 marker (0xE1) with "Exif\0\0" header
    if (
      marker === 0xe1 &&
      segmentLength >= 16 &&
      view.getUint32(offset + 4, false) === 0x45786966 && // "Exif"
      view.getUint16(offset + 8, false) === 0x0000
    ) {
      const tiffStart = offset + 10;
      const byteOrder = view.getUint16(tiffStart, false);
      const littleEndian = byteOrder === 0x4949; // "II"
      if (!littleEndian && byteOrder !== 0x4d4d) {
        return null;
      }

      const firstIfdOffset = readUint32(view, tiffStart + 4, littleEndian);
      const ifd0Start = tiffStart + firstIfdOffset;
      if (ifd0Start + 2 > view.byteLength) return null;

      const entryCount = readUint16(view, ifd0Start, littleEndian);
      let gpsIfdOffset: number | null = null;

      for (let i = 0; i < entryCount; i++) {
        const entryOffset = ifd0Start + 2 + i * 12;
        if (entryOffset + 12 > view.byteLength) break;
        const tag = readUint16(view, entryOffset, littleEndian);
        if (tag === 0x8825) {
          // GPSInfoIFDPointer
          gpsIfdOffset = readUint32(view, entryOffset + 8, littleEndian);
          break;
        }
      }

      if (gpsIfdOffset === null) return null;

      const gpsStart = tiffStart + gpsIfdOffset;
      if (gpsStart + 2 > view.byteLength) return null;

      const gpsEntryCount = readUint16(view, gpsStart, littleEndian);
      let latRef = 'N';
      let lonRef = 'E';
      let latVal: number | null = null;
      let lonVal: number | null = null;

      for (let i = 0; i < gpsEntryCount; i++) {
        const entryOffset = gpsStart + 2 + i * 12;
        if (entryOffset + 12 > view.byteLength) break;
        const tag = readUint16(view, entryOffset, littleEndian);
        const type = readUint16(view, entryOffset + 2, littleEndian);
        const count = readUint32(view, entryOffset + 4, littleEndian);

        if (tag === 0x0001 && type === 2) {
          // GPSLatitudeRef ('N' or 'S')
          latRef = readAsciiChar(view, entryOffset + 8);
        } else if (tag === 0x0002 && type === 5 && count >= 3) {
          // GPSLatitude (3 RATIONALs)
          const valOff = readUint32(view, entryOffset + 8, littleEndian);
          latVal = parseDmsRationals(view, tiffStart, valOff, littleEndian);
        } else if (tag === 0x0003 && type === 2) {
          // GPSLongitudeRef ('E' or 'W')
          lonRef = readAsciiChar(view, entryOffset + 8);
        } else if (tag === 0x0004 && type === 5 && count >= 3) {
          // GPSLongitude (3 RATIONALs)
          const valOff = readUint32(view, entryOffset + 8, littleEndian);
          lonVal = parseDmsRationals(view, tiffStart, valOff, littleEndian);
        }
      }

      if (latVal === null || lonVal === null) return null;

      const lat = latRef === 'S' ? -latVal : latVal;
      const lon = lonRef === 'W' ? -lonVal : lonVal;

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -85 ||
        lat > 85 ||
        lon < -180 ||
        lon > 180 ||
        (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
      ) {
        return null;
      }

      return {
        lat: Number(lat.toFixed(7)),
        lon: Number(lon.toFixed(7)),
      };
    }

    offset += 2 + segmentLength;
  }

  return null;
}

/**
 * Reads the header slice of an uploaded File and extracts EXIF GPS coordinates if present.
 */
export async function extractExifGpsFromFile(file: File): Promise<LatLon | null> {
  try {
    const slice = file.slice(0, 262_144);
    const buffer = await slice.arrayBuffer();
    return extractExifGpsFromBuffer(buffer);
  } catch {
    return null;
  }
}
