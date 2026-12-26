import { injectXmpIntoJpeg, parseJpeg } from './jpegParser.ts';
import {
  detectHonorMarkers,
  extractEmbeddedMp4,
  inspectStandaloneMp4,
} from './mp4Parser.ts';
import type {
  ConversionOptions,
  ConversionResult,
  DetectedFormat,
  InspectionResult,
} from './types.ts';
import { analyzeXmpXml, buildMotionPhotoXmp } from './xmpBuilder.ts';

function buildOutputFileName(originalName: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  const stem = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  if (stem.endsWith('_tiktok') || stem.endsWith('.MP')) {
    return `${stem}.jpg`;
  }
  return `${stem}_tiktok.MP.jpg`;
}

export function inspectLivePhotoFile(
  bytes: Uint8Array,
  fileName: string,
): InspectionResult {
  const jpeg = parseJpeg(bytes);
  if (!jpeg.valid) {
    return {
      format: 'invalid-file',
      fileName,
      totalSize: bytes.length,
      jpeg,
      honorMarkers: detectHonorMarkers(bytes, 0),
      mp4: null,
      xmpAnalysis: analyzeXmpXml(null),
      canConvert: false,
      alreadyCompatible: false,
      summaryReason:
        'Tệp không phải định dạng ảnh JPEG hợp lệ (không tìm thấy header FF D8 / EOI FF D9).',
    };
  }

  const honorMarkers = detectHonorMarkers(bytes, jpeg.eoiEnd);
  const mp4 = extractEmbeddedMp4(bytes, jpeg.eoiEnd);
  const xmpAnalysis = analyzeXmpXml(jpeg.existingXmpXml);

  let format: DetectedFormat;
  let alreadyCompatible = false;
  let canConvert = false;
  let summaryReason = '';

  if (!mp4) {
    format = 'static-jpeg';
    summaryReason =
      'Đây là ảnh JPEG tĩnh, không chứa đoạn video MP4 nhúng ở cuối tệp.';
  } else {
    canConvert = true;
    const isGoogleMotionPhoto =
      xmpAnalysis.hasMotionPhotoFlag &&
      xmpAnalysis.hasContainerDirectory &&
      xmpAnalysis.itemLength !== null &&
      xmpAnalysis.itemLength === bytes.length - mp4.start &&
      mp4.strippedTrailingBytes === 0;

    const isLegacyMicroVideo =
      xmpAnalysis.hasMicroVideoFlag &&
      xmpAnalysis.microVideoOffset !== null &&
      xmpAnalysis.microVideoOffset === bytes.length - mp4.start &&
      mp4.strippedTrailingBytes === 0;

    if (
      honorMarkers.hasHiHonorCwmv2 ||
      honorMarkers.hasHiHonorOfflineData ||
      honorMarkers.hasLiveTrailer
    ) {
      format = 'honor-moving-photo';
      summaryReason =
        'Phát hiện HONOR Moving Photo (dùng chuỗi độc quyền HiHonor / LIVE_ và thiếu thẻ XMP chuẩn Google/Android nên TikTok coi là ảnh tĩnh).';
    } else if (isGoogleMotionPhoto) {
      format = 'google-motion-photo';
      alreadyCompatible = true;
      summaryReason =
        'Tệp đã có sẵn chuẩn Google/Android Motion Photo (Camera:MotionPhoto + Container:Directory). Bạn vẫn có thể chuẩn hóa lại nếu muốn.';
    } else if (isLegacyMicroVideo) {
      format = 'legacy-microvideo';
      alreadyCompatible = true;
      summaryReason =
        'Tệp đang dùng chuẩn MicroVideo cũ. Có thể nâng cấp sang chuẩn Motion Photo 1.0 + Dual để tương thích tối đa với TikTok.';
    } else {
      format = 'embedded-mp4-unknown';
      summaryReason =
        'Phát hiện video MP4 nhúng ở cuối JPEG nhưng thiếu hoặc sai lệch thẻ XMP Motion Photo chuẩn Android.';
    }
  }

  return {
    format,
    fileName,
    totalSize: bytes.length,
    jpeg,
    honorMarkers,
    mp4,
    xmpAnalysis,
    canConvert,
    alreadyCompatible,
    summaryReason,
  };
}

export function convertLivePhoto(
  bytes: Uint8Array,
  fileName: string,
  options: ConversionOptions = { mode: 'dual', preserveOriginalXmp: true },
): ConversionResult {
  const inspection = inspectLivePhotoFile(bytes, fileName);
  if (!inspection.canConvert || !inspection.mp4) {
    throw new Error(inspection.summaryReason);
  }

  const mp4Bytes = bytes.slice(inspection.mp4.start, inspection.mp4.end);
  return assembleMotionPhoto(bytes, inspection, mp4Bytes, fileName, options);
}

export function createMotionPhotoFromPair(
  jpegBytes: Uint8Array,
  mp4Bytes: Uint8Array,
  jpegFileName: string,
  options: ConversionOptions = { mode: 'dual', preserveOriginalXmp: true },
): ConversionResult {
  const jpeg = parseJpeg(jpegBytes);
  if (!jpeg.valid) {
    throw new Error('Ảnh bìa không phải tệp JPEG hợp lệ.');
  }
  const mp4 = inspectStandaloneMp4(mp4Bytes);
  if (!mp4) {
    throw new Error('Tệp video không phải định dạng MP4 (ISOBMFF) hợp lệ.');
  }

  const cleanMp4 = mp4Bytes.slice(mp4.start, mp4.end);
  const inspection = inspectLivePhotoFile(jpegBytes, jpegFileName);
  return assembleMotionPhoto(jpegBytes, inspection, cleanMp4, jpegFileName, options);
}

function assembleMotionPhoto(
  sourceJpegBytes: Uint8Array,
  inspection: InspectionResult,
  cleanMp4Bytes: Uint8Array,
  fileName: string,
  options: ConversionOptions,
): ConversionResult {
  const generatedXmpXml = buildMotionPhotoXmp(cleanMp4Bytes.length, {
    mode: options.mode,
    existingXmpXml: inspection.jpeg.existingXmpXml,
    preserveOriginalXmp: options.preserveOriginalXmp,
    presentationTimestampUs: options.presentationTimestampUs ?? 0,
  });

  const outputJpegBytes = injectXmpIntoJpeg(
    sourceJpegBytes,
    inspection.jpeg,
    generatedXmpXml,
  );

  const outputBytes = new Uint8Array(outputJpegBytes.length + cleanMp4Bytes.length);
  outputBytes.set(outputJpegBytes, 0);
  outputBytes.set(cleanMp4Bytes, outputJpegBytes.length);

  const outputFileName = buildOutputFileName(fileName);
  const verifyOutput = inspectLivePhotoFile(outputBytes, outputFileName);

  return {
    inspection,
    outputBytes,
    outputJpegBytes,
    outputMp4Bytes: cleanMp4Bytes,
    generatedXmpXml,
    outputFileName,
    verifyOutput,
  };
}
