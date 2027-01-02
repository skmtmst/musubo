/*
 * サロンカルテ写真のアップロード入口専用の本体抽出・付加情報整理。
 * 画像の再エンコードや外部依存を使わず、1回の線形走査で1枚目の画像本体の終端を見つけて
 * その後ろの付加データ（動画・2枚目以降の画像・任意データ）を切り落とす。
 * あわせて撮影場所・機種・日時・埋め込みサムネイル・XMP・MPF・コメントを除去し、
 * JPEG の EXIF は向き（Orientation 2〜8）だけを最小セグメントで保持する。
 */

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND_CRC = Uint8Array.from([0xae, 0x42, 0x60, 0x82]);
const PNG_DROPPED_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

// WebP VP8X フラグ（RFC 9649 §2.2）: Exif = 0x08 (bit 3), XMP = 0x04 (bit 2)。
// Alpha (0x10) や ICCP (0x20) は表示に要るため保持する。
const WEBP_VP8X_METADATA_FLAGS = 0x08 | 0x04;

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)) >>> 0;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)) >>> 0;
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0)
    | ((bytes[offset + 1] ?? 0) << 8)
    | ((bytes[offset + 2] ?? 0) << 16)
  ) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24)
    | ((bytes[offset + 1] ?? 0) << 16)
    | ((bytes[offset + 2] ?? 0) << 8)
    | (bytes[offset + 3] ?? 0)
  ) >>> 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0)
    | ((bytes[offset + 1] ?? 0) << 8)
    | ((bytes[offset + 2] ?? 0) << 16)
    | ((bytes[offset + 3] ?? 0) << 24)
  ) >>> 0;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function hasPrefix(bytes: Uint8Array, offset: number, expected: ArrayLike<number>): boolean {
  if (offset + expected.length > bytes.byteLength) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function concatParts(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0
    && marker <= 0xcf
    && marker !== 0xc4
    && marker !== 0xc8
    && marker !== 0xcc
  );
}

function isJpegEssentialBodyMarker(marker: number): boolean {
  return (
    marker === 0xc4 // DHT（ハフマン表）
    || marker === 0xcc // DAC（算術符号条件）
    || marker === 0xdb // DQT（量子化表）
    || marker === 0xdc // DNL（行数定義）
    || marker === 0xdd // DRI（リスタート間隔）
    || marker === 0xde // DHP（階層進行）
    || marker === 0xdf // EXP（参照成分展開）
  );
}

function isJpegDroppedMetadataMarker(marker: number): boolean {
  return (
    (marker >= 0xe3 && marker <= 0xed) // APP3〜APP13（IPTC/Photoshop 等）
    || marker === 0xef // APP15
    || (marker >= 0xf0 && marker <= 0xfd) // JPG0〜JPG13
    || marker === 0xfe // COM（コメント）
    || marker === 0xc8 // JPG（予約拡張）
  );
}

/**
 * EXIF APP1 ペイロード（先頭 "Exif\0\0" を含む）から TIFF 0th IFD の Orientation (0x0112) を読む。
 * 2〜8 の有効な回転・反転値だけを返し、1 または未設定・破損時は null を返す。
 */
function readExifOrientation(payload: Uint8Array): number | null {
  // "Exif\0\0" (6) + TIFF header (8) + IFD entry count (2) = 最小 16 バイト
  if (payload.byteLength < 16) return null;
  if (!hasPrefix(payload, 0, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00])) return null;

  const tiff = payload.subarray(6);
  const b0 = tiff[0];
  const b1 = tiff[1];
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) {
    littleEndian = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    littleEndian = false;
  } else {
    return null;
  }

  const readU16 = (at: number): number =>
    littleEndian ? readUint16LE(tiff, at) : readUint16BE(tiff, at);
  const readU32 = (at: number): number =>
    littleEndian ? readUint32LE(tiff, at) : readUint32BE(tiff, at);

  if (readU16(2) !== 0x002a) return null;
  const ifd0Offset = readU32(4);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiff.byteLength) return null;

  const entryCount = readU16(ifd0Offset);
  const entriesStart = ifd0Offset + 2;
  for (let i = 0; i < entryCount; i += 1) {
    const entryOffset = entriesStart + i * 12;
    if (entryOffset + 12 > tiff.byteLength) break;
    const tag = readU16(entryOffset);
    if (tag !== 0x0112) continue;

    const fieldType = readU16(entryOffset + 2);
    const count = readU32(entryOffset + 4);
    if (count !== 1) return null;

    let value: number;
    if (fieldType === 3) {
      // SHORT (2 bytes)
      value = readU16(entryOffset + 8);
    } else if (fieldType === 4) {
      // LONG (4 bytes)
      value = readU32(entryOffset + 8);
    } else {
      return null;
    }
    return value >= 2 && value <= 8 ? value : null;
  }
  return null;
}

/** Orientation (2〜8) 1項目だけを持つ最小の EXIF APP1 セグメント（計36バイト）を組み立てる。 */
function buildMinimalOrientationExifSegment(orientation: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, // APP1 marker
    0x00, 0x22, // Length = 34 bytes
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, // Big-endian ("MM")
    0x00, 0x2a, // TIFF magic (42)
    0x00, 0x00, 0x00, 0x08, // 0th IFD offset = 8
    0x00, 0x01, // 0th IFD entry count = 1
    0x01, 0x12, // Tag = Orientation (0x0112)
    0x00, 0x03, // Type = SHORT (3)
    0x00, 0x00, 0x00, 0x01, // Count = 1
    0x00, orientation & 0xff, 0x00, 0x00, // SHORT value (big-endian left-aligned)
    0x00, 0x00, 0x00, 0x00, // Next IFD offset = 0 (no thumbnail IFD)
  ]);
}

/** JFIF APP0 セグメントから埋め込み RGB サムネイルを除いた標準14バイトペイロードのセグメントを返す。 */
function normalizeJfifSegment(lengthAndPayload: Uint8Array, payload: Uint8Array): Uint8Array {
  // "JFIF\0"(5) + version(2) + units(1) + Xdensity(2) + Ydensity(2) + Xt(1) + Yt(1) = 14 bytes
  if (payload.byteLength === 14 && payload[12] === 0 && payload[13] === 0) {
    const out = new Uint8Array(2 + lengthAndPayload.byteLength);
    out[0] = 0xff;
    out[1] = 0xe0;
    out.set(lengthAndPayload, 2);
    return out;
  }
  const out = new Uint8Array(18);
  out[0] = 0xff;
  out[1] = 0xe0;
  out[2] = 0x00;
  out[3] = 0x10; // Length = 16
  out.set(payload.subarray(0, 12), 4);
  out[16] = 0x00; // Xthumbnail = 0
  out[17] = 0x00; // Ythumbnail = 0
  return out;
}

function extractJpegPhotoBody(bytes: Uint8Array): Uint8Array | null {
  const len = bytes.byteLength;
  if (len < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  let jfifSegment: Uint8Array | null = null;
  let orientation: number | null = null;
  let sawExif = false;
  let hasFrame = false;
  let hasScan = false;
  const bodySegments: Uint8Array[] = [];

  let offset = 2;
  while (offset < len) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < len && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= len) return null;

    const marker = bytes[offset]!;
    offset += 1;

    // スキャン外での 0x00、2つ目の SOI、トップレベルの RST は不正構造として拒否する。
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      return null;
    }

    if (marker === 0xd9) {
      // 1枚目の本当の EOI。フレームとスキャンデータが存在する場合のみ有効とし、後ろを切り落とす。
      if (!hasFrame || !hasScan) return null;
      const outParts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
      if (jfifSegment) outParts.push(jfifSegment);
      if (orientation !== null) outParts.push(buildMinimalOrientationExifSegment(orientation));
      for (const seg of bodySegments) outParts.push(seg);
      outParts.push(Uint8Array.of(0xff, 0xd9));
      return concatParts(outParts);
    }

    if (marker === 0x01) {
      // TEM（長さなし単独マーカー）
      bodySegments.push(Uint8Array.of(0xff, 0x01));
      continue;
    }

    if (offset + 2 > len) return null;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > len) return null;
    const segEnd = offset + segLen;
    const payload = bytes.subarray(offset + 2, segEnd);

    if (marker === 0xda) {
      // SOS（スキャン開始）: フレーム定義より前に現れた場合やヘッダ長不整合は拒否する。
      if (!hasFrame || payload.byteLength < 6) return null;
      const componentCount = payload[0]!;
      if (componentCount < 1 || componentCount > 4 || payload.byteLength !== 4 + componentCount * 2) {
        return null;
      }

      // エントロピー符号化データを1パスで読み進める。FF 00（バイトスタッフィング）と RST0..RST7 は通過する。
      let scanPos = segEnd;
      let nextMarkerStart = -1;
      while (scanPos < len) {
        if (bytes[scanPos] !== 0xff) {
          scanPos += 1;
          continue;
        }
        const ffPos = scanPos;
        let probe = ffPos + 1;
        while (probe < len && bytes[probe] === 0xff) {
          probe += 1;
        }
        if (probe >= len) return null;
        const nextMarker = bytes[probe]!;
        if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
          scanPos = probe + 1;
          continue;
        }
        nextMarkerStart = ffPos;
        break;
      }
      if (nextMarkerStart === -1) return null;

      bodySegments.push(Uint8Array.of(0xff, 0xda));
      bodySegments.push(bytes.subarray(offset, nextMarkerStart));
      hasScan = true;
      offset = nextMarkerStart;
      continue;
    }

    if (isJpegSofMarker(marker)) {
      if (payload.byteLength < 6) return null;
      const height = readUint16BE(payload, 1);
      const width = readUint16BE(payload, 3);
      if (width === 0 || height === 0) return null;
      hasFrame = true;
      bodySegments.push(Uint8Array.of(0xff, marker));
      bodySegments.push(bytes.subarray(offset, segEnd));
      offset = segEnd;
      continue;
    }

    if (isJpegEssentialBodyMarker(marker)) {
      bodySegments.push(Uint8Array.of(0xff, marker));
      bodySegments.push(bytes.subarray(offset, segEnd));
      offset = segEnd;
      continue;
    }

    if (marker === 0xe0) {
      // APP0: JFIF ヘッダのみ残し、JFXX や埋め込みサムネイルは落とす。途中で切れた JFIF ヘッダは拒否する。
      if (hasPrefix(payload, 0, [0x4a, 0x46, 0x49, 0x46, 0x00])) {
        if (payload.byteLength < 14) return null;
        if (!jfifSegment) {
          jfifSegment = normalizeJfifSegment(bytes.subarray(offset, segEnd), payload);
        }
      }
      offset = segEnd;
      continue;
    }

    if (marker === 0xe1) {
      // APP1: EXIF から Orientation だけを拾い、元の EXIF（GPS/機種/日時/サムネイル）と XMP は落とす。
      if (!sawExif && hasPrefix(payload, 0, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00])) {
        sawExif = true;
        orientation = readExifOrientation(payload);
      }
      offset = segEnd;
      continue;
    }

    if (marker === 0xe2) {
      // APP2: ICC プロファイル（分割チャンクを含む）は色再現のため残し、MPF 等は落とす。
      if (
        payload.byteLength >= 14
        && hasPrefix(payload, 0, [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00])
      ) {
        bodySegments.push(Uint8Array.of(0xff, 0xe2));
        bodySegments.push(bytes.subarray(offset, segEnd));
      }
      offset = segEnd;
      continue;
    }

    if (marker === 0xee) {
      // APP14: Adobe 色空間変換フラグ（標準12バイトペイロード）のみ残す。長さが足りない Adobe ヘッダは拒否する。
      if (hasPrefix(payload, 0, [0x41, 0x64, 0x6f, 0x62, 0x65])) {
        if (payload.byteLength < 12) return null;
        const adobeSeg = new Uint8Array(16);
        adobeSeg[0] = 0xff;
        adobeSeg[1] = 0xee;
        adobeSeg[2] = 0x00;
        adobeSeg[3] = 0x0e;
        adobeSeg.set(payload.subarray(0, 12), 4);
        bodySegments.push(adobeSeg);
      }
      offset = segEnd;
      continue;
    }

    if (isJpegDroppedMetadataMarker(marker)) {
      offset = segEnd;
      continue;
    }

    // 未定義・予約域（0x02..0xBF）のマーカーは破損データとして拒否する。
    return null;
  }

  return null;
}

function isValidPngChunkType(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < 4; i += 1) {
    const b = bytes[offset + i] ?? 0;
    const isAsciiAlpha = (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
    if (!isAsciiAlpha) return false;
  }
  return true;
}

function extractPngPhotoBody(bytes: Uint8Array): Uint8Array | null {
  const len = bytes.byteLength;
  // シグネチャ(8) + IHDR(25) + 最小IDAT(13) + IEND(12) = 58
  if (len < 58 || !hasPrefix(bytes, 0, PNG_SIGNATURE)) return null;

  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let sawIhdr = false;
  let hasIdat = false;
  let offset = 8;

  while (offset < len) {
    if (offset + 12 > len) return null;
    const chunkLen = readUint32BE(bytes, offset);
    if (chunkLen > 0x7fffffff || chunkLen > len - offset - 12) return null;
    if (!isValidPngChunkType(bytes, offset + 4)) return null;

    const chunkType = asciiAt(bytes, offset + 4, 4);
    const chunkEnd = offset + 12 + chunkLen;

    if (!sawIhdr) {
      if (chunkType !== 'IHDR' || chunkLen !== 13) return null;
      const width = readUint32BE(bytes, offset + 8);
      const height = readUint32BE(bytes, offset + 12);
      if (width === 0 || height === 0) return null;
      sawIhdr = true;
      parts.push(bytes.subarray(offset, chunkEnd));
      offset = chunkEnd;
      continue;
    }

    if (chunkType === 'IHDR') return null;

    if (chunkType === 'IEND') {
      if (chunkLen !== 0 || !hasIdat) return null;
      if (!hasPrefix(bytes, offset + 8, PNG_IEND_CRC)) return null;
      parts.push(bytes.subarray(offset, chunkEnd));
      return concatParts(parts);
    }

    if (chunkType === 'IDAT') {
      if (chunkLen > 0) hasIdat = true;
      parts.push(bytes.subarray(offset, chunkEnd));
      offset = chunkEnd;
      continue;
    }

    if (!PNG_DROPPED_CHUNKS.has(chunkType)) {
      parts.push(bytes.subarray(offset, chunkEnd));
    }
    offset = chunkEnd;
  }

  return null;
}

function isValidRiffFourCc(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < 4; i += 1) {
    const b = bytes[offset + i] ?? 0;
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
}

function extractWebpPhotoBody(bytes: Uint8Array): Uint8Array | null {
  const len = bytes.byteLength;
  if (len < 20 || asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') {
    return null;
  }

  const riffSize = readUint32LE(bytes, 4);
  if (riffSize < 12 || riffSize > len - 8) return null;
  const containerEnd = 8 + riffSize;

  const header = new Uint8Array(12);
  header.set(bytes.subarray(0, 12), 0);
  const parts: Uint8Array[] = [header];

  let offset = 12;
  let chunkIndex = 0;
  let hasBitstream = false;

  while (offset < containerEnd) {
    if (offset + 8 > containerEnd) return null;
    if (!isValidRiffFourCc(bytes, offset)) return null;

    const chunkType = asciiAt(bytes, offset, 4);
    const chunkLen = readUint32LE(bytes, offset + 4);
    if (chunkLen > containerEnd - offset - 8) return null;
    const dataEnd = offset + 8 + chunkLen;

    if (chunkIndex === 0 && chunkType !== 'VP8X' && chunkType !== 'VP8 ' && chunkType !== 'VP8L') {
      return null;
    }

    if (chunkType === 'VP8X') {
      if (chunkIndex !== 0 || chunkLen !== 10) return null;
      const vp8xCopy = new Uint8Array(18);
      vp8xCopy.set(bytes.subarray(offset, dataEnd), 0);
      vp8xCopy[8] = (vp8xCopy[8] ?? 0) & ~WEBP_VP8X_METADATA_FLAGS;
      parts.push(vp8xCopy);
    } else if (chunkType === 'EXIF' || chunkType === 'XMP ') {
      // 撮影場所・端末情報を含む EXIF / XMP チャンクを除去する。
    } else {
      if (chunkType === 'VP8 ' || chunkType === 'VP8L' || chunkType === 'ANMF') {
        if (chunkLen === 0) return null;
        hasBitstream = true;
      }
      parts.push(bytes.subarray(offset, dataEnd));
      if (chunkLen % 2 === 1) {
        parts.push(Uint8Array.of(0x00));
      }
    }

    const paddedNext = dataEnd + (chunkLen % 2);
    offset = paddedNext <= containerEnd ? paddedNext : containerEnd;
    chunkIndex += 1;
  }

  if (!hasBitstream) return null;

  const out = concatParts(parts);
  const nextRiffSize = out.byteLength - 8;
  out[4] = nextRiffSize & 0xff;
  out[5] = (nextRiffSize >>> 8) & 0xff;
  out[6] = (nextRiffSize >>> 16) & 0xff;
  out[7] = (nextRiffSize >>> 24) & 0xff;
  return out;
}

/**
 * サロンカルテ写真の入力バイト列から1枚目の画像本体だけを抽出し、不要な付加情報を除去する。
 * 構造が壊れている・途中で切れている・本体が無い・非対応形式の場合は null を返す。
 */
export function extractSalonChartPhotoBody(
  bytes: Uint8Array,
  mimeType: string,
): Uint8Array | null {
  switch (mimeType) {
    case 'image/jpeg':
      return extractJpegPhotoBody(bytes);
    case 'image/png':
      return extractPngPhotoBody(bytes);
    case 'image/webp':
      return extractWebpPhotoBody(bytes);
    default:
      return null;
  }
}
