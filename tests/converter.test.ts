import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertLivePhoto,
  createMotionPhotoFromPair,
  inspectLivePhotoFile,
} from '../src/core/converter.ts';
import { parseJpeg } from '../src/core/jpegParser.ts';
import { buildZipArchive } from '../src/core/zip.ts';

const encoder = new TextEncoder();

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size, false);
  out.set(encoder.encode(type), 4);
  out.set(payload, 8);
  return out;
}

function buildSyntheticMp4(): Uint8Array {
  const ftypPayload = encoder.encode('mp42\x00\x00\x00\x00mp42isom');
  const ftyp = makeBox('ftyp', ftypPayload);

  // mvhd v0 box (timescale = 1000, duration = 3000 -> 3.0s)
  const mvhdPayload = new Uint8Array(100);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(12, 1000, false); // timescale at payload+12 (box+20)
  mvhdView.setUint32(16, 3000, false); // duration at payload+16 (box+24)
  const mvhd = makeBox('mvhd', mvhdPayload);

  // Dummy codec marker hvc1 inside moov
  const udta = makeBox('udta', encoder.encode('hvc1'));
  const moov = makeBox('moov', concatBytes(mvhd, udta));
  const mdat = makeBox('mdat', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

  return concatBytes(ftyp, moov, mdat);
}

function buildSyntheticJpeg(options?: {
  withExifThumbnailEoi?: boolean;
  existingXmp?: string;
}): Uint8Array {
  const soi = new Uint8Array([0xff, 0xd8]);

  const segments: Uint8Array[] = [soi];

  if (options?.withExifThumbnailEoi) {
    // Exif APP1 containing an embedded thumbnail FF D8 ... FF D9
    const exifHeader = encoder.encode('Exif\0\0');
    const fakeTiffAndThumb = new Uint8Array([
      0x49, 0x49, 0x2a, 0x00, 0xff, 0xd8, 0x11, 0x22, 0xff, 0xd9, 0x00,
    ]);
    const payloadLen = 2 + exifHeader.length + fakeTiffAndThumb.length;
    const app1 = new Uint8Array(2 + payloadLen);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1[2] = (payloadLen >> 8) & 0xff;
    app1[3] = payloadLen & 0xff;
    app1.set(exifHeader, 4);
    app1.set(fakeTiffAndThumb, 4 + exifHeader.length);
    segments.push(app1);
  }

  if (options?.existingXmp) {
    const xmpHeader = encoder.encode('http://ns.adobe.com/xap/1.0/\0');
    const xmlBytes = encoder.encode(options.existingXmp);
    const payloadLen = 2 + xmpHeader.length + xmlBytes.length;
    const app1 = new Uint8Array(2 + payloadLen);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1[2] = (payloadLen >> 8) & 0xff;
    app1[3] = payloadLen & 0xff;
    app1.set(xmpHeader, 4);
    app1.set(xmlBytes, 4 + xmpHeader.length);
    segments.push(app1);
  }

  // SOS (0xFF 0xDA) + scan data containing stuffed 0xFF 0x00 and RST0 0xFF 0xD0 + true EOI 0xFF 0xD9
  const sos = new Uint8Array([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0xaa, 0xff, 0x00, 0xbb, 0xff, 0xd0, 0xcc, 0xff, 0xd9,
  ]);
  segments.push(sos);

  return concatBytes(...segments);
}

test('parses HONOR Moving Photo with EXIF thumbnail EOI, HiHonor_CWMV2, and LIVE_ trailer', () => {
  const jpeg = buildSyntheticJpeg({ withExifThumbnailEoi: true });
  const mp4 = buildSyntheticMp4();
  const cwmv2Prefix = encoder.encode('HiHonor_OfflineData\x00\x00HiHonor_CWMV2\x00\x00\x00\x01');
  const liveTrailer = encoder.encode('LIVE_00001234_HONOR');

  const honorFile = concatBytes(jpeg, cwmv2Prefix, mp4, liveTrailer);

  const inspection = inspectLivePhotoFile(honorFile, 'IMG_HONOR_001.jpg');
  assert.equal(inspection.format, 'honor-moving-photo');
  assert.equal(inspection.canConvert, true);
  assert.equal(inspection.alreadyCompatible, false);
  assert.equal(inspection.jpeg.eoiEnd, jpeg.length);
  assert.equal(inspection.honorMarkers.hasHiHonorCwmv2, true);
  assert.equal(inspection.honorMarkers.hasHiHonorOfflineData, true);
  assert.equal(inspection.honorMarkers.hasLiveTrailer, true);
  assert.equal(inspection.honorMarkers.liveTrailerText, 'LIVE_00001234_HONOR');
  assert.ok(inspection.mp4);
  assert.equal(inspection.mp4.length, mp4.length);
  assert.equal(inspection.mp4.durationSec, 3);
  assert.equal(inspection.mp4.videoCodec, 'HEVC (H.265)');
  assert.equal(inspection.mp4.strippedTrailingBytes, liveTrailer.length);

  const converted = convertLivePhoto(honorFile, 'IMG_HONOR_001.jpg', {
    mode: 'dual',
    preserveOriginalXmp: true,
  });

  assert.equal(converted.outputFileName, 'IMG_HONOR_001_tiktok.MP.jpg');
  assert.deepEqual(converted.outputMp4Bytes, mp4);
  assert.equal(converted.verifyOutput.alreadyCompatible, true);
  assert.equal(converted.verifyOutput.format, 'google-motion-photo');
  assert.equal(converted.verifyOutput.xmpAnalysis.hasMotionPhotoFlag, true);
  assert.equal(converted.verifyOutput.xmpAnalysis.hasMicroVideoFlag, true);
  assert.equal(converted.verifyOutput.xmpAnalysis.itemLength, mp4.length);
  assert.equal(converted.verifyOutput.xmpAnalysis.microVideoOffset, mp4.length);

  // Verify exact tail slice matches MP4 byte-for-byte
  const tailMp4 = converted.outputBytes.slice(
    converted.outputBytes.length - converted.verifyOutput.xmpAnalysis.itemLength!,
  );
  assert.deepEqual(tailMp4, mp4);

  // Verify EXIF was preserved
  assert.equal(converted.verifyOutput.jpeg.hasExif, true);
});

test('preserves existing XMP tags while replacing old motion tags', () => {
  const existingXmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:Camera="http://ns.google.com/photos/1.0/camera/" Camera:MicroVideo="1" Camera:MicroVideoOffset="999">
      <dc:creator><rdf:Seq><rdf:li>HONOR Camera</rdf:li></rdf:Seq></dc:creator>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`;

  const jpeg = buildSyntheticJpeg({ withExifThumbnailEoi: true, existingXmp });
  const mp4 = buildSyntheticMp4();
  const honorFile = concatBytes(jpeg, encoder.encode('HiHonor_CWMV2'), mp4, encoder.encode('LIVE_99'));

  const converted = convertLivePhoto(honorFile, 'photo.jpg', {
    mode: 'motion-photo-only',
    preserveOriginalXmp: true,
  });

  const reparsed = parseJpeg(converted.outputBytes);
  assert.ok(reparsed.existingXmpXml);
  assert.match(reparsed.existingXmpXml, /HONOR Camera/);
  assert.doesNotMatch(reparsed.existingXmpXml, /MicroVideoOffset="999"/);
  assert.match(reparsed.existingXmpXml, /Camera:MotionPhoto="1"/);
  assert.equal(converted.verifyOutput.xmpAnalysis.itemLength, mp4.length);
});

test('detects static JPEG without embedded MP4', () => {
  const staticJpeg = buildSyntheticJpeg({ withExifThumbnailEoi: false });
  const inspection = inspectLivePhotoFile(staticJpeg, 'static.jpg');
  assert.equal(inspection.format, 'static-jpeg');
  assert.equal(inspection.canConvert, false);
  assert.throws(() => convertLivePhoto(staticJpeg, 'static.jpg'));
});

test('createMotionPhotoFromPair bundles standalone JPG and MP4 cleanly', () => {
  const jpeg = buildSyntheticJpeg();
  const mp4 = buildSyntheticMp4();

  const result = createMotionPhotoFromPair(jpeg, mp4, 'cover.jpg');
  assert.equal(result.verifyOutput.format, 'google-motion-photo');
  assert.equal(result.verifyOutput.xmpAnalysis.itemLength, mp4.length);
  assert.deepEqual(
    result.outputBytes.slice(result.outputBytes.length - mp4.length),
    mp4,
  );
});

test('buildZipArchive produces valid PKZIP headers for batch download', () => {
  const zip = buildZipArchive([
    { name: 'a_tiktok.MP.jpg', data: new Uint8Array([1, 2, 3, 4]) },
    { name: 'b_tiktok.MP.jpg', data: new Uint8Array([5, 6, 7]) },
  ]);

  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50); // Local file header signature
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50); // EOCD signature
  assert.equal(view.getUint16(zip.length - 12, true), 2); // Total entries = 2
});

test('extracts embedded MP4 even when vendor ISOBMFF boxes sit between ftyp and moov', () => {
  const jpeg = buildSyntheticJpeg();
  const baseMp4 = buildSyntheticMp4();
  const vendorBox = makeBox('hono', encoder.encode('metadata'));
  const ftypLen = new DataView(baseMp4.buffer).getUint32(0, false);
  const mp4WithVendorBox = concatBytes(
    baseMp4.subarray(0, ftypLen),
    vendorBox,
    baseMp4.subarray(ftypLen),
  );
  const honorFile = concatBytes(
    jpeg,
    encoder.encode('HiHonor_CWMV2'),
    mp4WithVendorBox,
    encoder.encode('LIVE_8888'),
  );

  const converted = convertLivePhoto(honorFile, 'vendor_box.jpg');
  assert.equal(converted.outputMp4Bytes.length, mp4WithVendorBox.length);
  assert.equal(converted.verifyOutput.xmpAnalysis.itemLength, mp4WithVendorBox.length);
});
