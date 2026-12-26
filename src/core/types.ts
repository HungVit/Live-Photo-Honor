export type DetectedFormat =
  | 'honor-moving-photo'
  | 'google-motion-photo'
  | 'legacy-microvideo'
  | 'embedded-mp4-unknown'
  | 'static-jpeg'
  | 'invalid-file';

export type XmpCompatibilityMode = 'dual' | 'motion-photo-only' | 'microvideo-only';

export interface JpegSegmentInfo {
  marker: number;
  start: number;
  end: number;
  kind: 'soi' | 'eoi' | 'exif' | 'xmp' | 'xmp-ext' | 'sos' | 'other';
}

export interface ParsedJpeg {
  valid: boolean;
  eoiEnd: number;
  segments: JpegSegmentInfo[];
  hasExif: boolean;
  existingXmpXml: string | null;
  xmpSegmentCount: number;
  cleanJpegLength: number;
}

export interface HonorMarkersInfo {
  hasHiHonorCwmv2: boolean;
  hiHonorCwmv2Offset: number | null;
  hasHiHonorOfflineData: boolean;
  hiHonorOfflineDataOffset: number | null;
  hasLiveTrailer: boolean;
  liveTrailerOffset: number | null;
  liveTrailerText: string | null;
}

export interface Mp4Info {
  start: number;
  end: number;
  length: number;
  majorBrand: string;
  boxes: string[];
  hasMoov: boolean;
  hasMdat: boolean;
  durationSec: number | null;
  videoCodec: string | null;
  strippedTrailingBytes: number;
}

export interface XmpAnalysis {
  hasMotionPhotoFlag: boolean;
  hasMicroVideoFlag: boolean;
  itemLength: number | null;
  microVideoOffset: number | null;
  hasContainerDirectory: boolean;
}

export interface InspectionResult {
  format: DetectedFormat;
  fileName: string;
  totalSize: number;
  jpeg: ParsedJpeg;
  honorMarkers: HonorMarkersInfo;
  mp4: Mp4Info | null;
  xmpAnalysis: XmpAnalysis;
  canConvert: boolean;
  alreadyCompatible: boolean;
  summaryReason: string;
}

export interface ConversionOptions {
  mode: XmpCompatibilityMode;
  preserveOriginalXmp: boolean;
  presentationTimestampUs?: number;
}

export interface ConversionResult {
  inspection: InspectionResult;
  outputBytes: Uint8Array;
  outputJpegBytes: Uint8Array;
  outputMp4Bytes: Uint8Array;
  generatedXmpXml: string;
  outputFileName: string;
  verifyOutput: InspectionResult;
}
