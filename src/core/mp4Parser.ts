import type { HonorMarkersInfo, Mp4Info } from './types.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder('ascii');

const MARKER_CWMV2 = encoder.encode('HiHonor_CWMV2');
const MARKER_OFFLINE = encoder.encode('HiHonor_OfflineData');
const MARKER_LIVE = encoder.encode('LIVE_');
const FTYP_BYTES = encoder.encode('ftyp');

function isValidBoxType(bytes: Uint8Array, offset: number): boolean {
  if (offset + 4 > bytes.length) return false;
  // Stop if we hit HONOR's trailing LIVE_ marker
  if (
    bytes[offset] === 0x4c &&
    bytes[offset + 1] === 0x49 &&
    bytes[offset + 2] === 0x56 &&
    bytes[offset + 3] === 0x45 &&
    offset + 4 < bytes.length &&
    bytes[offset + 4] === 0x5f
  ) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    const b = bytes[offset + i];
    const isAlphaNum =
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b === 0x5f ||
      b === 0x20 ||
      b === 0x2d;
    if (!isAlphaNum) return false;
  }
  return true;
}

function indexOfBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
  fromIndex = 0,
): number {
  const limit = haystack.length - needle.length;
  outer: for (let i = Math.max(0, fromIndex); i <= limit; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function lastIndexOfBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
  fromIndex = 0,
): number {
  const start = Math.max(0, fromIndex);
  outer: for (let i = haystack.length - needle.length; i >= start; i--) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function isPrintableAscii4(bytes: Uint8Array, offset: number): boolean {
  if (offset + 4 > bytes.length) return false;
  for (let i = 0; i < 4; i++) {
    const b = bytes[offset + i];
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  return decoder.decode(bytes.subarray(start, start + len));
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint64BE(bytes: Uint8Array, offset: number): number {
  const hi = readUint32BE(bytes, offset);
  const lo = readUint32BE(bytes, offset + 4);
  return hi * 4294967296 + lo;
}

export function detectHonorMarkers(
  bytes: Uint8Array,
  searchFrom = 0,
): HonorMarkersInfo {
  const cwmv2Pos = indexOfBytes(bytes, MARKER_CWMV2, searchFrom);
  const offlinePos = indexOfBytes(bytes, MARKER_OFFLINE, searchFrom);
  const liveSearchStart = Math.max(searchFrom, bytes.length - 4096);
  const livePos = lastIndexOfBytes(bytes, MARKER_LIVE, liveSearchStart);

  let liveTrailerText: string | null = null;
  if (livePos !== -1) {
    const raw = bytes.subarray(livePos, Math.min(bytes.length, livePos + 64));
    let cleaned = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch >= 0x20 && ch <= 0x7e) cleaned += String.fromCharCode(ch);
      else break;
    }
    liveTrailerText = cleaned || 'LIVE_';
  }

  return {
    hasHiHonorCwmv2: cwmv2Pos !== -1,
    hiHonorCwmv2Offset: cwmv2Pos !== -1 ? cwmv2Pos : null,
    hasHiHonorOfflineData: offlinePos !== -1,
    hiHonorOfflineDataOffset: offlinePos !== -1 ? offlinePos : null,
    hasLiveTrailer: livePos !== -1,
    liveTrailerOffset: livePos !== -1 ? livePos : null,
    liveTrailerText,
  };
}

function parseMoovDetails(
  bytes: Uint8Array,
  moovStart: number,
  moovEnd: number,
): { durationSec: number | null; videoCodec: string | null } {
  let durationSec: number | null = null;
  let videoCodec: string | null = null;

  // Walk direct children of moov to find mvhd
  let pos = moovStart + 8;
  while (pos + 8 <= moovEnd) {
    const size = readUint32BE(bytes, pos);
    if (size < 8 || pos + size > moovEnd) break;
    const type = readAscii(bytes, pos + 4, 4);
    if (type === 'mvhd' && pos + 28 <= moovEnd) {
      const version = bytes[pos + 8];
      if (version === 0 && pos + 28 <= pos + size) {
        const timescale = readUint32BE(bytes, pos + 20);
        const duration = readUint32BE(bytes, pos + 24);
        if (timescale > 0) {
          durationSec = Math.round((duration / timescale) * 100) / 100;
        }
      } else if (version === 1 && pos + 40 <= pos + size) {
        const timescale = readUint32BE(bytes, pos + 28);
        const duration = readUint64BE(bytes, pos + 32);
        if (timescale > 0) {
          durationSec = Math.round((duration / timescale) * 100) / 100;
        }
      }
      break;
    }
    pos += size;
  }

  // Quick scan inside moov for common video codec FourCCs (hvc1, hev1, avc1, vp09, av01)
  const codecs = ['hvc1', 'hev1', 'avc1', 'av01', 'vp09'];
  const moovSlice = bytes.subarray(moovStart, moovEnd);
  for (const codec of codecs) {
    if (indexOfBytes(moovSlice, encoder.encode(codec), 0) !== -1) {
      videoCodec = codec === 'hvc1' || codec === 'hev1' ? 'HEVC (H.265)' : codec === 'avc1' ? 'H.264' : codec.toUpperCase();
      break;
    }
  }

  return { durationSec, videoCodec };
}

/**
 * Locates an embedded MP4 container at or after `searchFrom` (typically the JPEG EOI)
 * and walks top-level ISO BMFF boxes so proprietary prefix headers (HiHonor_CWMV2)
 * and proprietary trailers (LIVE_...) are cleanly excluded.
 */
export function extractEmbeddedMp4(
  bytes: Uint8Array,
  searchFrom: number,
): Mp4Info | null {
  let cursor = Math.max(4, searchFrom);

  while (cursor <= bytes.length - 8) {
    const ftypIdx = indexOfBytes(bytes, FTYP_BYTES, cursor);
    if (ftypIdx === -1) return null;

    const mp4Start = ftypIdx - 4;
    if (mp4Start < searchFrom) {
      cursor = ftypIdx + 4;
      continue;
    }

    const ftypSize = readUint32BE(bytes, mp4Start);
    if (
      ftypSize < 16 ||
      ftypSize > 4096 ||
      mp4Start + ftypSize > bytes.length ||
      !isPrintableAscii4(bytes, ftypIdx + 4)
    ) {
      cursor = ftypIdx + 4;
      continue;
    }

    const majorBrand = readAscii(bytes, ftypIdx + 4, 4);
    const boxes: string[] = [];
    let pos = mp4Start;
    let hasMoov = false;
    let hasMdat = false;
    let durationSec: number | null = null;
    let videoCodec: string | null = null;

    while (pos + 8 <= bytes.length) {
      let boxSize = readUint32BE(bytes, pos);
      if (!isValidBoxType(bytes, pos + 4)) {
        break;
      }
      const boxType = readAscii(bytes, pos + 4, 4);

      if (boxSize === 1) {
        if (pos + 16 > bytes.length) break;
        boxSize = readUint64BE(bytes, pos + 8);
      } else if (boxSize === 0) {
        // Box extends to EOF unless a LIVE_ trailer sits at the very end
        const liveIdx = lastIndexOfBytes(bytes, MARKER_LIVE, pos + 8);
        boxSize = liveIdx !== -1 ? liveIdx - pos : bytes.length - pos;
      }

      if (boxSize < 8 || pos + boxSize > bytes.length) {
        break;
      }

      boxes.push(boxType);
      if (boxType === 'moov') {
        hasMoov = true;
        const details = parseMoovDetails(bytes, pos, pos + boxSize);
        durationSec = details.durationSec;
        videoCodec = details.videoCodec;
      } else if (boxType === 'mdat') {
        hasMdat = true;
      }

      pos += boxSize;
    }

    if (boxes.length >= 2 && (hasMoov || hasMdat)) {
      return {
        start: mp4Start,
        end: pos,
        length: pos - mp4Start,
        majorBrand,
        boxes,
        hasMoov,
        hasMdat,
        durationSec,
        videoCodec,
        strippedTrailingBytes: bytes.length - pos,
      };
    }

    cursor = ftypIdx + 4;
  }

  return null;
}

/**
 * Validates a standalone MP4 file uploaded for manual JPG + MP4 pairing.
 */
export function inspectStandaloneMp4(bytes: Uint8Array): Mp4Info | null {
  return extractEmbeddedMp4(bytes, 0);
}
