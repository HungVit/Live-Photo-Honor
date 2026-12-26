import type { JpegSegmentInfo, ParsedJpeg } from './types.ts';

const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
const XMP_HEADER_STR = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_EXT_HEADER_STR = 'http://ns.adobe.com/xmp/extension/\0';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

export const XMP_HEADER_BYTES = encoder.encode(XMP_HEADER_STR);
const XMP_EXT_HEADER_BYTES = encoder.encode(XMP_EXT_HEADER_STR);

function startsWithBytes(
  data: Uint8Array,
  offset: number,
  prefix: Uint8Array,
  maxEnd: number,
): boolean {
  if (offset + prefix.length > maxEnd) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function isStandaloneMarker(marker: number): boolean {
  return (
    marker === 0x00 ||
    marker === 0x01 ||
    marker === 0xd8 ||
    marker === 0xd9 ||
    (marker >= 0xd0 && marker <= 0xd7)
  );
}

/**
 * Walks JPEG segments accurately (handling byte-stuffing and restart markers
 * inside entropy-coded SOS scans) so EXIF thumbnail EOI markers are never
 * mistaken for the primary image's EOI.
 */
export function parseJpeg(bytes: Uint8Array): ParsedJpeg {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return {
      valid: false,
      eoiEnd: 0,
      segments: [],
      hasExif: false,
      existingXmpXml: null,
      xmpSegmentCount: 0,
      cleanJpegLength: 0,
    };
  }

  const segments: JpegSegmentInfo[] = [
    { marker: 0xd8, start: 0, end: 2, kind: 'soi' },
  ];

  let offset = 2;
  let eoiEnd = 0;
  let hasExif = false;
  let existingXmpXml: string | null = null;
  let xmpSegmentCount = 0;

  while (offset < bytes.length - 1) {
    // Skip extra 0xFF padding bytes before marker
    while (offset < bytes.length - 1 && bytes[offset] === 0xff && bytes[offset + 1] === 0xff) {
      offset++;
    }

    if (offset >= bytes.length - 1 || bytes[offset] !== 0xff) {
      break;
    }

    const marker = bytes[offset + 1];

    if (marker === 0xd9) {
      eoiEnd = offset + 2;
      segments.push({ marker: 0xd9, start: offset, end: eoiEnd, kind: 'eoi' });
      break;
    }

    if (isStandaloneMarker(marker)) {
      segments.push({ marker, start: offset, end: offset + 2, kind: 'other' });
      offset += 2;
      continue;
    }

    if (offset + 4 > bytes.length) {
      break;
    }

    const segLength = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLength < 2) {
      break;
    }

    const segEnd = Math.min(bytes.length, offset + 2 + segLength);
    const dataStart = offset + 4;
    let kind: JpegSegmentInfo['kind'] = 'other';

    if (marker === 0xe1) {
      if (startsWithBytes(bytes, dataStart, EXIF_HEADER, segEnd)) {
        kind = 'exif';
        hasExif = true;
      } else if (startsWithBytes(bytes, dataStart, XMP_HEADER_BYTES, segEnd)) {
        kind = 'xmp';
        xmpSegmentCount++;
        if (existingXmpXml === null) {
          existingXmpXml = decoder.decode(
            bytes.subarray(dataStart + XMP_HEADER_BYTES.length, segEnd),
          );
        }
      } else if (startsWithBytes(bytes, dataStart, XMP_EXT_HEADER_BYTES, segEnd)) {
        kind = 'xmp-ext';
      }
    } else if (marker === 0xda) {
      kind = 'sos';
    }

    segments.push({ marker, start: offset, end: segEnd, kind });

    if (marker !== 0xda) {
      offset = segEnd;
      continue;
    }

    // Entropy-coded scan data after SOS header: scan until an unstuffed non-RST marker
    let scanPos = segEnd;
    let foundEoi = false;
    let nextMarkerPos = -1;

    while (scanPos < bytes.length - 1) {
      if (bytes[scanPos] !== 0xff) {
        scanPos++;
        continue;
      }

      // Skip consecutive 0xFF fill bytes
      let ffEnd = scanPos;
      while (ffEnd + 1 < bytes.length && bytes[ffEnd + 1] === 0xff) {
        ffEnd++;
      }
      if (ffEnd + 1 >= bytes.length) {
        break;
      }

      const nextByte = bytes[ffEnd + 1];
      if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
        // Byte stuffing (0xFF 0x00) or restart marker (RST0..RST7)
        scanPos = ffEnd + 2;
        continue;
      }

      if (nextByte === 0xd9) {
        eoiEnd = ffEnd + 2;
        segments.push({ marker: 0xd9, start: ffEnd, end: eoiEnd, kind: 'eoi' });
        foundEoi = true;
        break;
      }

      // Progressive JPEGs can have another marker (e.g. DHT/SOS) after a scan
      nextMarkerPos = ffEnd;
      break;
    }

    if (foundEoi) {
      break;
    }

    if (nextMarkerPos !== -1) {
      offset = nextMarkerPos;
    } else {
      break;
    }
  }

  // Fallback for quirky camera JPEGs where strict marker walking stopped early
  if (eoiEnd === 0 && segments.some((s) => s.kind === 'sos')) {
    const sosSeg = [...segments].reverse().find((s) => s.kind === 'sos');
    const searchStart = sosSeg ? sosSeg.end : 2;
    for (let i = searchStart; i < bytes.length - 1; i++) {
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
        eoiEnd = i + 2;
        segments.push({ marker: 0xd9, start: i, end: eoiEnd, kind: 'eoi' });
        break;
      }
    }
  }

  return {
    valid: eoiEnd > 0,
    eoiEnd,
    segments,
    hasExif,
    existingXmpXml,
    xmpSegmentCount,
    cleanJpegLength: eoiEnd,
  };
}

/**
 * Rebuilds a clean primary JPEG (0..eoiEnd) with all existing primary XMP APP1
 * segments replaced by a single new XMP APP1 segment positioned right after
 * EXIF (or right after SOI if no EXIF segment exists).
 */
export function injectXmpIntoJpeg(
  sourceBytes: Uint8Array,
  parsed: ParsedJpeg,
  xmpXml: string,
): Uint8Array {
  if (!parsed.valid || parsed.eoiEnd <= 2) {
    throw new Error('Không thể đọc cấu trúc JPEG hợp lệ.');
  }

  const xmpXmlBytes = encoder.encode(xmpXml);
  const app1PayloadLength = 2 + XMP_HEADER_BYTES.length + xmpXmlBytes.length;
  if (app1PayloadLength > 0xffff) {
    throw new Error('Gói metadata XMP vượt quá giới hạn 64KB của JPEG APP1.');
  }

  const xmpSegment = new Uint8Array(2 + app1PayloadLength);
  xmpSegment[0] = 0xff;
  xmpSegment[1] = 0xe1;
  xmpSegment[2] = (app1PayloadLength >> 8) & 0xff;
  xmpSegment[3] = app1PayloadLength & 0xff;
  xmpSegment.set(XMP_HEADER_BYTES, 4);
  xmpSegment.set(xmpXmlBytes, 4 + XMP_HEADER_BYTES.length);

  // Determine insertion anchor: after the EXIF APP1 segment if present, else right after SOI
  const exifSeg = parsed.segments.find((s) => s.kind === 'exif');
  const insertAfterOffset = exifSeg ? exifSeg.end : 2;

  // Collect byte ranges from 0..eoiEnd, omitting old primary XMP segments
  const excludedRanges = parsed.segments
    .filter((s) => s.kind === 'xmp')
    .map((s) => ({ start: s.start, end: s.end }))
    .sort((a, b) => a.start - b.start);

  const chunks: Uint8Array[] = [];
  let cursor = 0;
  let inserted = false;

  const pushSlice = (from: number, to: number) => {
    if (to <= from) return;
    if (!inserted && insertAfterOffset >= from && insertAfterOffset <= to) {
      if (insertAfterOffset > from) {
        chunks.push(sourceBytes.subarray(from, insertAfterOffset));
      }
      chunks.push(xmpSegment);
      inserted = true;
      if (to > insertAfterOffset) {
        chunks.push(sourceBytes.subarray(insertAfterOffset, to));
      }
    } else {
      chunks.push(sourceBytes.subarray(from, to));
    }
  };

  for (const range of excludedRanges) {
    pushSlice(cursor, range.start);
    if (!inserted && insertAfterOffset >= range.start && insertAfterOffset <= range.end) {
      chunks.push(xmpSegment);
      inserted = true;
    }
    cursor = range.end;
  }

  pushSlice(cursor, parsed.eoiEnd);
  if (!inserted) {
    // Fallback: insert right after SOI
    const total = chunks.reduce((acc, c) => acc + c.length, 0) + xmpSegment.length;
    const out = new Uint8Array(total);
    let pos = 0;
    const soi = sourceBytes.subarray(0, 2);
    out.set(soi, pos);
    pos += 2;
    out.set(xmpSegment, pos);
    pos += xmpSegment.length;
    // Note: if fallback triggered, chunks already includes SOI; rebuild cleanly
    void out;
    chunks.splice(1, 0, xmpSegment);
  }

  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(totalLength);
  let writePos = 0;
  for (const chunk of chunks) {
    result.set(chunk, writePos);
    writePos += chunk.length;
  }
  return result;
}
