import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  FileImage,
  FileVideo,
  Film,
  Info,
  Layers,
  Lock,
  Play,
  Pause,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  AlertTriangle,
} from 'lucide-react';
import {
  convertLivePhoto,
  createMotionPhotoFromPair,
  inspectLivePhotoFile,
} from './core/converter.ts';
import type {
  ConversionResult,
  InspectionResult,
  XmpCompatibilityMode,
} from './core/types.ts';
import { buildZipArchive } from './core/zip.ts';

interface BatchItem {
  id: string;
  fileName: string;
  sourceBytes: Uint8Array;
  inspection: InspectionResult;
  conversion: ConversionResult | null;
  error: string | null;
  imageUrl: string;
  videoUrl: string | null;
  isPlayingVideo: boolean;
  isMuted: boolean;
  showInspector: boolean;
}

type ActiveTab = 'honor-convert' | 'manual-pair' | 'spec-guide';

let idCounter = 0;
function makeUniqueId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now()}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function extractFilesFromDataTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files && dt.files.length > 0) {
    return Array.from(dt.files);
  }
  if (dt.items && dt.items.length > 0) {
    const out: File[] = [];
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) out.push(f);
      }
    }
    return out;
  }
  return [];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerDownload(bytes: Uint8Array, fileName: string, mime = 'image/jpeg') {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('honor-convert');
  const [xmpMode, setXmpMode] = useState<XmpCompatibilityMode>('dual');
  const [preserveOriginalXmp, setPreserveOriginalXmp] = useState(true);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Manual pair state
  const [pairJpg, setPairJpg] = useState<{ name: string; bytes: Uint8Array; url: string } | null>(null);
  const [pairMp4, setPairMp4] = useState<{ name: string; bytes: Uint8Array; url: string } | null>(null);
  const [pairResult, setPairResult] = useState<ConversionResult | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pairJpgInputRef = useRef<HTMLInputElement>(null);
  const pairMp4InputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<BatchItem[]>([]);
  itemsRef.current = items;

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.imageUrl);
        if (item.videoUrl) URL.revokeObjectURL(item.videoUrl);
      }
    };
  }, []);

  const processSingleFile = useCallback(
    async (
      file: File,
      mode: XmpCompatibilityMode,
      keepXmp: boolean,
    ): Promise<BatchItem> => {
      const buffer = await file.arrayBuffer();
      const sourceBytes = new Uint8Array(buffer);
      const inspection = inspectLivePhotoFile(sourceBytes, file.name);

      let conversion: ConversionResult | null = null;
      let error: string | null = null;
      let videoUrl: string | null = null;

      const imageBlobBytes = inspection.jpeg.valid
        ? sourceBytes.slice(0, inspection.jpeg.eoiEnd)
        : sourceBytes;
      const imageUrl = URL.createObjectURL(
        new Blob([imageBlobBytes], { type: 'image/jpeg' }),
      );

      if (inspection.canConvert && inspection.mp4) {
        try {
          conversion = convertLivePhoto(sourceBytes, file.name, {
            mode,
            preserveOriginalXmp: keepXmp,
          });
          const mp4Copy = new Uint8Array(conversion.outputMp4Bytes.byteLength);
          mp4Copy.set(conversion.outputMp4Bytes);
          videoUrl = URL.createObjectURL(new Blob([mp4Copy], { type: 'video/mp4' }));
        } catch (err) {
          error = err instanceof Error ? err.message : 'Lỗi chuyển đổi tệp.';
        }
      } else {
        error = inspection.summaryReason;
      }

      return {
        id: makeUniqueId(file.name),
        fileName: file.name,
        sourceBytes,
        inspection,
        conversion,
        error,
        imageUrl,
        videoUrl,
        isPlayingVideo: false,
        isMuted: true,
        showInspector: false,
      };
    },
    [],
  );

  const handleFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setIsProcessing(true);
      setUploadError(null);
      try {
        const processed = await Promise.all(
          files.map(async (f) => {
            try {
              return await processSingleFile(f, xmpMode, preserveOriginalXmp);
            } catch (err) {
              const message =
                err instanceof Error ? err.message : 'Không thể đọc tệp đã chọn.';
              const emptyBytes = new Uint8Array(0);
              return {
                id: makeUniqueId(f.name),
                fileName: f.name,
                sourceBytes: emptyBytes,
                inspection: inspectLivePhotoFile(emptyBytes, f.name),
                conversion: null,
                error: message,
                imageUrl: '',
                videoUrl: null,
                isPlayingVideo: false,
                isMuted: true,
                showInspector: false,
              } satisfies BatchItem;
            }
          }),
        );
        setItems((prev) => [...processed, ...prev]);
      } catch (err) {
        setUploadError(
          err instanceof Error
            ? `Lỗi khi xử lý ảnh: ${err.message}`
            : 'Không thể xử lý tệp ảnh đã thả.',
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [processSingleFile, xmpMode, preserveOriginalXmp],
  );

  useEffect(() => {
    const onWindowDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const onWindowDrop = (e: DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      if (activeTab === 'honor-convert') {
        const dropped = extractFilesFromDataTransfer(e.dataTransfer);
        if (dropped.length > 0) {
          void handleFiles(dropped);
        }
      }
    };
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('drop', onWindowDrop);
    return () => {
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('drop', onWindowDrop);
    };
  }, [activeTab, handleFiles]);

  const reconvertAll = useCallback(
    (nextMode: XmpCompatibilityMode, nextKeepXmp: boolean) => {
      setItems((prev) =>
        prev.map((item) => {
          if (!item.inspection.canConvert) return item;
          try {
            const conversion = convertLivePhoto(item.sourceBytes, item.fileName, {
              mode: nextMode,
              preserveOriginalXmp: nextKeepXmp,
            });
            return { ...item, conversion, error: null };
          } catch (err) {
            return {
              ...item,
              conversion: null,
              error: err instanceof Error ? err.message : 'Lỗi chuyển đổi.',
            };
          }
        }),
      );
    },
    [],
  );

  const handleModeChange = (nextMode: XmpCompatibilityMode) => {
    setXmpMode(nextMode);
    reconvertAll(nextMode, preserveOriginalXmp);
  };

  const handlePreserveXmpChange = (nextKeep: boolean) => {
    setPreserveOriginalXmp(nextKeep);
    reconvertAll(xmpMode, nextKeep);
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target) {
        URL.revokeObjectURL(target.imageUrl);
        if (target.videoUrl) URL.revokeObjectURL(target.videoUrl);
      }
      return prev.filter((x) => x.id !== id);
    });
  };

  const clearAll = () => {
    for (const item of items) {
      URL.revokeObjectURL(item.imageUrl);
      if (item.videoUrl) URL.revokeObjectURL(item.videoUrl);
    }
    setItems([]);
  };

  const toggleItemField = (
    id: string,
    field: 'isPlayingVideo' | 'isMuted' | 'showInspector',
  ) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, [field]: !item[field] } : item,
      ),
    );
  };

  const convertedItems = useMemo(
    () => items.filter((item) => item.conversion !== null),
    [items],
  );

  const handleDownloadAllZip = () => {
    if (convertedItems.length === 0) return;
    const usedNames = new Set<string>();
    const entries = convertedItems.map((item) => {
      let name = item.conversion!.outputFileName;
      if (usedNames.has(name)) {
        const dot = name.lastIndexOf('.');
        let counter = 2;
        while (usedNames.has(`${name.slice(0, dot)}_${counter}${name.slice(dot)}`)) {
          counter++;
        }
        name = `${name.slice(0, dot)}_${counter}${name.slice(dot)}`;
      }
      usedNames.add(name);
      return { name, data: item.conversion!.outputBytes };
    });

    const zipBytes = buildZipArchive(entries);
    triggerDownload(zipBytes, 'honor_live_photos_tiktok.zip', 'application/zip');
  };

  const handleCopyXml = async (id: string, xml: string) => {
    try {
      await navigator.clipboard.writeText(xml);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // Ignore clipboard permission errors on restricted contexts
    }
  };

  const handlePairJpgPick = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (pairJpg) URL.revokeObjectURL(pairJpg.url);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    setPairJpg({ name: file.name, bytes, url });
    setPairResult(null);
    setPairError(null);
  };

  const handlePairMp4Pick = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (pairMp4) URL.revokeObjectURL(pairMp4.url);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    setPairMp4({ name: file.name, bytes, url });
    setPairResult(null);
    setPairError(null);
  };

  const handleCreatePair = () => {
    if (!pairJpg || !pairMp4) return;
    try {
      const result = createMotionPhotoFromPair(pairJpg.bytes, pairMp4.bytes, pairJpg.name, {
        mode: xmpMode,
        preserveOriginalXmp,
      });
      setPairResult(result);
      setPairError(null);
    } catch (err) {
      setPairResult(null);
      setPairError(err instanceof Error ? err.message : 'Không thể ghép JPG + MP4.');
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Sparkles size={23} />
          </div>
          <div>
            <h1>HONOR Live Photo → TikTok Motion Photo</h1>
            <p>
              Chuyển đổi ảnh động HONOR (<code>HiHonor_CWMV2</code> / <code>LIVE_</code>) sang chuẩn Google/Android Motion Photo
            </p>
          </div>
        </div>

        <div className="privacy-pill">
          <Lock size={15} />
          <span>Chạy 100% Local trên trình duyệt • Không upload ảnh</span>
        </div>
      </header>

      <nav className="tabs" aria-label="Chế độ công cụ">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'honor-convert' ? 'active' : ''}`}
          onClick={() => setActiveTab('honor-convert')}
        >
          <RefreshCw size={16} />
          <span>Chuyển đổi HONOR Live Photo</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'manual-pair' ? 'active' : ''}`}
          onClick={() => setActiveTab('manual-pair')}
        >
          <Layers size={16} />
          <span>Ghép thủ công (JPG + MP4)</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'spec-guide' ? 'active' : ''}`}
          onClick={() => setActiveTab('spec-guide')}
        >
          <Info size={16} />
          <span>Chuẩn Metadata & Cách đăng TikTok</span>
        </button>
      </nav>

      {activeTab === 'honor-convert' && (
        <section>
          <div className="panel">
            <div
              className={`dropzone ${isDragging ? 'dragging' : ''}`}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
                const dropped = extractFilesFromDataTransfer(e.dataTransfer);
                if (dropped.length > 0) {
                  void handleFiles(dropped);
                } else {
                  setUploadError(
                    'Trình duyệt không nhận được dữ liệu tệp từ thao tác kéo thả. Hãy thử nhấn nút "Chọn ảnh Live Photo (.jpg)".',
                  );
                }
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg"
                multiple
                style={{
                  position: 'absolute',
                  width: 1,
                  height: 1,
                  opacity: 0,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
                onChange={(e) => {
                  const picked = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = '';
                  if (picked.length > 0) {
                    void handleFiles(picked);
                  }
                }}
              />
              <div className="dropzone-icon">
                <Upload size={26} />
              </div>
              <h2>
                {isProcessing
                  ? 'Đang phân tích và chuyển đổi Live Photo...'
                  : 'Kéo thả hoặc chọn ảnh Live Photo từ máy HONOR'}
              </h2>
              <p>
                Hỗ trợ chọn nhiều ảnh <code>.jpg</code> cùng lúc. Trên điện thoại Android/HONOR, hãy chọn ảnh từ <strong>Tệp / Quản lý tệp (Files)</strong> để giữ nguyên dữ liệu video gốc.
              </p>
              <button type="button" className="btn btn-primary" disabled={isProcessing}>
                <Plus size={16} />
                <span>{isProcessing ? 'Đang xử lý...' : 'Chọn ảnh Live Photo (.jpg)'}</span>
              </button>
            </div>

            {uploadError && (
              <div
                style={{
                  marginTop: 12,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'var(--danger-soft)',
                  border: '1px solid rgba(244, 63, 94, 0.35)',
                  color: '#fda4af',
                  fontSize: '0.88rem',
                }}
              >
                {uploadError}
              </div>
            )}

            <div className="settings-bar">
              <div className="settings-group">
                <label className="field-inline">
                  <span>Chuẩn XMP đầu ra:</span>
                  <select
                    value={xmpMode}
                    onChange={(e) =>
                      handleModeChange(e.target.value as XmpCompatibilityMode)
                    }
                  >
                    <option value="dual">
                      Chuẩn Kép (MotionPhoto 1.0 + MicroVideo — Khuyên dùng)
                    </option>
                    <option value="motion-photo-only">
                      Google Motion Photo 1.0 (Camera:MotionPhoto + Container)
                    </option>
                    <option value="microvideo-only">
                      MicroVideo Legacy (Camera:MicroVideo + MicroVideoOffset)
                    </option>
                  </select>
                </label>

                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={preserveOriginalXmp}
                    onChange={(e) => handlePreserveXmpChange(e.target.checked)}
                  />
                  <span>Giữ nguyên EXIF & XMP gốc của ảnh</span>
                </label>
              </div>
            </div>
          </div>

          {items.length > 0 && (
            <>
              <div className="batch-header">
                <div className="batch-stats">
                  <span className="badge badge-info">
                    Tổng: {items.length} tệp
                  </span>
                  <span className="badge badge-success">
                    Thành công: {convertedItems.length}
                  </span>
                </div>

                <div className="batch-actions">
                  {convertedItems.length >= 2 && (
                    <button
                      type="button"
                      className="btn btn-tiktok"
                      onClick={handleDownloadAllZip}
                    >
                      <Archive size={16} />
                      <span>Tải tất cả ({convertedItems.length} ảnh .ZIP)</span>
                    </button>
                  )}
                  <button type="button" className="btn" onClick={clearAll}>
                    <Trash2 size={15} />
                    <span>Xóa danh sách</span>
                  </button>
                </div>
              </div>

              <div className="file-grid">
                {items.map((item) => {
                  const { inspection, conversion } = item;
                  const mp4 = inspection.mp4;
                  const outputOk = conversion?.verifyOutput.alreadyCompatible;

                  return (
                    <article key={item.id} className="file-card">
                      <div className="preview-box">
                        {item.isPlayingVideo && item.videoUrl ? (
                          <video
                            src={item.videoUrl}
                            autoPlay
                            loop
                            playsInline
                            muted={item.isMuted}
                          />
                        ) : item.imageUrl ? (
                          <img src={item.imageUrl} alt={item.fileName} />
                        ) : (
                          <div
                            style={{
                              width: '100%',
                              height: '100%',
                              display: 'grid',
                              placeItems: 'center',
                              color: 'var(--text-dim)',
                              fontSize: '0.8rem',
                            }}
                          >
                            Không có ảnh xem trước
                          </div>
                        )}

                        <span className="live-badge">
                          <span
                            className={`live-dot ${item.isPlayingVideo ? 'playing' : ''}`}
                          />
                          {item.isPlayingVideo ? 'LIVE VIDEO' : 'STILL'}
                        </span>

                        {item.videoUrl && (
                          <div className="preview-controls">
                            <button
                              type="button"
                              className="preview-mini-btn"
                              onClick={() =>
                                toggleItemField(item.id, 'isPlayingVideo')
                              }
                            >
                              {item.isPlayingVideo ? (
                                <>
                                  <Pause size={12} /> Ảnh tĩnh
                                </>
                              ) : (
                                <>
                                  <Play size={12} /> Phát Live
                                </>
                              )}
                            </button>

                            {item.isPlayingVideo && (
                              <button
                                type="button"
                                className="preview-mini-btn"
                                onClick={() => toggleItemField(item.id, 'isMuted')}
                                title={item.isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                              >
                                {item.isMuted ? (
                                  <VolumeX size={13} />
                                ) : (
                                  <Volume2 size={13} />
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="card-head">
                          <div className="file-title">{item.fileName}</div>
                          {inspection.format === 'honor-moving-photo' && (
                            <span className="badge badge-honor">
                              HONOR Moving Photo → Đã chuẩn hóa TikTok
                            </span>
                          )}
                          {inspection.format === 'google-motion-photo' && (
                            <span className="badge badge-success">
                              Đã đúng chuẩn Google Motion Photo
                            </span>
                          )}
                          {inspection.format === 'legacy-microvideo' && (
                            <span className="badge badge-info">
                              MicroVideo Legacy → Đã nâng cấp
                            </span>
                          )}
                          {inspection.format === 'embedded-mp4-unknown' && (
                            <span className="badge badge-info">
                              MP4 nhúng thiếu XMP → Đã sửa chuẩn
                            </span>
                          )}
                          {(inspection.format === 'static-jpeg' ||
                            inspection.format === 'invalid-file') && (
                              <span className="badge badge-error">
                                <AlertTriangle size={13} /> Không có video Live
                              </span>
                            )}
                        </div>

                        <p className="reason-text">{inspection.summaryReason}</p>

                        <div className="meta-pills">
                          <span className="meta-pill">
                            Gốc: <strong>{formatBytes(inspection.totalSize)}</strong>
                          </span>
                          {conversion && (
                            <>
                              <span className="meta-pill">
                                Đầu ra:{' '}
                                <strong>
                                  {formatBytes(conversion.outputBytes.length)}
                                </strong>
                              </span>
                              <span className="meta-pill">
                                Ảnh JPEG:{' '}
                                <strong>
                                  {formatBytes(conversion.outputJpegBytes.length)}
                                </strong>
                              </span>
                            </>
                          )}
                          {mp4 && (
                            <span className="meta-pill">
                              Video MP4: <strong>{formatBytes(mp4.length)}</strong>
                              {mp4.durationSec !== null ? ` • ${mp4.durationSec}s` : ''}
                              {mp4.videoCodec ? ` • ${mp4.videoCodec}` : ''}
                            </span>
                          )}
                          {outputOk && (
                            <span className="meta-pill" style={{ color: '#6ee7b7' }}>
                              <CheckCircle2
                                size={13}
                                style={{ verticalAlign: '-2px', marginRight: 4 }}
                              />
                              Xác minh XMP & Offset khớp 100%
                            </span>
                          )}
                        </div>

                        <div className="card-actions">
                          {conversion && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() =>
                                triggerDownload(
                                  conversion.outputBytes,
                                  conversion.outputFileName,
                                )
                              }
                            >
                              <Download size={14} />
                              <span>Tải về {conversion.outputFileName}</span>
                            </button>
                          )}

                          {conversion && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                triggerDownload(
                                  conversion.outputMp4Bytes,
                                  item.fileName.replace(/\.jpe?g$/i, '') + '.mp4',
                                  'video/mp4',
                                )
                              }
                            >
                              <Film size={14} />
                              <span>Tải riêng .MP4</span>
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              toggleItemField(item.id, 'showInspector')
                            }
                          >
                            <Code2 size={14} />
                            <span>Kiểm tra Metadata</span>
                            {item.showInspector ? (
                              <ChevronUp size={14} />
                            ) : (
                              <ChevronDown size={14} />
                            )}
                          </button>

                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => removeItem(item.id)}
                            title="Xóa khỏi danh sách"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>

                        {item.error && !conversion && (
                          <p
                            style={{
                              marginTop: 10,
                              marginBottom: 0,
                              fontSize: '0.84rem',
                              color: '#fda4af',
                            }}
                          >
                            {item.error}
                          </p>
                        )}

                        {item.showInspector && (
                          <div className="inspector-box">
                            <div className="compare-grid">
                              <div className="compare-col">
                                <h4>Trước chuyển đổi (Tệp gốc)</h4>
                                <ul>
                                  <li>
                                    JPEG EOI: byte <code>{inspection.jpeg.eoiEnd}</code>
                                  </li>
                                  <li>
                                    HiHonor_CWMV2:{' '}
                                    <code>
                                      {inspection.honorMarkers.hasHiHonorCwmv2
                                        ? `Có (offset ${inspection.honorMarkers.hiHonorCwmv2Offset})`
                                        : 'Không'}
                                    </code>
                                  </li>
                                  <li>
                                    Đuôi LIVE_:{' '}
                                    <code>
                                      {inspection.honorMarkers.hasLiveTrailer
                                        ? inspection.honorMarkers.liveTrailerText
                                        : 'Không'}
                                    </code>
                                  </li>
                                  <li>
                                    Camera:MotionPhoto:{' '}
                                    <code>
                                      {inspection.xmpAnalysis.hasMotionPhotoFlag ? '1' : 'Không có'}
                                    </code>
                                  </li>
                                </ul>
                              </div>

                              <div className="compare-col">
                                <h4>Sau chuyển đổi (Chuẩn TikTok / Android)</h4>
                                {conversion ? (
                                  <ul>
                                    <li>
                                      JPEG EOI:{' '}
                                      <code>{conversion.outputJpegBytes.length}</code>
                                    </li>
                                    <li>
                                      Item:Length / MicroVideoOffset:{' '}
                                      <code>{conversion.outputMp4Bytes.length}</code>
                                    </li>
                                    <li>
                                      Đã loại bỏ dữ liệu thừa sau MP4:{' '}
                                      <code>{mp4?.strippedTrailingBytes ?? 0} bytes</code>
                                    </li>
                                    <li>
                                      Camera:MotionPhoto: <code>1</code> •{' '}
                                      Container:Directory: <code>Có</code>
                                    </li>
                                  </ul>
                                ) : (
                                  <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                                    Không thể chuyển đổi tệp này.
                                  </p>
                                )}
                              </div>
                            </div>

                            {conversion && (
                              <>
                                <div
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 8,
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: '0.8rem',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    Gói XMP được nhúng vào JPEG APP1:
                                  </span>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() =>
                                      void handleCopyXml(
                                        item.id,
                                        conversion.generatedXmpXml,
                                      )
                                    }
                                  >
                                    <Copy size={13} />
                                    <span>
                                      {copiedId === item.id ? 'Đã chép XML' : 'Sao chép XML'}
                                    </span>
                                  </button>
                                </div>
                                <pre className="xml-pre">
                                  {conversion.generatedXmpXml}
                                </pre>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}

      {activeTab === 'manual-pair' && (
        <section className="panel">
          <h2 style={{ marginTop: 0, fontSize: '1.08rem' }}>
            Tạo Live Photo chuẩn TikTok từ 1 ảnh JPG + 1 video MP4 riêng lẻ
          </h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            Hữu ích nếu bạn có sẵn ảnh bìa <code>.jpg</code> và đoạn clip <code>.mp4</code> ngắn (khoảng 2–3 giây) và muốn đóng gói thành Google Motion Photo để đăng lên TikTok.
          </p>

          <div className="pair-grid">
            <div
              className="pair-slot"
              onClick={() => pairJpgInputRef.current?.click()}
            >
              <input
                ref={pairJpgInputRef}
                type="file"
                accept=".jpg,.jpeg,image/jpeg"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handlePairJpgPick(f);
                  e.target.value = '';
                }}
              />
              <FileImage size={28} style={{ color: 'var(--accent)', marginBottom: 8 }} />
              <div style={{ fontWeight: 700 }}>
                {pairJpg ? pairJpg.name : '1. Chọn ảnh bìa (.jpg)'}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 4 }}>
                {pairJpg ? formatBytes(pairJpg.bytes.length) : 'Nhấn để chọn tệp JPEG'}
              </div>
            </div>

            <div
              className="pair-slot"
              onClick={() => pairMp4InputRef.current?.click()}
            >
              <input
                ref={pairMp4InputRef}
                type="file"
                accept=".mp4,video/mp4"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handlePairMp4Pick(f);
                  e.target.value = '';
                }}
              />
              <FileVideo size={28} style={{ color: 'var(--accent-2)', marginBottom: 8 }} />
              <div style={{ fontWeight: 700 }}>
                {pairMp4 ? pairMp4.name : '2. Chọn video động (.mp4)'}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 4 }}>
                {pairMp4 ? formatBytes(pairMp4.bytes.length) : 'Nhấn để chọn tệp MP4'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!pairJpg || !pairMp4}
              onClick={handleCreatePair}
            >
              <ShieldCheck size={16} />
              <span>Đóng gói thành Motion Photo (.MP.jpg)</span>
            </button>

            {pairResult && (
              <button
                type="button"
                className="btn btn-tiktok"
                onClick={() =>
                  triggerDownload(pairResult.outputBytes, pairResult.outputFileName)
                }
              >
                <Download size={16} />
                <span>Tải về {pairResult.outputFileName}</span>
              </button>
            )}
          </div>

          {pairError && (
            <p style={{ color: '#fda4af', marginTop: 12, fontSize: '0.88rem' }}>
              {pairError}
            </p>
          )}

          {pairResult && (
            <div className="inspector-box" style={{ marginTop: 16 }}>
              <div style={{ color: '#6ee7b7', fontWeight: 600, fontSize: '0.9rem' }}>
                Đã đóng gói thành công: {pairResult.outputFileName} (
                {formatBytes(pairResult.outputBytes.length)}) — Item:Length ={' '}
                {pairResult.outputMp4Bytes.length} bytes
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'spec-guide' && (
        <section className="panel">
          <h2 style={{ marginTop: 0, fontSize: '1.08rem' }}>
            Đối chiếu kỹ thuật: HONOR Moving Photo vs Google/Android Motion Photo
          </h2>
          <div className="spec-table-wrap">
            <table className="spec-table">
              <thead>
                <tr>
                  <th>Thành phần</th>
                  <th>Chuẩn Google / Android Motion Photo (Đầu ra)</th>
                  <th>Chuẩn HONOR Moving Photo (Đầu vào)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Định dạng tệp</td>
                  <td>
                    <code>.jpg</code> (nhúng MP4 ở cuối)
                  </td>
                  <td>
                    <code>.jpg</code> (nhúng MP4 ở cuối)
                  </td>
                </tr>
                <tr>
                  <td>Thẻ XMP nhận diện</td>
                  <td>
                    <code>Camera:MotionPhoto = 1</code> hoặc <code>MicroVideo = 1</code>
                  </td>
                  <td>Không có</td>
                </tr>
                <tr>
                  <td>Cách định vị đoạn video</td>
                  <td>
                    Dùng thẻ <code>Container:Directory</code> / <code>Item:Length</code> (GContainer) hoặc <code>MicroVideoOffset</code>
                  </td>
                  <td>
                    Dùng chuỗi nội bộ <code>HiHonor_CWMV2</code> và đuôi <code>LIVE_...</code>
                  </td>
                </tr>
                <tr>
                  <td>Khả năng đọc của TikTok</td>
                  <td style={{ color: '#6ee7b7' }}>
                    Dễ nhận diện qua API chuẩn của Android
                  </td>
                  <td style={{ color: '#fda4af' }}>
                    Bị bỏ qua và coi là ảnh tĩnh vì TikTok không quét chuỗi độc quyền của HONOR
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="tip-box">
            <h3>Lưu ý quan trọng khi chuyển ảnh đã convert về điện thoại HONOR để đăng TikTok</h3>
            <ol>
              <li>
                <strong>Không gửi qua Zalo / Messenger ở chế độ ảnh thường:</strong> Các app nhắn tin sẽ nén lại ảnh và <strong>cắt bỏ phần video MP4</strong> ở cuối tệp. Hãy gửi dạng <strong>Tệp gốc (File / Document)</strong>, copy qua cáp USB, Google Drive, hoặc mở trực tiếp trang web local này trên điện thoại HONOR (cùng Wi-Fi) để tải thẳng vào bộ nhớ máy.
              </li>
              <li>
                <strong>Đặt ảnh trong thư mục <code>DCIM/Camera</code> hoặc <code>Pictures</code>:</strong> Sau khi lưu tệp <code>*_tiktok.MP.jpg</code> vào máy, mở Google Photos hoặc trình quản lý tệp kiểm tra xem biểu tượng Motion/Live đã hiện chưa, rồi chọn đăng trên TikTok.
              </li>
              <li>
                <strong>Không chỉnh sửa lại ảnh bằng app cắt ghép thông thường trước khi đăng:</strong> Việc lưu đè qua app chỉnh ảnh sẽ làm mất metadata XMP và đoạn MP4 đính kèm.
              </li>
            </ol>
          </div>
        </section>
      )}
    </div>
  );
}
